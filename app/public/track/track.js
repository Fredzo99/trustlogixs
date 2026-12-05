import { api, badge, fmtDate, fmtTime, h, place, routeList, timeline } from '/app-static/shared/common.js';
import { createMap, drawShipment } from '/app-static/shared/map.js';

const L = window.L;
const form = document.getElementById('form');
const input = document.getElementById('number');
const result = document.getElementById('result');
const STEPS = ['Registered', 'Picked up', 'In transit', 'Out for delivery', 'Delivered'];

let meta; let map; let layer; let stream; let poll; let current = ''; let parts;

const documentLink = (s, d) => h('a', { href: `/api/track/${s.tracking_number}/documents/${d.id}`, target: '_blank', rel: 'noopener' }, d.name);

function update(s, fit) {
  parts.status.replaceChildren(badge(s.tone, s.status_label), s.live ? badge('live', 'LIVE') : '');
  parts.eta.textContent = s.delivered_at ? `Delivered ${fmtDate(s.delivered_at)}${s.signed_by ? `, signed by ${s.signed_by}` : ''}` : s.eta ? fmtDate(s.eta) : 'To be confirmed';
  parts.steps.replaceChildren(...STEPS.map((label, i) =>
    h('li', { class: i < s.stage || s.status === 'delivered' ? 'done' : i === s.stage ? 'now' : '', 'aria-current': i === s.stage ? 'step' : null }, label)));
  parts.position.textContent = s.current ? `${s.live ? 'Live position updated' : 'Last reported'} ${fmtTime(s.current.at)}` : 'No position reported yet.';
  parts.route.replaceChildren(routeList(s));
  parts.history.replaceChildren(timeline(s.events, (e) => e.document && documentLink(s, e.document)));
  parts.documents.hidden = !s.documents.length;
  parts.documents.replaceChildren(h('h2', {}, 'Documents'), h('ul', {}, s.documents.map((d) => h('li', {}, documentLink(s, d)))));
  if (map) drawShipment(map, layer, s, { fit });
}

function build(s) {
  parts = {
    status: h('div', { class: 'badges' }), eta: h('strong', {}), steps: h('ol', { class: 'steps' }),
    position: h('p', { class: 'position' }), route: h('div', {}), history: h('div', {}), documents: h('section', { class: 'card docs' }),
  };
  const mapEl = h('div', { class: 'map' });
  const fact = (k, ...v) => h('div', {}, h('span', {}, k), v);
  const size = [s.category, `${s.pieces} piece${s.pieces === 1 ? '' : 's'}`, s.weight_kg !== null ? `${s.weight_kg} kg` : ''].filter(Boolean).join(' · ');
  result.replaceChildren(
    h('section', { class: 'card summary' },
      h('div', { class: 'summary__head' }, h('div', {}, h('span', { class: 'label' }, 'Tracking number'), h('h2', {}, s.tracking_number)), parts.status),
      s.description ? h('p', { class: 'description' }, s.description) : '',
      parts.steps,
      h('div', { class: 'facts' },
        fact('From', h('strong', {}, place(s.origin.city || s.origin.name, s.origin.country) || '—'), h('small', {}, `Sender: ${s.sender.name}`)),
        fact('To', h('strong', {}, place(s.destination.city || s.destination.name, s.destination.country) || '—'), h('small', {}, `Receiver: ${s.receiver.name}`)),
        fact('Expected delivery', parts.eta),
        fact('Shipping method', h('strong', {}, s.service), h('small', {}, size)))),
    h('div', { class: 'split' },
      h('section', { class: 'card' }, parts.route, mapEl, parts.position),
      h('div', { class: 'column' }, h('section', { class: 'card' }, h('h2', {}, 'Shipment history'), parts.history), parts.documents)),
  );
  map?.remove();
  map = null;
  if (s.origin.lat !== null && s.destination.lat !== null) {
    map = createMap(mapEl, meta.map);
    layer = L.layerGroup().addTo(map);
  } else mapEl.hidden = true;
}

function stopLive() {
  stream?.close(); stream = null;
  clearInterval(poll);
}

async function track(number) {
  stopLive();
  current = number;
  result.replaceChildren(h('p', { class: 'message' }, 'Looking up your shipment…'));
  try {
    meta ||= await api('/api/meta');
    const s = await api(`/api/track/${encodeURIComponent(number)}`);
    if (current !== number) return;
    build(s);
    update(s, true);
    // Push updates, with polling as a fallback for proxies that buffer event streams.
    let seen = JSON.stringify([s.updated_at, s.live, s.documents]);
    const apply = (next) => {
      if (current !== number) return;
      const key = JSON.stringify([next.updated_at, next.live, next.documents]);
      if (key === seen) return;
      seen = key;
      update(next, false);
    };
    stream = new EventSource(`/api/track/${encodeURIComponent(number)}/stream`);
    stream.onmessage = (m) => apply(JSON.parse(m.data));
    poll = setInterval(() => { if (!document.hidden) api(`/api/track/${encodeURIComponent(number)}`).then(apply).catch(() => {}); }, 20_000);
  } catch (e) {
    if (current !== number) return;
    result.replaceChildren(h('div', { class: 'card message message--error' }, h('strong', {}, e.message),
      e.status === 404 ? h('p', {}, 'Check the tracking number in your email and try again.') : ''));
  }
}

function fromAddress() {
  const q = new URLSearchParams(location.search);
  const number = (q.get('number') || q.get('wpcargo_tracking_number') || '').trim().toUpperCase();
  input.value = number;
  if (number) track(number);
  else { stopLive(); current = ''; result.replaceChildren(); }
}

form.addEventListener('submit', (e) => {
  e.preventDefault();
  const number = input.value.trim().toUpperCase();
  if (!number) return;
  history.pushState(null, '', `/track?number=${encodeURIComponent(number)}`);
  input.value = number;
  track(number);
});
addEventListener('popstate', fromAddress);
fromAddress();

// Company contact line in the footer.
api('/api/meta').then(({ company }) => {
  document.getElementById('foot').textContent = [company.name, company.address, company.phone, company.email].filter(Boolean).join(' · ');
}).catch(() => {});
