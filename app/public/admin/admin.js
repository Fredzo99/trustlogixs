/* Shell, navigation and routing. Each screen lives in ./screens/. */
import { api, h } from '/app-static/shared/common.js';
import { busy, can, empty, fail, field, link, onSubmit, state, submit, toast } from './ui.js';
import { dashboard } from './screens/dashboard.js';
import { shipmentForm, shipments } from './screens/shipments.js';
import { shipmentDetail } from './screens/shipment.js';
import { customerProfile, customers } from './screens/customers.js';
import { emails } from './screens/emails.js';
import { fleet, locations, team } from './screens/operations.js';
import { auditLog, invoices, reports } from './screens/business.js';
import { account, settings } from './screens/settings.js';

const root = document.getElementById('root');
let stream = null;
let onLive = null;
let renderSeq = 0;

const ICONS = {
  dashboard: 'M3 3h8v8H3zM13 3h8v5h-8zM13 10h8v11h-8zM3 13h8v8H3z',
  shipments: 'M3 7l9-4 9 4v10l-9 4-9-4zM3 7l9 4 9-4M12 11v10',
  customers: 'M9 11a4 4 0 100-8 4 4 0 000 8zM2 21c0-4 3-6 7-6s7 2 7 6M16 4a4 4 0 010 7M18 15c3 .5 4 3 4 6',
  emails: 'M3 5h18v14H3zM3 6l9 7 9-7',
  invoices: 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6',
  reports: 'M4 20V4M4 20h16M8 16v-5M13 16V8M18 16v-9',
  locations: 'M12 21s-7-6-7-12a7 7 0 0114 0c0 6-7 12-7 12zM12 11a2 2 0 100-4 2 2 0 000 4z',
  fleet: 'M2 6h12v10H2zM14 10h4l4 3v3h-8M6 19a2 2 0 100-4 2 2 0 000 4zM18 19a2 2 0 100-4 2 2 0 000 4z',
  team: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4 21c0-4 4-6 8-6s8 2 8 6',
  audit: 'M12 3l8 3v6c0 5-4 8-8 9-4-1-8-4-8-9V6zM9 12l2 2 4-4',
  settings: 'M12 15a3 3 0 100-6 3 3 0 000 6zM12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2',
  account: 'M7 11V7a5 5 0 0110 0v4M5 11h14v10H5z',
};
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

// key, label, permission needed, screen
const NAV = [
  ['dashboard', 'Dashboard', 'dashboard', dashboard],
  ['shipments', 'Shipments', 'shipments.view', shipments],
  ['customers', 'Customers', 'customers.view', customers],
  ['emails', 'Communication', 'comms', emails],
  ['invoices', 'Invoices', 'invoices', invoices],
  ['reports', 'Reports', 'reports', reports],
  ['locations', 'Locations', 'locations.edit', locations],
  ['fleet', 'Branches & vehicles', 'fleet', fleet],
  ['team', 'Employees', 'employees.view', team],
  ['audit', 'Audit log', 'audit', auditLog],
  ['settings', 'Settings', 'settings', settings],
  ['account', 'My account', null, account],
];
const allowed = () => NAV.filter(([, , perm]) => !perm || can(perm));
const home = () => allowed()[0][0];

function showShell() {
  const side = h('aside', { class: 'side', id: 'side' },
    h('a', { href: `#/${home()}`, class: 'side__logo' }, h('img', { src: '/assets/img/logo-light.png', alt: 'TrustLogix Global' })),
    h('nav', { 'aria-label': 'Admin' }, allowed().map(([k, text]) => h('a', { href: `#/${k}`, 'data-nav': k, title: text }, icon(k), h('span', {}, state.me.role === 'driver' && k === 'shipments' ? 'My shipments' : text)))),
    h('div', { class: 'side__foot' },
      h('a', { href: '/', target: '_blank', rel: 'noopener' }, 'View website'),
      h('a', { href: '/track', target: '_blank', rel: 'noopener' }, 'Tracking page'),
      h('small', {}, `${state.me.name} · ${state.me.role_label}`),
      h('button', { type: 'button', class: 'btn btn--ghost btn--sm', onclick: (e) => busy(e.target, async () => { await api('/api/logout', { method: 'POST' }); signedOut(); }) }, 'Sign out')),
    h('button', {
      type: 'button', class: 'side__collapse', 'aria-label': 'Collapse or expand sidebar',
      onclick: () => localStorage.setItem('tlx.side', document.body.classList.toggle('side-mini') ? 'mini' : ''),
    }, '⇤'));
  document.body.classList.toggle('side-mini', localStorage.getItem('tlx.side') === 'mini');
  const toggle = (open) => { document.body.classList.toggle('side-open', open); menu.setAttribute('aria-expanded', String(open)); };
  const menu = h('button', { type: 'button', class: 'iconbtn', 'aria-label': 'Menu', 'aria-expanded': 'false', 'aria-controls': 'side', onclick: () => toggle(!document.body.classList.contains('side-open')) }, '☰');
  side.addEventListener('click', (e) => { if (e.target.closest('a')) toggle(false); });
  root.replaceChildren(h('div', { class: 'topline noprint' }, menu, h('strong', {}, 'TrustLogix Admin')), side,
    h('div', { class: 'backdrop', onclick: () => toggle(false) }), h('main', { class: 'main', id: 'main' }));
}

