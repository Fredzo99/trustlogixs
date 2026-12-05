// Session info, dashboard, invoices, reports, audit and settings.
import { audit, diff } from '../audit.js';
import { changePassword, login, logout } from '../auth.js';
import { config } from '../config.js';
import { all, get, insert, now, run, update } from '../db.js';
import { DOC_KINDS, readUpload, storeDocument } from '../files.js';
import { HttpError, clientIp, email, num, rateLimit, readJson, sendJson, str } from '../http.js';
import { subscribe } from '../live.js';
import { sender, smtpConfigured } from '../mail.js';
import * as pdf from '../pdf.js';
import { DRIVER_STATUSES, ROLES, can, isScoped, permissionsFor, scope } from '../permissions.js';
import { CATEGORIES, allStatuses, saveSetting, setting, statusInfo } from '../settings.js';
import * as S from '../shipments.js';
import { admin, mustGet, route } from './core.js';
import { LOCATION_TYPES, VEHICLE_STATUSES, VEHICLE_TYPES } from './operations.js';
import { present } from './shipments.js';

/* =================== Session =================== */
route('POST', '/api/login', async ({ req, res }) => {
  rateLimit(`login:${clientIp(req)}`, 8, 10 * 60_000);
  const body = await readJson(req);
  const session = login(body.email, body.password, clientIp(req));
  sendJson(res, 200, { email: session.user.email }, { 'Set-Cookie': session.cookie });
});
route('POST', '/api/logout', ({ req, res }) => sendJson(res, 200, { ok: true }, { 'Set-Cookie': logout(req) }));

admin('GET', '/me', null, ({ user }) => ({
  id: user.id, email: user.email, name: user.name || user.email, role: user.role, role_label: ROLES[user.role], permissions: permissionsFor(user),
  statuses: allStatuses(), methods: setting('shipment').methods, currency: setting('shipment').currency, categories: CATEGORIES,
  roles: ROLES, locationTypes: LOCATION_TYPES, vehicleTypes: VEHICLE_TYPES, vehicleStatuses: VEHICLE_STATUSES, docKinds: DOC_KINDS,
  driverStatuses: DRIVER_STATUSES, autoEmail: setting('email').auto_enabled, passwordMin: setting('security').password_min,
  map: { tileUrl: config.tileUrl, attribution: config.tileAttribution },
  mail: { configured: smtpConfigured(), from: sender().address, host: config.smtp.host },
}));
admin('POST', '/password', null, async ({ req, user }) => {
  rateLimit(`pw:${user.id}`, 8, 10 * 60_000);
  const body = await readJson(req);
  changePassword(user.id, body.current, body.next);
  audit(user, 'Password changed', 'user', user.id, user.email);
  return { ok: true };
});
admin('GET', '/stream', null, ({ req, res }) => subscribe(req, res, 'admin'));

/* =================== Dashboard =================== */
const BUCKETS = ['pending', 'booked', 'processing', 'transit', 'arrived', 'customs', 'out', 'delivered', 'delayed', 'cancelled'];

