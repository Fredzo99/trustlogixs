// Locations, branches, vehicles and employees.
import { audit, diff } from '../audit.js';
import { checkPolicy, hashPassword } from '../auth.js';
import { all, get, insert, now, run, update } from '../db.js';
import { locate, search } from '../geo.js';
import { HttpError, email, num, readJson, str } from '../http.js';
import { ROLES } from '../permissions.js';
import { admin, mustGet } from './core.js';

export const LOCATION_TYPES = {
  office: 'Office', warehouse: 'Warehouse', hub: 'Sorting hub', airport: 'Airport',
  port: 'Sea port', rail: 'Rail terminal', address: 'Customer address',
};
export const VEHICLE_TYPES = { van: 'Van', truck: 'Truck', motorcycle: 'Motorcycle', car: 'Car', trailer: 'Trailer', other: 'Other' };
export const VEHICLE_STATUSES = { active: 'In service', maintenance: 'In maintenance', retired: 'Retired' };

const optional = (table, value, label, where = '1 = 1') => {
  if (value === undefined || value === null || value === '') return null;
  return mustGet(get(`SELECT id FROM ${table} WHERE id = ? AND ${where}`, Number(value)), label).id;
};

/** Standard create / edit / delete with audit for a simple table. */
function crud({ path, table, label, viewPerm, editPerm, list, row, labelOf, inUse }) {
  admin('GET', path, viewPerm, list);
  admin('POST', path, editPerm, async ({ req, user }) => {
    const data = await row(await readJson(req));
    const id = insert(table, { ...data, created_at: now() });
    audit(user, `${label} created`, table, id, labelOf(data));
    return { id };
  });
  admin('PUT', `${path}/:id`, editPerm, async ({ req, params, user }) => {
    const before = mustGet(get(`SELECT * FROM ${table} WHERE id = ?`, Number(params.id)), label);
    const data = await row(await readJson(req), before);
    update(table, before.id, data);
    const [a, b] = diff(before, data);
    if (b) audit(user, `${label} edited`, table, before.id, labelOf(data), a, b);
    return { ok: true };
  });
  admin('DELETE', `${path}/:id`, editPerm, ({ params, user }) => {
    const before = mustGet(get(`SELECT * FROM ${table} WHERE id = ?`, Number(params.id)), label);
    if (inUse(before.id)) throw new HttpError(409, `This ${label.toLowerCase()} is in use, so it cannot be deleted.`);
    run(`DELETE FROM ${table} WHERE id = ?`, before.id);
    audit(user, `${label} deleted`, table, before.id, labelOf(before));
    return { ok: true };
  });
}

crud({
  path: '/locations', table: 'locations', label: 'Location', viewPerm: 'shipments.view', editPerm: 'locations.edit',
  list: () => all('SELECT * FROM locations ORDER BY name COLLATE NOCASE'),
  labelOf: (r) => r.name,
  inUse: (id) => get('SELECT 1 FROM packages WHERE origin_id = ? OR destination_id = ? OR departure_location_id = ? UNION SELECT 1 FROM shipment_stops WHERE location_id = ?', id, id, id, id),
  row: async (b, before) => {
    const type = str(b, 'type', { required: true, label: 'Type' });
    if (!Object.hasOwn(LOCATION_TYPES, type)) throw new HttpError(400, 'Unknown location type.');
    const data = {
      name: str(b, 'name', { required: true, label: 'Location name' }), type,
      address: str(b, 'address', { max: 300, label: 'Address' }),
      city: str(b, 'city', { max: 100, label: 'City' }),
      country: str(b, 'country', { max: 100, label: 'Country' }),
    };
    // A pin placed on the map wins. Otherwise keep the old point, or look the address up.
    let lat = num(b, 'lat', { min: -90, max: 90, label: 'Map pin' });
    let lng = num(b, 'lng', { min: -180, max: 180, label: 'Map pin' });
    if (lat === null || lng === null) {
      const unmoved = before && ['address', 'city', 'country'].every((k) => before[k] === data[k]);
      const point = unmoved ? before : await locate(data);
      if (!point) throw new HttpError(400, 'We could not find this place on the map. Check the address, city and country, or click the map to drop a pin.');
      ({ lat, lng } = point);
    }
    return { ...data, lat, lng };
  },
});

admin('GET', '/geocode', 'locations.edit', async ({ query }) => {
  const q = String(query.q || '').trim().slice(0, 200);
  if (!q) throw new HttpError(400, 'Type a place or address to search.');
  try {
    return await search(q);
  } catch {
    throw new HttpError(502, 'Address search is unavailable right now. Click the map to place the pin instead.');
  }
});

crud({
  path: '/branches', table: 'branches', label: 'Branch', viewPerm: 'shipments.view', editPerm: 'fleet',
  list: () => all(`SELECT b.*, (SELECT COUNT(*) FROM admins a WHERE a.branch_id = b.id AND a.active = 1) AS staff,
    (SELECT COUNT(*) FROM packages p WHERE p.branch_id = b.id) AS shipments FROM branches b ORDER BY b.name COLLATE NOCASE`),
  labelOf: (r) => r.name,
  inUse: (id) => get('SELECT 1 FROM packages WHERE branch_id = ? UNION SELECT 1 FROM admins WHERE branch_id = ? UNION SELECT 1 FROM vehicles WHERE branch_id = ?', id, id, id),
  row: (b) => ({
    name: str(b, 'name', { required: true, label: 'Branch name' }), city: str(b, 'city', { label: 'City' }),
    country: str(b, 'country', { label: 'Country' }), address: str(b, 'address', { max: 300, label: 'Address' }),
    phone: str(b, 'phone', { max: 40, label: 'Phone' }), email: email(b, 'email'),
  }),
});

