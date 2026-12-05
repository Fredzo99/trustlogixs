/* Customer account: set a password from an emailed link, sign in, see your shipments. */
import { api, badge, fmtDate, h } from '/app-static/shared/common.js';

const root = document.getElementById('root');
const token = new URLSearchParams(location.search).get('token');

const input = (label, name, type, autocomplete) => h('div', {}, h('label', { for: name }, label), h('input', { id: name, name, type, autocomplete, required: true }));

function formCard(title, fields, buttonText, onSend, ...extra) {
  const message = h('p', { class: 'formmsg', role: 'status' });
  const form = h('form', {
    class: 'card authcard',
    onsubmit: async (e) => {
      e.preventDefault();
      e.submitter.disabled = true;
      message.textContent = '';
      try { message.textContent = (await onSend(Object.fromEntries(new FormData(form)))) || ''; message.classList.remove('is-error'); }
      catch (err) { message.textContent = err.message; message.classList.add('is-error'); }
      e.submitter.disabled = false;
    },
  }, h('h1', {}, title), fields, h('button', { class: 'btn btn--red', type: 'submit' }, buttonText), message, extra);
  return form;
}

const linkButton = (text, onclick) => h('button', { type: 'button', class: 'textbtn', onclick }, text);

function showSetPassword() {
  root.replaceChildren(formCard('Set your password', [input('New password', 'password', 'password', 'new-password')], 'Save password', async ({ password }) => {
    await api('/api/account/password', { method: 'POST', body: { token, password } });
    history.replaceState(null, '', '/account');
    showLogin('Password saved. Sign in below.');
  }));
}

function showForgot() {
  root.replaceChildren(formCard('Reset your password', [input('Email', 'email', 'email', 'email')], 'Email me a link', async ({ email }) => {
    await api('/api/account/forgot', { method: 'POST', body: { email } });
    return 'If that address is registered with us, a link is on its way.';
  }, linkButton('Back to sign in', () => showLogin())));
}

function showLogin(note) {
  root.replaceChildren(
    ...(note ? [h('p', { class: 'message' }, note)] : []),
    formCard('Customer sign in', [input('Email', 'email', 'email', 'username'), input('Password', 'password', 'password', 'current-password')], 'Sign in', async (data) => {
      await api('/api/account/login', { method: 'POST', body: data });
      await showShipments();
    }, linkButton('Forgot or never set your password?', showForgot)));
}

async function showShipments() {
  const me = await api('/api/account/me');
  root.replaceChildren(h('section', { class: 'card' },
    h('div', { class: 'summary__head' }, h('div', {}, h('h1', {}, `Hello, ${me.name}`), h('p', { class: 'label' }, me.email)),
      h('button', { type: 'button', class: 'btn btn--ghost', onclick: async () => { await api('/api/account/logout', { method: 'POST' }); showLogin(); } }, 'Sign out')),
    me.shipments.length
      ? h('ul', { class: 'mine' }, me.shipments.map((s) => h('li', {},
        h('a', { href: `/track?number=${s.tracking_number}` }, s.tracking_number),
        h('span', {}, `${s.role} · ${s.origin || '—'} → ${s.destination || '—'}`),
        h('span', {}, s.eta ? `Expected ${fmtDate(s.eta)}` : `Created ${fmtDate(s.created_at)}`),
        badge(s.tone, s.status_label))))
      : h('p', {}, 'You have no shipments yet.')));
}

if (token) showSetPassword();
else showShipments().catch((e) => showLogin(e.status === 401 ? '' : e.message));
