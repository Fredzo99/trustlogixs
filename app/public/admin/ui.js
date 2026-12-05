/* Building blocks shared by the admin screens. */
import { api, badge, h, place, upload } from '/app-static/shared/common.js';
import { createMap, pin } from '/app-static/shared/map.js';

export const state = { me: null, onUnauthorised: null, cleanups: [] };
export const can = (perm) => state.me.permissions.includes(perm);

export function toast(message, type = 'ok') {
  const box = document.getElementById('toasts');
  const el = h('div', { class: `toast toast--${type}` }, message);
  box.append(el);
  while (box.children.length > 3) box.firstChild.remove();
  setTimeout(() => el.remove(), type === 'ok' ? 4000 : 8000);
}

export function fail(e) {
  if (e.status === 401 && state.me) state.onUnauthorised?.();
  toast(e.message, 'error');
}

export function emailToasts(results = []) {
  const to = (status) => results.filter((r) => r.status === status).map((r) => r.recipient).join(', ');
  if (to('sent')) toast(`Email sent to ${to('sent')}`);
  if (to('not_configured')) toast(`Saved but NOT sent (SMTP is not set up): ${to('not_configured')}`, 'warn');
  for (const r of results) if (r.status === 'failed') toast(`Email to ${r.recipient} failed: ${r.error}`, 'error');
}

/** Runs an async action with the button disabled. */
export async function busy(button, fn) {
  if (button) button.disabled = true;
  try { await fn(); } catch (e) { fail(e); } finally { if (button) button.disabled = false; }
}

export const onSubmit = (fn) => (e) => {
  e.preventDefault();
  busy(e.submitter, () => fn(Object.fromEntries(new FormData(e.target)), e.target, e.submitter));
};

/* ---------- form controls ---------- */
let fieldId = 0;
export function field(label, name, { type = 'text', value = '', options, required, wide, hint, ...rest } = {}) {
  const id = `f${++fieldId}`;
  let input;
  if (options) input = h('select', { id, name, required, value: value ?? '', ...rest }, options.map(([v, t]) => h('option', { value: v }, t)));
  else if (type === 'textarea') input = h('textarea', { id, name, required, value: value ?? '', ...rest });
  else input = h('input', { id, name, type, required, value: value ?? '', ...rest });
  return h('div', { class: `field${wide ? ' field--wide' : ''}` },
    h('label', { for: id }, label, required && h('span', { class: 'req', 'aria-hidden': 'true' }, ' *')),
    input, hint && h('p', { class: 'hint' }, hint));
}
export const check = (label, name, checked, props = {}) =>
  h('label', { class: 'check' }, h('input', { type: 'checkbox', name, checked: checked || null, value: props.value, ...props }), label);

export const btn = (text, onclick, cls = 'btn btn--ghost btn--sm', props = {}) => h('button', { type: 'button', class: cls, onclick, ...props }, text);
export const link = (href, text, cls = 'btn', props = {}) => h('a', { class: cls, href, ...props }, text);
export const submit = (text, cls = 'btn btn--red', props = {}) => h('button', { type: 'submit', class: cls, ...props }, text);
export const download = (href, text, cls = 'btn btn--ghost btn--sm') => link(href, text, cls, { target: '_blank', rel: 'noopener' });

/* ---------- layout ---------- */
export const pageHead = (title, ...actions) => h('div', { class: 'pagehead' }, h('h1', {}, title), h('div', { class: 'actions' }, actions));
export const card = (title, ...children) => h('section', { class: 'card' }, title && h('h2', {}, title), children);
export const empty = (message, action) => h('div', { class: 'empty' }, h('p', {}, message), action);

export function table(headers, rows, { message = 'Nothing here yet.' } = {}) {
  if (!rows.length) return empty(message);
  const label = (x) => (typeof x === 'string' ? x : '');
  return h('div', { class: 'tablewrap' }, h('table', {},
    h('thead', {}, h('tr', {}, headers.map((t) => h('th', { scope: 'col' }, t)))),
    h('tbody', {}, rows.map((cells) => h('tr', {}, cells.map((c, i) => h('td', { 'data-label': label(headers[i]) }, c)))))));
}

export function tabs(items, current, onPick) {
  return h('div', { class: 'tabs', role: 'tablist' }, items.map(([key, text]) => h('button', {
    type: 'button', role: 'tab', 'aria-selected': String(key === current), class: key === current ? 'is-active' : '',
    onclick: (e) => {
      for (const b of e.target.parentElement.children) { b.classList.toggle('is-active', b === e.target); b.setAttribute('aria-selected', String(b === e.target)); }
      onPick(key);
    },
  }, text)));
}

