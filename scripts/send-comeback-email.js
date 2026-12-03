/**
 * "We disappeared. We're back." email to EVERY account in the users table.
 *
 *   node scripts/send-comeback-email.js --preview          writes comeback-preview.html, sends nothing
 *   node scripts/send-comeback-email.js --count            shows how many people would get it
 *   node scripts/send-comeback-email.js --test you@x.com   sends one copy to that address
 *   node scripts/send-comeback-email.js --send             sends to everyone
 *
 * --send keeps a log (scripts/.comeback-sent.json) so running it again never double-sends.
 * The "Notify me" buttons hit /api/waitlist, so deploy that route and run
 * supabase/migrations/20261203_app_waitlist.sql first.
 */
require('dotenv').config({ path: '.env.local' });
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createClient } = require('@supabase/supabase-js');
const { Resend } = require('resend');

const APP_URL = 'https://app.so-unfiltered-ai.com';
const SUBJECT = "We screwed up. We're back.";
const PREHEADER = "No PR spin. Here's what actually happened.";
const SENT_LOG = path.join(__dirname, '.comeback-sent.json');

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function sig(userId, platform) {
  return crypto.createHmac('sha256', process.env.NEXTAUTH_SECRET)
    .update(`waitlist:${userId}:${platform}`).digest('base64url').slice(0, 32);
}
const waitlistUrl = (userId, platform) =>
  `${APP_URL}/api/waitlist?u=${encodeURIComponent(userId)}&p=${platform}&s=${sig(userId, platform)}`;

const F = "font-family:-apple-system,'Segoe UI',Arial,Helvetica,sans-serif";

const point = (title, text) => `
  <table width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-bottom:16px"><tr>
    <td width="20" valign="top" style="${F};font-size:15px;line-height:22px;color:#F0A04B">&#8212;</td>
    <td style="${F};font-size:15px;line-height:22px;color:#A3A3A3"><strong style="color:#F5F5F4">${title}</strong> ${text}</td>
  </tr></table>`;

const button = (href, label, primary) => `
  <table cellpadding="0" cellspacing="0" border="0" ${primary ? 'align="center"' : ''} style="margin:0 auto"><tr>
    <td align="center" bgcolor="${primary ? '#F0A04B' : '#1F1F1F'}" style="background-color:${primary ? '#F0A04B' : '#1F1F1F'};border-radius:12px;${primary ? '' : 'border:1px solid #333333;'}">
      <a href="${href}" style="${F};display:block;padding:14px ${primary ? '40' : '22'}px;font-size:15px;font-weight:bold;color:${primary ? '#0A0A0A' : '#F5F5F4'};text-decoration:none">${label}</a>
    </td>
  </tr></table>`;

function emailHtml(user) {
  const first = (user.name || '').trim().split(/\s+/)[0];
  const hello = first ? `${esc(first)},` : 'Hey,';
  return `<!DOCTYPE html>
<html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><title>${SUBJECT}</title></head>
<body style="margin:0;padding:0;background-color:#0A0A0A" bgcolor="#0A0A0A">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${PREHEADER}</div>
<table width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#0A0A0A" style="background-color:#0A0A0A">
<tr><td align="center" style="padding:48px 20px">
<table width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:540px">

<tr><td style="padding-bottom:36px;${F};font-size:14px;font-weight:bold;color:#8A8A8A">
  <span style="font-size:20px">&#9889;</span>&nbsp; <span style="color:#F0A04B">So-UnFiltered</span> AI
</td></tr>

<tr><td style="${F};font-size:30px;line-height:36px;font-weight:bold;color:#F5F5F4;padding-bottom:28px">
  We screwed up.<br>We&#8217;re back.
</td></tr>

<tr><td style="${F};font-size:16px;line-height:26px;color:#D4D4D4;padding-bottom:28px">
  ${hello}<br><br>
  No PR spin. Here&#8217;s what happened.<br><br>
  The app broke. Message limits didn&#8217;t reset. Some of you got locked out halfway through a conversation. And instead of telling you what was going on, <strong style="color:#F5F5F4">we went silent.</strong><br><br>
  If you gave up on us, fair. We would have too.<br><br>
  We didn&#8217;t quit, though. We spent that time fixing what was broken and rebuilding the rest. Here&#8217;s the honest list:
</td></tr>

<tr><td style="padding-bottom:12px">
  ${point('It actually works now.', 'Limits reset when they should. Replies are faster. The stuff that randomly broke doesn&#8217;t anymore.')}
  ${point('Chat Characters.', 'Add up to 5 AI personalities to one chat: a tough coach, a hype man, a devil&#8217;s advocate. Type @name and they answer. They argue with each other. Sometimes they gang up on you.')}
  ${point('Files and images.', 'Send a PDF, your code or a screenshot. It&#8217;ll tell you what&#8217;s wrong with it.')}
  ${point('A new look.', 'The old one looked thrown together. This one doesn&#8217;t.')}
</td></tr>

<tr><td style="${F};font-size:16px;line-height:26px;color:#D4D4D4;padding-bottom:32px">
  What didn&#8217;t change: it still won&#8217;t sugar-coat anything, won&#8217;t call your idea brilliant when it isn&#8217;t, and won&#8217;t pretend to be your friend.<br><br>
  We&#8217;re not going to beg. One more shot is all we&#8217;re asking. If it breaks again, reply to this email and tell us exactly how bad it is. A real person reads every reply.
</td></tr>

<tr><td style="padding-bottom:40px">${button(APP_URL, 'Fine, I&#8217;ll try it &#8594;', true)}</td></tr>

<tr><td>
<table width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#141414" style="background-color:#141414;border:1px solid #262626;border-radius:16px">
<tr><td style="padding:28px 28px 24px">
  <div style="${F};font-size:12px;font-weight:bold;letter-spacing:1.5px;color:#F0A04B;padding-bottom:10px">ALSO, FINALLY</div>
  <div style="${F};font-size:20px;line-height:26px;font-weight:bold;color:#F5F5F4;padding-bottom:10px">Phone apps. Actually happening.</div>
  <div style="${F};font-size:15px;line-height:23px;color:#A3A3A3;padding-bottom:22px">
    iPhone and Android apps are close, for the App Store and Google Play. We&#8217;re not giving you a date, because we&#8217;d probably miss it. Tap one and we&#8217;ll email you the day it&#8217;s live.
  </div>
  <table cellpadding="0" cellspacing="0" border="0"><tr>
    <td style="padding:0 10px 10px 0">${button(waitlistUrl(user.id, 'ios'), 'iPhone: notify me', false)}</td>
    <td style="padding:0 0 10px 0">${button(waitlistUrl(user.id, 'android'), 'Android: notify me', false)}</td>
  </tr></table>
</td></tr></table>
</td></tr>

<tr><td style="${F};font-size:15px;line-height:24px;color:#D4D4D4;padding:36px 0 40px">
  &#8212; The So-UnFiltered team<br><span style="color:#8A8A8A">(who should have sent this a long time ago)</span>
</td></tr>

<tr><td style="${F};font-size:12px;line-height:20px;color:#5A5A5A;border-top:1px solid #1F1F1F;padding-top:20px">
  You&#8217;re getting this because you have a So-UnFiltered AI account.<br>
  So-UnFiltered AI by SeedFest Technologies &middot; Accra, Ghana<br>
  Don&#8217;t want these? <a href="mailto:support@so-unfiltered-ai.com?subject=Unsubscribe" style="color:#8A8A8A">Unsubscribe</a>
</td></tr>

</table>
</td></tr></table>
</body></html>`;
}

