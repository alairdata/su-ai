import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { getSessionFromRequest } from '@/lib/mobile-auth';
import { rateLimit, getClientIP, rateLimitHeaders, getUserIPKey } from '@/lib/rate-limit';

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

const reportSchema = z.object({
  chatId: z.string().uuid().optional(),
  messageId: z.string().uuid().optional(),
  reason: z.enum(['harmful', 'hateful', 'sexual', 'self_harm', 'misinformation', 'other']),
  details: z.string().max(1000).optional(),
  content: z.string().max(5000).optional(),
});

/**
 * POST /api/report — user reports an AI response (App Store guideline 1.2 / 1.1).
 * Stored in content_reports for review in the admin tools.
 */
export async function POST(req: NextRequest) {
  const session = await getSessionFromRequest(req);
  if (!session?.user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const rl = rateLimit(getUserIPKey(session.user.id, getClientIP(req), 'report'), { limit: 20, windowSeconds: 3600 });
  if (!rl.success) {
    return NextResponse.json({ error: 'Too many reports. Please try again later.' }, { status: 429, headers: rateLimitHeaders(rl) });
  }

  const parsed = reportSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid report.' }, { status: 400 });
  }
  const { chatId, messageId, reason, details, content } = parsed.data;

  // Only accept reports about the user's own chats.
  if (chatId) {
    const { data: chat } = await supabase
      .from('chats').select('id').eq('id', chatId).eq('user_id', session.user.id).maybeSingle();
    if (!chat) {
      return NextResponse.json({ error: 'Chat not found.' }, { status: 404 });
    }
  }

  const { error } = await supabase.from('content_reports').insert({
    user_id: session.user.id,
    chat_id: chatId ?? null,
    message_id: messageId ?? null,
    reason,
    details: details ?? null,
    content: content ?? null,
  });
  if (error) {
    console.error('[Report] insert failed:', error);
    return NextResponse.json({ error: "Couldn't send the report. Please try again." }, { status: 500 });
  }

  return NextResponse.json({ success: true });
}
