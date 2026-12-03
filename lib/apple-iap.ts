// App Store (StoreKit 2) subscription handling for the iOS app.
//
// Flow:
//  - iOS buys with StoreKit 2, passing appAccountToken = our user id.
//  - iOS posts the signed transaction (+ renewal info) to /api/iap/apple/sync.
//  - Apple posts App Store Server Notifications V2 to /api/webhooks/apple.
// Both paths verify Apple's JWS signature and call applyAppleSubscription(),
// which derives the user's plan from the transaction state (idempotent).

import { createClient } from '@supabase/supabase-js';
import {
  AutoRenewStatus,
  Environment,
  JWSRenewalInfoDecodedPayload,
  JWSTransactionDecodedPayload,
  SignedDataVerifier,
  VerificationException,
  VerificationStatus,
} from '@apple/app-store-server-library';
import { APPLE_ROOT_CA_G3_BASE64 } from './apple-root-certs';
import { logPaymentEvent } from './payment-events';

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

export const APPLE_BUNDLE_ID = process.env.APPLE_BUNDLE_ID || 'com.sounfiltered.ai';

/** Must match the product IDs created in App Store Connect and in ios/.../Products.storekit */
export const APPLE_PRODUCT_PLANS: Record<string, 'Pro' | 'Plus'> = {
  'com.sounfiltered.ai.pro.monthly': 'Pro',
  'com.sounfiltered.ai.plus.monthly': 'Plus',
  'com.sounfiltered.ai.plus.yearly': 'Plus',
};

const PLAN_RANK: Record<string, number> = { Free: 0, Pro: 1, Plus: 2 };
const PLAN_PRICE_USD: Record<string, number> = { Pro: 4.99, Plus: 9.99 };
/** List price per product, for revenue logging (yearly Plus is billed once a year). */
const PRODUCT_PRICE_USD: Record<string, number> = { 'com.sounfiltered.ai.plus.yearly': 99.99 };
const priceFor = (plan: string, productId?: string) => (productId && PRODUCT_PRICE_USD[productId]) || PLAN_PRICE_USD[plan];

// ── Verification ──────────────────────────────────────────────────────────

type VerifierEntry = { environment: Environment; verifier: SignedDataVerifier };
let cachedVerifiers: VerifierEntry[] | null = null;

function getVerifiers(): VerifierEntry[] {
  if (cachedVerifiers) return cachedVerifiers;
  const roots = [Buffer.from(APPLE_ROOT_CA_G3_BASE64, 'base64')];
  const list: VerifierEntry[] = [];

  // Production requires the numeric Apple ID of the app (App Store Connect → App Information).
  const appAppleId = process.env.APPLE_APP_APPLE_ID ? Number(process.env.APPLE_APP_APPLE_ID) : undefined;
  if (appAppleId) {
    list.push({
      environment: Environment.PRODUCTION,
      verifier: new SignedDataVerifier(roots, true, Environment.PRODUCTION, APPLE_BUNDLE_ID, appAppleId),
    });
  }

  // Sandbox must stay enabled on production servers: App Review and TestFlight
  // purchases are sandbox transactions. Set APPLE_ALLOW_SANDBOX=false to disable.
  if (process.env.APPLE_ALLOW_SANDBOX !== 'false') {
    list.push({
      environment: Environment.SANDBOX,
      verifier: new SignedDataVerifier(roots, true, Environment.SANDBOX, APPLE_BUNDLE_ID),
    });
  }

  cachedVerifiers = list;
  return list;
}

/** Tries Production first, then Sandbox (Apple's recommended order). */
async function verifyWithAnyEnvironment<T>(fn: (v: SignedDataVerifier) => Promise<T>): Promise<T> {
  const verifiers = getVerifiers();
  if (verifiers.length === 0) {
    throw new Error('No App Store verifier configured (set APPLE_APP_APPLE_ID)');
  }
  let lastError: unknown;
  for (const { verifier } of verifiers) {
    try {
      return await fn(verifier);
    } catch (error) {
      lastError = error;
      if (error instanceof VerificationException && error.status === VerificationStatus.INVALID_ENVIRONMENT) {
        continue;
      }
      throw error;
    }
  }
  throw lastError;
}

