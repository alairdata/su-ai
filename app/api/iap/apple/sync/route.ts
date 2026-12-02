import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import type { JWSRenewalInfoDecodedPayload, JWSTransactionDecodedPayload } from '@apple/app-store-server-library';
import { getSessionFromRequest } from '@/lib/mobile-auth';
import { rateLimit, getClientIP, rateLimitHeaders, getUserIPKey } from '@/lib/rate-limit';
import {
  applyAppleSubscription,
  isTransactionActive,
  planForProduct,
  verifyRenewalInfo,
  verifyTransaction,
} from '@/lib/apple-iap';
import { MOBILE_USER_COLUMNS, toMobileUser } from '@/lib/mobile-user';

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

const PLAN_RANK: Record<string, number> = { Free: 0, Pro: 1, Plus: 2 };
const MAX_ITEMS = 20;

/**
 * POST /api/iap/apple/sync
 * Body: { transactions: string[], renewalInfos?: string[] }  (StoreKit 2 jwsRepresentation values)
 * Called by the iOS app after a purchase, on "Restore Purchases", on launch,
 * and whenever Transaction.updates fires. Returns the refreshed user.
 */
export async function POST(req: NextRequest) {
  const session = await getSessionFromRequest(req);
  if (!session?.user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const userId = session.user.id;

  const rl = rateLimit(getUserIPKey(userId, getClientIP(req), 'iap-sync'), { limit: 30, windowSeconds: 300 });
  if (!rl.success) {
    return NextResponse.json({ error: 'Too many requests. Please try again shortly.' }, { status: 429, headers: rateLimitHeaders(rl) });
  }

  const body = await req.json().catch(() => null);
  const transactions: unknown = body?.transactions;
  const renewalInfos: unknown = body?.renewalInfos ?? [];
  if (!Array.isArray(transactions) || !Array.isArray(renewalInfos)
      || transactions.length > MAX_ITEMS || renewalInfos.length > MAX_ITEMS
      || ![...transactions, ...renewalInfos].every((t) => typeof t === 'string' && t.length < 20_000)) {
    return NextResponse.json({ error: 'Invalid request.' }, { status: 400 });
  }

  // Verify everything we were sent; ignore anything that doesn't verify.
  const verifiedTxs: JWSTransactionDecodedPayload[] = [];
  for (const jws of transactions as string[]) {
    try {
      verifiedTxs.push(await verifyTransaction(jws));
    } catch (error) {
      console.warn('[IAP sync] transaction failed verification:', (error as Error).message);
    }
  }
  const renewalsByOriginal = new Map<string, JWSRenewalInfoDecodedPayload>();
  for (const jws of renewalInfos as string[]) {
    try {
      const info = await verifyRenewalInfo(jws);
      if (info.originalTransactionId) renewalsByOriginal.set(info.originalTransactionId, info);
    } catch (error) {
      console.warn('[IAP sync] renewal info failed verification:', (error as Error).message);
    }
  }

  if (transactions.length > 0 && verifiedTxs.length === 0) {
    return NextResponse.json(
      { error: "We couldn't verify this purchase with the App Store. Please try Restore Purchases in a moment." },
      { status: 400 }
    );
  }

  // Pick the transaction that should decide the plan: the best active one,
  // otherwise the (expired) one we're already tracking for this user.
  const known = verifiedTxs.filter((t) => planForProduct(t.productId));
  const active = known
    .filter((t) => isTransactionActive(t, renewalsByOriginal.get(t.originalTransactionId ?? '')))
    .sort((a, b) =>
      (PLAN_RANK[planForProduct(b.productId)!] - PLAN_RANK[planForProduct(a.productId)!])
      || ((b.expiresDate ?? 0) - (a.expiresDate ?? 0)));

  let chosen = active[0];
  if (!chosen && known.length > 0) {
    const { data: me } = await supabase
      .from('users').select('apple_original_transaction_id').eq('id', userId).single();
    chosen = known.find((t) => t.originalTransactionId === me?.apple_original_transaction_id) as JWSTransactionDecodedPayload;
  }

  if (chosen) {
    const result = await applyAppleSubscription({
      userId,
      tx: chosen,
      renewal: renewalsByOriginal.get(chosen.originalTransactionId ?? '') ?? null,
      source: 'client',
    });
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }
  }

  const { data: user, error } = await supabase
    .from('users').select(MOBILE_USER_COLUMNS).eq('id', userId).single();
  if (error || !user) {
    return NextResponse.json({ error: 'User not found.' }, { status: 404 });
  }
  return NextResponse.json({ user: toMobileUser(user) });
}
