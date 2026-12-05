import { distanceKm } from './geo.js';
import { randomBytes, randomInt } from 'node:crypto';
import { all, get, insert, now, run, update } from './db.js';
import { HttpError } from './http.js';
import { scope } from './permissions.js';
import { CATEGORIES, methodLabel, setting, statusInfo } from './settings.js';

const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // no 0/O, 1/I/L

export function newTrackingNumber() {
  const { prefix, random_length: length } = setting('shipment');
  for (;;) {
    const n = prefix + Array.from({ length }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
    if (!get('SELECT 1 FROM packages WHERE tracking_number = ?', n)) return n;
  }
}

export const newDriverToken = () => randomBytes(24).toString('base64url');

const party = (a, prefix) => ['name', 'email', 'phone', 'address', 'city', 'state', 'country'].map((c) => `${a}.${c} AS ${prefix}_${c}`).join(', ');
const spot = (a, prefix) => ['name', 'city', 'country', 'lat', 'lng'].map((c) => `${a}.${c} AS ${prefix}_${c}`).join(', ');

const FROM = `
FROM packages p
LEFT JOIN contacts s ON s.id = p.sender_id
LEFT JOIN contacts r ON r.id = p.receiver_id
LEFT JOIN locations o ON o.id = p.origin_id
LEFT JOIN locations d ON d.id = p.destination_id
LEFT JOIN locations dep ON dep.id = p.departure_location_id
LEFT JOIN statuses st ON st.key = p.status
LEFT JOIN branches br ON br.id = p.branch_id
LEFT JOIN admins emp ON emp.id = p.assigned_to
LEFT JOIN admins drv ON drv.id = p.driver_id
LEFT JOIN vehicles veh ON veh.id = p.vehicle_id`;

const SELECT = `SELECT p.*, ${party('s', 'sender')}, ${party('r', 'receiver')}, ${spot('o', 'origin')}, ${spot('d', 'destination')},
  dep.name AS departure_name, st.label AS status_label, st.tone AS status_tone,
  br.name AS branch_name, emp.name AS assigned_name, drv.name AS driver_name, veh.plate AS vehicle_plate ${FROM}`;

export const findPackage = (id) => get(`${SELECT} WHERE p.id = ?`, id);
export const findByNumber = (n) => get(`${SELECT} WHERE p.tracking_number = ? AND p.is_draft = 0`, n);

export function findScoped(user, id) {
  const s = scope(user);
  const row = get(`${SELECT} WHERE p.id = ? AND ${s.sql}`, Number(id), ...s.params);
  if (!row) throw new HttpError(404, 'Shipment not found.');
  return row;
}

const like = (q) => `%${String(q).replace(/[\\%_]/g, '\\$&')}%`;
const SORTS = {
  tracking: 'p.tracking_number', customer: 's.name', origin: 'o.city', destination: 'd.city', method: 'p.service',
  status: 'st.sort', created: 'p.created_at', eta: "NULLIF(p.eta, '')",
};
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Shared by the table, exports, dashboard and reports so they always agree. */
export function filterSql(user, f = {}) {
  const s = scope(user);
  const where = [s.sql];
  const params = [...s.params];
  const add = (sql, ...p) => { where.push(sql); params.push(...p); };
  if (f.q) {
    const l = like(f.q);
    add(`(p.tracking_number LIKE ? ESCAPE '\\' OR p.reference LIKE ? ESCAPE '\\' OR s.name LIKE ? ESCAPE '\\' OR r.name LIKE ? ESCAPE '\\' OR s.email LIKE ? ESCAPE '\\' OR r.email LIKE ? ESCAPE '\\')`, l, l, l, l, l, l);
  }
  if (f.status === 'draft') add('p.is_draft = 1');
  else if (f.status === 'active') add('p.is_draft = 0 AND COALESCE(st.is_final, 0) = 0');
  else if (f.status) add('p.is_draft = 0 AND p.status = ?', f.status);
  if (f.bucket) add('p.is_draft = 0 AND st.bucket = ?', f.bucket);
  if (f.method) add('p.service = ?', f.method);
  if (f.category) add('p.category = ?', f.category);
  if (DATE.test(f.from || '')) add('substr(p.created_at, 1, 10) >= ?', f.from);
  if (DATE.test(f.to || '')) add('substr(p.created_at, 1, 10) <= ?', f.to);
  if (f.origin) add('p.origin_id = ?', Number(f.origin));
  if (f.destination) add('p.destination_id = ?', Number(f.destination));
  if (f.country) add('d.country = ?', f.country);
  if (f.customer) add('(p.sender_id = ? OR p.receiver_id = ?)', Number(f.customer), Number(f.customer));
  if (f.employee) add('(p.assigned_to = ? OR p.driver_id = ?)', Number(f.employee), Number(f.employee));
  if (Array.isArray(f.ids)) add(`p.id IN (${f.ids.map(() => '?').join(',') || 'NULL'})`, ...f.ids.map(Number));
  return { where: where.join(' AND '), params };
}

export function listPackages(user, filters = {}, { page = 1, size = 25, sort = 'created', dir = 'desc' } = {}) {
  const { where, params } = filterSql(user, filters);
  const total = get(`SELECT COUNT(*) AS n ${FROM} WHERE ${where}`, ...params).n;
  const order = `${SORTS[sort] || SORTS.created} ${dir === 'asc' ? 'ASC' : 'DESC'}, p.id DESC`;
  const rows = all(`${SELECT} WHERE ${where} ORDER BY ${order} LIMIT ? OFFSET ?`, ...params, size, (page - 1) * size);
  return { rows, total, page, size };
}

export const queryRows = (user, filters, limit = 5000) => listPackages(user, filters, { size: limit }).rows;
export const aggregate = (user, filters, select, group = '', extra = '1 = 1') => {
  const { where, params } = filterSql(user, filters);
  return all(`SELECT ${select} ${FROM} WHERE ${where} AND ${extra} ${group}`, ...params);
};

export const events = (packageId) => all('SELECT * FROM events WHERE package_id = ? ORDER BY event_at DESC, id DESC', packageId);
export const items = (packageId) => all('SELECT * FROM shipment_items WHERE package_id = ? ORDER BY id', packageId);
export const stops = (packageId) => all(
  `SELECT l.id, l.name, l.city, l.country, l.lat, l.lng FROM shipment_stops t JOIN locations l ON l.id = t.location_id
   WHERE t.package_id = ? ORDER BY t.sort`, packageId);
export const trail = (packageId) =>
  all('SELECT lat, lng FROM (SELECT id, lat, lng FROM positions WHERE package_id = ? ORDER BY id DESC LIMIT 300) ORDER BY id', packageId)
    .map((p) => [p.lat, p.lng]);

const NEAR_KM = 30;
/** Transit stops in order, each marked "passed", "here" or "ahead". */
export function routeStops(p) {
  const list = stops(p.id);
  const visits = all('SELECT lat, lng FROM events WHERE package_id = ? AND lat IS NOT NULL UNION ALL SELECT lat, lng FROM positions WHERE package_id = ?', p.id, p.id);
  const reached = list.map((s) => visits.some((v) => distanceKm(s, v) <= NEAR_KM));
  const furthest = reached.lastIndexOf(true);
  const delivered = p.status === 'delivered';
  return list.map((s, i) => {
    const here = !delivered && p.current_lat !== null && distanceKm(s, { lat: p.current_lat, lng: p.current_lng }) <= NEAR_KM;
    return { name: s.name, city: s.city, country: s.country, lat: s.lat, lng: s.lng, state: here ? 'here' : delivered || i <= furthest ? 'passed' : 'ahead' };
  });
}

export const isFinal = (p) => Boolean(statusInfo(p.status).is_final);
/** A GPS fix counts as "live" if it arrived in the last five minutes. */
export const isLive = (p) => Boolean(p.gps_at) && !isFinal(p) && Date.now() - Date.parse(p.gps_at) < 5 * 60_000;

/**
 * Appends to the history (never overwrites) and then derives the shipment's current state from
 * the newest event by date, so back-dating an older event does not move the shipment backwards.
 */
export function addEvent(packageId, { status, place = '', note = '', internal_note = '', lat = null, lng = null, event_at, eta = '', document_id = null, user }) {
  const at = now();
  const id = insert('events', {
    package_id: packageId, status, place, note, internal_note, lat, lng, eta, document_id,
    event_at: event_at || at, admin_id: user?.id ?? null, admin_name: user?.name || user?.email || '', created_at: at,
  });
  const latest = get('SELECT * FROM events WHERE package_id = ? ORDER BY event_at DESC, id DESC LIMIT 1', packageId);
  const change = { status: latest.status, updated_at: at, delivered_at: latest.status === 'delivered' ? latest.event_at : null };
  if (latest.id === id) {
    if (lat !== null && lng !== null) Object.assign(change, { current_lat: lat, current_lng: lng, current_at: latest.event_at });
    if (place) change.current_label = place;
  }
  if (eta) change.eta = eta;
  if (statusInfo(latest.status).is_final) change.gps_at = null;
  update('packages', packageId, change);
  return get('SELECT * FROM events WHERE id = ?', id);
}

export function addPosition(packageId, { lat, lng, accuracy }, label = 'Vehicle GPS') {
  const at = now();
  insert('positions', { package_id: packageId, lat, lng, accuracy, recorded_at: at });
  update('packages', packageId, { current_lat: lat, current_lng: lng, current_label: label, current_at: at, gps_at: at, updated_at: at });
  run('DELETE FROM positions WHERE package_id = ? AND id NOT IN (SELECT id FROM positions WHERE package_id = ? ORDER BY id DESC LIMIT 1000)', packageId, packageId);
}

/** What anyone holding the tracking number may see: no emails, phones, addresses, costs or internal notes. */
export function publicView(p) {
  const firstName = (n) => String(n || '').trim().split(/\s+/)[0];
  const point = (prefix) => ({
    name: p[`${prefix}_name`], city: p[`${prefix}_city`], country: p[`${prefix}_country`],
    lat: p[`${prefix}_lat`], lng: p[`${prefix}_lng`],
  });
  const visible = all('SELECT id, name, kind FROM documents WHERE package_id = ? AND customer_visible = 1 ORDER BY id', p.id);
  const history = events(p.id);
  const stages = [p.status, ...history.map((e) => e.status)].map((k) => statusInfo(k).stage);
  const delivery = get('SELECT receiver_name, delivered_at FROM pod WHERE package_id = ?', p.id);
  return {
    tracking_number: p.tracking_number,
    status: p.status,
    status_label: statusInfo(p.status).label,
    tone: statusInfo(p.status).tone,
    stage: statusInfo(p.status).stage >= 0 ? statusInfo(p.status).stage : Math.max(0, ...stages),
    description: p.description,
    service: methodLabel(p.service),
    category: CATEGORIES[p.category] || p.category,
    pieces: p.pieces,
    weight_kg: p.weight_kg,
    eta: p.eta,
    delivered_at: p.delivered_at,
    signed_by: delivery ? firstName(delivery.receiver_name) : '',
    sender: { name: firstName(p.sender_name), city: p.sender_city },
    receiver: { name: firstName(p.receiver_name), city: p.receiver_city },
    origin: point('origin'),
    destination: point('destination'),
    route: routeStops(p),
    current: p.current_lat === null ? null : { lat: p.current_lat, lng: p.current_lng, label: p.current_label, at: p.current_at },
    current_label: p.current_label,
    live: isLive(p),
    trail: trail(p.id),
    events: history.map((e) => ({
      status: e.status, label: statusInfo(e.status).label, place: e.place, note: e.note, lat: e.lat, lng: e.lng, created_at: e.event_at,
      document: visible.find((d) => d.id === e.document_id) || null,
    })),
    documents: visible,
    updated_at: p.updated_at,
  };
}
