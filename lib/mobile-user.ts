// Shared shape of the `user` object returned to the mobile apps.
import { isVipEmail } from './plans';

export const MOBILE_USER_COLUMNS =
  'id, email, name, plan, messages_used_today, total_messages, is_new_user, onboarding_complete, whats_new_seen, created_at, timezone, subscription_status, current_period_end, billing_provider, password_hash';

export type BillingSource = 'apple' | 'web' | 'complimentary' | null;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function toMobileUser(user: any) {
  const vip = isVipEmail(user.email);
  const plan = vip ? 'Plus' : user.plan || 'Free';

  let billingSource: BillingSource = null;
  if (vip) billingSource = 'complimentary';
  else if (plan !== 'Free') billingSource = user.billing_provider === 'apple' ? 'apple' : 'web';

  return {
    id: user.id,
    email: user.email,
    name: user.name,
    plan,
    messagesUsedToday: user.messages_used_today,
    totalMessages: user.total_messages || 0,
    isNewUser: user.is_new_user || false,
    onboardingComplete: user.onboarding_complete ?? false,
    whatsNewSeen: user.whats_new_seen || false,
    createdAt: user.created_at || '',
    timezone: user.timezone || 'UTC',
    subscriptionStatus: user.subscription_status || undefined,
    currentPeriodEnd: user.current_period_end || undefined,
    billingSource,
    // Google/Apple accounts have no password (used by the delete-account screen). Never send the hash.
    hasPassword: Boolean(user.password_hash),
  };
}