export function verifyTransaction(jws: string) {
  return verifyWithAnyEnvironment((v) => v.verifyAndDecodeTransaction(jws));
}

export function verifyRenewalInfo(jws: string) {
  return verifyWithAnyEnvironment((v) => v.verifyAndDecodeRenewalInfo(jws));
}

export function verifyNotification(signedPayload: string) {
  return verifyWithAnyEnvironment((v) => v.verifyAndDecodeNotification(signedPayload));
}

export function planForProduct(productId: string | undefined): 'Pro' | 'Plus' | null {
  return (productId && APPLE_PRODUCT_PLANS[productId]) || null;
}

export function isTransactionActive(
  tx: JWSTransactionDecodedPayload,
  renewal?: JWSRenewalInfoDecodedPayload | null,
  now = Date.now()
): boolean {
  if (tx.revocationDate) return false;
  const expiry = Math.max(tx.expiresDate ?? 0, renewal?.gracePeriodExpiresDate ?? 0);
  return expiry > now;
}

// ── Applying state ────────────────────────────────────────────────────────

export type ApplyResult =
  | { ok: true; plan: string; changed: boolean }
  | { ok: false; status: number; error: string };

export async function applyAppleSubscription(opts: {
  userId: string;
  tx: JWSTransactionDecodedPayload;
  renewal?: JWSRenewalInfoDecodedPayload | null;
  source: 'client' | 'notification';
  notificationType?: string;
}): Promise<ApplyResult> {
  const { userId, tx, renewal, source, notificationType } = opts;
  const plan = planForProduct(tx.productId);
  const originalTxId = tx.originalTransactionId;

  if (tx.bundleId && tx.bundleId !== APPLE_BUNDLE_ID) {
    return { ok: false, status: 400, error: 'Transaction is for a different app.' };
  }
  if (!plan || !originalTxId) {
    return { ok: false, status: 400, error: 'Unknown subscription product.' };
  }

  // Ownership: a subscription bought by one account can't unlock another.
  if (tx.appAccountToken && tx.appAccountToken.toLowerCase() !== userId.toLowerCase()) {
    return {
      ok: false,
      status: 409,
      error: 'This App Store subscription belongs to a different So-UnFiltered account. Sign in to that account to use it.',
    };
  }
  const { data: owner } = await supabase
    .from('users')
    .select('id')
    .eq('apple_original_transaction_id', originalTxId)
    .neq('id', userId)
    .maybeSingle();
  if (owner) {
    return {
      ok: false,
      status: 409,
      error: 'This App Store subscription is already linked to a different So-UnFiltered account.',
    };
  }

  const { data: user, error: userError } = await supabase
    .from('users')
    .select('id, plan, subscription_status, current_period_end, billing_provider, apple_original_transaction_id, subscription_started_at')
    .eq('id', userId)
    .single();
  if (userError || !user) {
    return { ok: false, status: 404, error: 'User not found.' };
  }

  const sameSubscription = user.apple_original_transaction_id === originalTxId;
  const active = isTransactionActive(tx, renewal);
  const now = new Date();

  // Ignore out-of-order notifications about an older period of the same subscription.
  if (
    sameSubscription &&
    !tx.revocationDate &&
    tx.expiresDate &&
    user.current_period_end &&
    tx.expiresDate < new Date(user.current_period_end).getTime() - 60_000
  ) {
    return { ok: true, plan: user.plan || 'Free', changed: false };
  }

  if (!active) {
    // Only an Apple subscription we're tracking can downgrade the user
    // (an old expired Apple purchase must never touch a web subscriber).
    if (!sameSubscription || user.billing_provider !== 'apple' || user.plan === 'Free') {
      return { ok: true, plan: user.plan || 'Free', changed: false };
    }
    await supabase
      .from('users')
      .update({
        plan: 'Free',
        subscription_status: tx.revocationDate ? 'canceled' : 'expired',
        billing_provider: null,
        last_paid_plan: user.plan,
        scheduled_plan: null,
      })
      .eq('id', userId);

    await supabase.from('subscription_events').insert({
      user_id: userId,
      event_type: tx.revocationDate ? 'cancelled' : 'expired',
      plan: user.plan,
      amount_usd: PLAN_PRICE_USD[user.plan] ?? null,
    });
    await logPaymentEvent({
      user_id: userId,
      event_type: 'subscription_expired',
      plan: user.plan,
      status: tx.revocationDate ? 'refunded' : 'expired',
      provider: 'apple',
      metadata: { originalTransactionId: originalTxId, notificationType, environment: tx.environment },
    });
    return { ok: true, plan: 'Free', changed: true };
  }

  // Active subscription → derive status.
  let status = 'active';
  let scheduledPlan: string | null = null;
  if (renewal) {
    const nextPlan = planForProduct(renewal.autoRenewProductId);
    if (renewal.autoRenewStatus === AutoRenewStatus.OFF) {
      status = 'canceling';
    } else if (renewal.isInBillingRetryPeriod) {
      status = 'past_due';
    } else if (nextPlan && PLAN_RANK[nextPlan] < PLAN_RANK[plan]) {
      status = 'downgrading';
      scheduledPlan = nextPlan;
    }
  } else if (sameSubscription && user.plan === plan && ['canceling', 'past_due', 'downgrading'].includes(user.subscription_status)) {
    // Client sync without renewal info: don't clobber state the webhook set.
    status = user.subscription_status;
  }

  const periodEnd = new Date(Math.max(tx.expiresDate ?? 0, renewal?.gracePeriodExpiresDate ?? 0));
  const planChanged = user.plan !== plan;
  const isNewSubscription = !sameSubscription || user.plan === 'Free';

  await supabase
    .from('users')
    .update({
      plan,
      subscription_status: status,
      scheduled_plan: scheduledPlan,
      current_period_end: periodEnd.toISOString(),
      billing_provider: 'apple',
      apple_original_transaction_id: originalTxId,
      apple_product_id: tx.productId,
      apple_environment: tx.environment ?? null,
      last_paid_plan: plan,
      retry_count: 0,
      last_retry_at: null,
      grace_period_end: null,
      ...(isNewSubscription ? { subscription_started_at: now.toISOString() } : {}),
    })
    .eq('id', userId);

  if (planChanged) {
    const fromRank = PLAN_RANK[user.plan || 'Free'] ?? 0;
    await supabase.from('subscription_events').insert({
      user_id: userId,
      event_type: fromRank === 0 ? 'subscribed' : PLAN_RANK[plan] > fromRank ? 'upgraded' : 'downgraded',
      plan,
      amount_usd: priceFor(plan, tx.productId),
    });
    await logPaymentEvent({
      user_id: userId,
      event_type: fromRank === 0 ? 'subscription_created' : 'subscription_updated',
      plan,
      amount_usd: priceFor(plan, tx.productId),
      status,
      provider: 'apple',
      metadata: { originalTransactionId: originalTxId, source, notificationType, environment: tx.environment },
    });
  } else if (notificationType === 'DID_RENEW') {
    await supabase.from('subscription_events').insert({
      user_id: userId,
      event_type: 'renewed',
      plan,
      amount_usd: priceFor(plan, tx.productId),
    });
    await logPaymentEvent({
      user_id: userId,
      event_type: 'payment_success',
      plan,
      amount_usd: priceFor(plan, tx.productId),
      status: 'renewed',
      provider: 'apple',
      metadata: { originalTransactionId: originalTxId, environment: tx.environment },
    });
  }

  return { ok: true, plan, changed: planChanged };
}

/** Message for web billing routes when the user is billed by Apple. */
export const APPLE_MANAGED_MESSAGE =
  'Your subscription is billed through the App Store. Manage or cancel it on your iPhone: Settings → your name → Subscriptions.';
