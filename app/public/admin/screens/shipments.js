/* Shipment table and the create / edit form. */
import { api, fmtDate, h, place } from '/app-static/shared/common.js';
import {
  btn, busy, can, card, check, download, emailToasts, empty, fail, field, link, locationDialog, locationOptions, methodOptions,
  modal, onSubmit, openComposer, pageHead, state, statusBadge, statusOptions, submit, toast,
} from '../ui.js';

const COLUMNS = [
  ['tracking', 'Tracking ID'], ['customer', 'Customer'], ['origin', 'Origin'], ['destination', 'Destination'],
  ['method', 'Method'], ['status', 'Status'], ['created', 'Created'], ['eta', 'Est. delivery'],
];

export async function shipments(ctx) {
  const driver = state.me.role === 'driver';
  const q = { sort: 'created', dir: 'desc', page: 1, size: 25, ...Object.fromEntries(ctx.query) };
  const selected = new Set();

  const search = field('Search', 'q', { type: 'search', value: q.q, placeholder: 'Tracking no, reference, name, email' });
  const status = field('Status', 'status', {
    value: q.status || '', options: [['', 'All statuses'], ['active', 'Active (not finished)'], ...(driver ? [] : [['draft', 'Drafts']]), ...statusOptions(false)],
  });
  const method = field('Method', 'method', { value: q.method || '', options: [['', 'All methods'], ...methodOptions()] });
  const from = field('Created from', 'from', { type: 'date', value: q.from });
  const to = field('Created to', 'to', { type: 'date', value: q.to });
  const bulk = h('div', { class: 'bulk', hidden: true });
  const results = h('div', {});
  const pager = h('div', { class: 'pager' });

  const params = () => new URLSearchParams(Object.entries(q).filter(([, v]) => v !== '' && v !== undefined));
  const apply = () => {
    Object.assign(q, { page: 1, bucket: '', q: search.querySelector('input').value.trim() });
    for (const f of [status, method, from, to]) { const el = f.querySelector('select, input'); q[el.name] = el.value; }
    load().catch(fail);
  };
  let timer;
  search.querySelector('input').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(apply, 250); });
  for (const f of [status, method, from, to]) f.addEventListener('change', apply);

  async function runBulk(action, extra = {}) {
    const res = await api('/api/admin/shipments/bulk', { method: 'POST', body: { ids: [...selected], action, ...extra } });
    toast(`${res.done} shipment(s) updated`);
    if (res.skipped.length) toast(`Skipped: ${res.skipped.join('; ')}`, 'warn');
    emailToasts(res.emails);
    selected.clear();
    await load();
  }

  function renderBulk() {
    bulk.hidden = !selected.size;
    if (!selected.size) return;
    const ids = [...selected].join(',');
    bulk.replaceChildren(
      h('strong', {}, `${selected.size} selected`),
      can('tracking.update') && btn('Update status', () => modal('Update status for selected shipments', (close) => h('form', {
        class: 'grid',
        onsubmit: onSubmit(async (data) => { await runBulk('status', { status: data.status, note: data.note, notify: data.notify === 'on' }); close(); }),
      }, field('New status', 'status', { options: statusOptions(), required: true }), field('Note to customers', 'note', { wide: true, maxlength: 500 }),
      h('div', { class: 'field field--wide formfoot' }, check('Email customers', 'notify', state.me.autoEmail), submit(`Apply to ${selected.size}`))))),
      can('shipments.edit') && btn('Assign driver', (e) => busy(e.target, async () => {
        const staff = (await api('/api/admin/staff-options')).filter((s) => s.role === 'driver');
        modal('Assign a driver', (close) => h('form', {
          class: 'grid grid--one', onsubmit: onSubmit(async (data) => { await runBulk('assign', { driver_id: data.driver_id }); close(); }),
        }, field('Driver', 'driver_id', { options: [['', 'No driver'], ...staff.map((s) => [s.id, s.name])] }), h('div', {}, submit('Assign'))));
      })),
      download(`/api/admin/labels.pdf?ids=${ids}`, 'Print labels'),
      !driver && download(`/api/admin/export.csv?ids=${ids}`, 'Export CSV'),
      can('shipments.delete') && btn('Delete', (e) => {
        if (confirm(`Delete ${selected.size} shipment(s) and their history? This cannot be undone.`)) busy(e.target, () => runBulk('delete'));
      }, 'btn btn--danger btn--sm'),
    );
  }

  function actions(p) {
    const items = [
      link(`#/shipments/${p.id}`, 'View', ''),
      can('shipments.edit') && link(`#/shipments/${p.id}/edit`, p.is_draft ? 'Edit / publish' : 'Edit', ''),
      can('tracking.update') && !p.is_draft && link(`#/shipments/${p.id}?tab=tracking`, 'Update tracking', ''),
      can('comms') && btn('Send customer email', () => openComposer({ shipment: p.id }), ''),
      download(`/api/admin/shipments/${p.id}/label.pdf`, 'Print label', ''),
      download(`/api/admin/shipments/${p.id}/summary.pdf`, 'Download details', ''),
      can('shipments.delete') && btn('Delete', (e) => {
        if (confirm(`Delete shipment ${p.tracking_number}? Its history is removed and the customer link stops working.`)) {
          busy(e.target, async () => { await api(`/api/admin/shipments/${p.id}`, { method: 'DELETE' }); toast('Shipment deleted'); await load(); });
        }
      }, 'danger'),
    ];
    const menu = h('details', { class: 'menu' }, h('summary', { 'aria-label': `Actions for ${p.tracking_number}` }, 'Actions ▾'), h('div', { class: 'menu__list' }, items));
    menu.addEventListener('toggle', () => {
      if (!menu.open) return;
      for (const other of results.querySelectorAll('details.menu[open]')) if (other !== menu) other.open = false;
    });
    menu.querySelector('.menu__list').addEventListener('click', () => { menu.open = false; });
    return menu;
  }

  let seq = 0;
  async function load() {
    const mine = ++seq;
    const data = await api(`/api/admin/shipments?${params()}`);
    if (mine !== seq) return;
    const pages = Math.max(1, Math.ceil(data.total / data.size));
    if (data.page > pages) { q.page = pages; await load(); return; }
    for (const id of [...selected]) if (!data.rows.some((r) => r.id === id)) selected.delete(id);

    const all = h('input', { type: 'checkbox', 'aria-label': 'Select all on this page', checked: (data.rows.length > 0 && data.rows.every((r) => selected.has(r.id))) || null });
    all.addEventListener('change', () => {
      for (const r of data.rows) if (all.checked) selected.add(r.id); else selected.delete(r.id);
      results.querySelectorAll('tbody input[type=checkbox]').forEach((c) => { c.checked = all.checked; });
      renderBulk();
    });
    const sortHead = ([key, text]) => h('th', { scope: 'col', 'aria-sort': q.sort === key ? (q.dir === 'asc' ? 'ascending' : 'descending') : null },
      btn(`${text}${q.sort === key ? (q.dir === 'asc' ? ' ↑' : ' ↓') : ''}`, () => {
        q.dir = q.sort === key && q.dir === 'asc' ? 'desc' : 'asc';
        q.sort = key; q.page = 1; load().catch(fail);
      }, 'sort'));
    const row = (p) => {
      const box = h('input', { type: 'checkbox', 'aria-label': `Select ${p.tracking_number}`, checked: selected.has(p.id) || null });
      box.addEventListener('change', () => { if (box.checked) selected.add(p.id); else selected.delete(p.id); renderBulk(); });
      const td = (label, ...c) => h('td', { 'data-label': label }, c);
      return h('tr', {},
        td('Select', box),
        td('Tracking ID', h('a', { href: `#/shipments/${p.id}`, class: 'tracking' }, p.tracking_number), p.reference && h('div', { class: 'hint' }, p.reference)),
        td('Customer', h('div', {}, p.sender_name || '—', p.receiver_name && h('div', { class: 'hint' }, `to ${p.receiver_name}`))),
        td('Origin', place(p.origin_city || p.origin_name, p.origin_country) || '—'),
        td('Destination', place(p.destination_city || p.destination_name, p.destination_country) || '—'),
        td('Method', p.method_label),
        td('Status', h('span', {}, statusBadge(p), p.live && [' ', h('span', { class: 'badge badge--live' }, 'LIVE')])),
        td('Created', fmtDate(p.created_at)),
        td('Est. delivery', fmtDate(p.eta) || '—'),
        td('Actions', actions(p)));
    };
    results.replaceChildren(data.rows.length ? h('div', { class: 'tablewrap tablewrap--menus' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, all), COLUMNS.map(sortHead), h('th', { scope: 'col' }, 'Actions'))),
      h('tbody', {}, data.rows.map(row)))) : empty('No shipments match these filters.'));

    pager.replaceChildren(
      h('span', {}, `${data.total} shipment(s) · page ${data.page} of ${pages}`),
      field('Rows', 'size', { value: String(q.size), options: [10, 25, 50, 100].map((n) => [n, n]), onchange: (e) => { q.size = Number(e.target.value); q.page = 1; load().catch(fail); } }),
      btn('‹ Previous', () => { q.page--; load().catch(fail); }, 'btn btn--ghost btn--sm', { disabled: data.page <= 1 || null }),
      btn('Next ›', () => { q.page++; load().catch(fail); }, 'btn btn--ghost btn--sm', { disabled: data.page >= pages || null }),
    );
    renderBulk();
  }

  ctx.view.replaceChildren(
    pageHead(driver ? 'My shipments' : 'Shipments',
      !driver && btn('Export CSV', () => window.open(`/api/admin/export.csv?${params()}`, '_blank'), 'btn btn--ghost'),
      can('shipments.edit') && link('#/shipments/new', '+ New shipment', 'btn btn--red')),
    card(null, h('div', { class: 'filters' }, search, status, method, from, to),
      q.bucket && h('p', { class: 'hint' }, 'Filtered from the dashboard. Change any filter to clear it.'), bulk, results, pager),
  );
  await load();
  ctx.live(() => { if (!results.querySelector('details.menu[open]')) load().catch(fail); });
}

