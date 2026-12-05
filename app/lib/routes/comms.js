import { audit } from '../audit.js';
import { all, get, insert, run } from '../db.js';
import { readUpload, storeDocument } from '../files.js';
import { HttpError, email, rateLimit, readJson, str } from '../http.js';
import { composeEmail, emailRows, renderTemplate, resend, sendTest, variables } from '../mail.js';
import { money } from '../pdf.js';
import { isScoped, scope } from '../permissions.js';
import { sanitizeHtml } from '../sanitize.js';
import * as S from '../shipments.js';
import { admin, mustGet } from './core.js';

/** Restricts scoped staff to messages about their own shipments. */
function emailScope(user) {
  if (!isScoped(user)) return { sql: '1 = 1', params: [] };
  const s = scope(user);
  return { sql: `e.package_id IN (SELECT p.id FROM packages p WHERE ${s.sql})`, params: s.params };
}
function findEmail(user, id) {
  const s = emailScope(user);
  return mustGet(get(`SELECT e.* FROM emails e WHERE e.id = ? AND ${s.sql}`, Number(id), ...s.params), 'Email');
}

admin('GET', '/emails', 'comms', ({ user, query }) => {
  const s = emailScope(user);
  const where = [s.sql];
  const params = [...s.params];
  if (query.status === 'pending') where.push("e.status IN ('queued','not_configured')");
  else if (query.status) { where.push('e.status = ?'); params.push(query.status); }
  if (query.q) {
    const q = `%${query.q}%`;
    where.push('(e.recipient LIKE ? OR e.to_name LIKE ? OR e.subject LIKE ? OR p.tracking_number LIKE ?)');
    params.push(q, q, q, q);
  }
  const counts = Object.fromEntries(all(`SELECT e.status, COUNT(*) AS n FROM emails e WHERE ${s.sql} GROUP BY e.status`, ...s.params).map((r) => [r.status, r.n]));
  return { rows: emailRows(where.join(' AND '), params), counts };
});

admin('GET', '/emails/:id', 'comms', ({ params, user }) => {
  const mail = findEmail(user, params.id);
  const thread = [];
  for (let p = mail.parent_id; p && thread.length < 20;) {
    const prev = get('SELECT id, subject, status, created_at, parent_id FROM emails WHERE id = ?', p);
    if (!prev) break;
    thread.push(prev); p = prev.parent_id;
  }
  const tracking = mail.package_id ? get('SELECT tracking_number FROM packages WHERE id = ?', mail.package_id)?.tracking_number : '';
  return {
    ...mail, html: mail.html.replace('cid:logo', '/assets/img/logo-email.png'), tracking_number: tracking, thread,
    attachments: all('SELECT d.id, d.name, d.size FROM email_attachments a JOIN documents d ON d.id = a.document_id WHERE a.email_id = ?', mail.id),
  };
});

/** Pre-fills the composer from a template and the shipment/customer. */
admin('GET', '/compose', 'comms', ({ user, query }) => {
  const pkg = query.shipment ? S.findScoped(user, query.shipment) : null;
  const contact = query.contact ? mustGet(get('SELECT * FROM contacts WHERE id = ?', Number(query.contact)), 'Customer') : null;
  const people = pkg ? [
    { id: pkg.receiver_id, role: 'Receiver', name: pkg.receiver_name, email: pkg.receiver_email },
    { id: pkg.sender_id, role: 'Sender', name: pkg.sender_name, email: pkg.sender_email },
  ].filter((p) => p.email) : [];
  const person = contact || people.find((p) => String(p.id) === query.to) || people[0] || null;
  const due = pkg && get("SELECT total_cents, currency FROM invoices WHERE package_id = ? AND status = 'unpaid' ORDER BY id DESC LIMIT 1", pkg.id);
  const amount = due ? money(due.total_cents, due.currency) : pkg?.shipping_cost_cents ? money(pkg.shipping_cost_cents) : undefined;
  const vars = variables(pkg, person?.name, amount ? { amount_due: amount } : {});
  return {
    people, contact_id: person?.id ?? null, to: person?.email || '', name: person?.name || '',
    tracking_number: pkg?.tracking_number || '', ...renderTemplate(query.template || 'general', vars),
    documents: pkg ? all("SELECT id, name, kind FROM documents WHERE package_id = ? AND kind NOT IN ('email','signature') ORDER BY id DESC", pkg.id) : [],
  };
});