function volume(user, filters) {
  const days = S.aggregate(user, filters, 'substr(p.created_at,1,10) AS day, COUNT(*) AS n', 'GROUP BY day ORDER BY day', 'p.is_draft = 0');
  const today = new Date().toISOString().slice(0, 10);
  const first = filters.from || days[0]?.day || today;
  const last = filters.to || today;
  const span = Math.max(1, Math.round((Date.parse(last) - Date.parse(first)) / 86_400_000) + 1);
  const unit = span <= 45 ? 'day' : span <= 190 ? 'week' : 'month';
  const keyOf = (day) => {
    if (unit === 'month') return day.slice(0, 7);
    if (unit === 'day') return day;
    const d = new Date(`${day}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); // Monday
    return d.toISOString().slice(0, 10);
  };
  const series = new Map();
  for (let t = Date.parse(first), i = 0; t <= Date.parse(last) && i < 4000; t += 86_400_000, i++) series.set(keyOf(new Date(t).toISOString().slice(0, 10)), 0);
  for (const d of days) series.set(keyOf(d.day), (series.get(keyOf(d.day)) || 0) + d.n);
  return { unit, points: [...series].slice(-60).map(([key, value]) => ({ key, value })) };
}

const grouped = (user, filters, column) =>
  // Group by position: the joined statuses table has its own "key" column, which would win over the alias.
  S.aggregate(user, filters, `${column} AS key, COUNT(*) AS n`, 'GROUP BY 1 ORDER BY n DESC', 'p.is_draft = 0');
const methodNames = () => Object.fromEntries(setting('shipment').methods.map((m) => [m.key, m.label]));

function breakdowns(user, filters) {
  const names = methodNames();
  return {
    byStatus: grouped(user, filters, 'p.status').map((r) => ({ label: statusInfo(r.key).label, value: r.n })),
    byMethod: grouped(user, filters, 'p.service').map((r) => ({ label: names[r.key] || r.key, value: r.n })),
    byCountry: grouped(user, filters, "COALESCE(NULLIF(d.country,''), 'Not set')").map((r) => ({ label: r.key, value: r.n })),
  };
}

function revenue(user) {
  if (!can(user, 'invoices')) return null;
  const s = scope(user);
  const where = isScoped(user) ? `package_id IN (SELECT p.id FROM packages p WHERE ${s.sql})` : '1 = 1';
  return all(`SELECT currency, SUM(CASE WHEN status != 'void' THEN total_cents ELSE 0 END) AS invoiced,
    SUM(CASE WHEN status = 'paid' THEN total_cents ELSE 0 END) AS paid,
    SUM(CASE WHEN status = 'unpaid' THEN total_cents ELSE 0 END) AS outstanding, COUNT(*) AS count
    FROM invoices WHERE ${where} GROUP BY currency`, ...(isScoped(user) ? s.params : []));
}

admin('GET', '/dashboard', 'dashboard', ({ user, query }) => {
  const filters = { from: query.from, to: query.to };
  const buckets = Object.fromEntries(S.aggregate(user, {}, 'st.bucket AS b, COUNT(*) AS n', 'GROUP BY b', 'p.is_draft = 0').map((r) => [r.b, r.n]));
  const [counts] = S.aggregate(user, {}, 'SUM(p.is_draft = 0) AS total, SUM(p.is_draft = 1) AS drafts');
  const active = S.queryRows(user, { status: 'active' }, 300);
  const s = scope(user);
  return {
    total: counts.total || 0, drafts: counts.drafts || 0,
    buckets: Object.fromEntries(BUCKETS.map((b) => [b, buckets[b] || 0])),
    customers: get('SELECT COUNT(*) AS n FROM contacts').n,
    live: active.filter(S.isLive).length,
    volume: volume(user, filters), ...breakdowns(user, filters),
    mapPackages: active.map((p) => present(p, user)),
    recent: all(`SELECT e.event_at, e.status, e.place, e.admin_name, p.id, p.tracking_number FROM events e JOIN packages p ON p.id = e.package_id WHERE ${s.sql} ORDER BY e.event_at DESC, e.id DESC LIMIT 8`, ...s.params)
      .map((e) => ({ ...e, label: statusInfo(e.status).label })),
    newCustomers: can(user, 'customers.view') ? all('SELECT id, name, email, created_at FROM contacts ORDER BY id DESC LIMIT 6') : [],
    actions: can(user, 'audit') ? all('SELECT admin_name, action, label, created_at FROM audit_log ORDER BY id DESC LIMIT 8') : [],
    revenue: revenue(user),
    failedEmails: can(user, 'comms') && !isScoped(user) ? get("SELECT COUNT(*) AS n FROM emails WHERE status = 'failed'").n : 0,
  };
});

/* =================== Invoices =================== */
const INVOICE_SELECT = `SELECT i.*, p.tracking_number FROM invoices i LEFT JOIN packages p ON p.id = i.package_id`;
function findInvoice(user, id) {
  const inv = mustGet(get(`${INVOICE_SELECT} WHERE i.id = ?`, Number(id)), 'Invoice');
  if (isScoped(user)) S.findScoped(user, inv.package_id);
  return inv;
}
admin('GET', '/invoices', 'invoices', ({ user, query }) => {
  const s = scope(user);
  const where = [isScoped(user) ? `i.package_id IN (SELECT p.id FROM packages p WHERE ${s.sql})` : '1 = 1'];
  const params = isScoped(user) ? [...s.params] : [];
  if (query.status) { where.push('i.status = ?'); params.push(query.status); }
  return all(`${INVOICE_SELECT} WHERE ${where.join(' AND ')} ORDER BY i.id DESC LIMIT 500`, ...params)
    .map((i) => ({ ...i, customer: JSON.parse(i.bill_to).name }));
});

admin('POST', '/invoices', 'invoices', async ({ req, user }) => {
  const body = await readJson(req);
  const p = S.findScoped(user, body.shipment_id);
  const payer = body.bill_to === 'receiver' ? 'receiver' : 'sender';
  if (!p[`${payer}_id`]) throw new HttpError(400, `This shipment has no ${payer}.`);
  const items = [].concat(body.items || []).slice(0, 50)
    .filter((i) => String(i.description || '').trim() || String(i.amount || '').trim())
    .map((i) => ({
      description: str(i, 'description', { required: true, max: 200, label: 'Charge description' }),
      amount_cents: Math.round(num(i, 'amount', { min: 0, max: 1e10, required: true, label: 'Amount' }) * 100),
    }));
  if (!items.length) throw new HttpError(400, 'Add at least one charge.');
  const subtotal = items.reduce((n, i) => n + i.amount_cents, 0);
  const rate = num(body, 'tax_rate', { min: 0, max: 100, label: 'Tax rate' }) ?? 0;
  const tax = Math.round((subtotal * rate) / 100);
  const due = str(body, 'due_date', { max: 10, label: 'Due date' });
  if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) throw new HttpError(400, 'Due date must be a date.');
  const year = new Date().getUTCFullYear();
  const last = get('SELECT number FROM invoices WHERE number LIKE ? ORDER BY id DESC LIMIT 1', `INV-${year}-%`);
  const number = `INV-${year}-${String((last ? Number(last.number.split('-')[2]) : 0) + 1).padStart(5, '0')}`;
  const billTo = Object.fromEntries(['name', 'email', 'phone', 'address', 'city', 'state', 'country'].map((k) => [k, p[`${payer}_${k}`] || '']));
  const id = insert('invoices', {
    number, package_id: p.id, contact_id: p[`${payer}_id`], bill_to: JSON.stringify(billTo), items: JSON.stringify(items), tax_rate: rate,
    subtotal_cents: subtotal, tax_cents: tax, total_cents: subtotal + tax, currency: setting('shipment').currency,
    status: 'unpaid', notes: str(body, 'notes', { max: 1000, label: 'Notes' }), issued_at: now(), due_date: due,
  });
  audit(user, 'Invoice generated', 'shipment', p.id, p.tracking_number, '', `${number} ${pdf.money(subtotal + tax)}`);
  return { id, number };
});

admin('POST', '/invoices/:id/status', 'invoices', async ({ req, params, user }) => {
  const inv = findInvoice(user, params.id);
  const status = (await readJson(req)).status;
  if (!['unpaid', 'paid', 'void'].includes(status)) throw new HttpError(400, 'Unknown invoice status.');
  update('invoices', inv.id, { status, paid_at: status === 'paid' ? now() : null });
  audit(user, 'Invoice status changed', 'shipment', inv.package_id, inv.number, inv.status, status);
  return { ok: true };
});
admin('GET', '/invoices/:id/pdf', 'invoices', ({ res, params, user }) => { pdf.invoice(res, findInvoice(user, params.id)); });

/* =================== Reports =================== */
function buildReport(user, q) {
  const filters = Object.fromEntries(['from', 'to', 'status', 'method', 'origin', 'destination', 'customer', 'employee'].map((k) => [k, q[k]]));
  const rows = S.queryRows(user, filters, 10000).filter((p) => !p.is_draft || filters.status === 'draft');
  const delivered = rows.filter((p) => p.delivered_at);
  const withEta = delivered.filter((p) => p.eta);
  const onTime = withEta.filter((p) => p.delivered_at.slice(0, 10) <= p.eta).length;
  const transit = delivered.map((p) => (Date.parse(p.delivered_at) - Date.parse(p.created_at)) / 86_400_000).filter((d) => d >= 0);
  const today = new Date().toISOString().slice(0, 10);
  const count = (key, name) => {
    const m = new Map();
    for (const p of rows) m.set(name(p[key]), (m.get(name(p[key])) || 0) + 1);
    return [...m].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
  };
  const names = methodNames();
  return {
    summary: {
      shipments: rows.length, delivered: delivered.length,
      in_progress: rows.filter((p) => !statusInfo(p.status).is_final).length,
      on_time_percent: withEta.length ? Math.round((onTime / withEta.length) * 100) : null,
      average_days: transit.length ? Math.round((transit.reduce((a, b) => a + b, 0) / transit.length) * 10) / 10 : null,
      overdue: rows.filter((p) => p.eta && p.eta < today && !statusInfo(p.status).is_final).length,
      total_weight: Math.round(rows.reduce((n, p) => n + (p.weight_kg || 0), 0) * 10) / 10,
      shipping_cost_cents: can(user, 'invoices') ? rows.reduce((n, p) => n + (p.shipping_cost_cents || 0), 0) : null,
    },
    byStatus: count('status', (k) => statusInfo(k).label),
    byMethod: count('service', (k) => names[k] || k),
    byCountry: count('destination_country', (k) => k || 'Not set'),
    byEmployee: count('assigned_name', (k) => k || 'Unassigned'),
    rows,
  };
}

const EXPORT_COLUMNS = [
  ['Tracking number', (p) => p.tracking_number], ['Reference', (p) => p.reference], ['Created', (p) => p.created_at.slice(0, 10)],
  ['Status', (p) => (p.is_draft ? 'Draft' : statusInfo(p.status).label)], ['Method', (p) => methodNames()[p.service] || p.service],
  ['Category', (p) => CATEGORIES[p.category] || p.category], ['Sender', (p) => p.sender_name], ['Receiver', (p) => p.receiver_name],
  ['Origin', (p) => [p.origin_city || p.origin_name, p.origin_country].filter(Boolean).join(', ')],
  ['Destination', (p) => [p.destination_city || p.destination_name, p.destination_country].filter(Boolean).join(', ')],
  ['Pieces', (p) => p.pieces], ['Weight kg', (p) => p.weight_kg], ['Estimated delivery', (p) => p.eta],
  ['Delivered', (p) => p.delivered_at?.slice(0, 10)], ['Assigned to', (p) => p.assigned_name], ['Driver', (p) => p.driver_name],
];

const csvCell = (v) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // stop spreadsheet formulas
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};
function sendCsv(res, name, rows) {
  const lines = [EXPORT_COLUMNS.map(([h]) => h), ...rows.map((p) => EXPORT_COLUMNS.map(([, f]) => f(p)))];
  res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'private, no-store' });
  res.end('﻿' + lines.map((l) => l.map(csvCell).join(',')).join('\r\n'));
}

admin('GET', '/reports', 'reports', ({ user, query }) => {
  const r = buildReport(user, query);
  return { ...r, rows: r.rows.slice(0, 100).map((p) => present(p, user)), total_rows: r.rows.length };
});
admin('GET', '/reports.csv', 'reports', ({ res, user, query }) => { sendCsv(res, 'shipment-report.csv', buildReport(user, query).rows); });
admin('GET', '/reports.pdf', 'reports', ({ res, user, query }) => {
  const r = buildReport(user, query);
  const s = r.summary;
  const pairs = (list) => list.map((x) => [x.label, x.value]);
  pdf.report(res, {
    title: 'Operations report', subtitle: `${query.from || 'Start'} to ${query.to || 'today'} | ${r.rows.length} shipments`,
    sections: [
      { heading: 'Performance', head: ['Measure', 'Value'], widths: [.4, .6], rows: [
        ['Shipments', s.shipments], ['Delivered', s.delivered], ['In progress', s.in_progress], ['Overdue', s.overdue],
        ['Delivered on time', s.on_time_percent === null ? '-' : `${s.on_time_percent}%`], ['Average days to deliver', s.average_days ?? '-'], ['Total weight (kg)', s.total_weight],
      ] },
      { heading: 'By status', head: ['Status', 'Shipments'], widths: [.4, .6], rows: pairs(r.byStatus) },
      { heading: 'By shipping method', head: ['Method', 'Shipments'], widths: [.4, .6], rows: pairs(r.byMethod) },
      { heading: 'By destination country', head: ['Country', 'Shipments'], widths: [.4, .6], rows: pairs(r.byCountry) },
      { heading: `Shipments${r.rows.length > 500 ? ' (first 500, use CSV for all)' : ''}`, head: ['Tracking', 'Created', 'Status', 'Method', 'Sender', 'Receiver', 'Destination', 'ETA'], widths: [.14, .09, .14, .08, .15, .15, .16, .09],
        rows: r.rows.slice(0, 500).map((p) => [p.tracking_number, p.created_at.slice(0, 10), statusInfo(p.status).label, methodNames()[p.service] || p.service, p.sender_name, p.receiver_name, p.destination_city || p.destination_name, p.eta]) },
    ],
  });
});
admin('GET', '/export.csv', 'shipments.view', ({ res, user, query }) => {
  if (user.role === 'driver') throw new HttpError(403, 'Your role does not allow this.');
  const filters = query.ids ? { ids: query.ids.split(',') } : query;
  sendCsv(res, 'shipments.csv', S.queryRows(user, filters, 10000));
});

/* =================== Audit and login activity =================== */
admin('GET', '/audit', 'audit', ({ query }) => {
  const q = `%${query.q || ''}%`;
  const page = Math.max(1, Number(query.page) || 1);
  const where = 'WHERE admin_name LIKE ? OR action LIKE ? OR label LIKE ?';
  return {
    total: get(`SELECT COUNT(*) AS n FROM audit_log ${where}`, q, q, q).n, page, size: 50,
    rows: all(`SELECT * FROM audit_log ${where} ORDER BY id DESC LIMIT 50 OFFSET ?`, q, q, q, (page - 1) * 50),
  };
});
admin('GET', '/logins', 'settings', () => all('SELECT * FROM login_events ORDER BY id DESC LIMIT 100'));

/* =================== Settings =================== */
admin('GET', '/settings', 'settings', () => ({
  company: setting('company'), shipment: setting('shipment'), email: setting('email'), security: setting('security'),
  statuses: allStatuses(),
}));

const settingReaders = {
  company: (b, before) => ({
    name: str(b, 'name', { required: true, label: 'Company name' }), tagline: str(b, 'tagline', { label: 'Tagline' }),
    phone: str(b, 'phone', { max: 40, label: 'Phone' }), address: str(b, 'address', { max: 300, label: 'Office address' }),
    website: str(b, 'website', { label: 'Website' }), support_email: email(b, 'support_email', { label: 'Support email' }),
    logo_document_id: b.remove_logo ? null : before.logo_document_id,
  }),
  shipment: (b) => {
    const prefix = str(b, 'prefix', { required: true, max: 6, label: 'Prefix' }).toUpperCase();
    if (!/^[A-Z]{2,6}$/.test(prefix)) throw new HttpError(400, 'The prefix must be 2 to 6 letters.');
    const currency = str(b, 'currency', { required: true, max: 3, label: 'Currency' }).toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) throw new HttpError(400, 'Use a 3-letter currency code such as USD.');
    const methods = [].concat(b.methods || []).filter((m) => String(m.label || '').trim()).map((m) => {
      const label = str(m, 'label', { required: true, max: 40, label: 'Method name' });
      return { key: String(m.key || label).toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 30), label, days: Math.round(num(m, 'days', { min: 0, max: 365, label: 'Delivery days' }) ?? 0) };
    });
    if (!methods.length) throw new HttpError(400, 'Keep at least one shipping method.');
    if (new Set(methods.map((m) => m.key)).size !== methods.length) throw new HttpError(400, 'Two shipping methods have the same name.');
    const inUse = all('SELECT DISTINCT service FROM packages').find((r) => !methods.some((m) => m.key === r.service));
    if (inUse) throw new HttpError(409, `Shipments still use the method "${inUse.service}", so it cannot be removed.`);
    return { prefix, currency, methods, random_length: Math.round(num(b, 'random_length', { min: 8, max: 14, required: true, label: 'Random characters' })) };
  },
  email: (b) => ({
    sender_name: str(b, 'sender_name', { required: true, max: 80, label: 'Sender name' }).replace(/[\r\n<>"]/g, ''),
    sender_email: email(b, 'sender_email', { label: 'Sender email' }), reply_to: email(b, 'reply_to', { label: 'Reply-to email' }),
    auto_enabled: Boolean(b.auto_enabled),
    notify_parties: ['both', 'sender', 'receiver'].includes(b.notify_parties) ? b.notify_parties : 'both',
  }),
  security: (b) => ({
    password_min: Math.round(num(b, 'password_min', { min: 8, max: 64, required: true, label: 'Minimum length' })),
    require_mixed: Boolean(b.require_mixed),
    session_hours: Math.round(num(b, 'session_hours', { min: 1, max: 720, required: true, label: 'Session length' })),
  }),
};

admin('PUT', '/settings/:section', 'settings', async ({ req, params, user }) => {
  if (!Object.hasOwn(settingReaders, params.section)) throw new HttpError(404, 'Unknown settings section.');
  const before = setting(params.section);
  const next = settingReaders[params.section](await readJson(req), before);
  saveSetting(params.section, next);
  const flat = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'object' && v ? JSON.stringify(v) : v]));
  const [a, b] = diff(flat(before), flat(next), []);
  audit(user, 'Settings changed', 'settings', null, params.section, a, b);
  return { ok: true };
});

admin('POST', '/logo', 'settings', async ({ req, query, user }) => {
  const doc = storeDocument(await readUpload(req), { name: query.name, kind: 'logo', user });
  saveSetting('company', { ...setting('company'), logo_document_id: doc.id });
  audit(user, 'Settings changed', 'settings', null, 'company logo', '', doc.name);
  return doc;
});

const TONES = ['neutral', 'progress', 'warn', 'good', 'bad'];
function statusRow(b, before) {
  const tone = TONES.includes(b.tone) ? b.tone : 'neutral';
  return {
    label: str(b, 'label', { required: true, max: 60, label: 'Status name' }), tone,
    stage: Math.round(num(b, 'stage', { min: -1, max: 4, label: 'Progress step' }) ?? -1),
    notify: b.notify ? 1 : 0,
    // Built-in statuses keep their meaning; "created" and "delivered" are always available.
    active: before && ['created', 'delivered'].includes(before.key) ? 1 : b.active === false ? 0 : 1,
    is_final: before?.system ? before.is_final : b.is_final ? 1 : 0,
    bucket: before?.system ? before.bucket : str(b, 'bucket', { label: 'Dashboard group' }) || 'processing',
    sort: Math.round(num(b, 'sort', { min: 0, max: 100000, label: 'Order' }) ?? before?.sort ?? 999),
  };
}
admin('POST', '/statuses', 'settings', async ({ req, user }) => {
  const row = statusRow(await readJson(req));
  const key = row.label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);
  if (!key || get('SELECT 1 FROM statuses WHERE key = ?', key)) throw new HttpError(409, 'A status with this name already exists.');
  insert('statuses', { key, ...row });
  audit(user, 'Status created', 'settings', null, row.label);
  return { key };
});
admin('PUT', '/statuses/:key', 'settings', async ({ req, params, user }) => {
  const before = mustGet(get('SELECT * FROM statuses WHERE key = ?', params.key), 'Status');
  const row = statusRow(await readJson(req), before);
  run(`UPDATE statuses SET ${Object.keys(row).map((k) => `${k} = ?`).join(', ')} WHERE key = ?`, ...Object.values(row), before.key);
  const [a, b] = diff(before, row);
  if (b) audit(user, 'Status edited', 'settings', null, row.label, a, b);
  return { ok: true };
});
admin('DELETE', '/statuses/:key', 'settings', ({ params, user }) => {
  const s = mustGet(get('SELECT * FROM statuses WHERE key = ?', params.key), 'Status');
  if (s.system) throw new HttpError(409, 'Built-in statuses cannot be deleted. Switch them off instead.');
  if (get('SELECT 1 FROM packages WHERE status = ? UNION SELECT 1 FROM events WHERE status = ?', s.key, s.key)) throw new HttpError(409, 'This status is used in shipment history. Switch it off instead.');
  run('DELETE FROM statuses WHERE key = ?', s.key);
  audit(user, 'Status deleted', 'settings', null, s.label);
  return { ok: true };
});
