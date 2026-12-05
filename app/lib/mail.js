import { existsSync } from 'node:fs';
import { join } from 'node:path';
import nodemailer from 'nodemailer';
import { SITE_DIR, config } from './config.js';
import { all, get, insert, now, update } from './db.js';
import { documentPath } from './files.js';
import { HttpError } from './http.js';
import { escapeHtml as esc, htmlToText, sanitizeHtml } from './sanitize.js';
import { methodLabel, setting, statusInfo } from './settings.js';

export const smtpConfigured = () => Boolean(config.smtp.host);
const MAX_ATTEMPTS = 3;
const SECRET = '{{secure_link}}';

let transport = null;
function transporter() {
  if (!transport) {
    const { host, port, secure, user, pass } = config.smtp;
    transport = nodemailer.createTransport({
      host, port, secure, auth: user ? { user, pass } : undefined,
      connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000,
    });
  }
  return transport;
}

export function sender() {
  const s = setting('email');
  const fallback = config.mailFrom.match(/<([^>]+)>/)?.[1] || config.mailFrom;
  return { name: s.sender_name || setting('company').name, address: s.sender_email || fallback, replyTo: s.reply_to || undefined };
}

export const trackUrl = (trackingNumber) => `${config.appUrl}/track?number=${encodeURIComponent(trackingNumber)}`;

/* ---------- content ---------- */
function noReplyNotice() {
  const { support_email: email, phone } = setting('company');
  const help = [email && `write to ${email}`, phone && `call ${phone}`].filter(Boolean).join(' or ');
  return `This is an automated message. Please do not reply to it.${help ? ` For help, ${help}.` : ''}`;
}

