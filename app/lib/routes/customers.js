import { audit, diff } from '../audit.js';
import { customerResetLink } from '../auth.js';
import { all, get, insert, now, run, update } from '../db.js';
import { HttpError, email, rateLimit, readJson, str } from '../http.js';
import { emailRows, sendPasswordLink, smtpConfigured } from '../mail.js';
import { isScoped, scope } from '../permissions.js';
import { statusInfo } from '../settings.js';
import { admin, mustGet } from './core.js';

export const contactRow = (b, who = '') => ({
  name: str(b, 'name', { required: true, label: `${who}Name` }),
  email: email(b, 'email', { label: `${who}Email` }),
  phone: str(b, 'phone', { max: 40, label: `${who}Phone` }),
  address: str(b, 'address', { max: 300, label: `${who}Address` }),
  city: str(b, 'city', { max: 100, label: `${who}City` }),
  state: str(b, 'state', { max: 100, label: `${who}State` }),
  country: str(b, 'country', { max: 100, label: `${who}Country` }),
});

export const findDuplicate = (address, exceptId = 0) =>
  address ? get('SELECT * FROM contacts WHERE lower(email) = lower(?) AND id != ?', address, exceptId) : null;

const PUBLIC_COLUMNS = 'c.id, c.name, c.email, c.phone, c.address, c.city, c.state, c.country, c.status, c.created_at, c.last_login_at';

admin('GET', '/customers', 'customers.view', ({ query }) => {
  const q = `%${String(query.q || '').replace(/[\\%_]/g, '\\$&')}%`;
  return all(`
    SELECT ${PUBLIC_COLUMNS}, (c.password_hash != '') AS has_account,
      (SELECT COUNT(*) FROM packages p WHERE p.sender_id = c.id OR p.receiver_id = c.id) AS shipments,
      (SELECT p.tracking_number FROM packages p WHERE p.sender_id = c.id OR p.receiver_id = c.id ORDER BY p.id DESC LIMIT 1) AS latest
    FROM contacts c WHERE c.name LIKE ? ESCAPE '\\' OR c.email LIKE ? ESCAPE '\\' OR c.phone LIKE ? ESCAPE '\\'
    ORDER BY c.name COLLATE NOCASE LIMIT 2000`, q, q, q);
});

admin('GET', '/customers/:id', 'customers.view', ({ params, user }) => {
  const c = mustGet(get(`SELECT ${PUBLIC_COLUMNS}, (c.password_hash != '') AS has_account FROM contacts c WHERE c.id = ?`, Number(params.id)), 'Customer');
  const s = scope(user);
  const shipments = all(
    `SELECT p.id, p.tracking_number, p.status, p.is_draft, p.created_at, p.eta, p.sender_id FROM packages p
     WHERE (p.sender_id = ? OR p.receiver_id = ?) AND ${s.sql} ORDER BY p.id DESC LIMIT 500`, c.id, c.id, ...s.params);
  // Scoped staff only see messages tied to their own shipments.
  const emailWhere = isScoped(user) ? `(e.contact_id = ? AND e.package_id IN (SELECT p.id FROM packages p WHERE ${s.sql}))` : '(e.contact_id = ? OR lower(e.recipient) = lower(?))';
  return {
    ...c,
    shipments: shipments.map((p) => ({ ...p, status_label: statusInfo(p.status).label, tone: statusInfo(p.status).tone, role: p.sender_id === c.id ? 'Sender' : 'Receiver' })),
    emails: emailRows(emailWhere, isScoped(user) ? [c.id, ...s.params] : [c.id, c.email || '-'], 200),
  };
});

admin('POST', '/customers', 'customers.edit', async ({ req, user }) => {
  const row = contactRow(await readJson(req));
  const dup = findDuplicate(row.email);
  if (dup) throw new HttpError(409, `A customer with this email already exists: ${dup.name}.`);
  const id = insert('contacts', { ...row, created_at: now() });
  audit(user, 'Customer created', 'customer', id, row.name);
  return { id };
});

admin('PUT', '/customers/:id', 'customers.edit', async ({ req, params, user }) => {
  const before = mustGet(get('SELECT * FROM contacts WHERE id = ?', Number(params.id)), 'Customer');
  const row = contactRow(await readJson(req));
  const dup = row.email.toLowerCase() !== before.email.toLowerCase() && findDuplicate(row.email, before.id);
  if (dup) throw new HttpError(409, `A customer with this email already exists: ${dup.name}.`);
  update('contacts', before.id, { ...row, updated_at: now() });
  const [a, b] = diff(before, row);
  if (b) audit(user, 'Customer account modified', 'customer', before.id, row.name, a, b);
  return { ok: true };
});

admin('POST', '/customers/:id/status', 'customers.edit', async ({ req, params, user }) => {
  const c = mustGet(get('SELECT * FROM contacts WHERE id = ?', Number(params.id)), 'Customer');
  const status = (await readJson(req)).status === 'suspended' ? 'suspended' : 'active';
  update('contacts', c.id, { status, updated_at: now() });
  if (status === 'suspended') {
    run('DELETE FROM customer_sessions WHERE contact_id = ?', c.id);
    run('DELETE FROM tokens WHERE contact_id = ?', c.id);
  }
  audit(user, status === 'suspended' ? 'Customer suspended' : 'Customer reactivated', 'customer', c.id, c.name, c.status, status);
  return { ok: true };
});

admin('POST', '/customers/:id/password-link', 'customers.edit', async ({ params, user }) => {
  rateLimit('pwlink', 20, 60_000);
  const c = mustGet(get('SELECT * FROM contacts WHERE id = ?', Number(params.id)), 'Customer');
  if (!c.email) throw new HttpError(400, 'This customer has no email address.');
  if (c.status !== 'active') throw new HttpError(409, 'Reactivate the account first.');
  const link = customerResetLink(c.id);
  const emailResult = await sendPasswordLink(c, link, user);
  audit(user, 'Password link sent', 'customer', c.id, c.name);
  // Without SMTP the admin has to pass the link on by hand.
  return { emails: [emailResult], link: smtpConfigured() ? '' : link };
});

admin('DELETE', '/customers/:id', 'customers.edit', ({ params, user }) => {
  const c = mustGet(get('SELECT * FROM contacts WHERE id = ?', Number(params.id)), 'Customer');
  if (get('SELECT 1 FROM packages WHERE sender_id = ? OR receiver_id = ?', c.id, c.id)) throw new HttpError(409, 'This customer has shipments, so the record cannot be deleted. Suspend it instead.');
  run('DELETE FROM contacts WHERE id = ?', c.id);
  audit(user, 'Customer deleted', 'customer', c.id, c.name);
  return { ok: true };
});
