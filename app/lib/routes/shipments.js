import { audit, diff } from '../audit.js';
import { config } from '../config.js';
import { all, get, insert, now, run, transaction, update } from '../db.js';
import { DOC_KINDS, deleteDocument, readUpload, removeFiles, sendDocument, storeDocument } from '../files.js';
import { locate } from '../geo.js';
import { HttpError, num, rateLimit, readJson, str } from '../http.js';
import { publish } from '../live.js';
import { emailRows, notifyShipment, trackUrl } from '../mail.js';
import * as pdf from '../pdf.js';
import { DRIVER_STATUSES, can, need } from '../permissions.js';
import { CATEGORIES, methodLabel, setting, statusInfo } from '../settings.js';
import * as S from '../shipments.js';
import { contactRow, findDuplicate } from './customers.js';
import { admin, broadcast, mustGet } from './core.js';

const MONEY = ['declared_value_cents', 'shipping_cost_cents', 'insurance_value_cents'];

export function present(p, user) {
  const out = {
    ...p, status_label: p.status_label || p.status, method_label: methodLabel(p.service), category_label: CATEGORIES[p.category] || p.category,
    live: S.isLive(p), track_url: trackUrl(p.tracking_number), driver_url: `${config.appUrl}/drive/${p.driver_token}`,
  };
  delete out.driver_token;
  if (user.role === 'driver') for (const k of [...MONEY, 'internal_notes', 'insurance_provider', 'sender_email', 'receiver_email']) delete out[k];
  // Only people who may operate the shipment get the link that can move it on the map.
  if (!can(user, 'tracking.update')) delete out.driver_url;
  return out;
}

/* ---------- input ---------- */
const date = (body, key, label) => {
  const v = str(body, key, { max: 10, label });
  if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new HttpError(400, `${label} must be a date.`);
  return v;
};
const cents = (body, key, label) => {
  const v = num(body, key, { min: 0, max: 1e11, label });
  return v === null ? null : Math.round(v * 100);
};
function ref(table, value, label, { required = false, where = '1 = 1' } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw new HttpError(400, `Choose ${label}.`);
    return null;
  }
  const row = get(`SELECT id FROM ${table} WHERE id = ? AND ${where}`, Number(value));
  if (!row) throw new HttpError(400, `Choose a valid ${label.replace(/^(a|an) /, '')}.`);
  return row.id;
}

/** An existing customer id, or details for a new one. Never creates a second record for the same email. */
function resolveContact(body, key, label, required, user) {
  const fresh = body[`new_${key}`];
  if (fresh && typeof fresh === 'object' && Object.values(fresh).some((v) => String(v).trim())) {
    const row = contactRow(fresh, `${label} `);
    const existing = findDuplicate(row.email);
    if (existing) {
      if (existing.name.toLowerCase() === row.name.toLowerCase()) return existing.id;
      throw new HttpError(409, `${row.email} already belongs to the customer "${existing.name}". Select them from the list.`);
    }
    const id = insert('contacts', { ...row, created_at: now() });
    audit(user, 'Customer created', 'customer', id, row.name);
    return id;
  }
  return ref('contacts', body[`${key}_id`], `a ${label.toLowerCase()}`, { required });
}

function readItems(body) {
  if (body.items === undefined) return null;
  if (!Array.isArray(body.items) || body.items.length > 100) throw new HttpError(400, 'Invalid package list.');
  return body.items.map((i) => ({
    description: str(i, 'description', { max: 200, label: 'Package description' }),
    quantity: Math.round(num(i, 'quantity', { min: 1, max: 100000, label: 'Quantity' }) ?? 1),
    weight_kg: num(i, 'weight_kg', { min: 0, max: 1e7, label: 'Weight' }),
    length_cm: num(i, 'length_cm', { min: 0, max: 1e6, label: 'Length' }),
    width_cm: num(i, 'width_cm', { min: 0, max: 1e6, label: 'Width' }),
    height_cm: num(i, 'height_cm', { min: 0, max: 1e6, label: 'Height' }),
  }));
}

