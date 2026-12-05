/* Small helpers shared by the admin, tracking, account and driver pages. */

/** Builds DOM nodes. Text is always set as text, never parsed as HTML. */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false || k === 'value') continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  // Set after children exist so <select> picks the right option.
  if (props?.value !== undefined && props.value !== null) el.value = props.value;
  // A value that matches no option would leave the list blank and send nothing.
  if (el.tagName === 'SELECT' && el.selectedIndex < 0 && el.options.length) el.selectedIndex = 0;
  return el;
}

export async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method,
    headers: { 'X-Requested-With': 'tlx', ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}) },
    body: method === 'GET' ? undefined : JSON.stringify(body || {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Request failed.'), { status: res.status });
  return data;
}

export async function upload(path, file, name = file.name) {
  const url = new URL(path, location.origin);
  url.searchParams.set('name', name);
  const res = await fetch(url, { method: 'POST', headers: { 'X-Requested-With': 'tlx', 'Content-Type': 'application/octet-stream' }, body: file });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(`${name}: ${data.error || 'Upload failed.'}`), { status: res.status });
  return data;
}

export const fmtTime = (iso) => iso ? new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
export const fmtDate = (d) => d ? new Date(d.length === 10 ? `${d}T00:00:00` : d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '';
export const place = (...parts) => parts.filter(Boolean).join(', ');
export const badge = (tone, label) => h('span', { class: `badge badge--${tone}` }, label);

/** "Where is it now" line plus the route, from origin through each stop to destination. */
export function routeList(s) {
  const name = (x) => x.city || x.name || '—';
  const delivered = s.status === 'delivered';
  const points = [
    { label: name(s.origin), state: 'passed', kind: 'Origin' },
    ...(s.route || []).map((x) => ({ label: name(x), state: x.state, kind: 'Stop' })),
    { label: name(s.destination), state: delivered ? 'here' : 'ahead', kind: 'Destination' },
  ];
  const words = { passed: 'passed', here: 'package is here', ahead: 'to come' };
  return h('div', { class: 'whereabouts' },
    h('p', { class: 'whereabouts__now' }, h('span', {}, s.live ? 'Package is now (live)' : delivered ? 'Delivered at' : 'Package is at'),
      h('strong', {}, s.current?.label || name(s.origin))),
    h('ol', { class: 'route' }, points.map((p) => h('li', { class: `route__${p.state}` }, h('small', {}, p.kind), h('strong', {}, p.label), h('em', {}, words[p.state])))));
}

export function timeline(events, extra) {
  return h('ol', { class: 'timeline' }, events.map((e) => h('li', {},
    h('strong', {}, e.label),
    e.place && h('span', {}, e.place),
    e.note && h('em', {}, e.note),
    extra?.(e),
    h('time', { datetime: e.created_at }, fmtTime(e.created_at)),
  )));
}