function layout({ heading, body, pkg, button, automated }) {
  const company = setting('company');
  const rows = pkg ? [
    ['Status', statusInfo(pkg.status).label], ['Current location', pkg.current_label], ['Shipping method', methodLabel(pkg.service)],
    ['From', [pkg.origin_name, pkg.origin_city, pkg.origin_country].filter(Boolean).join(', ')],
    ['To', [pkg.destination_name, pkg.destination_city, pkg.destination_country].filter(Boolean).join(', ')],
    ['Expected', pkg.eta],
  ].filter(([, v]) => v) : [];
  const shipment = pkg ? `
    <div style="border:2px dashed #DBA0A0;padding:14px;text-align:center;margin:18px 0">
      <div style="font-size:12px;color:#6A6162;text-transform:uppercase;letter-spacing:1px">Tracking number</div>
      <div style="font-size:25px;font-weight:700;letter-spacing:2px;margin-top:4px">${esc(pkg.tracking_number)}</div>
    </div>
    <table style="width:100%;border-collapse:collapse;font-size:14px">${rows.map(([k, v]) => `<tr><td style="padding:7px 0;color:#6A6162;width:130px;vertical-align:top">${esc(k)}</td><td style="padding:7px 0;font-weight:600">${esc(v)}</td></tr>`).join('')}</table>` : '';
  const link = button || (pkg && { label: 'Track shipment live', url: trackUrl(pkg.tracking_number) });
  const cta = link ? `<p style="text-align:center;margin:22px 0"><a href="${link.url === SECRET ? SECRET : esc(link.url)}" style="background:#F30A0A;color:#ffffff;text-decoration:none;padding:13px 28px;font-weight:700;display:inline-block">${esc(link.label)}</a></p>` : '';
  const contact = [company.address, company.phone, company.support_email, company.website].filter(Boolean).map(esc).join(' &middot; ');
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="margin:0;background:#F0F0F0;font-family:Arial,Helvetica,sans-serif;color:#2F2928">
<div style="max-width:580px;margin:0 auto;padding:20px 10px">
  <div style="background:#1D1A1B;padding:16px 24px;border-top:5px solid #F30A0A"><img src="cid:logo" alt="${esc(company.name)}" width="180" style="display:block;border:0;color:#ffffff"></div>
  <div style="background:#ffffff;padding:24px;line-height:1.6;font-size:15px">
    ${heading ? `<h1 style="font-size:21px;margin:0 0 12px">${esc(heading)}</h1>` : ''}${body}${shipment}${cta}
  </div>
  ${automated ? `<div style="padding:14px 24px 0;font-size:12px;color:#6A6162;text-align:center"><strong>${esc(noReplyNotice())}</strong></div>` : ''}
  <div style="padding:14px 24px;font-size:12px;color:#6A6162;text-align:center">${esc(company.name)} &middot; ${esc(company.tagline)}<br>${contact}</div>
</div></body></html>`;
}

/** Values available to templates as {{name}}. */
export function variables(pkg, customerName, extra = {}) {
  const company = setting('company');
  const place = (p) => pkg ? [pkg[`${p}_city`] || pkg[`${p}_name`], pkg[`${p}_country`]].filter(Boolean).join(', ') : '';
  return {
    customer_name: customerName || 'Customer', tracking_number: pkg?.tracking_number || '',
    status: pkg ? statusInfo(pkg.status).label : '', origin: place('origin'), destination: place('destination'),
    current_location: pkg?.current_label || '', eta: pkg?.eta || 'to be confirmed',
    tracking_link: pkg ? trackUrl(pkg.tracking_number) : '', company_name: company.name,
    support_email: company.support_email, support_phone: company.phone, note: '', amount_due: 'an amount', ...extra,
  };
}

export function renderTemplate(key, vars) {
  const t = get('SELECT * FROM templates WHERE key = ?', key);
  if (!t) throw new HttpError(404, 'Template not found.');
  const fill = (text, escape) => text.replace(/\{\{(\w+)\}\}/g, (m, k) => (Object.hasOwn(vars, k) ? (escape ? esc(vars[k]) : String(vars[k])) : m));
  return { subject: fill(t.subject, false).replace(/[\r\n]+/g, ' '), body: fill(t.body, true).replace(/<p>\s*<\/p>/g, '') };
}

/* ---------- queue and delivery ---------- */
export function queueEmail({ pkg = null, contactId = null, to, toName = '', subject, body, kind = 'auto', user = null, parentId = null, attachments = [], button, heading }) {
  const automated = kind === 'auto';
  const html = layout({ heading, body, pkg, button, automated });
  const id = insert('emails', {
    package_id: pkg?.id ?? null, contact_id: contactId, recipient: to, to_name: toName, subject,
    html, text: [htmlToText(body), pkg && `Tracking number: ${pkg.tracking_number}\nTrack: ${trackUrl(pkg.tracking_number)}`, button && `${button.label}: ${button.url}`, automated && noReplyNotice()].filter(Boolean).join('\n\n'),
    status: 'queued', kind, sent_by: user?.id ?? null, sent_by_name: user?.name || user?.email || '', parent_id: parentId, created_at: now(),
  });
  for (const documentId of attachments) insert('email_attachments', { email_id: id, document_id: documentId });
  return id;
}

function logoAttachment() {
  const custom = setting('company').logo_document_id;
  const doc = custom && get('SELECT * FROM documents WHERE id = ?', custom);
  const path = doc && existsSync(documentPath(doc)) ? documentPath(doc) : join(SITE_DIR, 'assets', 'img', 'logo-email.png');
  return existsSync(path) ? { filename: 'logo.png', path, cid: 'logo' } : null;
}

/**
 * Sends a stored email and records the true outcome. Never throws.
 * `secret` replaces the placeholder link at send time so one-time links are never stored.
 */
export async function deliver(emailId, secret) {
  const mail = get('SELECT * FROM emails WHERE id = ?', emailId);
  const result = { status: 'not_configured', error: 'SMTP is not set up yet, so this email was saved but not sent.', retryable: 0 };
  const attempts = mail.attempts + (smtpConfigured() ? 1 : 0);
  if (smtpConfigured()) {
    try {
      const from = sender();
      const automated = mail.kind === 'auto';
      const parent = mail.parent_id && get('SELECT message_id FROM emails WHERE id = ?', mail.parent_id);
      const files = all('SELECT d.* FROM email_attachments a JOIN documents d ON d.id = a.document_id WHERE a.email_id = ?', emailId);
      const swap = (s) => (secret ? s.replaceAll(SECRET, secret) : s);
      const info = await transporter().sendMail({
        from: { name: from.name, address: (automated && config.mailNoReply) || from.address },
        replyTo: automated ? undefined : from.replyTo,
        headers: automated ? { 'Auto-Submitted': 'auto-generated' } : undefined,
        to: mail.to_name ? { name: mail.to_name, address: mail.recipient } : mail.recipient,
        subject: mail.subject, text: swap(mail.text), html: swap(mail.html),
        inReplyTo: parent?.message_id || undefined, references: parent?.message_id || undefined,
        attachments: [logoAttachment(), ...files.map((f) => ({ filename: f.name, path: documentPath(f), contentType: f.mime }))].filter(Boolean),
      });
      Object.assign(result, { status: 'sent', error: '', message_id: info.messageId || '', sent_at: now() });
    } catch (e) {
      // 5xx replies are permanent refusals; anything else may succeed later.
      Object.assign(result, { status: 'failed', error: String(e.message || e).slice(0, 500), retryable: !secret && !(e.responseCode >= 500) ? 1 : 0 });
    }
  }
  update('emails', emailId, { ...result, attempts });
  return { id: emailId, recipient: mail.recipient, status: result.status, error: result.error };
}

export function resend(emailId) {
  const mail = get('SELECT * FROM emails WHERE id = ?', emailId);
  if (!mail) throw new HttpError(404, 'Email not found.');
  if (mail.html.includes(SECRET)) throw new HttpError(409, 'This email held a one-time link. Send a new password link instead.');
  return deliver(emailId);
}

let retrying = false;
/** Retries temporary failures (and anything left queued by a restart). */
export async function retryPending() {
  if (retrying || !smtpConfigured()) return;
  retrying = true;
  try {
    const cutoff = new Date(Date.now() - 60_000).toISOString();
    const due = all("SELECT id, html FROM emails WHERE (status = 'failed' AND retryable = 1 AND attempts < ?) OR (status = 'queued' AND created_at < ?) ORDER BY id LIMIT 20", MAX_ATTEMPTS, cutoff);
    for (const m of due) if (!m.html.includes(SECRET)) await deliver(m.id);
  } finally { retrying = false; }
}
setInterval(() => retryPending().catch(console.error), 5 * 60_000).unref();

/* ---------- shipment notifications ---------- */
function parties(pkg, which = setting('email').notify_parties) {
  return [
    { role: 'receiver', id: pkg.receiver_id, name: pkg.receiver_name, email: pkg.receiver_email },
    { role: 'sender', id: pkg.sender_id, name: pkg.sender_name, email: pkg.sender_email },
  ].filter((p) => which === 'both' || p.role === which)
    .filter((p, i, list) => p.email && list.findIndex((q) => q.email.toLowerCase() === p.email.toLowerCase()) === i);
}

/** `kind` is 'created' or 'update'. Resolves to one delivery result per recipient. */
export function notifyShipment(pkg, kind, { event, user, which } = {}) {
  return Promise.all(parties(pkg, which).map((person) => {
    const vars = variables(pkg, person.name, { note: event?.note || '', current_location: event?.place || pkg.current_label });
    let { subject, body } = renderTemplate(kind === 'created' ? 'shipment_confirmation' : 'status_update', vars);
    // Keep the line breaks of a typed message.
    if (vars.note) body = body.replaceAll(esc(vars.note), esc(vars.note).replace(/\r?\n/g, '<br>'));
    return deliver(queueEmail({ pkg, contactId: person.id, to: person.email, toName: person.name, subject, body, user }));
  }));
}

export function composeEmail({ pkg, contact, to, toName, subject, body, user, parentId, attachments }) {
  const clean = sanitizeHtml(body);
  if (!htmlToText(clean)) throw new HttpError(400, 'Write a message first.');
  return deliver(queueEmail({ pkg, contactId: contact?.id ?? null, to, toName, subject, body: clean, kind: 'manual', user, parentId, attachments }));
}

export async function sendPasswordLink(contact, link, user) {
  const body = `<p>Hello ${esc(contact.name)},</p><p>Use the button below to set your password and see your shipments. The link works once and expires in 24 hours.</p><p>If you did not expect this, you can ignore it.</p>`;
  const id = queueEmail({
    contactId: contact.id, to: contact.email, toName: contact.name, subject: `Set your ${setting('company').name} password`,
    body, kind: 'system', user, button: { label: 'Set my password', url: SECRET },
  });
  return deliver(id, link);
}

export function sendTest(to, user) {
  return deliver(queueEmail({ to, subject: 'TrustLogix test email', body: '<p>Your email settings work.</p>', kind: 'system', user }));
}

export const emailRows = (where = '1 = 1', params = [], limit = 300) => all(
  `SELECT e.id, e.package_id, e.contact_id, e.recipient, e.to_name, e.subject, e.status, e.error, e.kind, e.attempts,
          e.sent_by_name, e.parent_id, e.created_at, e.sent_at, p.tracking_number,
          (SELECT COUNT(*) FROM email_attachments a WHERE a.email_id = e.id) AS attachments
   FROM emails e LEFT JOIN packages p ON p.id = e.package_id WHERE ${where} ORDER BY e.id DESC LIMIT ?`, ...params, limit);
