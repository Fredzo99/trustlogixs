// End-to-end API tests: temporary database and a fake SMTP server that captures mail locally.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { createServer as createHttpServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8765;
const BASE = `http://127.0.0.1:${PORT}`;
const inbox = [];
let rejectRecipient = '';
let smtp; let app; let dir;
const ids = {};

function fakeSmtp() {
  return createServer((socket) => {
    let buffer = ''; let inData = false; let message = { to: [], data: '' };
    socket.write('220 test\r\n');
    socket.on('data', (chunk) => {
      buffer += chunk.toString();
      let i;
      while ((i = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, i); buffer = buffer.slice(i + 2);
        if (inData) {
          if (line === '.') { inData = false; inbox.push(message); message = { to: [], data: '' }; socket.write('250 ok\r\n'); }
          else message.data += line + '\n';
        } else if (/^DATA/i.test(line)) { inData = true; socket.write('354 go\r\n'); }
        else if (/^RCPT TO:/i.test(line)) {
          const to = line.match(/<(.*)>/)[1];
          if (to === rejectRecipient) socket.write('550 mailbox unavailable\r\n');
          else { message.to.push(to); socket.write('250 ok\r\n'); }
        } else if (/^RSET/i.test(line)) { message = { to: [], data: '' }; socket.write('250 ok\r\n'); }
        else if (/^QUIT/i.test(line)) socket.end('221 bye\r\n');
        else socket.write('250 ok\r\n');
      }
    });
    socket.on('error', () => {});
  });
}

/** Stand-in for the OpenStreetMap geocoder: knows two places and never touches the network. */
const PLACES = { kumasi: [6.69, -1.62, 'Kumasi', 'Ghana'], lisbon: [38.7, -9.1, 'Lisbon', 'Portugal'] };
const geocoder = createHttpServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  res.setHeader('Content-Type', 'application/json');
  if (url.pathname === '/reverse') return res.end(JSON.stringify({ address: { suburb: 'Mid Atlantic', country: 'Ocean' } }));
  const q = url.searchParams.get('q').toLowerCase();
  const key = Object.keys(PLACES).find((k) => q.includes(k));
  const [lat, lon, city, country] = PLACES[key] || [];
  res.end(JSON.stringify(key ? [{ display_name: `${city}, ${country}`, lat: String(lat), lon: String(lon), address: { city, country } }] : []));
});

