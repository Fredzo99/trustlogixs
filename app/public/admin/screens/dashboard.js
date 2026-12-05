import { api, badge, fmtTime, h } from '/app-static/shared/common.js';
import { pin } from '/app-static/shared/map.js';
import { barList, columnChart } from '../charts.js';
import { can, card, empty, fail, field, link, money, newMap, pageHead, state, table } from '../ui.js';

const iso = (d) => d.toISOString().slice(0, 10);
const RANGES = { 7: 'Last 7 days', 30: 'Last 30 days', 90: 'Last 90 days', 365: 'Last 12 months', all: 'All time', custom: 'Custom range' };
const periodLabel = (key, unit) => {
  const d = new Date(`${unit === 'month' ? `${key}-01` : key}T00:00:00`);
  return d.toLocaleDateString(undefined, unit === 'month' ? { month: 'short', year: '2-digit' } : { day: 'numeric', month: 'short' });
};

export async function dashboard(ctx) {
  const L = window.L;
  const stats = h('div', { class: 'stats' });
  const alerts = h('div', {});
  const charts = h('div', { class: 'cols' });
  const lists = h('div', { class: 'cols' });
  const mapEl = h('div', { class: 'map map--tall' });

  const from = field('From', 'from', { type: 'date', onchange: () => load() });
  const to = field('To', 'to', { type: 'date', onchange: () => load() });
  const range = field('Chart period', 'range', {
    value: '30', options: Object.entries(RANGES).sort((a, b) => (Number(a[0]) || 1e9) - (Number(b[0]) || 1e9)),
    onchange: () => { from.hidden = to.hidden = range.querySelector('select').value !== 'custom'; load(); },
  });
  from.hidden = to.hidden = true;

  ctx.view.replaceChildren(
    pageHead('Dashboard', can('shipments.edit') && link('#/shipments/new', '+ New shipment', 'btn btn--red')),
    alerts, stats,
    h('div', { class: 'filters filters--inline' }, range, from, to),
    charts,
    card('Active shipments map', h('p', { class: 'hint' }, 'Updates automatically. Pulsing pins are sending live GPS.'), mapEl),
    lists,
  );
  const map = newMap(mapEl);
  const layer = L.layerGroup().addTo(map);

  let seq = 0;
  async function load(fit) {
    const mine = ++seq;
    const choice = range.querySelector('select').value;
    const params = new URLSearchParams();
    if (choice === 'custom') {
      if (from.querySelector('input').value) params.set('from', from.querySelector('input').value);
      if (to.querySelector('input').value) params.set('to', to.querySelector('input').value);
    } else if (choice !== 'all') params.set('from', iso(new Date(Date.now() - (Number(choice) - 1) * 86_400_000)));
    const d = await api(`/api/admin/dashboard?${params}`);
    if (mine !== seq) return;

    const stat = (label, value, query) => h('a', { class: 'stat', href: `#/shipments${query}` }, h('span', {}, label), h('strong', {}, String(value)));
    const bucket = (label, key) => stat(label, d.buckets[key], `?bucket=${key}`);
    stats.replaceChildren(
      stat('Total shipments', d.total, ''), bucket('Pending', 'pending'), bucket('Booked', 'booked'), bucket('Processing', 'processing'),
      bucket('In transit', 'transit'), bucket('Arrived at destination', 'arrived'), bucket('Customs clearance', 'customs'),
      bucket('Out for delivery', 'out'), bucket('Delivered', 'delivered'), bucket('Delayed / problem', 'delayed'), bucket('Cancelled / returned', 'cancelled'),
      h(can('customers.view') ? 'a' : 'div', { class: 'stat', href: can('customers.view') ? '#/customers' : null }, h('span', {}, 'Registered customers'), h('strong', {}, String(d.customers))),
    );

    alerts.replaceChildren(...[
      !state.me.mail.configured && h('div', { class: 'alert' }, h('strong', {}, 'Emails are not being sent yet. '), 'Add your mailbox SMTP settings to app/.env and restart the server.'),
      d.failedEmails > 0 && h('div', { class: 'alert' }, `${d.failedEmails} email(s) failed to send. `, link('#/emails?status=failed', 'Review them', '')),
      d.drafts > 0 && h('div', { class: 'alert alert--info' }, `${d.drafts} draft shipment(s) waiting to be published. `, link('#/shipments?status=draft', 'Open drafts', '')),
    ].filter(Boolean));

    const unit = { day: 'day', week: 'week starting', month: 'month' }[d.volume.unit];
    charts.replaceChildren(
      card(`Shipment volume per ${unit}`, columnChart(d.volume.points.map((p) => ({ label: periodLabel(p.key, d.volume.unit), value: p.value })))),
      card('By delivery status', barList(d.byStatus, { heading: 'Status' })),
      card('By shipping method', barList(d.byMethod, { heading: 'Method' })),
      card('By destination country', barList(d.byCountry, { heading: 'Country' })),
    );

    layer.clearLayers();
    const points = [];
    for (const p of d.mapPackages) {
      const at = p.current_lat !== null ? [p.current_lat, p.current_lng] : p.origin_lat !== null ? [p.origin_lat, p.origin_lng] : null;
      if (!at) continue;
      points.push(at);
      L.marker(at, { icon: pin(p.live ? 'live' : 'current'), title: p.tracking_number })
        .bindPopup(h('div', {}, h('a', { href: `#/shipments/${p.id}` }, h('strong', {}, p.tracking_number)), h('div', {}, p.status_label), h('div', {}, `To ${p.receiver_name || ''}`)))
        .addTo(layer);
    }
    if (fit && points.length) map.fitBounds(L.latLngBounds(points), { padding: [40, 40], maxZoom: 5 });

    const feed = (items, render, message) => (items.length ? h('ul', { class: 'feed' }, items.map((i) => h('li', {}, render(i)))) : empty(message));
    lists.replaceChildren(...[
      card('Recent shipment activity', feed(d.recent, (e) => [
        h('div', {}, h('a', { href: `#/shipments/${e.id}`, class: 'tracking' }, e.tracking_number), ' ', e.label, e.place ? ` · ${e.place}` : ''),
        h('small', {}, `${fmtTime(e.event_at)}${e.admin_name ? ` · ${e.admin_name}` : ''}`)], 'No activity yet.')),
      can('customers.view') && card('Recent customers', feed(d.newCustomers, (c) => [
        h('div', {}, h('a', { href: `#/customers/${c.id}` }, c.name), c.email ? ` · ${c.email}` : ''), h('small', {}, fmtTime(c.created_at))], 'No customers yet.')),
      can('audit') && card('Latest administrative actions', feed(d.actions, (a) => [
        h('div', {}, h('strong', {}, a.action), a.label ? ` · ${a.label}` : ''), h('small', {}, `${a.admin_name} · ${fmtTime(a.created_at)}`)], 'No actions yet.'), link('#/audit', 'Full audit log', 'btn btn--ghost btn--sm')),
      d.revenue && card('Revenue and invoices', d.revenue.length
        ? table(['Currency', 'Invoiced', 'Paid', 'Outstanding'], d.revenue.map((r) => [badge('neutral', `${r.currency} · ${r.count}`), money(r.invoiced, r.currency), money(r.paid, r.currency), money(r.outstanding, r.currency)]))
        : empty('No invoices yet. Create one from a shipment.'), h('p', { class: 'hint' }, 'Payments are marked by hand; no payment gateway is connected.')),
    ].filter(Boolean));
  }
  await load(true);
  ctx.live(() => load(false).catch(fail));
}