function readShipment(body, draft, user) {
  const service = str(body, 'service', { required: true, label: 'Shipping method' });
  if (!setting('shipment').methods.some((m) => m.key === service)) throw new HttpError(400, 'Unknown shipping method.');
  const category = str(body, 'category', { label: 'Category' }) || 'packages';
  if (!Object.hasOwn(CATEGORIES, category)) throw new HttpError(400, 'Unknown category.');
  const required = !draft;
  const items = readItems(body);
  const fields = {
    service, category,
    reference: str(body, 'reference', { max: 60, label: 'Reference' }),
    description: str(body, 'description', { max: 1000, label: 'Description' }),
    internal_notes: str(body, 'internal_notes', { max: 2000, label: 'Internal notes' }),
    pieces: Math.round(num(body, 'pieces', { min: 1, max: 100000, label: 'Number of packages' }) ?? 1),
    weight_kg: num(body, 'weight_kg', { min: 0, max: 1e7, label: 'Weight' }),
    length_cm: num(body, 'length_cm', { min: 0, max: 1e6, label: 'Length' }),
    width_cm: num(body, 'width_cm', { min: 0, max: 1e6, label: 'Width' }),
    height_cm: num(body, 'height_cm', { min: 0, max: 1e6, label: 'Height' }),
    declared_value_cents: cents(body, 'declared_value', 'Declared value'),
    shipping_cost_cents: cents(body, 'shipping_cost', 'Shipping cost'),
    insured: body.insured && body.insured !== 'false' ? 1 : 0,
    insurance_provider: str(body, 'insurance_provider', { label: 'Insurance provider' }),
    insurance_value_cents: cents(body, 'insurance_value', 'Insured amount'),
    est_departure: date(body, 'est_departure', 'Estimated departure'),
    eta: date(body, 'eta', 'Estimated delivery'),
    sender_id: resolveContact(body, 'sender', 'Sender', required, user),
    receiver_id: resolveContact(body, 'receiver', 'Receiver', required, user),
    origin_id: ref('locations', body.origin_id, 'an origin location', { required }),
    destination_id: ref('locations', body.destination_id, 'a destination location', { required }),
    departure_location_id: ref('locations', body.departure_location_id, 'a departure location'),
  };
  if (items?.length) {
    fields.pieces = items.reduce((n, i) => n + i.quantity, 0);
    if (items.some((i) => i.weight_kg !== null)) fields.weight_kg = Math.round(items.reduce((n, i) => n + (i.weight_kg || 0) * i.quantity, 0) * 1000) / 1000;
  }
  const stops = body.stops === undefined ? null : [].concat(body.stops).filter(Boolean).slice(0, 20).map((s) => ref('locations', s, 'a transit location'));
  return { fields, items, stops };
}

function readAssignment(body) {
  const out = {};
  if (body.branch_id !== undefined) out.branch_id = ref('branches', body.branch_id, 'a branch');
  if (body.assigned_to !== undefined) out.assigned_to = ref('admins', body.assigned_to, 'an employee', { where: 'active = 1' });
  if (body.driver_id !== undefined) out.driver_id = ref('admins', body.driver_id, 'a driver', { where: "active = 1 AND role = 'driver'" });
  if (body.vehicle_id !== undefined) out.vehicle_id = ref('vehicles', body.vehicle_id, 'a vehicle');
  return out;
}

function saveChildren(id, items, stops) {
  if (items) {
    run('DELETE FROM shipment_items WHERE package_id = ?', id);
    for (const item of items) insert('shipment_items', { package_id: id, ...item });
  }
  if (stops) {
    run('DELETE FROM shipment_stops WHERE package_id = ?', id);
    stops.forEach((location_id, sort) => insert('shipment_stops', { package_id: id, location_id, sort }));
  }
}

function registerEvent(id, user) {
  const p = S.findPackage(id);
  S.addEvent(id, { status: 'created', place: p.origin_name || '', lat: p.origin_lat, lng: p.origin_lng, user });
}

