import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import bcrypt from 'bcrypt';
import { getSessionFromRequest } from '@/lib/mobile-auth';
import { rateLimit, getClientIP, rateLimitHeaders, getUserIPKey } from '@/lib/rate-limit';
import { cancelSubscription as cancelLemonSqueezySubscription } from '@/lib/lemonsqueezy';
import { revokeAppleToken } from '@/lib/social-auth';

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

const STORAGE_BUCKET = 'chat-images';

/**
 * POST /api/user/delete-account
 * Body: { password?: string }  (password required for email/password accounts)
 *
 * Permanently deletes the account and its content (App Store guideline 5.1.1(v)).
 * Financial records in payment_events are kept but de-linked (user_id → NULL).
 * App Store subscriptions cannot be cancelled server-side; the app tells the user
 * to cancel in iOS Settings before deleting.
 */
export async function POST(req: NextRequest) {
  const session = await getSessionFromRequest(req);
  if (!session?.user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const userId = session.user.id;

  const rl = rateLimit(getUserIPKey(userId, getClientIP(req), 'delete-account'), { limit: 5, windowSeconds: 900 });
  if (!rl.success) {
    return NextResponse.json({ error: 'Too many attempts. Please try again later.' }, { status: 429, headers: rateLimitHeaders(rl) });
  }

  const body = await req.json().catch(() => ({}));

  const { data: user, error: userError } = await supabase
    .from('users')
    .select('id, email, password_hash, lemonsqueezy_subscription_id, apple_refresh_token')
    .eq('id', userId)
    .single();
  if (userError || !user) {
    return NextResponse.json({ error: 'User not found' }, { status: 404 });
  }

  // Re-authenticate password accounts so a stolen token can't wipe an account.
  if (user.password_hash) {
    const password = typeof body?.password === 'string' ? body.password : '';
    if (!password || !(await bcrypt.compare(password, user.password_hash))) {
      return NextResponse.json({ error: 'Incorrect password.' }, { status: 403 });
    }
  }

  // Stop any web subscription so the user isn't billed after deletion.
  // (Paystack renewals are charged by our cron from the users row, which is deleted below.)
  if (user.lemonsqueezy_subscription_id) {
    try {
      await cancelLemonSqueezySubscription(user.lemonsqueezy_subscription_id);
    } catch (error) {
      console.error('[Delete account] Lemon Squeezy cancel failed:', error);
    }
  }

  // Sign in with Apple users: revoke the Apple login (App Store requirement).
  if (user.apple_refresh_token) {
    try {
      await revokeAppleToken(user.apple_refresh_token);
    } catch (error) {
      console.error('[Delete account] Apple token revoke failed:', error);
    }
  }

  try {
    await deleteUploadedFiles(userId);

    const { data: chats } = await supabase.from('chats').select('id').eq('user_id', userId);
    const chatIds = (chats ?? []).map((c) => c.id as string);

    await bestEffortDelete('message_feedback', 'user_id', userId);
    await bestEffortDelete('content_reports', 'user_id', userId);
    await bestEffortDelete('chat_characters', 'user_id', userId);
    await bestEffortDelete('user_memories', 'user_id', userId);
    await bestEffortDelete('chat_summaries', 'user_id', userId);
    for (let i = 0; i < chatIds.length; i += 200) {
      const { error } = await supabase.from('messages').delete().in('chat_id', chatIds.slice(i, i + 200));
      if (error) throw error;
    }
    {
      const { error } = await supabase.from('chats').delete().eq('user_id', userId);
      if (error) throw error;
    }
    await bestEffortDelete('deleted_chats', 'user_id', userId);
    await bestEffortDelete('abandoned_payment_reminders', 'user_id', userId);
    if (user.email) await bestEffortDelete('pending_users', 'email', user.email);

    const { error: deleteError } = await supabase.from('users').delete().eq('id', userId);
    if (deleteError) throw deleteError;

    console.log('[Delete account] Deleted user', userId);
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('[Delete account] Failed for user', userId, error);
    return NextResponse.json(
      { error: "We couldn't finish deleting your account. Please try again or contact support." },
      { status: 500 }
    );
  }
}

/** Deletes rows; ignores "table/column doesn't exist" so optional tables never block deletion. */
async function bestEffortDelete(table: string, column: string, value: string) {
  const { error } = await supabase.from(table).delete().eq(column, value);
  if (error && !['42P01', '42703', 'PGRST204', 'PGRST205'].includes(error.code ?? '')) {
    throw error;
  }
}

/** Uploads live at chat-images/{userId}/{chatId}/{file}. */
async function deleteUploadedFiles(userId: string) {
  const storage = supabase.storage.from(STORAGE_BUCKET);
  const { data: folders, error } = await storage.list(userId, { limit: 1000 });
  if (error || !folders) return;

  const paths: string[] = [];
  for (const entry of folders) {
    if (entry.id) {
      paths.push(`${userId}/${entry.name}`); // file directly under the user folder
      continue;
    }
    let offset = 0;
    while (true) {
      const { data: files } = await storage.list(`${userId}/${entry.name}`, { limit: 1000, offset });
      if (!files || files.length === 0) break;
      paths.push(...files.filter((f) => f.id).map((f) => `${userId}/${entry.name}/${f.name}`));
      if (files.length < 1000) break;
      offset += 1000;
    }
  }
  for (let i = 0; i < paths.length; i += 500) {
    await storage.remove(paths.slice(i, i + 500));
  }
}
