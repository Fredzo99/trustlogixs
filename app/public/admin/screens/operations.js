/* Locations, employees, branches and vehicles. */
import { api, badge, fmtTime, h, place } from '/app-static/shared/common.js';
import { pin } from '/app-static/shared/map.js';
import { btn, busy, can, card, field, locationDialog, modal, newMap, onSubmit, pageHead, state, submit, table, toast } from '../ui.js';

const remove = (url, name, reload) => btn('Delete', (e) => {
  if (confirm(`Delete ${name}?`)) busy(e.target, async () => { await api(url, { method: 'DELETE' }); toast('Deleted'); await reload(); });
}, 'btn btn--danger btn--sm');

/** Create / edit dialog for a simple record. */
function formDialog(title, url, record, fields, done) {
  modal(record ? `Edit ${title}` : `New ${title}`, (close) => h('form', {
    class: 'grid',
    onsubmit: onSubmit(async (data) => {
      await api(record ? `${url}/${record.id}` : url, { method: record ? 'PUT' : 'POST', body: data });
      close(); toast('Saved'); await done();
    }),
  }, fields, h('div', { class: 'field field--wide actions' }, submit('Save'))));
}

export async function locations(ctx) {
  const L = window.L;
  const mapEl = h('div', { class: 'map' });
  const body = h('div', {});
  const edit = can('locations.edit');
  ctx.view.replaceChildren(
    pageHead('Locations', edit && btn('+ New location', () => locationDialog(null, () => load()), 'btn btn--red')),
    card(null, mapEl), card(null, body));
  const map = newMap(mapEl);
  const layer = L.layerGroup().addTo(map);
  async function load() {
    const list = await api('/api/admin/locations');
    layer.clearLayers();
    for (const l of list) L.marker([l.lat, l.lng], { icon: pin('origin'), title: l.name }).bindPopup(h('div', {}, h('strong', {}, l.name), h('div', {}, place(l.city, l.country)))).addTo(layer);
    if (list.length) map.fitBounds(L.latLngBounds(list.map((l) => [l.lat, l.lng])), { padding: [40, 40], maxZoom: 11 });
    body.replaceChildren(table(['Name', 'Type', 'City / country', 'Actions'], list.map((l) => [
      h('strong', {}, l.name), state.me.locationTypes[l.type] || l.type, place(l.city, l.country) || '—',
      edit ? h('span', { class: 'rowactions' }, btn('Edit', () => locationDialog(l, () => load())), remove(`/api/admin/locations/${l.id}`, l.name, load)) : '—',
    ]), { message: 'No locations yet. Add your offices, hubs, ports and delivery points.' }));
  }
  await load();
}

export async function team(ctx) {
  const body = h('div', {});
  const edit = can('employees.edit');
  let branches = [];

  const userDialog = (u) => formDialog('employee', '/api/admin/users', u, [
    field('Full name', 'name', { required: true, value: u?.name }),
    field('Email (sign-in)', 'email', { type: 'email', required: true, value: u?.email }),
    field('Phone', 'phone', { value: u?.phone }),
    field('Role', 'role', { required: true, value: u?.role || 'shipment_manager', options: Object.entries(state.me.roles) }),
    field('Branch', 'branch_id', { value: u?.branch_id ?? '', options: [['', '— none —'], ...branches.map((b) => [b.id, b.name])], hint: 'Required for branch managers.' }),
    field(u ? 'New password (leave blank to keep)' : 'Temporary password', 'password', { type: 'password', required: !u, autocomplete: 'new-password', hint: `At least ${state.me.passwordMin} characters.` }),
    u && field('Account', 'active', { value: String(u.active), options: [['1', 'Active'], ['0', 'Deactivated']] }),
  ], load);

  async function load() {
    const [users, list] = await Promise.all([api('/api/admin/users'), api('/api/admin/branches')]);
    branches = list;
    body.replaceChildren(table(['Name', 'Role', 'Branch', 'Open shipments', 'Last sign-in', 'Status', 'Actions'], users.map((u) => [
      h('div', {}, h('strong', {}, u.name || u.email), h('div', { class: 'hint' }, u.email)), state.me.roles[u.role] || u.role, u.branch_name || '—',
      String(u.active_shipments), fmtTime(u.last_login_at) || 'Never', badge(u.active ? 'good' : 'neutral', u.active ? 'Active' : 'Deactivated'),
      edit ? btn('Edit', () => userDialog(u)) : '—',
    ])));
  }

  const MATRIX = [
    ['Super Administrator', 'Everything, including employees and settings'],
    ['Operations Manager', 'All operations, reports and audit log; no settings or employee changes'],
    ['Shipment Manager', 'Shipments, tracking, customers, locations, email and documents'],
    ['Customer Support', 'View shipments, manage customers, send email'],
    ['Branch Manager', 'Only their branch’s shipments, with invoices and reports'],
    ['Driver', 'Only shipments assigned to them: update status, share GPS, proof of delivery'],
  ];
  ctx.view.replaceChildren(
    pageHead('Employees', edit && btn('+ Add employee', () => userDialog(null), 'btn btn--red')),
    card(null, body), card('What each role can do', table(['Role', 'Access'], MATRIX)));
  await load();
}

