"use client";

import { Suspense, useEffect } from "react";
import { useSearchParams } from "next/navigation";
import { signIn } from "next-auth/react";
import { BoltLogo } from "@/app/components/BoltLogo";

/**
 * Entry point for "Continue with Google/GitHub" in the mobile app.
 * The app opens this page in a secure browser sheet; it runs the website's
 * normal NextAuth login, then /api/auth/mobile/complete hands a one-time code
 * back to the app.
 */
function MobileAuthInner() {
  const params = useSearchParams();
  const provider = params.get("provider");
  const challenge = params.get("challenge");
  const redirect = params.get("redirect");
  const valid = !!provider && ["google", "github"].includes(provider) && !!challenge && !!redirect;
  const error = valid ? "" : "Invalid sign-in link. Please go back to the app and try again.";

  useEffect(() => {
    if (!valid || !provider || !challenge || !redirect) return;
    const callbackUrl =
      `/api/auth/mobile/complete?challenge=${encodeURIComponent(challenge)}` +
      `&redirect=${encodeURIComponent(redirect)}`;
    signIn(provider, { callbackUrl });
  }, [valid, provider, challenge, redirect]);

  return (
    <div
      style={{
        minHeight: "100dvh",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 16,
        background: "#0C0C0E",
        color: "#E8E6E1",
        fontFamily: "Inter, -apple-system, sans-serif",
        padding: 24,
        textAlign: "center",
      }}
    >
      <BoltLogo size={48} />
      <div style={{ fontSize: 15, color: error ? "#E85A5A" : "#8A8690" }}>
        {error || "Taking you to sign in…"}
      </div>
    </div>
  );
}

export default function MobileAuthPage() {
  return (
    <Suspense fallback={null}>
      <MobileAuthInner />
    </Suspense>
  );
}
