import { NextRequest, NextResponse } from "next/server";
import { getSessionFromRequest } from "@/lib/mobile-auth";
import { createMobileCode, isAllowedAppRedirect, isValidChallenge } from "@/lib/mobile-oauth";

/**
 * GET /api/auth/mobile/complete?challenge=…&redirect=so-unfiltered://auth
 * NextAuth sends the browser here after Google/GitHub login (website cookie set).
 * We bounce back to the app with a one-time code.
 */
export async function GET(req: NextRequest) {
  const challenge = req.nextUrl.searchParams.get("challenge") ?? "";
  const redirect = req.nextUrl.searchParams.get("redirect") ?? "";

  if (!isAllowedAppRedirect(redirect)) {
    return NextResponse.json({ error: "Invalid redirect" }, { status: 400 });
  }
  const back = (params: Record<string, string>) =>
    NextResponse.redirect(`${redirect}${redirect.includes("?") ? "&" : "?"}${new URLSearchParams(params)}`);

  if (!isValidChallenge(challenge)) return back({ error: "invalid_request" });

  const session = await getSessionFromRequest(req);
  if (!session?.user?.id) return back({ error: "not_signed_in" });

  const code = await createMobileCode(session.user.id, challenge);
  return back({ code });
}
