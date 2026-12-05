import { currentCustomer, customerLogin, customerLogout, customerResetLink, redeemToken } from '../auth.js';
import { config } from '../config.js';
import { all, get, now, run } from '../db.js';
import { sendDocument } from '../files.js';
import { describe, distanceKm } from '../geo.js';
import { HttpError, clientIp, num, rateLimit, readJson, sendJson, str } from '../http.js';
import { subscribe } from '../live.js';
import { sendPasswordLink } from '../mail.js';
import { setting, statusInfo } from '../settings.js';
import * as S from '../shipments.js';
import { broadcast, mustGet, route } from './core.js';

const company = () => {
  const { name, tagline, phone, support_email: email, website, address, logo_document_id: logo } = setting('company');
  return { name, tagline, phone, email, website, address, logo: logo ? '/api/logo' : '' };
};

route('GET', '/api/meta', () => ({ map: { tileUrl: config.tileUrl, attribution: config.tileAttribution }, company: company() }));
route('GET', '/api/logo', ({ res }) => { sendDocument(res, mustGet(get('SELECT * FROM documents WHERE id = ?', setting('company').logo_document_id ?? -1), 'Logo')); });

function lookup(req, number) {
  rateLimit(`track:${clientIp(req)}`, 60, 60_000);
  const p = S.findByNumber(decodeURIComponent(number).trim().toUpperCase());
  if (!p) throw new HttpError(404, 'We could not find a shipment with that tracking number.');
  return p;
}
route('GET', '/api/track/:number', ({ req, params }) => S.publicView(lookup(req, params.number)));
route('GET', '/api/track/:number/stream', ({ req, res, params }) => {
  subscribe(req, res, `track:${lookup(req, params.number).tracking_number}`);
});
route('GET', '/api/track/:number/documents/:id', ({ req, res, params }) => {
  const p = lookup(req, params.number);
  sendDocument(res, mustGet(get('SELECT * FROM documents WHERE id = ? AND package_id = ? AND customer_visible = 1', Number(params.id), p.id), 'Document'));
});

/* ---------- Driver GPS (secret link per shipment) ---------- */
function driverPackage(req, token) {
  rateLimit(`drive:${clientIp(req)}`, 120, 60_000);
  const row = get('SELECT id FROM packages WHERE driver_token = ? AND is_draft = 0', token);
  if (!row) throw new HttpError(404, 'This driver link is not valid any more.');
  return S.findPackage(row.id);
}
route('GET', '/api/drive/:token', ({ req, params }) => {
  const p = driverPackage(req, params.token);
  return {
    tracking_number: p.tracking_number, status: p.status, status_label: statusInfo(p.status).label, finished: S.isFinal(p),
    destination: [p.destination_name, p.destination_city, p.destination_country].filter(Boolean).join(', '),
  };
});
/** Last named GPS point per shipment, so the lookup service is only asked when the vehicle has moved. */
const named = new Map();
function nameGps(id, pos) {
  const seen = named.get(id);
  if (seen && (Date.now() - seen.at < 60_000 || distanceKm(seen, pos) < 0.5)) return seen.label;
  const entry = { lat: pos.lat, lng: pos.lng, at: Date.now(), label: seen?.label || 'Vehicle GPS' };
  named.set(id, entry);
  describe(pos.lat, pos.lng).then((text) => {
    if (!text) return;
    entry.label = `Near ${text}`;
    // Only while the shipment's position still comes from GPS, not from a later staff update.
    const { changes } = run('UPDATE packages SET current_label = ?, updated_at = ? WHERE id = ? AND gps_at = current_at', entry.label, now(), id);
    if (changes) broadcast(id);
  }).catch(console.error);
  return entry.label;
}

route('POST', '/api/drive/:token/position', async ({ req, params }) => {
  const p = driverPackage(req, params.token);
  if (S.isFinal(p)) throw new HttpError(409, 'This shipment is already closed.');
  const body = await readJson(req);
  const pos = {
    lat: num(body, 'lat', { min: -90, max: 90, required: true, label: 'Latitude' }),
    lng: num(body, 'lng', { min: -180, max: 180, required: true, label: 'Longitude' }),
    accuracy: num(body, 'accuracy', { min: 0, max: 1e7 }),
  };
  rateLimit(`fix:${p.id}`, 30, 60_000);
  S.addPosition(p.id, pos, nameGps(p.id, pos));
  broadcast(p.id);
  return { ok: true };
});

/* ---------- Customer accounts ---------- */
route('POST', '/api/account/login', async ({ req, res }) => {
  rateLimit(`clogin:${clientIp(req)}`, 8, 10 * 60_000);
  const body = await readJson(req);
  sendJson(res, 200, { ok: true }, { 'Set-Cookie': customerLogin(body.email, body.password, clientIp(req)).cookie });
});
route('POST', '/api/account/logout', ({ req, res }) => sendJson(res, 200, { ok: true }, { 'Set-Cookie': customerLogout(req) }));
route('POST', '/api/account/forgot', async ({ req }) => {
  rateLimit(`forgot:${clientIp(req)}`, 5, 10 * 60_000);
  const address = str(await readJson(req), 'email', { required: true, label: 'Email' }).toLowerCase();
  const contact = get("SELECT * FROM contacts WHERE lower(email) = ? AND status = 'active' ORDER BY (password_hash != '') DESC, id LIMIT 1", address);
  // Not awaited, so the response looks the same whether or not the address is registered.
  if (contact) sendPasswordLink(contact, customerResetLink(contact.id)).catch(console.error);
  return { ok: true };
});
route('POST', '/api/account/password', async ({ req }) => {
  rateLimit(`token:${clientIp(req)}`, 10, 10 * 60_000);
  const body = await readJson(req);
  redeemToken(body.token, body.password);
  return { ok: true };
});
route('GET', '/api/account/me', ({ req }) => {
  const me = currentCustomer(req);
  if (!me) throw new HttpError(401, 'Please sign in.');
  const rows = all(
    `SELECT p.tracking_number, p.status, p.eta, p.created_at, p.sender_id, o.city AS origin, d.city AS destination
     FROM packages p LEFT JOIN locations o ON o.id = p.origin_id LEFT JOIN locations d ON d.id = p.destination_id
     WHERE p.is_draft = 0 AND (p.sender_id = ? OR p.receiver_id = ?) ORDER BY p.id DESC LIMIT 200`, me.id, me.id);
  return {
    name: me.name, email: me.email,
    shipments: rows.map(({ sender_id: senderId, status, ...r }) => ({
      ...r, status, status_label: statusInfo(status).label, tone: statusInfo(status).tone, role: senderId === me.id ? 'Sent' : 'Receiving',
    })),
  };
});
