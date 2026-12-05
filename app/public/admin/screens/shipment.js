/* One shipment: tracking, details, documents and proof of delivery, emails, invoices, activity. */
import { api, badge, fmtDate, fmtTime, h, place, routeList, timeline, upload } from '/app-static/shared/common.js';
import { drawShipment } from '/app-static/shared/map.js';
import {
  btn, busy, can, card, check, download, emailStatus, emailToasts, empty, fail, field, fileSize, link, locationOptions, money,
  modal, newMap, onSubmit, openComposer, pageHead, state, statusBadge, submit, table, tabs, toast,
} from '../ui.js';

const localNow = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
const ACCEPT = '.pdf,.png,.jpg,.jpeg,.webp,.docx,.xlsx,.csv,.txt';

const mapShape = (p) => ({
  ...p,
  origin: { name: p.origin_name, city: p.origin_city, country: p.origin_country, lat: p.origin_lat, lng: p.origin_lng },
  destination: { name: p.destination_name, city: p.destination_city, country: p.destination_country, lat: p.destination_lat, lng: p.destination_lng },
  current: p.current_lat === null ? null : { lat: p.current_lat, lng: p.current_lng, label: p.current_label },
});

export async function shipmentDetail(ctx) {
  const id = Number(ctx.arg);
  const driver = state.me.role === 'driver';
  let [pkg, locations] = await Promise.all([api(`/api/admin/shipments/${id}`), api('/api/admin/locations')]);
  const head = h('div', {});
  const body = h('div', { class: 'stack' });
  let current = ctx.query.get('tab') || 'tracking';
  let tabUpdate = null; // refreshes the open tab without wiping half-typed forms
  let tabCleanup = null;

  const reload = async () => { pkg = await api(`/api/admin/shipments/${id}`); renderHead(); };
  const rerender = async () => { await reload(); show(current); };

  function renderHead() {
    head.replaceChildren(pageHead(pkg.tracking_number,
      statusBadge(pkg), pkg.live && badge('live', 'LIVE GPS'),
      can('comms') && btn('✉ Send customer message', () => openComposer({ shipment: id, onDone: () => rerender().catch(fail) }), 'btn btn--red'),
      download(`/api/admin/shipments/${id}/label.pdf`, 'Print label', 'btn btn--ghost'),
      download(`/api/admin/shipments/${id}/summary.pdf`, 'Download details', 'btn btn--ghost'),
      can('shipments.edit') && link(`#/shipments/${id}/edit`, pkg.is_draft ? 'Edit / publish' : 'Edit', 'btn btn--ghost'),
      can('shipments.delete') && btn('Delete', (e) => {
        if (!confirm(`Delete shipment ${pkg.tracking_number}? Its history is removed and the customer link stops working.`)) return;
        busy(e.target, async () => { ctx.live(null); await api(`/api/admin/shipments/${id}`, { method: 'DELETE' }); toast('Shipment deleted'); location.hash = '#/shipments'; });
      }, 'btn btn--danger')));
  }

  /* ---------- tracking ---------- */
  function trackingTab() {
    if (pkg.is_draft) return empty('This shipment is a draft. Customers cannot see it and no emails have been sent.', can('shipments.edit') && link(`#/shipments/${id}/edit`, 'Complete and publish', 'btn btn--red'));
    const L = window.L;
    const mapEl = h('div', { class: 'map' });
    const history = h('div', {});
    const whereabouts = h('div', {});
    const statuses = state.me.statuses.filter((s) => s.active && (!driver || state.me.driverStatuses.includes(s.key)));

    let form = null;
    if (can('tracking.update')) {
      const notify = check('Email this update to the customer', 'notify', false);
      const suggest = (key) => { notify.querySelector('input').checked = state.me.autoEmail && Boolean(statuses.find((s) => s.key === key)?.notify); };
      const status = field('Tracking status', 'status', { options: statuses.map((s) => [s.key, s.label]), value: statuses.some((s) => s.key === pkg.status) ? pkg.status : statuses[0].key, required: true, onchange: (e) => suggest(e.target.value) });
      suggest(status.querySelector('select').value);
      const file = h('input', { type: 'file', accept: ACCEPT, 'aria-label': 'Supporting document or image' });
      const message = field('Message to the customer (optional)', 'note', {
        type: 'textarea', wide: true, maxlength: 500, hint: 'Sent in a do-not-reply email and shown on the tracking page.',
        oninput: (e) => { if (e.target.value.trim()) notify.querySelector('input').checked = true; },
      });
      // Places on this shipment's route come first.
      const route = [...pkg.stops.map((s, i) => [s.id, `Stop ${i + 1}: `]), [pkg.destination_id, 'Destination: '], [pkg.origin_id, 'Origin: ']];
      const spots = [['', '— none —'],
        ...route.flatMap(([locationId, prefix]) => locations.filter((l) => l.id === locationId).map((l) => [l.id, prefix + place(l.name, l.city, l.country)])),
        ...locationOptions(locations.filter((l) => !route.some(([locationId]) => locationId === l.id))).slice(1)];
      form = h('form', {
        class: 'grid',
        onsubmit: onSubmit(async (data, el) => {
          const payload = { ...data, notify: data.notify === 'on', event_at: data.event_at ? new Date(data.event_at).toISOString() : '' };
          delete payload.visible;
          if (file.files[0]) payload.document_id = (await upload(`/api/admin/shipments/${id}/documents?kind=attachment&visible=${data.visible === 'on' ? 1 : 0}`, file.files[0])).id;
          const res = await api(`/api/admin/shipments/${id}/events`, { method: 'POST', body: payload });
          toast('Tracking updated'); emailToasts(res.emails);
          if (res.map) toast(res.map.found ? `Map marker moved to ${res.map.found}` : 'That place was not found on the map, so the marker did not move.', res.map.found ? undefined : 'warn');
          el.reset(); status.querySelector('select').value = data.status; suggest(data.status);
          await reload(); tabUpdate?.();
        }),
      },
        status,
        field('Date and time', 'event_at', { type: 'datetime-local', max: `${localNow().slice(0, 10)}T23:59`, hint: 'Leave empty for now.' }),
        field('Where is the package now?', 'location_id', { options: spots }),
        field('Or type the place', 'place', { maxlength: 200, hint: 'For example "Kumasi, Ghana". It is found on the map for you.' }),
        message,
        !driver && field('Internal note', 'internal_note', { type: 'textarea', wide: true, maxlength: 1000, hint: 'Only staff can see this.' }),
        !driver && field('New estimated delivery (optional)', 'eta', { type: 'date' }),
        can('documents') && h('div', { class: 'field' }, h('label', {}, 'Document or image (optional)'), file, check('Customer can see it', 'visible', false)),
        h('div', { class: 'field field--wide formfoot' }, notify, submit('Save tracking update')));
    }

    const share = (label, url, hint, ...extra) => h('div', { class: 'share' }, h('label', {}, label),
      h('div', { class: 'searchrow' }, h('input', { readonly: true, value: url, 'aria-label': label, onfocus: (e) => e.target.select() }),
        btn('Copy', () => navigator.clipboard.writeText(url).then(() => toast(`${label} copied`), () => toast('Select the text and copy it.', 'warn')), 'btn btn--ghost')),
      h('p', { class: 'hint' }, hint), extra);

    const node = h('div', { class: 'detail' },
      h('div', { class: 'stack' }, card('Live map', whereabouts, mapEl), form && card('Add tracking update', form)),
      h('div', { class: 'stack' },
        card('Tracking history', history),
        card('Share',
          share('Customer tracking link', pkg.track_url, 'Safe to send to the customer.'),
          pkg.driver_url && share('Driver GPS link', pkg.driver_url, 'Private. The driver opens it on their phone to broadcast location.',
            h('div', { class: 'actions' },
              download(pkg.driver_url, 'Open GPS page'),
              btn('Replace link', (e) => { if (confirm('Create a new driver link? The old one stops working.')) busy(e.target, async () => { await api(`/api/admin/shipments/${id}/driver-link`, { method: 'POST' }); await rerender(); toast('New driver link created'); }); }))),
          can('comms') && btn('Email tracking number again', (e) => busy(e.target, async () => { emailToasts((await api(`/api/admin/shipments/${id}/notify`, { method: 'POST' })).emails); await reload(); }), 'btn'))));

    let map; let layer;
    queueMicrotask(() => {
      if (pkg.origin_lat === null) return;
      map = newMap(mapEl);
      layer = L.layerGroup().addTo(map);
      draw(true);
    });
    function draw(fit) {
      if (map) drawShipment(map, layer, mapShape(pkg), { fit });
      whereabouts.replaceChildren(routeList(mapShape(pkg)));
      history.replaceChildren(timeline(pkg.events.map((e) => ({ ...e, created_at: e.event_at })), (e) => [
        e.internal_note && h('em', { class: 'internal' }, `Internal: ${e.internal_note}`),
        e.document_id && h('a', { href: `/api/admin/documents/${e.document_id}`, target: '_blank', rel: 'noopener' }, 'Attached file'),
        e.admin_name && h('span', { class: 'hint' }, `By ${e.admin_name}`),
      ]));
    }
    tabUpdate = () => draw(false);
    tabCleanup = () => { map?.remove(); map = null; };
    return node;
  }

  /* ---------- details ---------- */
  function detailsTab() {
    const dl = (rows) => h('dl', { class: 'info' }, rows.filter(([, v]) => v !== '' && v !== null && v !== undefined && v !== false).map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));
    const person = (k) => dl([['Name', pkg[`${k}_name`]], ['Email', pkg[`${k}_email`]], ['Phone', pkg[`${k}_phone`]], ['Address', pkg[`${k}_address`]], ['City', pkg[`${k}_city`]], ['State', pkg[`${k}_state`]], ['Country', pkg[`${k}_country`]]]);
    const customerLink = (k) => can('customers.view') && pkg[`${k}_id`] && link(`#/customers/${pkg[`${k}_id`]}`, 'Customer profile', 'btn btn--ghost btn--sm');
    return h('div', { class: 'cols' },
      card('Shipment', dl([
        ['Reference', pkg.reference], ['Created', fmtTime(pkg.created_at)], ['Method', pkg.method_label], ['Category', pkg.category_label],
        ['Description', pkg.description], ['Packages', String(pkg.pieces)], ['Weight', pkg.weight_kg !== null && `${pkg.weight_kg} kg`],
        ['Dimensions', pkg.length_cm !== null && `${pkg.length_cm} × ${pkg.width_cm ?? '—'} × ${pkg.height_cm ?? '—'} cm`],
        ['Declared value', money(pkg.declared_value_cents)], ['Shipping cost', money(pkg.shipping_cost_cents)],
        ['Insurance', !driver && (pkg.insured ? place(pkg.insurance_provider || 'Insured', money(pkg.insurance_value_cents)) : 'Not insured')],
        ['Internal notes', pkg.internal_notes],
      ]), pkg.items.length > 0 && table(['Package', 'Qty', 'Weight kg', 'L × W × H cm'], pkg.items.map((i) => [i.description || '—', String(i.quantity), String(i.weight_kg ?? '—'), [i.length_cm, i.width_cm, i.height_cm].map((v) => v ?? '—').join(' × ')]))),
      card('Routing', dl([
        ['Origin', place(pkg.origin_name, pkg.origin_city, pkg.origin_country)], ['Departure', pkg.departure_name],
        ['Transit', pkg.stops.map((s) => s.name).join(' → ')], ['Destination', place(pkg.destination_name, pkg.destination_city, pkg.destination_country)],
        ['Est. departure', fmtDate(pkg.est_departure)], ['Est. delivery', fmtDate(pkg.eta)], ['Delivered', fmtTime(pkg.delivered_at)],
        ['Current location', pkg.current_label], ['Branch', pkg.branch_name], ['Employee', pkg.assigned_name], ['Driver', pkg.driver_name], ['Vehicle', pkg.vehicle_plate],
      ])),
      card('Sender', person('sender'), customerLink('sender')),
      card('Receiver', person('receiver'), customerLink('receiver')));
  }

  /* ---------- documents and proof of delivery ---------- */
  function signaturePad() {
    const canvas = h('canvas', { class: 'signature', width: 600, height: 180, 'aria-label': 'Receiver signature: draw with mouse or finger' });
    const g = canvas.getContext('2d');
    let drawing = false; let used = false;
    const clear = () => { g.fillStyle = '#fff'; g.fillRect(0, 0, 600, 180); used = false; };
    clear();
    const at = (e) => { const r = canvas.getBoundingClientRect(); return [(e.clientX - r.left) * (600 / r.width), (e.clientY - r.top) * (180 / r.height)]; };
    canvas.addEventListener('pointerdown', (e) => { drawing = true; canvas.setPointerCapture(e.pointerId); g.beginPath(); g.moveTo(...at(e)); });
    canvas.addEventListener('pointermove', (e) => { if (!drawing) return; g.lineWidth = 2.4; g.lineCap = 'round'; g.strokeStyle = '#111'; g.lineTo(...at(e)); g.stroke(); used = true; });
    canvas.addEventListener('pointerup', () => { drawing = false; });
    return { node: h('div', {}, canvas, btn('Clear signature', clear)), blob: () => (used ? new Promise((r) => canvas.toBlob(r, 'image/png')) : null) };
  }

  function documentsTab() {
    const file = h('input', { type: 'file', required: true, accept: ACCEPT, 'aria-label': 'File' });
    const uploader = can('documents') && h('form', {
      class: 'grid',
      onsubmit: onSubmit(async (data) => {
        await upload(`/api/admin/shipments/${id}/documents?kind=${data.kind}&visible=${data.visible === 'on' ? 1 : 0}`, file.files[0]);
        toast('Document uploaded'); await rerender();
      }),
    },
      field('Type', 'kind', { options: ['package', 'customs', 'invoice', 'attachment'].map((k) => [k, state.me.docKinds[k]]) }),
      h('div', { class: 'field' }, h('label', {}, 'File (PDF, image, Word, Excel; max 10 MB)'), file),
      h('div', { class: 'field field--wide formfoot' }, check('Customer can see it on the tracking page', 'visible', false), submit('Upload')));

    const docs = table(['File', 'Type', 'Size', 'Added', 'Customer sees', 'Actions'], pkg.documents.map((d) => {
      const visible = h('input', { type: 'checkbox', checked: d.customer_visible || null, disabled: !can('documents') || null, 'aria-label': `Customer can see ${d.name}` });
      visible.addEventListener('change', () => busy(visible, async () => { await api(`/api/admin/documents/${d.id}`, { method: 'PUT', body: { customer_visible: visible.checked } }); toast('Visibility saved'); }));
      return [
        h('a', { href: `/api/admin/documents/${d.id}`, target: '_blank', rel: 'noopener' }, d.name), state.me.docKinds[d.kind], fileSize(d.size),
        `${fmtDate(d.created_at)} · ${d.uploader_name}`, visible,
        can('documents') ? btn('Delete', (e) => { if (confirm(`Delete ${d.name}?`)) busy(e.target, async () => { await api(`/api/admin/documents/${d.id}`, { method: 'DELETE' }); await rerender(); }); }, 'btn btn--danger btn--sm') : '—',
      ];
    }), { message: 'No documents uploaded.' });

    const pod = pkg.pod;
    const photo = h('input', { type: 'file', accept: 'image/png,image/jpeg', capture: 'environment', 'aria-label': 'Delivery photograph' });
    const pad = signaturePad();
    const podForm = can('tracking.update') && !pkg.is_draft && h('form', {
      class: 'grid',
      onsubmit: onSubmit(async (data) => {
        const payload = { receiver_name: data.receiver_name, notes: data.notes, delivered_at: data.delivered_at ? new Date(data.delivered_at).toISOString() : '' };
        if (data.notify !== undefined || pkg.status !== 'delivered') payload.notify = data.notify === 'on';
        if (photo.files[0]) payload.photo_id = (await upload(`/api/admin/shipments/${id}/documents?kind=pod_photo`, photo.files[0])).id;
        const drawn = await pad.blob();
        if (drawn) payload.signature_id = (await upload(`/api/admin/shipments/${id}/documents?kind=signature`, drawn, 'signature.png')).id;
        const res = await api(`/api/admin/shipments/${id}/pod`, { method: 'POST', body: payload });
        toast('Proof of delivery saved'); emailToasts(res.emails); await rerender();
      }),
    },
      field('Received by', 'receiver_name', { required: true, value: pod?.receiver_name }),
      field('Delivery date and time', 'delivered_at', { type: 'datetime-local', hint: 'Leave empty for now.', value: pod ? new Date(Date.parse(pod.delivered_at) - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16) : '' }),
      h('div', { class: 'field field--wide' }, h('label', {}, 'Delivery photograph (JPG or PNG)'), photo),
      h('div', { class: 'field field--wide' }, h('label', {}, 'Receiver signature'), pad.node),
      field('Delivery notes', 'notes', { wide: true, value: pod?.notes, maxlength: 500 }),
      h('div', { class: 'field field--wide formfoot' },
        pkg.status !== 'delivered' ? check('Email the customer', 'notify', state.me.autoEmail) : h('span', {}),
        submit(pkg.status === 'delivered' ? 'Save proof of delivery' : 'Confirm delivery')));

    const image = (docId, alt) => docId && h('a', { href: `/api/admin/documents/${docId}`, target: '_blank', rel: 'noopener' }, h('img', { src: `/api/admin/documents/${docId}`, alt, class: 'podimg' }));
    return h('div', { class: 'stack' },
      card('Labels and printouts', h('div', { class: 'actions' },
        download(`/api/admin/shipments/${id}/label.pdf`, 'Shipping label (PDF)'),
        download(`/api/admin/shipments/${id}/summary.pdf`, 'Shipment summary (PDF)'),
        pkg.invoices.map((i) => download(`/api/admin/invoices/${i.id}/pdf`, `Invoice ${i.number} (PDF)`)))),
      card('Documents and attachments', uploader, docs),
      card('Proof of delivery',
        pod && h('div', {}, h('p', {}, h('strong', {}, `Received by ${pod.receiver_name}`), ` · ${fmtTime(pod.delivered_at)} · recorded by ${pod.recorded_by}`), pod.notes && h('p', {}, pod.notes),
          h('div', { class: 'actions' }, image(pod.photo_id, 'Delivery photograph'), image(pod.signature_id, 'Receiver signature'))),
        podForm || (!pod && empty('Not delivered yet.'))));
  }

  /* ---------- emails ---------- */
  function emailsTab() {
    const list = h('div', {});
    const draw = () => list.replaceChildren(table(['To', 'Subject', 'Result', 'Sent by', 'When'], pkg.emails.map((m) => [
      m.recipient, h('a', { href: `#/emails/${m.id}` }, m.subject), emailStatus(m), m.sent_by_name || 'Automatic', fmtTime(m.created_at),
    ]), { message: 'No emails for this shipment yet.' }));
    draw();
    tabUpdate = draw;
    return card('Customer communication', h('div', { class: 'actions' }, btn('✉ Send customer message', () => openComposer({ shipment: id, onDone: () => rerender().catch(fail) }), 'btn btn--red')), list);
  }

  /* ---------- invoices ---------- */
  function invoiceDialog() {
    modal('New invoice', (close) => {
      const lines = h('div', { class: 'rows' });
      const add = (description = '', amount = '') => {
        const row = h('div', { class: 'row row--charge' },
          h('input', { 'data-k': 'description', placeholder: 'Charge', 'aria-label': 'Charge description', value: description }),
          h('input', { 'data-k': 'amount', type: 'number', min: 0, step: '0.01', placeholder: `Amount ${state.me.currency}`, 'aria-label': 'Amount', value: amount }),
          btn('Remove', () => row.remove()));
        lines.append(row);
      };
      add('Shipping', pkg.shipping_cost_cents ? (pkg.shipping_cost_cents / 100).toFixed(2) : '');
      return h('form', {
        class: 'grid',
        onsubmit: onSubmit(async (data) => {
          const items = [...lines.children].map((r) => Object.fromEntries([...r.querySelectorAll('input')].map((i) => [i.dataset.k, i.value])));
          const res = await api('/api/admin/invoices', { method: 'POST', body: { ...data, shipment_id: id, items } });
          close(); toast(`Invoice ${res.number} created`); await rerender();
        }),
      },
        field('Bill to', 'bill_to', { options: [['sender', `Sender: ${pkg.sender_name || '—'}`], ['receiver', `Receiver: ${pkg.receiver_name || '—'}`]] }),
        field('Due date', 'due_date', { type: 'date' }),
        h('div', { class: 'field field--wide' }, h('label', {}, 'Charges'), lines, btn('+ Add charge', () => add(), 'btn btn--ghost btn--sm addnew')),
        field('Tax rate (%)', 'tax_rate', { type: 'number', min: 0, max: 100, step: '0.01', value: '0' }),
        field('Notes', 'notes', { wide: true, maxlength: 1000 }),
        h('div', { class: 'field field--wide' }, submit('Create invoice')));
    });
  }
  function invoicesTab() {
    return card('Invoices', h('div', { class: 'actions' }, btn('+ New invoice', invoiceDialog, 'btn btn--red')),
      table(['Number', 'Total', 'Status', 'Issued', 'Actions'], pkg.invoices.map((i) => [
        i.number, money(i.total_cents, i.currency), badge(i.status === 'void' ? 'neutral' : i.status, i.status), fmtDate(i.issued_at),
        h('span', { class: 'rowactions' }, download(`/api/admin/invoices/${i.id}/pdf`, 'PDF'),
          i.status !== 'paid' && i.status !== 'void' && btn('Mark paid', (e) => busy(e.target, async () => { await api(`/api/admin/invoices/${i.id}/status`, { method: 'POST', body: { status: 'paid' } }); await rerender(); })),
          i.status !== 'void' && btn('Void', (e) => { if (confirm(`Void ${i.number}?`)) busy(e.target, async () => { await api(`/api/admin/invoices/${i.id}/status`, { method: 'POST', body: { status: 'void' } }); await rerender(); }); }, 'btn btn--danger btn--sm')),
      ]), { message: 'No invoices for this shipment.' }));
  }

  const activityTab = () => card('Activity', table(['Who', 'Action', 'When'], pkg.activity.map((a) => [a.admin_name, a.action, fmtTime(a.created_at)]), { message: 'No recorded activity.' }));

  const TABS = [
    ['tracking', 'Tracking', trackingTab], ['details', 'Details', detailsTab], ['documents', 'Documents & delivery', documentsTab],
    can('comms') && ['emails', `Emails`, emailsTab], can('invoices') && ['invoices', 'Invoices', invoicesTab], can('audit') && ['activity', 'Activity', activityTab],
  ].filter(Boolean);

  function show(key) {
    const entry = TABS.find(([k]) => k === key) || TABS[0];
    current = entry[0];
    tabCleanup?.();
    tabCleanup = tabUpdate = null;
    body.replaceChildren(entry[2]());
  }

  renderHead();
  ctx.view.replaceChildren(head, tabs(TABS.map(([k, t]) => [k, t]), TABS.some(([k]) => k === current) ? current : 'tracking', show), body);
  show(current);
  ctx.live((msg) => {
    if (msg.id !== id) return;
    reload().then(() => tabUpdate?.()).catch(fail);
  });
}