/* =================== create / edit =================== */
export async function shipmentForm(ctx) {
  const id = ctx.arg;
  const [customers, locations, staff, branches, vehicles, pkg] = await Promise.all([
    api('/api/admin/customers'), api('/api/admin/locations'), api('/api/admin/staff-options'),
    api('/api/admin/branches'), api('/api/admin/vehicles'), id ? api(`/api/admin/shipments/${id}`) : null,
  ]);
  const isDraft = !pkg || Boolean(pkg.is_draft);
  const dollars = (cents) => (cents === null || cents === undefined ? '' : (cents / 100).toFixed(2));
  const form = h('form', { novalidate: false });

  const person = (key, title) => {
    const select = field(`Choose ${title.toLowerCase()}`, `${key}_id`, {
      wide: true, value: pkg?.[`${key}_id`] ?? '',
      options: [['', '+ Add a new customer'], ...customers.map((c) => [c.id, `${c.name}${c.email ? ` (${c.email})` : ''}${c.status === 'suspended' ? ' [suspended]' : ''}`])],
    });
    const f = (label, n, props = {}) => field(label, `${key}.${n}`, props);
    const fresh = h('div', { class: 'grid field--wide' },
      f('Full name', 'name', { maxlength: 200 }), f('Email', 'email', { type: 'email', hint: 'The tracking number is emailed here.' }),
      f('Phone number', 'phone', { type: 'tel' }), f(key === 'receiver' ? 'Delivery address' : 'Address', 'address', { maxlength: 300 }),
      f('City', 'city'), f('State', 'state'), f('Country', 'country'));
    const sync = () => { fresh.hidden = Boolean(select.querySelector('select').value); };
    select.addEventListener('change', sync);
    sync();
    return card(title, h('div', { class: 'grid' }, select, fresh));
  };

  const locationPicker = (name, label, { required = false, value = '' } = {}) => {
    const wrap = field(label, name, { value, options: locationOptions(locations), 'data-location': '' });
    if (required) wrap.querySelector('label').append(h('span', { class: 'req' }, ' *'));
    const select = wrap.querySelector('select');
    wrap.append(btn('+ New location', () => locationDialog(null, async (newId) => {
      const l = (await api('/api/admin/locations')).find((x) => x.id === newId);
      locations.push(l);
      for (const s of form.querySelectorAll('[data-location]')) s.append(h('option', { value: l.id }, place(l.name, l.city, l.country)));
      select.value = String(newId);
    }), 'btn btn--ghost btn--sm addnew'));
    return wrap;
  };

  const stopList = h('div', { class: 'rows' });
  const addStop = (value = '') => {
    const row = h('div', { class: 'row' },
      h('select', { name: 'stop', value, 'data-location': '', 'aria-label': 'Transit location' }, locationOptions(locations).map(([v, t]) => h('option', { value: v }, t))),
      btn('Remove', () => row.remove()));
    stopList.append(row);
  };
  pkg?.stops.forEach((s) => addStop(s.id));

  const itemList = h('div', { class: 'rows' });
  const addItem = (item = {}) => {
    const input = (name, placeholder, type = 'number') => h('input', { name: `item_${name}`, type, step: 'any', min: type === 'number' ? 0 : null, placeholder, 'aria-label': placeholder, value: item[name] ?? '' });
    const row = h('div', { class: 'row row--item' }, input('description', 'Description', 'text'), input('quantity', 'Qty'), input('weight_kg', 'Weight kg'),
      input('length_cm', 'L cm'), input('width_cm', 'W cm'), input('height_cm', 'H cm'), btn('Remove', () => row.remove()));
    itemList.append(row);
  };
  pkg?.items.forEach(addItem);

  const pick = (label, name, list, render, value) => field(label, name, { value: value ?? '', options: [['', '— none —'], ...list.map((x) => [x.id, render(x)])] });

  form.append(
    h('div', { class: 'cols' }, person('sender', 'Sender'), person('receiver', 'Receiver')),
    card('Routing', h('div', { class: 'grid' },
      locationPicker('origin_id', 'Origin', { required: true, value: pkg?.origin_id }),
      locationPicker('destination_id', 'Destination', { required: true, value: pkg?.destination_id }),
      locationPicker('departure_location_id', 'Departure location (if different from origin)', { value: pkg?.departure_location_id }),
      h('div', { class: 'field' }, h('label', {}, 'Transit locations (in order)'), stopList, btn('+ Add transit stop', () => addStop(), 'btn btn--ghost btn--sm addnew')),
      field('Estimated departure', 'est_departure', { type: 'date', value: pkg?.est_departure }),
      field('Estimated delivery', 'eta', { type: 'date', value: pkg?.eta, hint: 'Left blank, it is set from the shipping method.' }),
      pkg?.delivered_at && field('Actual delivery', 'delivered_show', { value: fmtDate(pkg.delivered_at), readonly: true }),
    )),
    card('Shipment information', h('div', { class: 'grid grid--three' },
      field('Tracking number', 'tracking_show', { value: pkg?.tracking_number || 'Generated automatically', readonly: true }),
      field('Reference number', 'reference', { value: pkg?.reference, maxlength: 60 }),
      field('Creation date', 'created_show', { value: fmtDate(pkg?.created_at || new Date().toISOString()), readonly: true }),
      field('Shipping method', 'service', { options: methodOptions(), value: pkg?.service || state.me.methods[0].key, required: true }),
      field('Category', 'category', { options: Object.entries(state.me.categories), value: pkg?.category || 'packages' }),
      field('Number of packages', 'pieces', { type: 'number', min: 1, step: 1, value: pkg?.pieces ?? 1 }),
      field('Total weight (kg)', 'weight_kg', { type: 'number', min: 0, step: 'any', value: pkg?.weight_kg }),
      field('Length (cm)', 'length_cm', { type: 'number', min: 0, step: 'any', value: pkg?.length_cm }),
      field('Width (cm)', 'width_cm', { type: 'number', min: 0, step: 'any', value: pkg?.width_cm }),
      field('Height (cm)', 'height_cm', { type: 'number', min: 0, step: 'any', value: pkg?.height_cm }),
      field('Shipment description', 'description', { type: 'textarea', value: pkg?.description, wide: true, maxlength: 1000, hint: 'Shown to the customer on the tracking page.' }),
      h('div', { class: 'field field--wide' }, h('label', {}, 'Individual packages (optional; totals are calculated from these)'), itemList, btn('+ Add package line', () => addItem(), 'btn btn--ghost btn--sm addnew')),
    )),
    card(`Value and insurance (${state.me.currency})`, h('div', { class: 'grid grid--three' },
      field('Declared value', 'declared_value', { type: 'number', min: 0, step: '0.01', value: dollars(pkg?.declared_value_cents) }),
      field('Shipping cost', 'shipping_cost', { type: 'number', min: 0, step: '0.01', value: dollars(pkg?.shipping_cost_cents) }),
      h('div', { class: 'field' }, h('label', {}, 'Insurance'), check('This shipment is insured', 'insured', pkg?.insured)),
      field('Insurance provider / policy', 'insurance_provider', { value: pkg?.insurance_provider }),
      field('Insured amount', 'insurance_value', { type: 'number', min: 0, step: '0.01', value: dollars(pkg?.insurance_value_cents) }),
    )),
    card('Assignment and internal notes', h('div', { class: 'grid' },
      state.me.role === 'branch_manager' ? null : pick('Branch', 'branch_id', branches, (b) => b.name, pkg?.branch_id),
      pick('Responsible employee', 'assigned_to', staff.filter((s) => s.role !== 'driver'), (s) => s.name, pkg?.assigned_to),
      pick('Driver', 'driver_id', staff.filter((s) => s.role === 'driver'), (s) => s.name, pkg?.driver_id),
      pick('Vehicle', 'vehicle_id', vehicles.filter((v) => v.status === 'active' || v.id === pkg?.vehicle_id), (v) => `${v.plate} ${v.name}`, pkg?.vehicle_id),
      field('Internal notes', 'internal_notes', { type: 'textarea', value: pkg?.internal_notes, wide: true, maxlength: 2000, hint: 'Never shown to customers.' }),
    )),
    h('div', { class: 'formfoot' },
      isDraft ? check('Email the tracking number to the customer on publish', 'notify', state.me.autoEmail) : h('span', {}),
      h('div', { class: 'actions' },
        isDraft && submit('Save as draft', 'btn btn--ghost', { value: 'draft', formnovalidate: true }),
        submit(isDraft ? (pkg ? 'Publish shipment' : 'Create shipment') : 'Save changes', 'btn btn--red', { value: 'publish' }))),
  );

  form.addEventListener('submit', onSubmit(async (data, _, button) => {
    const draft = button?.value === 'draft';
    const body = { draft, insured: data.insured === 'on' };
    if (isDraft) body.notify = data.notify === 'on';
    for (const [k, v] of Object.entries(data)) if (!k.includes('.') && !k.startsWith('item_') && !k.endsWith('_show') && !['notify', 'insured', 'stop'].includes(k)) body[k] = v;
    for (const key of ['sender', 'receiver']) {
      if (data[`${key}_id`]) continue;
      body[`new_${key}`] = Object.fromEntries([...form.querySelectorAll(`[name^="${key}."]`)].map((el) => [el.name.slice(key.length + 1), el.value]));
    }
    body.stops = [...form.querySelectorAll('[name="stop"]')].map((s) => s.value).filter(Boolean);
    body.items = [...itemList.children].map((row) => Object.fromEntries([...row.querySelectorAll('input')].map((i) => [i.name.slice(5), i.value])))
      .filter((item) => Object.values(item).some(Boolean));
    const res = await api(id ? `/api/admin/shipments/${id}` : '/api/admin/shipments', { method: id ? 'PUT' : 'POST', body });
    toast(draft ? 'Draft saved' : id && !isDraft ? 'Shipment updated' : `Shipment published: ${res.tracking_number || pkg?.tracking_number}`);
    emailToasts(res.emails);
    location.hash = `#/shipments/${res.id}`;
  }));

  ctx.view.replaceChildren(pageHead(id ? `Edit ${pkg.tracking_number}` : 'New shipment', link(id ? `#/shipments/${id}` : '#/shipments', 'Cancel', 'btn btn--ghost')), form);
}