/** Each client keeps its own cookie, like a separate browser. */
function client() {
  let cookie = '';
  const call = async (path, { method = 'GET', body, headers = {}, raw } = {}) => {
    const res = await fetch(BASE + path, {
      method,
      headers: { 'X-Requested-With': 'tlx', 'Content-Type': raw ? 'application/octet-stream' : 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: method === 'GET' ? undefined : raw || JSON.stringify(body || {}),
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const type = res.headers.get('content-type') || '';
    return { status: res.status, type, body: type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
  };
  call.ok = async (path, options) => {
    const r = await call(path, options);
    assert.equal(r.status, 200, `${options?.method || 'GET'} ${path} -> ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
    return r.body;
  };
  return call;
}
const admin = client();
const anon = client();
const post = (c, path, body) => c.ok(path, { method: 'POST', body });
const put = (c, path, body) => c.ok(path, { method: 'PUT', body });

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const mailText = () => inbox.map((m) => m.data.replace(/=\n/g, '')).join('\n');

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'tlx-test-'));
  smtp = fakeSmtp();
  await new Promise((r) => smtp.listen(0, '127.0.0.1', r));
  await new Promise((r) => geocoder.listen(0, '127.0.0.1', r));
  writeFileSync(join(dir, 'env'), '');
  app = spawn(process.execPath, ['server.js'], {
    cwd: appDir,
    env: {
      ...process.env, ENV_FILE: join(dir, 'env'), DATA_DIR: dir, PORT: String(PORT), HOST: '127.0.0.1', APP_URL: BASE,
      ADMIN_EMAIL: 'admin@example.test', ADMIN_PASSWORD: 'correct-horse-battery',
      SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.address().port), SMTP_SECURE: 'false', SMTP_USER: '', SMTP_PASS: '', MAIL_NOREPLY: '',
      GEOCODER_URL: `http://127.0.0.1:${geocoder.address().port}/search`, GEOCODER_GAP_MS: '0',
    },
  });
  app.stderr.on('data', (d) => process.stderr.write(d));
  await new Promise((resolve, reject) => {
    app.stdout.on('data', (d) => { if (String(d).includes('running at')) resolve(); });
    app.on('exit', (code) => reject(new Error(`server exited ${code}`)));
  });
});

after(async () => {
  app.kill();
  await new Promise((r) => app.once('exit', r));
  smtp.close();
  geocoder.close();
  rmSync(dir, { recursive: true, force: true });
});

test('private files and admin API are closed to strangers', async () => {
  for (const path of ['/app/.env', '/app/data/trustlogix.db', '/assets/..%2fapp%2fserver.js', '/app-static/../server.js']) {
    assert.equal((await fetch(BASE + path)).status, 404, path);
  }
  for (const path of ['/api/admin/shipments', '/api/admin/customers', '/api/admin/reports.csv', '/api/admin/documents/1']) {
    assert.equal((await anon(path)).status, 401, path);
  }
  assert.equal((await anon('/api/login', { method: 'POST', body: {}, headers: { 'X-Requested-With': '' } })).status, 403);
  assert.equal((await anon('/api/login', { method: 'POST', body: { email: 'admin@example.test', password: 'nope' } })).status, 401);
  await post(admin, '/api/login', { email: 'admin@example.test', password: 'correct-horse-battery' });
  const me = await admin.ok('/api/admin/me');
  assert.equal(me.role, 'super_admin');
  assert.ok(me.statuses.length >= 18);
});

test('locations, branches, staff and vehicles', async () => {
  ids.origin = (await post(admin, '/api/admin/locations', { name: 'Origin Hub', type: 'hub', city: 'Dallas', country: 'USA', lat: 32.77, lng: -96.8 })).id;
  ids.dest = (await post(admin, '/api/admin/locations', { name: 'Dest Office', type: 'office', city: 'London', country: 'UK', lat: 51.5, lng: -0.12 })).id;
  ids.stop = (await post(admin, '/api/admin/locations', { name: 'Transit Port', type: 'port', city: 'Lisbon', country: 'Portugal', lat: 38.7, lng: -9.1 })).id;
  ids.branch = (await post(admin, '/api/admin/branches', { name: 'London', city: 'London' })).id;
  ids.branch2 = (await post(admin, '/api/admin/branches', { name: 'Dallas' })).id;
  const staff = (name, role, extra = {}) => post(admin, '/api/admin/users', { name, email: `${name}@example.test`, role, password: 'a-long-password-1', ...extra });
  ids.driver = (await staff('driver', 'driver')).id;
  ids.support = (await staff('support', 'support')).id;
  ids.manager = (await staff('branch', 'branch_manager', { branch_id: ids.branch2 })).id;
  assert.equal((await admin('/api/admin/users', { method: 'POST', body: { name: 'x', email: 'x@example.test', role: 'driver', password: 'short' } })).status, 400);
  ids.vehicle = (await post(admin, '/api/admin/vehicles', { plate: 'ab12 cde', type: 'van', driver_id: ids.driver })).id;
  assert.equal((await admin(`/api/admin/branches/${ids.branch2}`, { method: 'DELETE' })).status, 409);
});

test('drafts stay private and publish with an email', async () => {
  const draft = await post(admin, '/api/admin/shipments', { draft: true, service: 'sea' });
  ids.draft = draft.id;
  assert.equal(inbox.length, 0);
  assert.equal((await anon(`/api/track/${draft.tracking_number}`)).status, 404);
  assert.equal((await admin(`/api/admin/shipments/${draft.id}/events`, { method: 'POST', body: { status: 'in_transit' } })).status, 409);
  assert.equal((await admin(`/api/admin/shipments/${draft.id}`, { method: 'PUT', body: { service: 'sea' } })).status, 400, 'publishing needs full details');

  const body = {
    service: 'air', category: 'documents', description: 'Contracts', internal_notes: 'SECRET-NOTE', reference: 'PO-77',
    declared_value: '150.50', shipping_cost: '40', insured: true, insurance_provider: 'Acme', origin_id: ids.origin, destination_id: ids.dest,
    stops: [ids.stop], items: [{ description: 'Box', quantity: 2, weight_kg: 3.5, length_cm: 10, width_cm: 20, height_cm: 30 }],
    new_sender: { name: 'Sam Sender', email: 'sam@example.test', phone: '555-0100', address: '1 Secret Street', state: 'TX' },
    new_receiver: { name: 'Rita <b>Receiver</b>', email: 'rita@example.test' },
    assigned_to: ids.support, driver_id: ids.driver, branch_id: ids.branch,
  };
  await put(admin, `/api/admin/shipments/${draft.id}`, body);
  const p = await admin.ok(`/api/admin/shipments/${draft.id}`);
  assert.equal(p.is_draft, 0);
  assert.equal(p.pieces, 2);
  assert.equal(p.weight_kg, 7);
  assert.equal(p.declared_value_cents, 15050);
  assert.equal(p.stops.length, 1);
  assert.equal(p.events.length, 1);
  ids.p = p.id; ids.number = p.tracking_number; ids.sender = p.sender_id; ids.driverUrl = p.driver_url;
  assert.deepEqual(inbox.flatMap((m) => m.to).sort(), ['rita@example.test', 'sam@example.test']);
  assert.ok(mailText().includes(p.tracking_number));
  const logged = (await admin.ok('/api/admin/emails')).rows;
  for (const row of logged) assert.ok(!(await admin.ok(`/api/admin/emails/${row.id}`)).html.includes('<b>Receiver'), 'names are escaped in email HTML');
  assert.match(p.tracking_number, /^TLX[2-9A-HJ-NP-Z]{10}$/);
});

test('duplicate customers are refused and failures roll back', async () => {
  assert.equal((await admin('/api/admin/customers', { method: 'POST', body: { name: 'Other', email: 'SAM@example.test' } })).status, 409);
  const count = (await admin.ok('/api/admin/customers')).length;
  assert.equal((await admin('/api/admin/shipments', { method: 'POST', body: { service: 'air', new_sender: { name: 'New Person', email: 'new@example.test' }, receiver_id: ids.sender, origin_id: ids.origin, destination_id: 999 } })).status, 400);
  assert.equal((await admin.ok('/api/admin/customers')).length, count);
});

test('tracking updates: history, auto email, back-dating, privacy', async () => {
  const sent = inbox.length;
  const up = await post(admin, `/api/admin/shipments/${ids.p}/events`, { status: 'in_transit', location_id: ids.stop, note: 'Departed', internal_note: 'SECRET-INTERNAL', eta: '2031-02-03' });
  assert.equal(up.emails.length, 2, 'in transit notifies automatically');
  const thisMinute = new Date(Math.floor(Date.now() / 60_000) * 60_000).toISOString();
  assert.equal((await post(admin, `/api/admin/shipments/${ids.p}/events`, { status: 'processing', event_at: thisMinute })).emails.length, 0, 'processing does not');
  assert.equal((await admin.ok(`/api/admin/shipments/${ids.p}`)).status, 'processing', 'a minute-precision time counts as now');
  await post(admin, `/api/admin/shipments/${ids.p}/events`, { status: 'in_transit', place: 'At sea', notify: false });
  await post(admin, `/api/admin/shipments/${ids.p}/events`, { status: 'picked_up', event_at: '2020-01-01T00:00:00Z', notify: false });
  assert.equal(inbox.length, sent + 2);
  assert.equal((await admin(`/api/admin/shipments/${ids.p}/events`, { method: 'POST', body: { status: 'in_transit', event_at: '2099-01-01T00:00:00Z' } })).status, 400);

  const p = await admin.ok(`/api/admin/shipments/${ids.p}`);
  assert.equal(p.status, 'in_transit', 'an older event does not move the status back');
  assert.equal(p.events.length, 5);
  assert.equal(p.eta, '2031-02-03');
  assert.equal(p.events.find((e) => e.note === 'Departed').admin_name, 'Administrator');

  const view = await anon.ok(`/api/track/${ids.number.toLowerCase()}`);
  assert.equal(view.description, 'Contracts');
  assert.equal(view.stage, 2);
  const text = JSON.stringify(view);
  for (const secret of ['SECRET-NOTE', 'SECRET-INTERNAL', 'sam@example.test', '555-0100', 'Secret Street', 'Acme', '15050']) {
    assert.ok(!text.includes(secret), `public view leaks ${secret}`);
  }
});

test('documents, visibility and file type checks', async () => {
  const up = (kind, name, buf, extra = '') => admin(`/api/admin/shipments/${ids.p}/documents?kind=${kind}&name=${name}${extra}`, { method: 'POST', raw: buf });
  assert.equal((await up('package', 'evil.png', Buffer.from('<script>alert(1)</script>'))).status, 400);
  const hidden = (await up('customs', 'form.pdf', Buffer.from('%PDF-1.4 test'))).body;
  const shown = (await up('package', 'photo.png', PNG, '&visible=1')).body;
  assert.equal((await anon(`/api/track/${ids.number}/documents/${hidden.id}`)).status, 404);
  assert.equal((await anon(`/api/track/${ids.number}/documents/${shown.id}`)).status, 200);
  assert.equal((await admin(`/api/admin/documents/${hidden.id}`)).status, 200);
});

test('composer sanitises, attaches, records provider rejections and retries', async () => {
  const compose = await admin.ok(`/api/admin/compose?shipment=${ids.p}&template=delayed`);
  assert.ok(compose.subject.includes(ids.number));
  assert.ok(compose.body.includes('2031-02-03'));
  const file = (await admin(`/api/admin/attachments?shipment=${ids.p}&name=note.txt`, { method: 'POST', raw: Buffer.from('hello') })).body;
  const before = inbox.length;
  const sent = await post(admin, '/api/admin/emails', { shipment_id: ids.p, contact_id: ids.sender, to: 'sam@example.test', subject: 'Hi', body: '<p onclick="x()">Hello <b>Sam</b><script>bad()</script><a href="javascript:alert(1)">x</a></p>', attachments: [file.id] });
  assert.equal(sent.emails[0].status, 'sent');
  assert.ok(inbox[before].data.includes('note.txt'));
  const stored = await admin.ok(`/api/admin/emails/${sent.emails[0].id}`);
  for (const bad of ['onclick', 'bad()', 'javascript:']) assert.ok(!stored.html.includes(bad), bad);
  assert.ok(stored.html.includes('<b>Sam</b>'));

  rejectRecipient = 'sam@example.test';
  const failed = await post(admin, '/api/admin/emails', { to: 'sam@example.test', subject: 'Re: Hi', body: '<p>Again</p>', parent_id: sent.emails[0].id });
  assert.equal(failed.emails[0].status, 'failed', 'a rejected message is never marked sent');
  assert.match(failed.emails[0].error, /550|unavailable/i);
  rejectRecipient = '';
  const retried = await post(admin, `/api/admin/emails/${failed.emails[0].id}/resend`);
  assert.equal(retried.status, 'sent');
  assert.equal((await admin.ok(`/api/admin/emails/${failed.emails[0].id}`)).thread.length, 1);
});

test('roles limit what staff can see and do', async () => {
  const driver = client(); const support = client(); const manager = client();
  for (const [c, name] of [[driver, 'driver'], [support, 'support'], [manager, 'branch']]) {
    await post(c, '/api/login', { email: `${name}@example.test`, password: 'a-long-password-1' });
  }
  const list = await driver.ok('/api/admin/shipments');
  assert.equal(list.total, 1);
  assert.equal(list.rows[0].declared_value_cents, undefined);
  assert.equal(list.rows[0].internal_notes, undefined);
  for (const path of ['/api/admin/dashboard', '/api/admin/customers', '/api/admin/settings', '/api/admin/emails', '/api/admin/users', '/api/admin/reports']) {
    assert.equal((await driver(path)).status, 403, `driver ${path}`);
  }
  assert.equal((await driver(`/api/admin/shipments/${ids.p}`, { method: 'DELETE' })).status, 403);
  assert.equal((await driver(`/api/admin/shipments/${ids.p}/events`, { method: 'POST', body: { status: 'cancelled' } })).status, 403);
  const other = (await post(admin, '/api/admin/shipments', { service: 'land', sender_id: ids.sender, receiver_id: ids.sender, origin_id: ids.origin, destination_id: ids.dest, notify: false })).id;
  ids.other = other;
  assert.equal((await driver(`/api/admin/shipments/${other}`)).status, 404);
  assert.equal((await manager.ok('/api/admin/shipments')).total, 0, 'branch manager sees only their branch');
  assert.equal((await manager(`/api/admin/shipments/${ids.p}`)).status, 404);
  assert.equal((await support(`/api/admin/shipments/${ids.p}/events`, { method: 'POST', body: { status: 'delivered' } })).status, 403);
  assert.equal((await support('/api/admin/users')).status, 403);
  ids.driverClient = driver;
});

test('places are found automatically; stop updates send a no-reply email with the message', async () => {
  const made = await post(admin, '/api/admin/locations', { name: 'Kumasi Depot', type: 'warehouse', city: 'Kumasi', country: 'Ghana' });
  const find = async () => (await admin.ok('/api/admin/locations')).find((l) => l.id === made.id);
  assert.equal((await find()).lat, 6.69);
  await put(admin, `/api/admin/locations/${made.id}`, { name: 'Renamed', type: 'warehouse', city: 'Kumasi', country: 'Ghana' });
  assert.equal((await find()).lat, 6.69);
  assert.equal((await admin('/api/admin/locations', { method: 'POST', body: { name: 'Nowhere', type: 'hub', city: 'Zzz' } })).status, 400);

  const p = (await post(admin, '/api/admin/shipments', { service: 'land', sender_id: ids.sender, receiver_id: ids.sender, origin_id: ids.origin, destination_id: ids.dest, stops: [ids.stop], notify: false })).id;
  const states = async () => (await admin.ok(`/api/admin/shipments/${p}`)).route.map((r) => r.state);
  assert.deepEqual(await states(), ['ahead']);

  const before = inbox.length;
  const at = await post(admin, `/api/admin/shipments/${p}/events`, { status: 'stopped', location_id: ids.stop, note: 'Line one\nLine two', notify: true });
  assert.ok(at.emails.length);
  assert.deepEqual(await states(), ['here']);
  const mail = inbox[before].data.replace(/=\n/g, '');
  assert.ok(mail.includes('Auto-Submitted: auto-generated'));
  assert.ok(!/^Reply-To:/mi.test(mail));
  const stored = await admin.ok(`/api/admin/emails/${at.emails[0].id}`);
  assert.ok(stored.html.includes('Line one<br>Line two'));
  assert.ok(stored.html.includes('Please do not reply'));
  assert.ok(stored.subject.includes('Stopped in Transit'));

  const typed = await post(admin, `/api/admin/shipments/${p}/events`, { status: 'awaiting_clearance', place: 'Kumasi', notify: false });
  assert.equal(typed.map.found, 'Kumasi, Ghana');
  const view = await admin.ok(`/api/admin/shipments/${p}`);
  assert.equal(view.current_lat, 6.69);
  assert.equal(view.route[0].state, 'passed');
  const unknown = await post(admin, `/api/admin/shipments/${p}/events`, { status: 'in_transit', place: 'Somewhere odd', notify: false });
  assert.equal(unknown.map.found, '');
  const tracked = await anon.ok(`/api/track/${view.tracking_number}`);
  assert.equal(tracked.route.length, 1);
  assert.equal(tracked.current.lat, 6.69, 'the marker stays put when a place is unknown');
  await admin.ok(`/api/admin/shipments/${p}`, { method: 'DELETE' });
});

test('bulk actions', async () => {
  const out = await post(admin, '/api/admin/shipments/bulk', { ids: [ids.p, ids.other], action: 'status', status: 'out_for_delivery', notify: false });
  assert.equal(out.done, 2);
  assert.equal((await post(admin, '/api/admin/shipments/bulk', { ids: [ids.other], action: 'delete' })).done, 1);
  assert.equal((await admin(`/api/admin/shipments/${ids.other}`)).status, 404);
});

test('driver GPS, proof of delivery and PDFs', async () => {
  const token = ids.driverUrl.split('/').pop();
  await post(anon, `/api/drive/${token}/position`, { lat: 40, lng: -50, accuracy: 8 });
  assert.equal((await anon.ok(`/api/track/${ids.number}`)).live, true);
  let named = '';
  for (let i = 0; i < 40 && !named.startsWith('Near'); i++) {
    await new Promise((r) => setTimeout(r, 100));
    named = (await anon.ok(`/api/track/${ids.number}`)).current.label;
  }
  assert.equal(named, 'Near Mid Atlantic, Ocean');

  const d = ids.driverClient;
  const upload = async (kind) => (await d(`/api/admin/shipments/${ids.p}/documents?kind=${kind}&name=${kind}.png`, { method: 'POST', raw: PNG })).body.id;
  await post(d, `/api/admin/shipments/${ids.p}/pod`, { receiver_name: 'Rita R', photo_id: await upload('pod_photo'), signature_id: await upload('signature') });
  const p = await admin.ok(`/api/admin/shipments/${ids.p}`);
  assert.equal(p.status, 'delivered');
  assert.ok(p.delivered_at);
  assert.equal(p.pod.receiver_name, 'Rita R');
  assert.equal((await anon(`/api/drive/${token}/position`, { method: 'POST', body: { lat: 1, lng: 1 } })).status, 409);
  assert.equal((await anon.ok(`/api/track/${ids.number}`)).signed_by, 'Rita');

  for (const path of [`/api/admin/shipments/${ids.p}/label.pdf`, `/api/admin/shipments/${ids.p}/summary.pdf`, `/api/admin/labels.pdf?ids=${ids.p}`]) {
    const r = await admin(path);
    assert.equal(r.status, 200, path);
    assert.equal(r.body.subarray(0, 5).toString(), '%PDF-', path);
    assert.ok(r.body.length > 3000, path);
  }
});

test('invoices, dashboard, reports and exports', async () => {
  const inv = await post(admin, '/api/admin/invoices', { shipment_id: ids.p, tax_rate: 10, items: [{ description: 'Freight', amount: '100' }, { description: 'Insurance', amount: '20.55' }] });
  assert.match(inv.number, /^INV-\d{4}-00001$/);
  let dash = await admin.ok('/api/admin/dashboard');
  assert.equal(dash.revenue[0].outstanding, 13261);
  await post(admin, `/api/admin/invoices/${inv.id}/status`, { status: 'paid' });
  dash = await admin.ok('/api/admin/dashboard?from=2020-01-01');
  assert.equal(dash.revenue[0].paid, 13261);
  assert.equal(dash.buckets.delivered, 1);
  assert.ok(dash.volume.points.length > 1);
  assert.ok(dash.actions.length);
  for (const key of ['byStatus', 'byMethod', 'byCountry']) {
    const labels = dash[key].map((r) => r.label);
    assert.equal(new Set(labels).size, labels.length, `${key} has one row per label`);
  }
  assert.equal((await admin(`/api/admin/invoices/${inv.id}/pdf`)).body.subarray(0, 5).toString(), '%PDF-');

  await post(admin, '/api/admin/shipments', { service: 'air', draft: true, reference: '=HYPERLINK("x")' });
  const report = await admin.ok(`/api/admin/reports?status=delivered&method=air&destination=${ids.dest}&customer=${ids.sender}&employee=${ids.driver}`);
  assert.equal(report.summary.delivered, 1);
  assert.equal((await admin.ok('/api/admin/reports?from=2099-01-01')).summary.shipments, 0);
  const csv = (await admin('/api/admin/export.csv?status=draft')).body.toString();
  assert.ok(csv.includes("'=HYPERLINK"), 'formulas are neutralised');
  assert.equal((await admin('/api/admin/reports.pdf')).body.subarray(0, 5).toString(), '%PDF-');
  assert.ok((await admin('/api/admin/reports.csv')).body.toString().includes(ids.number));
  const sorted = await admin.ok('/api/admin/shipments?sort=customer&dir=asc&size=5&page=1&q=PO-77');
  assert.equal(sorted.total, 1);
});

test('settings, statuses, templates and the audit log', async () => {
  const s = await admin.ok('/api/admin/settings');
  await put(admin, '/api/admin/settings/shipment', { ...s.shipment, prefix: 'abc', random_length: 9 });
  const made = await post(admin, '/api/admin/shipments', { service: 'air', draft: true });
  assert.match(made.tracking_number, /^ABC.{9}$/);
  assert.equal((await admin('/api/admin/settings/shipment', { method: 'PUT', body: { ...s.shipment, methods: [{ key: 'sea', label: 'Sea' }] } })).status, 409);
  await put(admin, '/api/admin/settings/email', { ...s.email, notify_parties: 'receiver', sender_name: 'TLX Desk' });
  const custom = await post(admin, '/api/admin/statuses', { label: 'Held at Depot', tone: 'warn', stage: 2, notify: true });
  const p = await post(admin, '/api/admin/shipments', { service: 'air', sender_id: ids.sender, receiver_id: ids.sender, origin_id: ids.origin, destination_id: ids.dest, notify: false });
  const up = await post(admin, `/api/admin/shipments/${p.id}/events`, { status: custom.key });
  assert.equal(up.emails.length, 1);
  assert.equal((await admin(`/api/admin/statuses/${custom.key}`, { method: 'DELETE' })).status, 409);
  await put(admin, '/api/admin/templates/general', { name: 'General', subject: 'Hello {{tracking_number}}', body: '<p>Hi {{customer_name}}</p>' });
  await post(admin, '/api/admin/test-email', { to: 'admin@example.test' });
  await admin.ok('/api/admin/logo?name=logo.png', { method: 'POST', raw: PNG });
  assert.equal((await anon('/api/logo')).status, 200);
  const log = await admin.ok('/api/admin/audit');
  const actions = log.rows.map((r) => r.action);
  for (const a of ['Settings changed', 'Status created', 'Email template edited']) assert.ok(actions.includes(a), a);
  assert.ok((await admin.ok('/api/admin/audit?q=Tracking')).total > 0);
  assert.ok((await admin.ok('/api/admin/logins')).length >= 4);
});

test('customer account: password link, login, suspend', async () => {
  const before = inbox.length;
  const sent = await post(admin, `/api/admin/customers/${ids.sender}/password-link`);
  assert.equal(sent.link, '', 'the link is not shown to staff when email works');
  const token = mailText().match(/account\?token=(?:3D)?([A-Za-z0-9_-]{40,})/)?.[1];
  assert.ok(inbox.length > before && token, 'link was emailed');
  const stored = await admin.ok(`/api/admin/emails/${sent.emails[0].id}`);
  assert.ok(!stored.html.includes(token) && !stored.text.includes(token), 'one-time link is not stored');
  assert.equal((await admin(`/api/admin/emails/${sent.emails[0].id}/resend`, { method: 'POST' })).status, 409);

  const customer = client();
  assert.equal((await customer('/api/account/password', { method: 'POST', body: { token, password: 'short' } })).status, 400);
  await post(customer, '/api/account/password', { token, password: 'customer-pass-123' });
  assert.equal((await customer('/api/account/password', { method: 'POST', body: { token, password: 'customer-pass-456' } })).status, 400, 'single use');
  await post(customer, '/api/account/login', { email: 'sam@example.test', password: 'customer-pass-123' });
  const mine = await customer.ok('/api/account/me');
  assert.ok(mine.shipments.some((s) => s.tracking_number === ids.number));
  await post(admin, `/api/admin/customers/${ids.sender}/status`, { status: 'suspended' });
  assert.equal((await customer('/api/account/me')).status, 401);
  assert.equal((await customer('/api/account/login', { method: 'POST', body: { email: 'sam@example.test', password: 'customer-pass-123' } })).status, 401);
  const profile = await admin.ok(`/api/admin/customers/${ids.sender}`);
  assert.ok(profile.shipments.length && profile.emails.length);
  assert.equal(profile.password_hash, undefined);
});

test('deactivated staff lose access; live stream pushes updates', async () => {
  const user = (await admin.ok('/api/admin/users')).find((u) => u.id === ids.driver);
  await put(admin, `/api/admin/users/${ids.driver}`, { ...user, active: false });
  assert.equal((await ids.driverClient('/api/admin/shipments')).status, 401);

  const abort = new AbortController();
  const res = await fetch(`${BASE}/api/track/${ids.number}/stream`, { signal: abort.signal });
  const reader = res.body.getReader();
  await reader.read();
  await post(admin, `/api/admin/shipments/${ids.p}/events`, { status: 'on_hold', note: 'stream check', notify: false });
  let seen = '';
  while (!seen.includes('stream check')) seen += new TextDecoder().decode((await reader.read()).value);
  abort.abort();
});