export function modal(title, content, { wide = false } = {}) {
  const dlg = h('dialog', { class: `modal${wide ? ' modal--wide' : ''}`, 'aria-label': title });
  const close = () => dlg.close();
  dlg.append(h('div', { class: 'modal__head' }, h('h2', {}, title), h('button', { type: 'button', class: 'iconbtn', 'aria-label': 'Close', onclick: close }, '×')),
    h('div', { class: 'modal__body' }, content(close)));
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  return dlg;
}

/* ---------- formatting ---------- */
export const money = (cents, currency = state.me.currency) =>
  cents === null || cents === undefined ? '' : new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(cents / 100);
export const fileSize = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
export const statusBadge = (p) => (p.is_draft ? badge('neutral', 'Draft') : badge(p.status_tone || p.tone || 'neutral', p.status_label));
export const statusOptions = (onlyActive = true) => state.me.statuses.filter((s) => !onlyActive || s.active).map((s) => [s.key, s.label]);
export const methodOptions = () => state.me.methods.map((m) => [m.key, m.label]);
export const EMAIL_LABELS = { sent: 'Sent', failed: 'Failed', not_configured: 'Not sent', queued: 'Pending' };
export const emailStatus = (m) => h('span', { title: m.error || '' }, badge(m.status, EMAIL_LABELS[m.status] || m.status));

export function newMap(el) {
  const map = createMap(el, state.me.map);
  state.cleanups.push(() => map.remove());
  return map;
}

/* ---------- rich text ---------- */
export function richEditor(initial = '', label = 'Message') {
  const area = h('div', { class: 'editor__area', contenteditable: 'true', role: 'textbox', 'aria-multiline': 'true', 'aria-label': label });
  // Initial content comes from the server's sanitiser, so it is safe to parse.
  const set = (html) => { area.innerHTML = html; };
  set(initial);
  const cmd = (text, title, command, ask) => h('button', {
    type: 'button', title, 'aria-label': title,
    onmousedown: (e) => e.preventDefault(),
    onclick: () => {
      let value;
      if (ask) { value = prompt('Link address (https://…)'); if (!value) return; }
      area.focus();
      document.execCommand(command, false, value);
    },
  }, text);
  const node = h('div', { class: 'editor' }, h('div', { class: 'editor__bar' },
    cmd('B', 'Bold', 'bold'), cmd('I', 'Italic', 'italic'), cmd('U', 'Underline', 'underline'),
    cmd('• List', 'Bulleted list', 'insertUnorderedList'), cmd('1. List', 'Numbered list', 'insertOrderedList'),
    cmd('Link', 'Add link', 'createLink', true), cmd('Clear', 'Remove formatting', 'removeFormat')), area);
  return { node, set, get: () => area.innerHTML };
}

/* ---------- email composer ---------- */
export async function openComposer({ shipment, contact, parent, template = 'general', onDone } = {}) {
  const query = (extra) => new URLSearchParams(Object.entries({ shipment, contact, ...extra }).filter(([, v]) => v));
  let data; let templates;
  try {
    [data, templates] = await Promise.all([api(`/api/admin/compose?${query({ template })}`), api('/api/admin/templates')]);
  } catch (e) { fail(e); return; }

  modal(parent ? 'Follow-up message' : 'Send customer message', (close) => {
    const editor = richEditor(data.body);
    const to = field('Recipient email', 'to', { type: 'email', required: true, value: parent?.recipient || data.to });
    const name = field('Customer name', 'name', { value: parent?.to_name || data.name });
    const subject = field('Subject', 'subject', { required: true, wide: true, value: parent ? `Re: ${parent.subject.replace(/^Re:\s*/i, '')}` : data.subject, maxlength: 200 });
    let contactId = parent ? parent.contact_id : data.contact_id;
    const people = data.people.length > 1 && !parent && field('Send to', 'person', {
      wide: true, value: String(contactId), options: data.people.map((p) => [p.id, `${p.role}: ${p.name} (${p.email})`]),
      onchange: (e) => reload({ to: e.target.value }),
    });
    const picker = field('Template', 'template', { value: template, options: templates.map((t) => [t.key, t.name]), onchange: () => reload() });
    async function reload(extra = {}) {
      try {
        data = await api(`/api/admin/compose?${query({ template: picker.querySelector('select').value, to: people?.querySelector('select').value, ...extra })}`);
        to.querySelector('input').value = data.to; name.querySelector('input').value = data.name;
        subject.querySelector('input').value = data.subject; editor.set(data.body); contactId = data.contact_id;
      } catch (e) { fail(e); }
    }
    const files = h('input', { type: 'file', multiple: true, 'aria-label': 'Attach files', accept: '.pdf,.png,.jpg,.jpeg,.webp,.docx,.xlsx,.csv,.txt' });
    return h('form', {
      class: 'grid',
      onsubmit: onSubmit(async (form) => {
        const attachments = [...document.querySelectorAll('dialog [name="doc"]:checked')].map((c) => Number(c.value));
        for (const file of files.files) attachments.push((await upload(`/api/admin/attachments${shipment ? `?shipment=${shipment}` : ''}`, file)).id);
        const res = await api('/api/admin/emails', {
          method: 'POST',
          body: { shipment_id: shipment, contact_id: contactId, to: form.to, name: form.name, subject: form.subject, body: editor.get(), attachments, parent_id: parent?.id },
        });
        emailToasts(res.emails);
        close(); onDone?.();
      }),
    },
      people, picker, h('div', { class: 'field' }, h('label', {}, 'Tracking number'), h('input', { readonly: true, value: data.tracking_number || '—' })),
      to, name, subject,
      h('div', { class: 'field field--wide' }, h('label', {}, 'Message'), editor.node,
        shipment && h('p', { class: 'hint' }, 'Shipment details and the tracking button are added below your message automatically.')),
      h('div', { class: 'field field--wide' }, h('label', {}, 'Attachments (up to 10 MB each)'), files,
        data.documents.length > 0 && h('div', { class: 'checks' }, data.documents.map((d) => check(d.name, 'doc', false, { value: String(d.id) })))),
      h('div', { class: 'field field--wide actions' }, submit('Send email')));
  }, { wide: true });
}