export async function fleet(ctx) {
  const branchBody = h('div', {});
  const vehicleBody = h('div', {});
  let branches = []; let drivers = [];
  const edit = can('fleet');

  const branchDialog = (b) => formDialog('branch', '/api/admin/branches', b, [
    field('Branch name', 'name', { required: true, value: b?.name }), field('Phone', 'phone', { value: b?.phone }),
    field('Address', 'address', { value: b?.address, wide: true }), field('City', 'city', { value: b?.city }),
    field('Country', 'country', { value: b?.country }), field('Email', 'email', { type: 'email', value: b?.email }),
  ], load);
  const vehicleDialog = (v) => formDialog('vehicle', '/api/admin/vehicles', v, [
    field('Registration plate', 'plate', { required: true, value: v?.plate }), field('Name / model', 'name', { value: v?.name }),
    field('Type', 'type', { value: v?.type || 'van', options: Object.entries(state.me.vehicleTypes) }),
    field('Capacity (kg)', 'capacity_kg', { type: 'number', min: 0, step: 'any', value: v?.capacity_kg }),
    field('Branch', 'branch_id', { value: v?.branch_id ?? '', options: [['', '— none —'], ...branches.map((b) => [b.id, b.name])] }),
    field('Usual driver', 'driver_id', { value: v?.driver_id ?? '', options: [['', '— none —'], ...drivers.map((d) => [d.id, d.name])] }),
    field('Status', 'status', { value: v?.status || 'active', options: Object.entries(state.me.vehicleStatuses) }),
  ], load);

  async function load() {
    const [b, v, users] = await Promise.all([api('/api/admin/branches'), api('/api/admin/vehicles'), api('/api/admin/users')]);
    branches = b; drivers = users.filter((u) => u.role === 'driver' && u.active);
    const actions = (dialog, url, name) => (edit ? h('span', { class: 'rowactions' }, btn('Edit', dialog), remove(url, name, load)) : '—');
    branchBody.replaceChildren(table(['Branch', 'City / country', 'Contact', 'Staff', 'Shipments', 'Actions'], b.map((x) => [
      h('strong', {}, x.name), place(x.city, x.country) || '—', place(x.phone, x.email) || '—', String(x.staff), String(x.shipments),
      actions(() => branchDialog(x), `/api/admin/branches/${x.id}`, x.name),
    ]), { message: 'No branches yet.' }));
    vehicleBody.replaceChildren(table(['Plate', 'Type', 'Capacity', 'Branch', 'Driver', 'Status', 'Actions'], v.map((x) => [
      h('div', {}, h('strong', {}, x.plate), h('div', { class: 'hint' }, x.name)), state.me.vehicleTypes[x.type], x.capacity_kg ? `${x.capacity_kg} kg` : '—',
      x.branch_name || '—', x.driver_name || '—', badge(x.status === 'active' ? 'good' : 'warn', state.me.vehicleStatuses[x.status]),
      actions(() => vehicleDialog(x), `/api/admin/vehicles/${x.id}`, x.plate),
    ]), { message: 'No vehicles yet.' }));
  }
  ctx.view.replaceChildren(
    pageHead('Branches & vehicles', edit && btn('+ Branch', () => branchDialog(null), 'btn btn--ghost'), edit && btn('+ Vehicle', () => vehicleDialog(null), 'btn btn--red')),
    card('Branches', branchBody), card('Vehicles', vehicleBody));
  await load();
}
