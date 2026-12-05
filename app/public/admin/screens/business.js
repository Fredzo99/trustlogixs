/* Invoices, reports and the audit log. */
import { api, badge, fmtDate, fmtTime, h, place } from '/app-static/shared/common.js';
import { barList } from '../charts.js';
import {
  btn, busy, can, card, download, fail, field, locationOptions, methodOptions, money, pageHead, state, statusBadge, statusOptions,
  submit, table,
} from '../ui.js';

export async function invoices(ctx) {
  const body = h('div', {});
  const status = field('Status', 'status', { options: [['', 'All'], ['unpaid', 'Unpaid'], ['paid', 'Paid'], ['void', 'Void']], onchange: () => load().catch(fail) });
  async function load() {
    const list = await api(`/api/admin/invoices?status=${status.querySelector('select').value}`);
    const set = (i, value) => (e) => busy(e.target, async () => { await api(`/api/admin/invoices/${i.id}/status`, { method: 'POST', body: { status: value } }); await load(); });
    body.replaceChildren(table(['Number', 'Customer', 'Shipment', 'Total', 'Status', 'Issued', 'Due', 'Actions'], list.map((i) => [
      h('strong', {}, i.number), i.customer, i.package_id ? h('a', { href: `#/shipments/${i.package_id}?tab=invoices` }, i.tracking_number) : '—',
      money(i.total_cents, i.currency), badge(i.status === 'void' ? 'neutral' : i.status, i.status), fmtDate(i.issued_at), fmtDate(i.due_date) || '—',
      h('span', { class: 'rowactions' }, download(`/api/admin/invoices/${i.id}/pdf`, 'PDF'),
        i.status === 'unpaid' && btn('Mark paid', set(i, 'paid')),
        i.status === 'paid' && btn('Mark unpaid', set(i, 'unpaid')),
        i.status !== 'void' && btn('Void', (e) => { if (confirm(`Void ${i.number}?`)) set(i, 'void')(e); }, 'btn btn--danger btn--sm')),
    ]), { message: 'No invoices. Create one from a shipment’s Invoices tab.' }));
  }
  ctx.view.replaceChildren(pageHead('Invoices'), card(null, h('div', { class: 'filters' }, status), body));
  await load();
}

export async function reports(ctx) {
  const [locations, customers, staff] = await Promise.all([
    api('/api/admin/locations'), can('customers.view') ? api('/api/admin/customers') : [],
    can('shipments.edit') ? api('/api/admin/staff-options') : [],
  ]);
  const output = h('div', { class: 'stack' });
  const form = h('form', { class: 'filters' },
    field('From', 'from', { type: 'date' }), field('To', 'to', { type: 'date' }),
    field('Status', 'status', { options: [['', 'All'], ['active', 'Active'], ...statusOptions(false)] }),
    field('Method', 'method', { options: [['', 'All'], ...methodOptions()] }),
    field('Origin', 'origin', { options: locationOptions(locations, 'All') }),
    field('Destination', 'destination', { options: locationOptions(locations, 'All') }),
    field('Customer', 'customer', { options: [['', 'All'], ...customers.map((c) => [c.id, c.name])] }),
    field('Employee / driver', 'employee', { options: [['', 'All'], ...staff.map((s) => [s.id, s.name])] }),
    h('div', { class: 'field field--end' }, submit('Run report')));
  const query = () => new URLSearchParams([...new FormData(form)].filter(([, v]) => v));

  async function run() {
    const r = await api(`/api/admin/reports?${query()}`);
    const s = r.summary;
    const tile = (label, value) => h('div', { class: 'stat' }, h('span', {}, label), h('strong', {}, String(value)));
    output.replaceChildren(
      h('div', { class: 'actions' }, download(`/api/admin/reports.csv?${query()}`, 'Export CSV', 'btn'), download(`/api/admin/reports.pdf?${query()}`, 'Export PDF', 'btn btn--red')),
      h('div', { class: 'stats' },
        tile('Shipments', s.shipments), tile('Delivered', s.delivered), tile('In progress', s.in_progress), tile('Overdue', s.overdue),
        tile('Delivered on time', s.on_time_percent === null ? '—' : `${s.on_time_percent}%`), tile('Avg. days to deliver', s.average_days ?? '—'),
        tile('Total weight (kg)', s.total_weight), s.shipping_cost_cents !== null && tile('Shipping charges', money(s.shipping_cost_cents))),
      h('div', { class: 'cols' },
        card('By status', barList(r.byStatus, { heading: 'Status' })), card('By shipping method', barList(r.byMethod, { heading: 'Method' })),
        card('By destination country', barList(r.byCountry, { heading: 'Country' })), card('By employee', barList(r.byEmployee, { heading: 'Employee' }))),
      card(`Shipments (${r.total_rows}${r.total_rows > r.rows.length ? `, first ${r.rows.length} shown; export for all` : ''})`,
        table(['Tracking ID', 'Created', 'Status', 'Method', 'Customer', 'Destination', 'Est. delivery'], r.rows.map((p) => [
          h('a', { href: `#/shipments/${p.id}`, class: 'tracking' }, p.tracking_number), fmtDate(p.created_at), statusBadge(p), p.method_label,
          p.sender_name || '—', place(p.destination_city, p.destination_country) || '—', fmtDate(p.eta) || '—',
        ]), { message: 'No shipments match.' })));
  }
  form.addEventListener('submit', (e) => { e.preventDefault(); busy(e.submitter, run); });
  ctx.view.replaceChildren(pageHead('Reports'), card('Filters', form), output);
  await run();
}

export async function auditLog(ctx) {
  let page = 1;
  const body = h('div', {});
  const pager = h('div', { class: 'pager' });
  const search = field('Search', 'q', { type: 'search', placeholder: 'Person, action or record' });
  const pretty = (v) => {
    if (!v) return '';
    try { return Object.entries(JSON.parse(v)).map(([k, x]) => `${k}: ${x ?? '—'}`).join('\n'); } catch { return v; }
  };
  async function load() {
    const d = await api(`/api/admin/audit?${new URLSearchParams({ q: search.querySelector('input').value.trim(), page })}`);
    const pages = Math.max(1, Math.ceil(d.total / d.size));
    body.replaceChildren(table(['When', 'Who', 'Action', 'Record', 'Previous', 'New'], d.rows.map((a) => [
      fmtTime(a.created_at), a.admin_name, a.action, a.label || a.entity, h('pre', {}, pretty(a.before) || '—'), h('pre', {}, pretty(a.after) || '—'),
    ]), { message: 'No entries.' }));
    pager.replaceChildren(h('span', {}, `${d.total} entries · page ${d.page} of ${pages}`),
      btn('‹ Newer', () => { page--; load().catch(fail); }, 'btn btn--ghost btn--sm', { disabled: page <= 1 || null }),
      btn('Older ›', () => { page++; load().catch(fail); }, 'btn btn--ghost btn--sm', { disabled: page >= pages || null }));
  }
  let timer;
  search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { page = 1; load().catch(fail); }, 250); });
  ctx.view.replaceChildren(pageHead('Audit log'), card(null, h('div', { class: 'filters' }, search), body, pager));
  await load();
}