crud({
  path: '/vehicles', table: 'vehicles', label: 'Vehicle', viewPerm: 'shipments.view', editPerm: 'fleet',
  list: () => all(`SELECT v.*, b.name AS branch_name, a.name AS driver_name FROM vehicles v
    LEFT JOIN branches b ON b.id = v.branch_id LEFT JOIN admins a ON a.id = v.driver_id ORDER BY v.plate`),
  labelOf: (r) => r.plate,
  inUse: (id) => get('SELECT 1 FROM packages WHERE vehicle_id = ?', id),
  row: (b, before) => {
    const plate = str(b, 'plate', { required: true, max: 20, label: 'Registration plate' }).toUpperCase();
    if (get('SELECT 1 FROM vehicles WHERE plate = ? AND id != ?', plate, before?.id ?? 0)) throw new HttpError(409, 'A vehicle with this plate already exists.');
    const type = str(b, 'type', { label: 'Type' }) || 'van';
    const status = str(b, 'status', { label: 'Status' }) || 'active';
    if (!Object.hasOwn(VEHICLE_TYPES, type) || !Object.hasOwn(VEHICLE_STATUSES, status)) throw new HttpError(400, 'Unknown vehicle type or status.');
    return {
      plate, type, status, name: str(b, 'name', { max: 80, label: 'Name' }),
      capacity_kg: num(b, 'capacity_kg', { min: 0, max: 1e7, label: 'Capacity' }),
      branch_id: optional('branches', b.branch_id, 'Branch'),
      driver_id: optional('admins', b.driver_id, 'Driver', "role = 'driver' AND active = 1"),
    };
  },
});

/* ---------- employees ---------- */
const USER_COLUMNS = 'a.id, a.email, a.name, a.role, a.phone, a.branch_id, a.active, a.last_login_at, a.created_at';

/** Names and roles only, for assignment drop-downs. */
admin('GET', '/staff-options', 'shipments.edit', () => all('SELECT id, name, email, role, branch_id FROM admins WHERE active = 1 ORDER BY name'));

admin('GET', '/users', 'employees.view', () => all(`SELECT ${USER_COLUMNS}, b.name AS branch_name,
  (SELECT COUNT(*) FROM packages p LEFT JOIN statuses s ON s.key = p.status WHERE (p.assigned_to = a.id OR p.driver_id = a.id) AND COALESCE(s.is_final,0) = 0) AS active_shipments
  FROM admins a LEFT JOIN branches b ON b.id = a.branch_id ORDER BY a.active DESC, a.name COLLATE NOCASE`));

function userRow(body, before) {
  const role = str(body, 'role', { required: true, label: 'Role' });
  if (!Object.hasOwn(ROLES, role)) throw new HttpError(400, 'Unknown role.');
  const address = email(body, 'email', { required: true }).toLowerCase();
  if (get('SELECT 1 FROM admins WHERE email = ? AND id != ?', address, before?.id ?? 0)) throw new HttpError(409, 'Another employee already uses this email.');
  const branch = optional('branches', body.branch_id, 'Branch');
  if (role === 'branch_manager' && !branch) throw new HttpError(400, 'A branch manager needs a branch.');
  return { name: str(body, 'name', { required: true, label: 'Name' }), email: address, role, phone: str(body, 'phone', { max: 40, label: 'Phone' }), branch_id: branch };
}

admin('POST', '/users', 'employees.edit', async ({ req, user }) => {
  const body = await readJson(req);
  const row = userRow(body);
  checkPolicy(String(body.password || ''));
  const id = insert('admins', { ...row, password_hash: hashPassword(String(body.password)), created_at: now() });
  audit(user, 'Employee added', 'user', id, row.name, '', { role: ROLES[row.role] });
  return { id };
});

admin('PUT', '/users/:id', 'employees.edit', async ({ req, params, user }) => {
  const before = mustGet(get('SELECT * FROM admins WHERE id = ?', Number(params.id)), 'Employee');
  const body = await readJson(req);
  const row = userRow(body, before);
  row.active = body.active === false || body.active === '0' ? 0 : 1;
  if (before.id === user.id && (!row.active || row.role !== before.role)) throw new HttpError(409, 'You cannot change your own role or deactivate yourself.');
  const losesAdmin = before.role === 'super_admin' && before.active && (row.role !== 'super_admin' || !row.active);
  if (losesAdmin && !get("SELECT 1 FROM admins WHERE role = 'super_admin' AND active = 1 AND id != ?", before.id)) throw new HttpError(409, 'At least one active super administrator is required.');
  const change = { ...row };
  if (body.password) { checkPolicy(String(body.password)); change.password_hash = hashPassword(String(body.password)); }
  update('admins', before.id, change);
  if (!row.active || body.password || row.role !== before.role) run('DELETE FROM sessions WHERE admin_id = ? AND ? != ?', before.id, before.id, user.id);
  const [a, b] = diff(before, row);
  audit(user, body.password ? 'Employee password reset' : 'Employee edited', 'user', before.id, row.name, a, b);
  return { ok: true };
});