admin('POST', '/attachments', 'comms', async ({ req, query, user }) => {
  const packageId = query.shipment ? S.findScoped(user, query.shipment).id : null;
  return storeDocument(await readUpload(req), { name: query.name, kind: 'email', packageId, user });
});

admin('POST', '/emails', 'comms', async ({ req, user }) => {
  rateLimit(`compose:${user.id}`, 30, 60_000);
  const body = await readJson(req, 256 * 1024);
  const pkg = body.shipment_id ? S.findScoped(user, body.shipment_id) : null;
  const contact = body.contact_id ? get('SELECT * FROM contacts WHERE id = ?', Number(body.contact_id)) : null;
  const to = email(body, 'to', { required: true, label: 'Recipient' });
  const subject = str(body, 'subject', { max: 200, required: true, label: 'Subject' }).replace(/[\r\n]+/g, ' ');
  const attachments = [].concat(body.attachments || []).slice(0, 10).map((id) => {
    const doc = mustGet(get('SELECT * FROM documents WHERE id = ?', Number(id)), 'Attachment');
    const allowed = doc.uploaded_by === user.id && doc.kind === 'email';
    if (!allowed && !(pkg && doc.package_id === pkg.id)) throw new HttpError(403, 'That file cannot be attached to this message.');
    return doc.id;
  });
  const parentId = body.parent_id ? findEmail(user, body.parent_id).id : null;
  const result = await composeEmail({ pkg, contact, to, toName: contact?.name || str(body, 'name', { label: 'Name' }), subject, body: String(body.body || ''), user, parentId, attachments });
  audit(user, 'Customer email sent', pkg ? 'shipment' : 'customer', pkg?.id ?? contact?.id, pkg?.tracking_number || to, '', `${subject} (${result.status})`);
  return { emails: [result] };
});

admin('POST', '/emails/:id/resend', 'comms', async ({ params, user }) => {
  rateLimit('notify', 60, 60_000);
  const mail = findEmail(user, params.id);
  const result = await resend(mail.id);
  audit(user, 'Email retried', 'email', mail.id, mail.recipient, mail.status, result.status);
  return result;
});

admin('POST', '/test-email', 'settings', async ({ req, user }) => {
  rateLimit('testmail', 5, 60_000);
  return sendTest(email(await readJson(req), 'to', { required: true, label: 'Send to' }), user);
});

/* ---------- templates ---------- */
const templateRow = (b) => ({
  name: str(b, 'name', { required: true, max: 80, label: 'Template name' }),
  subject: str(b, 'subject', { required: true, max: 200, label: 'Subject' }),
  body: sanitizeHtml(str(b, 'body', { required: true, max: 20000, label: 'Message' })),
});
admin('GET', '/templates', 'comms', () => all('SELECT * FROM templates ORDER BY system DESC, rowid'));
admin('POST', '/templates', 'settings', async ({ req, user }) => {
  const row = templateRow(await readJson(req, 128 * 1024));
  const key = `custom_${Date.now().toString(36)}`;
  insert('templates', { key, ...row });
  audit(user, 'Email template created', 'settings', null, row.name);
  return { key };
});
admin('PUT', '/templates/:key', 'settings', async ({ req, params, user }) => {
  const before = mustGet(get('SELECT * FROM templates WHERE key = ?', params.key), 'Template');
  const row = templateRow(await readJson(req, 128 * 1024));
  run('UPDATE templates SET name = ?, subject = ?, body = ? WHERE key = ?', row.name, row.subject, row.body, before.key);
  audit(user, 'Email template edited', 'settings', null, row.name, before.subject, row.subject);
  return { ok: true };
});
admin('DELETE', '/templates/:key', 'settings', ({ params, user }) => {
  const t = mustGet(get('SELECT * FROM templates WHERE key = ?', params.key), 'Template');
  if (t.system) throw new HttpError(409, 'Built-in templates can be edited but not deleted.');
  run('DELETE FROM templates WHERE key = ?', t.key);
  audit(user, 'Email template deleted', 'settings', null, t.name);
  return { ok: true };
});