/** Date pickers only give whole minutes: a time in the current minute means "now", so it sorts after earlier updates. */
function pastTime(value, label) {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || parsed > Date.now() + 10 * 60_000) throw new HttpError(400, `${label} cannot be in the future.`);
  return parsed >= Math.floor(Date.now() / 60_000) * 60_000 ? undefined : new Date(parsed).toISOString();
}

const shouldNotify = (body) => (body.notify === undefined ? setting('email').auto_enabled : Boolean(body.notify));

/* ---------- list, detail, create, edit ---------- */
admin('GET', '/shipments', 'shipments.view', ({ user, query }) => {
  const page = Math.max(1, Number(query.page) || 1);
  const size = Math.min(100, Math.max(5, Number(query.size) || 25));
  const out = S.listPackages(user, query, { page, size, sort: query.sort, dir: query.dir });
  return { ...out, rows: out.rows.map((p) => present(p, user)) };
});

admin('GET', '/shipments/:id', 'shipments.view', ({ user, params }) => {
  const p = S.findScoped(user, params.id);
  const driver = user.role === 'driver';
  return {
    ...present(p, user),
    events: S.events(p.id).map((e) => ({ ...e, label: statusInfo(e.status).label, internal_note: driver ? '' : e.internal_note })),
    items: S.items(p.id), stops: S.stops(p.id), route: S.routeStops(p), trail: S.trail(p.id),
    documents: all(`SELECT id, kind, name, mime, size, customer_visible, uploader_name, created_at FROM documents
      WHERE package_id = ? AND kind != 'email' ${driver ? "AND kind IN ('pod_photo','signature','package')" : ''} ORDER BY id DESC`, p.id),
    pod: get('SELECT * FROM pod WHERE package_id = ?', p.id) || null,
    emails: can(user, 'comms') ? emailRows('e.package_id = ?', [p.id], 100) : [],
    invoices: can(user, 'invoices') ? all('SELECT id, number, total_cents, currency, status, issued_at FROM invoices WHERE package_id = ? ORDER BY id DESC', p.id) : [],
    activity: can(user, 'audit') ? all("SELECT admin_name, action, label, created_at FROM audit_log WHERE entity = 'shipment' AND entity_id = ? ORDER BY id DESC LIMIT 50", p.id) : [],
  };
});

admin('POST', '/shipments', 'shipments.edit', async ({ req, user }) => {
  const body = await readJson(req);
  const draft = Boolean(body.draft);
  const id = transaction(() => {
    const { fields, items, stops } = readShipment(body, draft, user);
    const assignment = readAssignment(body);
    if (user.role === 'branch_manager') assignment.branch_id = user.branch_id;
    if (!fields.eta) {
      const days = setting('shipment').methods.find((m) => m.key === fields.service)?.days;
      if (days) fields.eta = new Date((Date.parse(fields.est_departure) || Date.now()) + days * 86_400_000).toISOString().slice(0, 10);
    }
    const at = now();
    const newId = insert('packages', {
      ...fields, ...assignment, tracking_number: S.newTrackingNumber(), driver_token: S.newDriverToken(),
      is_draft: draft ? 1 : 0, status: 'created', created_by: user.id, created_at: at, updated_at: at,
    });
    saveChildren(newId, items, stops);
    if (!draft) registerEvent(newId, user);
    return newId;
  });
  const pkg = S.findPackage(id);
  audit(user, draft ? 'Draft saved' : 'Shipment created', 'shipment', id, pkg.tracking_number);
  const emails = !draft && shouldNotify(body) ? await notifyShipment(pkg, 'created', { user }) : [];
  broadcast(id);
  return { id, tracking_number: pkg.tracking_number, emails };
});

