import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import type { JWSRenewalInfoDecodedPayload } from '@apple/app-store-server-library';
import {
  applyAppleSubscription,
  verifyNotification,
  verifyRenewalInfo,
  verifyTransaction,
} from '@/lib/apple-iap';

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * App Store Server Notifications V2.
 * Set this URL (Production AND Sandbox) in App Store Connect → App → App Information:
 *   https://app.so-unfiltered-ai.com/api/webhooks/apple
 * Authenticity comes from Apple's JWS signature, verified against Apple Root CA G3.
 */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const signedPayload: unknown = body?.signedPayload;
  if (typeof signedPayload !== 'string' || !signedPayload) {
    return NextResponse.json({ error: 'Missing signedPayload' }, { status: 400 });
  }

  let notification;
  try {
    notification = await verifyNotification(signedPayload);
  } catch (error) {
    console.error('[Apple Webhook] Verification failed:', (error as Error).message);
    return NextResponse.json({ error: 'Invalid signature' }, { status: 400 });
  }

  const type = notification.notificationType ?? 'UNKNOWN';
  const subtype = notification.subtype ?? '';
  const eventId = notification.notificationUUID;
  console.log('[Apple Webhook]', type, subtype, eventId, notification.data?.environment);

  if (type === 'TEST') {
    return NextResponse.json({ received: true });
  }

  // Idempotency (same RPC the other webhooks use).
  if (eventId) {
    const { data: isNew, error } = await supabase.rpc('check_and_record_webhook', {
      p_event_id: eventId,
      p_provider: 'apple',
      p_event_type: `${type}${subtype ? `:${subtype}` : ''}`,
    });
    if (!error && isNew === false) {
      return NextResponse.json({ received: true, duplicate: true });
    }
  }

  try {
    const signedTx = notification.data?.signedTransactionInfo;
    if (!signedTx) {
      return NextResponse.json({ received: true });
    }
    const tx = await verifyTransaction(signedTx);
    let renewal: JWSRenewalInfoDecodedPayload | null = null;
    if (notification.data?.signedRenewalInfo) {
      renewal = await verifyRenewalInfo(notification.data.signedRenewalInfo);
    }

    // Find the account: by linked subscription, else by appAccountToken (= user id).
    let userId: string | null = null;
    if (tx.originalTransactionId) {
      const { data } = await supabase
        .from('users').select('id').eq('apple_original_transaction_id', tx.originalTransactionId).maybeSingle();
      userId = data?.id ?? null;
    }
    if (!userId && tx.appAccountToken && UUID_RE.test(tx.appAccountToken)) {
      const { data } = await supabase
        .from('users').select('id').eq('id', tx.appAccountToken.toLowerCase()).maybeSingle();
      userId = data?.id ?? null;
    }
    if (!userId) {
      // Account deleted, or purchase never linked. Nothing to update.
      console.warn('[Apple Webhook] No user for transaction', tx.originalTransactionId);
      return NextResponse.json({ received: true });
    }

    const result = await applyAppleSubscription({
      userId,
      tx,
      renewal,
      source: 'notification',
      notificationType: type,
    });
    if (!result.ok) {
      console.warn('[Apple Webhook] Not applied:', result.error);
    }
    return NextResponse.json({ received: true });
  } catch (error) {
    console.error('[Apple Webhook] Handler error:', error);
    // Let Apple retry: forget we saw this event.
    if (eventId) {
      await supabase.from('webhook_events').delete().eq('event_id', eventId).eq('provider', 'apple');
    }
    return NextResponse.json({ error: 'Webhook handler failed' }, { status: 500 });
  }
}