async function allUsers(supabase) {
  const users = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from('users').select('id, name, email').range(from, from + 999);
    if (error) throw error;
    users.push(...data);
    if (data.length < 1000) break;
  }
  const seen = new Set();
  return users.filter((u) => {
    const e = (u.email || '').trim().toLowerCase();
    if (!e.includes('@') || seen.has(e)) return false;
    seen.add(e);
    return true;
  });
}

async function main() {
  const [mode, arg] = process.argv.slice(2);
  if (!['--preview', '--count', '--test', '--send'].includes(mode)) {
    console.log('Use --preview, --count, --test you@example.com, or --send');
    process.exit(1);
  }

  if (mode === '--preview') {
    const out = path.join(__dirname, 'comeback-preview.html');
    fs.writeFileSync(out, emailHtml({ id: 'preview-user', name: 'Kofi Mensah' }));
    console.log(`Preview written to ${out}`);
    return;
  }

  const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
  const resend = new Resend(process.env.RESEND_API_KEY);
  const send = (user) => resend.emails.send({
    from: 'So-UnFiltered AI <support@so-unfiltered-ai.com>',
    to: user.email,
    subject: SUBJECT,
    html: emailHtml(user),
    headers: { 'List-Unsubscribe': '<mailto:support@so-unfiltered-ai.com?subject=Unsubscribe>' },
  });

  if (mode === '--test') {
    if (!arg || !arg.includes('@')) { console.log('Give an address: --test you@example.com'); process.exit(1); }
    // Use that person's real account if they have one, so the waitlist buttons work in the test.
    const { data } = await supabase.from('users').select('id, name, email').ilike('email', arg).maybeSingle();
    const user = data || { id: 'test-user', name: '', email: arg };
    const { error } = await send({ ...user, email: arg });
    console.log(error ? `Failed: ${error.message}` : `Test sent to ${arg}${data ? '' : ' (no account with that email, so the notify buttons won’t work)'}`);
    return;
  }

  const users = await allUsers(supabase);
  const sent = new Set(fs.existsSync(SENT_LOG) ? JSON.parse(fs.readFileSync(SENT_LOG, 'utf8')) : []);
  const todo = users.filter((u) => !sent.has(u.email.toLowerCase()));
  console.log(`${users.length} accounts with an email. ${sent.size} already sent. ${todo.length} to go.`);
  if (mode === '--count') return;

  let ok = 0, failed = 0;
  for (const [i, user] of todo.entries()) {
    try {
      const { error } = await send(user);
      if (error) throw new Error(error.message);
      sent.add(user.email.toLowerCase());
      fs.writeFileSync(SENT_LOG, JSON.stringify([...sent]));
      ok++;
    } catch (err) {
      failed++;
      console.log(`  x ${i + 1}/${todo.length}: ${err.message}`);
    }
    if ((i + 1) % 50 === 0) console.log(`  ${i + 1}/${todo.length}...`);
    await new Promise((r) => setTimeout(r, 600)); // stay under Resend's rate limit
  }
  console.log(`Done. Sent ${ok}, failed ${failed}.${failed ? ' Run --send again to retry the failed ones.' : ''}`);
}

main().catch((err) => { console.error(err.message); process.exit(1); });
