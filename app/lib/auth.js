import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from './config.js';
import { get, insert, now, run, update } from './db.js';
import { HttpError } from './http.js';
import { setting } from './settings.js';

const STAFF_COOKIE = 'tlx_session';
const CUSTOMER_COOKIE = 'tlx_customer';
export const sha = (s) => createHash('sha256').update(s).digest('hex');
export const randomToken = () => randomBytes(32).toString('base64url');

export function hashPassword(password) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${scryptSync(password, salt, 64).toString('hex')}`;
}

export function verifyPassword(password, stored) {
  const [salt, hash] = String(stored).split(':');
  const a = Buffer.from(hash || '00'.repeat(64), 'hex');
  const b = scryptSync(String(password), Buffer.from(salt || '00'.repeat(16), 'hex'), 64);
  return a.length === b.length && timingSafeEqual(a, b) && Boolean(hash);
}

export function checkPolicy(password) {
  const { password_min: min, require_mixed: mixed } = setting('security');
  if (String(password).length < min) throw new HttpError(400, `Use at least ${min} characters for the password.`);
  if (mixed && !(/[a-z]/.test(password) && /[A-Z]/.test(password) && /\d/.test(password))) {
    throw new HttpError(400, 'The password needs upper-case, lower-case and a number.');
  }
}

/** Creates the first administrator. Returns a message for the console, or null if one already exists. */
export function ensureAdmin() {
  if (get("SELECT id FROM admins WHERE role = 'super_admin' AND active = 1 LIMIT 1")) return null;
  const password = config.adminPassword || randomBytes(12).toString('base64url');
  insert('admins', { email: config.adminEmail, name: 'Administrator', role: 'super_admin', password_hash: hashPassword(password), created_at: now() });
  if (config.adminPassword) return `Admin account created for ${config.adminEmail} (password from ADMIN_PASSWORD).`;
  const file = join(config.dataDir, 'first-admin.txt');
  writeFileSync(file, `Admin login\nEmail: ${config.adminEmail}\nPassword: ${password}\n\nChange it under My account, then delete this file.\n`, { mode: 0o600 });
  return `Admin account created. Login details are in ${file}`;
}

const cookie = (name, value, maxAge) =>
  `${name}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${config.secureCookies ? '; Secure' : ''}`;

function readCookie(req, name) {
  const m = String(req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${name}=([A-Za-z0-9_-]+)`));
  return m ? m[1] : '';
}

const logLogin = (who, kind, ok, ip) => insert('login_events', { who: String(who).slice(0, 200), kind, ok: ok ? 1 : 0, ip, created_at: now() });

function startSession(table, idColumn, id, cookieName) {
  const token = randomToken();
  const ms = setting('security').session_hours * 3_600_000;
  run(`DELETE FROM ${table} WHERE expires_at < ?`, Date.now());
  insert(table, { token_hash: sha(token), [idColumn]: id, expires_at: Date.now() + ms });
  return cookie(cookieName, token, ms / 1000);
}

/* ---------- staff ---------- */
export function login(email, password, ip) {
  const user = get('SELECT * FROM admins WHERE email = ?', String(email).toLowerCase().trim());
  const ok = verifyPassword(password, user?.password_hash) && Boolean(user.active);
  logLogin(email, 'staff', ok, ip);
  if (!ok) throw new HttpError(401, 'Wrong email or password.');
  update('admins', user.id, { last_login_at: now() });
  return { cookie: startSession('sessions', 'admin_id', user.id, STAFF_COOKIE), user };
}

export function logout(req) {
  run('DELETE FROM sessions WHERE token_hash = ?', sha(readCookie(req, STAFF_COOKIE)));
  return cookie(STAFF_COOKIE, '', 0);
}

export function currentUser(req) {
  const token = readCookie(req, STAFF_COOKIE);
  if (!token) return null;
  return get(
    `SELECT a.id, a.email, a.name, a.role, a.branch_id FROM sessions s JOIN admins a ON a.id = s.admin_id
     WHERE s.token_hash = ? AND s.expires_at > ? AND a.active = 1`, sha(token), Date.now(),
  ) || null;
}

export function changePassword(userId, current, next) {
  const user = get('SELECT * FROM admins WHERE id = ?', userId);
  if (!verifyPassword(current, user.password_hash)) throw new HttpError(400, 'Your current password is wrong.');
  checkPolicy(next);
  update('admins', userId, { password_hash: hashPassword(String(next)) });
  run('DELETE FROM sessions WHERE admin_id = ?', userId);
}

/* ---------- customers ---------- */
export function customerLogin(email, password, ip) {
  const list = get(
    "SELECT * FROM contacts WHERE lower(email) = ? AND password_hash != '' ORDER BY id LIMIT 1", String(email).toLowerCase().trim(),
  );
  const ok = verifyPassword(password, list?.password_hash) && list.status === 'active';
  logLogin(email, 'customer', ok, ip);
  if (!ok) throw new HttpError(401, 'Wrong email or password.');
  update('contacts', list.id, { last_login_at: now() });
  return { cookie: startSession('customer_sessions', 'contact_id', list.id, CUSTOMER_COOKIE) };
}

export function customerLogout(req) {
  run('DELETE FROM customer_sessions WHERE token_hash = ?', sha(readCookie(req, CUSTOMER_COOKIE)));
  return cookie(CUSTOMER_COOKIE, '', 0);
}

export function currentCustomer(req) {
  const token = readCookie(req, CUSTOMER_COOKIE);
  if (!token) return null;
  return get(
    `SELECT c.* FROM customer_sessions s JOIN contacts c ON c.id = s.contact_id
     WHERE s.token_hash = ? AND s.expires_at > ? AND c.status = 'active'`, sha(token), Date.now(),
  ) || null;
}

/** One-time link for a customer to set or reset a password (valid 24 hours). */
export function customerResetLink(contactId) {
  const token = randomToken();
  run('DELETE FROM tokens WHERE contact_id = ? OR expires_at < ?', contactId, Date.now());
  insert('tokens', { token_hash: sha(token), contact_id: contactId, expires_at: Date.now() + 86_400_000 });
  return `${config.appUrl}/account?token=${token}`;
}

export function redeemToken(token, password) {
  const row = get('SELECT * FROM tokens WHERE token_hash = ? AND expires_at > ?', sha(String(token)), Date.now());
  if (!row) throw new HttpError(400, 'This link has expired or was already used. Ask for a new one.');
  checkPolicy(password);
  update('contacts', row.contact_id, { password_hash: hashPassword(String(password)) });
  run('DELETE FROM tokens WHERE contact_id = ?', row.contact_id);
  run('DELETE FROM customer_sessions WHERE contact_id = ?', row.contact_id);
}
