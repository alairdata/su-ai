import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import bcrypt from "bcrypt";
import {
  signMobileToken,
  verifyMobileToken,
} from "@/lib/mobile-auth";
import { MOBILE_USER_COLUMNS, toMobileUser } from "@/lib/mobile-user";
import { exchangeAppleCode, findOrCreateSocialUser, verifyAppleIdentityToken } from "@/lib/social-auth";
import { redeemMobileCode } from "@/lib/mobile-oauth";
import {
  rateLimit,
  getClientIP,
  rateLimitHeaders,
} from "@/lib/rate-limit";

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

// POST - Mobile login (email/password) or token refresh
export async function POST(req: NextRequest) {
  const clientIP = getClientIP(req);

  const body = await req.json().catch(() => null);
  if (!body) {
    return NextResponse.json(
      { error: "Invalid request body" },
      { status: 400 }
    );
  }

  const { action } = body;

  // Separate rate limits for login vs token refresh
  const isRefresh = action === "refresh";
  const rateLimitResult = rateLimit(
    isRefresh ? `mobile-refresh:${clientIP}` : `mobile-login:${clientIP}`,
    isRefresh
      ? { limit: 30, windowSeconds: 900 }   // 30 refreshes per 15 min
      : { limit: 10, windowSeconds: 900 }    // 10 logins per 15 min
  );

  if (!rateLimitResult.success) {
    return NextResponse.json(
      { error: "Too many attempts. Please try again later." },
      { status: 429, headers: rateLimitHeaders(rateLimitResult) }
    );
  }

  // --- LOGIN ---
  if (action === "login") {
    const { email, password } = body;
    if (!email || !password) {
      return NextResponse.json(
        { error: "Email and password are required" },
        { status: 400 }
      );
    }

    const normalizedEmail = email.toLowerCase().trim();

    // Check if user exists
    const { data: user, error } = await supabase
      .from("users")
      .select(
        MOBILE_USER_COLUMNS
      )
      .eq("email", normalizedEmail)
      .single();

    if (error || !user) {
      // Check if pending verification
      const { data: pendingUser } = await supabase
        .from("pending_users")
        .select("email")
        .eq("email", normalizedEmail)
        .single();

      if (pendingUser) {
        return NextResponse.json(
          {
            error:
              "Please verify your email before logging in. Check your inbox.",
          },
          { status: 401 }
        );
      }

      return NextResponse.json(
        { error: "Invalid email or password" },
        { status: 401 }
      );
    }

    // OAuth users have no password
    if (!user.password_hash) {
      return NextResponse.json(
        {
          error:
            "This account uses Google or GitHub sign-in. Please use that method.",
        },
        { status: 401 }
      );
    }

    const isValidPassword = await bcrypt.compare(password, user.password_hash);
    if (!isValidPassword) {
      return NextResponse.json(
        { error: "Invalid email or password" },
        { status: 401 }
      );
    }

    // Generate token
    const token = await signMobileToken(user.id, user.email);

    return NextResponse.json({ token, user: toMobileUser(user) });
  }

  // --- REFRESH ---
  if (action === "refresh") {
    const { token } = body;
    if (!token) {
      return NextResponse.json(
        { error: "Token is required" },
        { status: 400 }
      );
    }

    const payload = await verifyMobileToken(token);
    if (!payload?.sub) {
      return NextResponse.json(
        { error: "Invalid or expired token" },
        { status: 401 }
      );
    }

    // Fetch fresh user data
    const { data: user, error } = await supabase
      .from("users")
      .select(
        `${MOBILE_USER_COLUMNS}, force_logout`
      )
      .eq("id", payload.sub)
      .single();

    if (error || !user) {
      return NextResponse.json(
        { error: "User not found" },
        { status: 401 }
      );
    }

    if (user.force_logout) {
      await supabase
        .from("users")
        .update({ force_logout: false })
        .eq("id", user.id);
      return NextResponse.json(
        { error: "Session invalidated. Please log in again." },
        { status: 401 }
      );
    }

    // Issue new token
    const newToken = await signMobileToken(user.id, user.email);

    return NextResponse.json({ token: newToken, user: toMobileUser(user) });
  }

  // --- GOOGLE / GITHUB via the website's own login (one-time code + verifier) ---
  if (action === "exchange") {
    const { code, verifier } = body;
    if (typeof code !== "string" || typeof verifier !== "string") {
      return NextResponse.json({ error: "Invalid sign-in" }, { status: 400 });
    }
    const userId = await redeemMobileCode(code, verifier);
    if (!userId) {
      return NextResponse.json({ error: "Sign-in expired. Please try again." }, { status: 401 });
    }
    const { data: user } = await supabase.from("users").select(MOBILE_USER_COLUMNS).eq("id", userId).single();
    if (!user) {
      return NextResponse.json({ error: "User not found" }, { status: 401 });
    }
    const token = await signMobileToken(user.id, user.email);
    return NextResponse.json({ token, user: toMobileUser(user) });
  }

  // --- SIGN IN WITH APPLE (native on iPhone, verified here) ---
  if (action === "apple") {
    try {
      let result;
      {
        if (typeof body.identityToken !== "string") {
          return NextResponse.json({ error: "Missing Apple token" }, { status: 400 });
        }
        const apple = await verifyAppleIdentityToken(body.identityToken);
        const fullName = [body.givenName, body.familyName]
          .filter((v: unknown) => typeof v === "string" && v.trim())
          .join(" ")
          .slice(0, 100);
        const refreshToken =
          typeof body.authorizationCode === "string" ? await exchangeAppleCode(body.authorizationCode) : null;
        result = await findOrCreateSocialUser({
          provider: "apple",
          email: apple.email,
          name: fullName || null,
          appleSub: apple.sub,
          appleRefreshToken: refreshToken,
        });
      }

      if ("error" in result) {
        return NextResponse.json({ error: result.error }, { status: result.status });
      }
      const token = await signMobileToken(result.user.id, result.user.email);
      return NextResponse.json({ token, user: toMobileUser(result.user) });
    } catch (error) {
      console.error("[Mobile auth] Apple sign-in failed:", error);
      return NextResponse.json({ error: "Apple sign-in failed. Please try again." }, { status: 401 });
    }
  }

  return NextResponse.json({ error: "Invalid action" }, { status: 400 });
}
