import { NextRequest } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { createHmac, timingSafeEqual } from 'crypto';
import { rateLimit, getClientIP } from '@/lib/rate-limit';

/**
 * One-click "Notify me when the app is out" link from the comeback email.
 * GET /api/waitlist?u=<userId>&p=ios|android&s=<signature>
 * The signature is made by scripts/send-comeback-email.js with NEXTAUTH_SECRET,
 * so nobody can add someone else to the list.
 */

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

const PLATFORMS = { ios: 'iPhone', android: 'Android' } as const;
type Platform = keyof typeof PLATFORMS;

function waitlistSignature(userId: string, platform: string) {
  return createHmac('sha256', process.env.NEXTAUTH_SECRET!)
    .update(`waitlist:${userId}:${platform}`)
    .digest('base64url')
    .slice(0, 32);
}

function validSignature(userId: string, platform: string, sig: string) {
  const expected = Buffer.from(waitlistSignature(userId, platform));
  const given = Buffer.from(sig);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function page(title: string, body: string, status = 200) {
  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title></head>
<body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0A0A0A;font-family:-apple-system,Segoe UI,Arial,sans-serif;color:#F5F5F4">
<div style="max-width:420px;padding:32px 24px;text-align:center">
<div style="font-size:40px;margin-bottom:16px">&#9889;</div>
<h1 style="font-size:24px;margin:0 0 12px">${title}</h1>
<p style="font-size:16px;line-height:1.6;color:#A3A3A3;margin:0 0 28px">${body}</p>
<a href="https://app.so-unfiltered-ai.com" style="display:inline-block;background:#F0A04B;color:#0A0A0A;font-weight:600;text-decoration:none;padding:14px 28px;border-radius:12px">Open So-UnFiltered</a>
</div></body></html>`;
  return new Response(html, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}

export async function GET(request: NextRequest) {
  const limited = !rateLimit(`waitlist:${getClientIP(request)}`, { limit: 20, windowSeconds: 60 * 15 }).success;
  if (limited) return page('Slow down', 'Too many tries. Give it a few minutes.', 429);

  const { searchParams } = new URL(request.url);
  const userId = searchParams.get('u') ?? '';
  const platform = searchParams.get('p') ?? '';
  const sig = searchParams.get('s') ?? '';

  if (!(platform in PLATFORMS) || !userId || !sig || !validSignature(userId, platform, sig)) {
    return page('Link not valid', 'That link looks broken. Open the email again and tap the button.', 400);
  }

  const { data: user } = await supabase.from('users').select('id, email').eq('id', userId).single();
  if (!user) return page('Account not found', 'We couldn’t find your account. It may have been deleted.', 404);

  const { error } = await supabase
    .from('app_waitlist')
    .upsert({ user_id: user.id, platform, email: user.email }, { onConflict: 'user_id,platform', ignoreDuplicates: true });

  if (error) {
    console.error('[waitlist] insert failed:', error.message);
    return page('Something broke', 'That didn’t save. Try the link again in a minute.', 500);
  }

  const name = PLATFORMS[platform as Platform];
  return page('You’re on the list', `We’ll email you the day the ${name} app is out. No spam before then.`);
}