function teardown() {
  state.cleanups.splice(0).forEach((fn) => { try { fn(); } catch { /* already removed */ } });
  onLive = null;
  document.querySelectorAll('dialog').forEach((d) => d.close());
}

function signedOut() {
  state.me = null;
  stream?.close();
  teardown();
  document.body.classList.remove('side-open', 'side-mini');
  root.replaceChildren(h('main', { class: 'login' }, h('form', {
    class: 'card',
    onsubmit: onSubmit(async (data) => { await api('/api/login', { method: 'POST', body: data }); await start(); }),
  },
    h('img', { src: '/assets/img/logo-dark.png', alt: 'TrustLogix Global' }),
    h('h1', {}, 'Staff sign in'),
    field('Email', 'email', { type: 'email', required: true, autocomplete: 'username' }),
    field('Password', 'password', { type: 'password', required: true, autocomplete: 'current-password' }),
    submit('Sign in'))));
}
state.onUnauthorised = signedOut;

async function route() {
  if (!state.me) return;
  const seq = ++renderSeq;
  const [path, search] = location.hash.slice(2).split('?');
  const [section = '', a, b] = path.split('/');
  let entry = allowed().find(([k]) => k === section) || allowed()[0];
  let screen = entry[3]; let arg = a;
  if (entry[0] === 'shipments' && a === 'new' && can('shipments.edit')) { screen = shipmentForm; arg = null; }
  else if (entry[0] === 'shipments' && b === 'edit' && can('shipments.edit')) screen = shipmentForm;
  else if (entry[0] === 'shipments' && a && a !== 'new') screen = shipmentDetail;
  else if (entry[0] === 'customers' && a) screen = customerProfile;

  teardown();
  document.querySelectorAll('[data-nav]').forEach((el) => {
    const on = el.dataset.nav === entry[0];
    el.classList.toggle('is-active', on);
    if (on) el.setAttribute('aria-current', 'page'); else el.removeAttribute('aria-current');
  });
  // Each visit renders into its own container so a slow earlier screen cannot overwrite a later one.
  const view = h('div', { class: 'stack' }, h('p', { class: 'hint' }, 'Loading…'));
  document.getElementById('main').replaceChildren(view);
  window.scrollTo(0, 0);
  const ctx = { view, arg, query: new URLSearchParams(search), live: (fn) => { if (seq === renderSeq) onLive = fn; } };
  try { await screen(ctx); }
  catch (e) { if (seq === renderSeq) { view.replaceChildren(empty(e.message, link(`#/${home()}`, 'Go back'))); fail(e); } }
}

async function start() {
  try { state.me = await api('/api/admin/me'); } catch (e) { signedOut(); if (e.status !== 401) toast(e.message, 'error'); return; }
  showShell();
  stream?.close();
  let timer;
  stream = new EventSource('/api/admin/stream');
  stream.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    // Drivers and branch staff only react to changes; the data itself is re-fetched with their permissions.
    clearTimeout(timer);
    timer = setTimeout(() => onLive?.(msg), 300);
  };
  await route();
}

addEventListener('hashchange', route);
document.addEventListener('click', (e) => {
  for (const menu of document.querySelectorAll('details.menu[open]')) if (!menu.contains(e.target)) menu.open = false;
});
start();