/** Edits a shipment. Sending draft:false on a draft publishes it. */
admin('PUT', '/shipments/:id', 'shipments.edit', async ({ req, params, user }) => {
  const before = S.findScoped(user, params.id);
  const body = await readJson(req);
  const draft = Boolean(before.is_draft) && Boolean(body.draft);
  const publishing = Boolean(before.is_draft) && !draft;
  transaction(() => {
    const { fields, items, stops } = readShipment(body, draft, user);
    const assignment = readAssignment(body);
    if (user.role === 'branch_manager') assignment.branch_id = user.branch_id;
    update('packages', before.id, { ...fields, ...assignment, is_draft: draft ? 1 : 0, updated_at: now() });
    saveChildren(before.id, items, stops);
    if (publishing) registerEvent(before.id, user);
    const [a, b] = diff(before, { ...fields, ...assignment });
    audit(user, publishing ? 'Draft published' : 'Shipment edited', 'shipment', before.id, before.tracking_number, a, b);
  });
  const emails = publishing && shouldNotify(body) ? await notifyShipment(S.findPackage(before.id), 'created', { user }) : [];
  broadcast(before.id);
  return { id: before.id, emails };
});

admin('PUT', '/shipments/:id/assignment', 'shipments.edit', async ({ req, params, user }) => {
  const before = S.findScoped(user, params.id);
  const change = readAssignment(await readJson(req));
  if (user.role === 'branch_manager') delete change.branch_id;
  if (Object.keys(change).length) {
    update('packages', before.id, { ...change, updated_at: now() });
    const [a, b] = diff(before, change);
    if (b) audit(user, 'Employee assigned', 'shipment', before.id, before.tracking_number, a, b);
  }
  broadcast(before.id);
  return { ok: true };
});

function destroy(p, user) {
  const docs = all('SELECT stored FROM documents WHERE package_id = ?', p.id);
  run('DELETE FROM packages WHERE id = ?', p.id);
  removeFiles(docs);
  audit(user, 'Shipment deleted', 'shipment', p.id, p.tracking_number, { status: p.status, sender: p.sender_name, receiver: p.receiver_name });
  publish('admin', { type: 'shipment', id: p.id });
}
admin('DELETE', '/shipments/:id', 'shipments.delete', ({ params, user }) => { destroy(S.findScoped(user, params.id), user); return { ok: true }; });

/* ---------- tracking updates ---------- */
async function applyUpdate(p, body, user) {
  if (p.is_draft) throw new HttpError(409, 'Publish this draft before adding tracking updates.');
  const status = str(body, 'status', { required: true, label: 'Status' });
  const info = get('SELECT * FROM statuses WHERE key = ? AND active = 1', status);
  if (!info) throw new HttpError(400, 'Unknown status.');
  if (user.role === 'driver' && !DRIVER_STATUSES.includes(status)) throw new HttpError(403, 'Drivers cannot set this status.');
  let place = str(body, 'place', { label: 'Current location' });
  let lat = num(body, 'lat', { min: -90, max: 90, label: 'Latitude' });
  let lng = num(body, 'lng', { min: -180, max: 180, label: 'Longitude' });
  if ((lat === null) !== (lng === null)) throw new HttpError(400, 'Give both latitude and longitude, or neither.');
  // A place that was only typed is looked up so the package marker can move there.
  let found = null;
  const typed = place && lat === null && !body.location_id;
  if (typed) {
    found = await locate({ address: place });
    if (found) ({ lat, lng } = found);
  }
  if (body.location_id) {
    const loc = get('SELECT * FROM locations WHERE id = ?', ref('locations', body.location_id, 'a location'));
    place ||= [loc.name, loc.city].filter(Boolean).join(', ');
    if (lat === null) ({ lat, lng } = loc);
  }
  if (status === 'delivered' && lat === null) { lat = p.destination_lat; lng = p.destination_lng; place ||= p.destination_name; }
  const eventAt = pastTime(body.event_at, 'The update date and time');
  const documentId = body.document_id ? ref('documents', body.document_id, 'an attachment', { where: `package_id = ${p.id}` }) : null;
  const event = transaction(() => {
    const e = S.addEvent(p.id, {
      status, place, lat, lng, event_at: eventAt, user, document_id: documentId,
      note: str(body, 'note', { max: 500, label: 'Customer note' }),
      internal_note: user.role === 'driver' ? '' : str(body, 'internal_note', { max: 1000, label: 'Internal note' }),
      eta: user.role === 'driver' ? '' : date(body, 'eta', 'Estimated delivery'),
    });
    audit(user, 'Tracking status changed', 'shipment', p.id, p.tracking_number, { status: statusInfo(p.status).label }, { status: info.label, location: place });
    return e;
  });
  const send = body.notify === undefined ? setting('email').auto_enabled && Boolean(info.notify) : Boolean(body.notify);
  const emails = send ? await notifyShipment(S.findPackage(p.id), 'update', { event, user }) : [];
  broadcast(p.id);
  return { ok: true, event_id: event.id, emails, map: typed ? { found: found?.label || '' } : null };
}
admin('POST', '/shipments/:id/events', 'tracking.update', async ({ req, params, user }) => applyUpdate(S.findScoped(user, params.id), await readJson(req), user));

