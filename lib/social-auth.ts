// Google / Apple sign-in for the mobile apps.
//
// The app gets an ID token from Google or Apple and posts it to /api/auth/mobile.
// We verify the token's signature against the provider's public keys, then find
// or create the account exactly like NextAuth does on the web (matched by email),
// so one person has one account across web and iPhone.

import { createRemoteJWKSet, jwtVerify, SignJWT, importPKCS8 } from "jose";
import { createClient } from "@supabase/supabase-js";
import { MOBILE_USER_COLUMNS } from "./mobile-user";

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

const list = (v?: string) => (v || "").split(",").map((s) => s.trim()).filter(Boolean);

// ── Google ────────────────────────────────────────────────────────────────

const googleJwks = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));

export async function verifyGoogleIdToken(idToken: string) {
  // iOS client ID (from the app) + the web client ID NextAuth already uses.
  const audience = [...list(process.env.GOOGLE_IOS_CLIENT_ID), ...list(process.env.GOOGLE_CLIENT_ID)];
  if (audience.length === 0) throw new Error("Google sign-in is not configured.");
  const { payload } = await jwtVerify(idToken, googleJwks, {
    issuer: ["accounts.google.com", "https://accounts.google.com"],
    audience,
  });
  const email = typeof payload.email === "string" ? payload.email.toLowerCase() : null;
  if (!email || payload.email_verified === false) throw new Error("Your Google account email isn't verified.");
  return { email, name: typeof payload.name === "string" ? payload.name : null };
}

// ── Apple ─────────────────────────────────────────────────────────────────

const appleJwks = createRemoteJWKSet(new URL("https://appleid.apple.com/auth/keys"));
const APPLE_BUNDLE_ID = process.env.APPLE_BUNDLE_ID || "com.sounfiltered.ai";

export async function verifyAppleIdentityToken(identityToken: string) {
  // APPLE_EXTRA_AUDIENCES lets you add e.g. "host.exp.Exponent" while testing in Expo Go.
  const audience = [APPLE_BUNDLE_ID, ...list(process.env.APPLE_EXTRA_AUDIENCES)];
  const { payload } = await jwtVerify(identityToken, appleJwks, {
    issuer: "https://appleid.apple.com",
    audience,
  });
  if (!payload.sub) throw new Error("Invalid Apple token.");
  const email = typeof payload.email === "string" ? payload.email.toLowerCase() : null;
  return { sub: payload.sub, email };
}

/** Client secret for Apple's REST API (needs a Sign in with Apple key). */
async function appleClientSecret(): Promise<string | null> {
  const teamId = process.env.APPLE_TEAM_ID;
  const keyId = process.env.APPLE_SIGNIN_KEY_ID;
  const privateKey = process.env.APPLE_SIGNIN_PRIVATE_KEY?.replace(/\\n/g, "\n");
  if (!teamId || !keyId || !privateKey) return null;
  const key = await importPKCS8(privateKey, "ES256");
  return new SignJWT({})
    .setProtectedHeader({ alg: "ES256", kid: keyId })
    .setIssuer(teamId)
    .setIssuedAt()
    .setExpirationTime("5m")
    .setAudience("https://appleid.apple.com")
    .setSubject(APPLE_BUNDLE_ID)
    .sign(key);
}

/** Trades the one-time authorization code for a refresh token we can revoke later. */
export async function exchangeAppleCode(code: string): Promise<string | null> {
  const secret = await appleClientSecret();
  if (!secret) return null;
  const res = await fetch("https://appleid.apple.com/auth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: APPLE_BUNDLE_ID, client_secret: secret, code, grant_type: "authorization_code" }),
  });
  if (!res.ok) {
    console.error("[Apple] code exchange failed:", res.status, await res.text().catch(() => ""));
    return null;
  }
  const data = await res.json();
  return typeof data.refresh_token === "string" ? data.refresh_token : null;
}

/** Required by Apple when a Sign in with Apple user deletes their account. */
export async function revokeAppleToken(refreshToken: string): Promise<void> {
  const secret = await appleClientSecret();
  if (!secret) return;
  const res = await fetch("https://appleid.apple.com/auth/revoke", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: APPLE_BUNDLE_ID, client_secret: secret, token: refreshToken, token_type_hint: "refresh_token" }),
  });
  if (!res.ok) console.error("[Apple] revoke failed:", res.status);
}

// ── Account lookup / creation (mirrors NextAuth signIn callback) ──────────

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type UserRow = any;
const COLUMNS = `${MOBILE_USER_COLUMNS}, force_logout, apple_user_id`;

export async function findOrCreateSocialUser(opts: {
  provider: "google" | "apple";
  email: string | null;
  name: string | null;
  appleSub?: string;
  appleRefreshToken?: string | null;
}): Promise<{ user: UserRow } | { error: string; status: number }> {
  const { provider, email, name, appleSub, appleRefreshToken } = opts;

  let user: UserRow = null;
  if (appleSub) {
    const { data } = await supabase.from("users").select(COLUMNS).eq("apple_user_id", appleSub).maybeSingle();
    user = data;
  }
  if (!user && email) {
    const { data } = await supabase.from("users").select(COLUMNS).eq("email", email).maybeSingle();
    user = data;
  }

  if (user) {
    const updates: Record<string, unknown> = {};
    if (appleSub && !user.apple_user_id) updates.apple_user_id = appleSub;
    if (appleRefreshToken) updates.apple_refresh_token = appleRefreshToken;
    if (Object.keys(updates).length) await supabase.from("users").update(updates).eq("id", user.id);
    if (user.force_logout) await supabase.from("users").update({ force_logout: false }).eq("id", user.id);
    return { user };
  }

  if (!email) {
    // Apple only sends the email the first time; if we never saw it we can't create the account.
    return {
      error: "We couldn't get your email from Apple. Go to iPhone Settings → your name → Sign in with Apple, remove So-UnFiltered AI, then try again.",
      status: 400,
    };
  }

  const { data: created, error } = await supabase
    .from("users")
    .insert({
      name: name || email.split("@")[0],
      email,
      password_hash: "", // No password for OAuth users (same as web)
      plan: "Free",
      messages_used_today: 0,
      email_verified: true,
      oauth_provider: provider,
      is_new_user: true,
      ...(appleSub ? { apple_user_id: appleSub } : {}),
      ...(appleRefreshToken ? { apple_refresh_token: appleRefreshToken } : {}),
    })
    .select(COLUMNS)
    .single();

  if (error || !created) {
    console.error("[Social auth] Failed to create user:", error);
    return { error: "Couldn't create your account. Please try again.", status: 500 };
  }
  return { user: created };
}