/* ---------- location dialog ---------- */
export function locationDialog(loc, done) {
  const L = window.L;
  let map; let marker;
  const dlg = modal(loc ? 'Edit location' : 'New location', (close) => {
    const mapEl = h('div', { class: 'map map--picker' });
    const results = h('ul', { class: 'results' });
    const search = h('input', { type: 'search', placeholder: 'Search a city or address…', 'aria-label': 'Search a city or address' });
    const form = h('form', {
      class: 'grid',
      onsubmit: onSubmit(async (data) => {
        const res = await api(loc ? `/api/admin/locations/${loc.id}` : '/api/admin/locations', { method: loc ? 'PUT' : 'POST', body: data });
        close(); toast('Location saved'); done?.(res.id ?? loc.id);
      }),
    });
    // The pin is stored out of sight; staff never type coordinates.
    const lat = h('input', { type: 'hidden', name: 'lat' });
    const lng = h('input', { type: 'hidden', name: 'lng' });
    const setPoint = (y, x, zoom, keep = true) => {
      if (keep) { lat.value = y.toFixed(6); lng.value = x.toFixed(6); }
      if (marker) marker.setLatLng([y, x]); else marker = L.marker([y, x], { icon: pin('current') }).addTo(map);
      if (zoom) map.setView([y, x], zoom);
    };
    const find = (button) => busy(button, async () => {
      const found = await api(`/api/admin/geocode?q=${encodeURIComponent(search.value)}`);
      results.replaceChildren(...(found.length ? found.map((r) => h('li', {}, btn(r.label, () => {
        setPoint(r.lat, r.lng, 13);
        form.elements.city.value = r.city;
        form.elements.country.value = r.country;
        if (!form.elements.name.value) form.elements.name.value = r.label.split(',')[0];
        if (!form.elements.address.value) form.elements.address.value = r.label.slice(0, 300);
        results.replaceChildren();
      }, ''))) : [h('li', { class: 'hint' }, 'Nothing found. Click the map to place the pin.')]));
    });
    const findBtn = btn('Search', () => find(findBtn), 'btn btn--ghost');
    search.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); find(findBtn); } });
    form.append(
      h('div', { class: 'field field--wide' }, h('div', { class: 'searchrow' }, search, findBtn), results, mapEl, h('p', { class: 'hint' }, 'Just fill in the address: it is found on the map for you. Search or click the map only if you want to place the pin yourself.')),
      field('Location name', 'name', { value: loc?.name, required: true, maxlength: 200 }),
      field('Type', 'type', { options: Object.entries(state.me.locationTypes), value: loc?.type || 'hub', required: true }),
      field('Address', 'address', { value: loc?.address, wide: true, maxlength: 300 }),
      field('City', 'city', { value: loc?.city, maxlength: 100 }),
      field('Country', 'country', { value: loc?.country, maxlength: 100 }),
      lat, lng,
      h('div', { class: 'field field--wide actions' }, submit('Save location')),
    );
    queueMicrotask(() => {
      map = createMap(mapEl, state.me.map);
      map.on('click', (e) => { const p = e.latlng.wrap(); setPoint(p.lat, p.lng); });
      if (loc) setPoint(loc.lat, loc.lng, 12, false);
    });
    return form;
  });
  dlg.addEventListener('close', () => map?.remove());
}

export const locationOptions = (locations, blank = 'Select…') => [['', blank], ...locations.map((l) => [l.id, place(l.name, l.city, l.country)])];