/* ---------- bulk actions ---------- */
admin('POST', '/shipments/bulk', 'shipments.view', async ({ req, user }) => {
  const body = await readJson(req);
  const ids = [].concat(body.ids || []).map(Number).filter(Number.isInteger);
  if (!ids.length || ids.length > 100) throw new HttpError(400, 'Select between 1 and 100 shipments.');
  const targets = ids.map((id) => S.findScoped(user, id));
  const results = { done: 0, skipped: [], emails: [] };
  if (body.action === 'delete') {
    need(user, 'shipments.delete');
    for (const p of targets) { destroy(p, user); results.done++; }
  } else if (body.action === 'status') {
    need(user, 'tracking.update');
    for (const p of targets) {
      try {
        const out = await applyUpdate(p, { status: body.status, note: body.note, notify: body.notify }, user);
        results.done++; results.emails.push(...out.emails);
      } catch (e) {
        if (!(e instanceof HttpError)) throw e;
        results.skipped.push(`${p.tracking_number}: ${e.message}`);
      }
    }
  } else if (body.action === 'assign') {
    need(user, 'shipments.edit');
    const change = readAssignment({ driver_id: body.driver_id });
    for (const p of targets) {
      update('packages', p.id, { ...change, updated_at: now() });
      audit(user, 'Employee assigned', 'shipment', p.id, p.tracking_number, { driver_id: p.driver_id }, change);
      broadcast(p.id); results.done++;
    }
  } else throw new HttpError(400, 'Unknown bulk action.');
  return results;
});

/* ---------- email shortcuts and driver link ---------- */
admin('POST', '/shipments/:id/notify', 'comms', async ({ params, user }) => {
  rateLimit('notify', 60, 60_000);
  const p = S.findScoped(user, params.id);
  if (p.is_draft) throw new HttpError(409, 'Publish this draft first.');
  const emails = await notifyShipment(p, 'created', { user, which: 'both' });
  if (!emails.length) throw new HttpError(400, 'Neither the sender nor the receiver has an email address.');
  audit(user, 'Customer email sent', 'shipment', p.id, p.tracking_number, '', 'Tracking number re-sent');
  return { emails };
});
admin('POST', '/shipments/:id/driver-link', 'tracking.update', ({ params, user }) => {
  const p = S.findScoped(user, params.id);
  update('packages', p.id, { driver_token: S.newDriverToken(), gps_at: null, updated_at: now() });
  audit(user, 'Driver link replaced', 'shipment', p.id, p.tracking_number);
  broadcast(p.id);
  return { ok: true };
});

/* ---------- documents and proof of delivery ---------- */
const DRIVER_KINDS = ['pod_photo', 'signature'];
admin('POST', '/shipments/:id/documents', 'tracking.update', async ({ req, params, query, user }) => {
  const p = S.findScoped(user, params.id);
  const kind = query.kind || 'attachment';
  if (!DRIVER_KINDS.includes(kind)) need(user, 'documents');
  const doc = storeDocument(await readUpload(req), { name: query.name, kind, packageId: p.id, visible: user.role !== 'driver' && query.visible === '1', user });
  audit(user, 'Document uploaded', 'shipment', p.id, p.tracking_number, '', `${DOC_KINDS[kind]}: ${doc.name}`);
  broadcast(p.id);
  return doc;
});

