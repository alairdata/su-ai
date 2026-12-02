// One-time codes for mobile "Continue with Google/GitHub" (PKCE-style).
//
// 1. App makes a random `verifier`, sends sha256(verifier) as `challenge`.
// 2. After the website's NextAuth login, /api/auth/mobile/complete issues a
//    short-lived signed code bound to the user and the challenge.
// 3. App posts { code, verifier } to /api/auth/mobile (action "exchange").
// A code intercepted on its way back to the app is useless without the verifier.

import { createHash } from "crypto";
import { SignJWT, jwtVerify } from "jose";

const secret = () => new TextEncoder().encode(process.env.NEXTAUTH_SECRET!);

/** Where the browser may send the code back to. */
export function isAllowedAppRedirect(url: string): boolean {
  // so-unfiltered:// = the real app. exp:// = Expo Go while testing.
  return /^so-unfiltered:\/\/[\w\-./]*$/.test(url) || /^exp:\/\/[\w\-.:]+\/--\/[\w\-./]*$/.test(url);
}

export const isValidChallenge = (c: string) => /^[A-Za-z0-9_-]{43}$/.test(c);

export async function createMobileCode(userId: string, challenge: string) {
  return new SignJWT({ typ: "mobile-oauth-code", ch: challenge })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime("2m")
    .sign(secret());
}

/** Returns the user id if the code is valid and matches the verifier. */
export async function redeemMobileCode(code: string, verifier: string): Promise<string | null> {
  try {
    const { payload } = await jwtVerify(code, secret());
    if (payload.typ !== "mobile-oauth-code" || !payload.sub) return null;
    const expected = createHash("sha256").update(verifier).digest("base64url");
    return expected === payload.ch ? payload.sub : null;
  } catch {
    return null;
  }
}