function scopedDocument(user, id) {
  const doc = mustGet(get('SELECT * FROM documents WHERE id = ?', Number(id)), 'Document');
  if (doc.package_id) S.findScoped(user, doc.package_id);
  else if (doc.kind !== 'logo') need(user, 'comms');
  if (user.role === 'driver' && !['pod_photo', 'signature', 'package'].includes(doc.kind)) throw new HttpError(403, 'Your role does not allow this.');
  return doc;
}
admin('GET', '/documents/:id', null, ({ res, params, user }) => { sendDocument(res, scopedDocument(user, params.id)); });
admin('PUT', '/documents/:id', 'documents', async ({ req, params, user }) => {
  const doc = scopedDocument(user, params.id);
  update('documents', doc.id, { customer_visible: (await readJson(req)).customer_visible ? 1 : 0 });
  audit(user, 'Document visibility changed', 'shipment', doc.package_id, doc.name);
  if (doc.package_id) broadcast(doc.package_id);
  return { ok: true };
});
admin('DELETE', '/documents/:id', 'documents', ({ params, user }) => {
  const doc = scopedDocument(user, params.id);
  deleteDocument(doc);
  audit(user, 'Document deleted', 'shipment', doc.package_id, doc.name);
  if (doc.package_id) broadcast(doc.package_id);
  return { ok: true };
});

admin('POST', '/shipments/:id/pod', 'tracking.update', async ({ req, params, user }) => {
  const p = S.findScoped(user, params.id);
  const body = await readJson(req);
  if (p.is_draft) throw new HttpError(409, 'Publish this draft first.');
  const receiver = str(body, 'receiver_name', { required: true, label: 'Receiver name' });
  const at = pastTime(body.delivered_at, 'The delivery date and time') || now();
  const doc = (id, kind) => (id ? ref('documents', id, 'a file', { where: `package_id = ${p.id} AND kind = '${kind}'` }) : null);
  const existing = get('SELECT * FROM pod WHERE package_id = ?', p.id);
  const row = {
    package_id: p.id, receiver_name: receiver, delivered_at: at,
    photo_id: doc(body.photo_id, 'pod_photo') ?? existing?.photo_id ?? null,
    signature_id: doc(body.signature_id, 'signature') ?? existing?.signature_id ?? null,
    notes: str(body, 'notes', { max: 500, label: 'Notes' }), recorded_by: user.name || user.email, created_at: now(),
  };
  run('DELETE FROM pod WHERE package_id = ?', p.id);
  insert('pod', row);
  audit(user, 'Proof of delivery recorded', 'shipment', p.id, p.tracking_number, existing ? { receiver: existing.receiver_name } : '', { receiver });
  let emails = [];
  if (p.status !== 'delivered') {
    emails = (await applyUpdate(p, { status: 'delivered', event_at: row.delivered_at, notify: body.notify }, user)).emails;
  } else broadcast(p.id);
  return { ok: true, emails };
});

/* ---------- PDFs ---------- */
admin('GET', '/shipments/:id/label.pdf', 'shipments.view', async ({ res, params, user }) => { await pdf.labels(res, [S.findScoped(user, params.id)]); });
admin('GET', '/shipments/:id/summary.pdf', 'shipments.view', ({ res, params, user }) => { pdf.summary(res, S.findScoped(user, params.id), { financial: user.role !== 'driver' }); });
admin('GET', '/labels.pdf', 'shipments.view', async ({ res, query, user }) => {
  const ids = String(query.ids || '').split(',').map(Number).filter(Boolean).slice(0, 100);
  if (!ids.length) throw new HttpError(400, 'Select at least one shipment.');
  await pdf.labels(res, ids.map((id) => S.findScoped(user, id)));
});
