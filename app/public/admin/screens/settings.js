import { api, badge, fmtTime, h, upload } from '/app-static/shared/common.js';
import {
  btn, busy, card, check, emailToasts, fail, field, modal, onSubmit, pageHead, state, submit, table, tabs, toast,
} from '../ui.js';

const TONES = { neutral: 'Grey', progress: 'Blue', warn: 'Amber', good: 'Green', bad: 'Red' };
const STAGES = { '-1': 'Keep previous step', 0: 'Registered', 1: 'Picked up', 2: 'In transit', 3: 'Out for delivery', 4: 'Delivered' };
const BUCKETS = { pending: 'Pending', booked: 'Booked', processing: 'Processing', transit: 'In transit', arrived: 'Arrived', customs: 'Customs', out: 'Out for delivery', delayed: 'Delayed', cancelled: 'Cancelled', delivered: 'Delivered' };

export async function settings(ctx) {
  const body = h('div', { class: 'stack' });
  let data = await api('/api/admin/settings');
  const refresh = async () => { data = await api('/api/admin/settings'); state.me = await api('/api/admin/me'); };

  const saveForm = (section, collect, ...children) => h('form', {
    class: 'grid',
    onsubmit: onSubmit(async (values, form) => {
      await api(`/api/admin/settings/${section}`, { method: 'PUT', body: collect(values, form) });
      await refresh(); toast('Settings saved');
    }),
  }, children, h('div', { class: 'field field--wide actions' }, submit('Save settings')));

  const company = () => {
    const c = data.company;
    const file = h('input', { type: 'file', accept: 'image/png,image/jpeg', 'aria-label': 'Logo file' });
    return [
      card('Company', saveForm('company', (v) => v,
        field('Company name', 'name', { required: true, value: c.name }), field('Tagline', 'tagline', { value: c.tagline }),
        field('Phone', 'phone', { value: c.phone }), field('Support email', 'support_email', { type: 'email', value: c.support_email }),
        field('Office address', 'address', { value: c.address, wide: true }), field('Website', 'website', { value: c.website }))),
      card('Logo', h('p', { class: 'hint' }, 'Used on emails, labels and PDFs. Leave as is to use the approved TrustLogix logo. Emails have a dark header, so a light version works best.'),
        h('img', { class: 'logopreview', alt: 'Current logo', src: c.logo_document_id ? `/api/admin/documents/${c.logo_document_id}` : '/assets/img/logo-email.png' }),
        h('div', { class: 'actions' }, file,
          btn('Upload logo', (e) => busy(e.target, async () => {
            if (!file.files[0]) return toast('Choose an image first.', 'warn');
            await upload('/api/admin/logo', file.files[0]); await refresh(); show('company'); toast('Logo updated');
          }), 'btn'),
          c.logo_document_id && btn('Use the TrustLogix logo', (e) => busy(e.target, async () => {
            await api('/api/admin/settings/company', { method: 'PUT', body: { ...c, remove_logo: true } }); await refresh(); show('company');
          })))),
    ];
  };

  const shipment = () => {
    const s = data.shipment;
    const methods = h('div', { class: 'rows' });
    const add = (m = {}) => {
      const row = h('div', { class: 'row row--charge', 'data-key': m.key || '' },
        h('input', { 'data-k': 'label', value: m.label || '', placeholder: 'Method name', 'aria-label': 'Method name' }),
        h('input', { 'data-k': 'days', type: 'number', min: 0, max: 365, value: m.days ?? '', placeholder: 'Delivery days', 'aria-label': 'Default delivery days' }),
        btn('Remove', () => row.remove()));
      methods.append(row);
    };
    s.methods.forEach(add);
    return [card('Tracking numbers and shipping methods', saveForm('shipment',
      (v) => ({ ...v, methods: [...methods.children].map((r) => ({ key: r.dataset.key, ...Object.fromEntries([...r.querySelectorAll('input')].map((i) => [i.dataset.k, i.value])) })) }),
      field('Tracking number prefix (2–6 letters)', 'prefix', { required: true, value: s.prefix, maxlength: 6 }),
      field('Random characters after the prefix (8–14)', 'random_length', { type: 'number', min: 8, max: 14, required: true, value: s.random_length, hint: 'Random on purpose, so numbers cannot be guessed.' }),
      field('Currency code', 'currency', { required: true, value: s.currency, maxlength: 3 }),
      h('div', { class: 'field field--wide' }, h('label', {}, 'Shipping methods and default delivery days'), methods, btn('+ Add method', () => add(), 'btn btn--ghost btn--sm addnew'))))];
  };

  const statusDialog = (s) => modal(s ? `Edit status: ${s.label}` : 'New status', (close) => h('form', {
    class: 'grid',
    onsubmit: onSubmit(async (v) => {
      await api(s ? `/api/admin/statuses/${s.key}` : '/api/admin/statuses', { method: s ? 'PUT' : 'POST', body: { ...v, notify: v.notify === 'on', active: v.active === 'on', is_final: v.is_final === 'on' } });
      await refresh(); close(); show('statuses'); toast('Status saved');
    }),
  },
    field('Status name', 'label', { required: true, value: s?.label, maxlength: 60 }),
    field('Colour', 'tone', { value: s?.tone || 'progress', options: Object.entries(TONES) }),
    field('Progress step on tracking page', 'stage', { value: String(s?.stage ?? 2), options: Object.entries(STAGES) }),
    !s?.system && field('Dashboard group', 'bucket', { value: s?.bucket || 'processing', options: Object.entries(BUCKETS) }),
    field('Order in lists', 'sort', { type: 'number', min: 0, value: s?.sort ?? 999 }),
    h('div', { class: 'field field--wide checks' },
      check('Email customers when a shipment changes to this status', 'notify', s?.notify),
      check('Available to choose', 'active', s ? s.active : true),
      !s?.system && check('This closes the shipment (no more GPS)', 'is_final', s?.is_final)),
    h('div', { class: 'field field--wide actions' }, submit('Save status'))));

  const statuses = () => [card('Shipment statuses and automatic emails',
    h('div', { class: 'actions' }, btn('+ New status', () => statusDialog(null), 'btn btn--red')),
    table(['Status', 'Progress step', 'Auto email', 'Available', 'Actions'], data.statuses.map((s) => {
      const toggle = h('input', { type: 'checkbox', checked: s.notify || null, 'aria-label': `Email customers for ${s.label}` });
      toggle.addEventListener('change', () => busy(toggle, async () => {
        await api(`/api/admin/statuses/${s.key}`, { method: 'PUT', body: { ...s, active: Boolean(s.active), notify: toggle.checked } });
        await refresh(); toast(`Automatic email ${toggle.checked ? 'on' : 'off'} for ${s.label}`);
      }));
      return [badge(s.tone, s.label), STAGES[s.stage], toggle, s.active ? 'Yes' : 'No',
        h('span', { class: 'rowactions' }, btn('Edit', () => statusDialog(s)),
          !s.system && btn('Delete', (e) => { if (confirm(`Delete status "${s.label}"?`)) busy(e.target, async () => { await api(`/api/admin/statuses/${s.key}`, { method: 'DELETE' }); await refresh(); show('statuses'); }); }, 'btn btn--danger btn--sm'))];
    })))];

  const email = () => {
    const e = data.email;
    return [
      card('Email provider',
        h('p', {}, badge(state.me.mail.configured ? 'sent' : 'not_configured', state.me.mail.configured ? `SMTP configured: ${state.me.mail.host}` : 'SMTP not configured')),
        h('p', { class: 'hint' }, 'Server, username and password stay in app/.env on the server, never in the database or browser. Resend and other providers work through their SMTP settings. Verify your domain with the provider (SPF, DKIM, DMARC).'),
        h('form', { class: 'searchrow', onsubmit: onSubmit(async (v) => emailToasts([await api('/api/admin/test-email', { method: 'POST', body: v })])) },
          h('input', { type: 'email', name: 'to', required: true, value: state.me.email, 'aria-label': 'Send a test email to' }), submit('Send test email', 'btn'))),
      card('Sender and notifications', saveForm('email', (v) => ({ ...v, auto_enabled: v.auto_enabled === 'on' }),
        field('Sender name', 'sender_name', { required: true, value: e.sender_name }),
        field('Sender email', 'sender_email', { type: 'email', value: e.sender_email, placeholder: state.me.mail.from, hint: 'Blank uses MAIL_FROM from app/.env. Must belong to your verified domain.' }),
        field('Reply-to address', 'reply_to', { type: 'email', value: e.reply_to }),
        field('Automatic emails go to', 'notify_parties', { value: e.notify_parties, options: [['both', 'Sender and receiver'], ['receiver', 'Receiver only'], ['sender', 'Sender only']] }),
        h('div', { class: 'field field--wide' }, check('Send automatic status emails (choose which statuses on the Statuses tab)', 'auto_enabled', e.auto_enabled))),
        h('p', {}, h('a', { href: '#/emails' }, 'Edit email templates in the Communication centre'))),
    ];
  };

  const security = () => {
    const s = data.security;
    const log = h('div', {});
    api('/api/admin/logins').then((rows) => log.replaceChildren(table(['Account', 'Type', 'Result', 'IP address', 'When'], rows.map((r) => [
      r.who, r.kind, badge(r.ok ? 'good' : 'bad', r.ok ? 'Signed in' : 'Rejected'), r.ip, fmtTime(r.created_at)]), { message: 'No sign-ins recorded.' }))).catch(fail);
    return [
      card('Password and session policy', saveForm('security', (v) => ({ ...v, require_mixed: v.require_mixed === 'on' }),
        field('Minimum password length', 'password_min', { type: 'number', min: 8, max: 64, required: true, value: s.password_min }),
        field('Sign out after (hours)', 'session_hours', { type: 'number', min: 1, max: 720, required: true, value: s.session_hours }),
        h('div', { class: 'field field--wide' }, check('Require upper-case, lower-case and a number', 'require_mixed', s.require_mixed))),
        h('p', {}, h('a', { href: '#/team' }, 'Manage roles on the Employees page'), ' · ', h('a', { href: '#/audit' }, 'Open the audit log'))),
      card('Login activity (latest 100)', log),
    ];
  };

  const SECTIONS = { company, shipment, statuses, email, security };
  function show(key) { body.replaceChildren(...SECTIONS[key]()); }
  const start = SECTIONS[ctx.query.get('tab')] ? ctx.query.get('tab') : 'company';
  ctx.view.replaceChildren(pageHead('Settings'),
    tabs([['company', 'Company'], ['shipment', 'Shipments'], ['statuses', 'Statuses'], ['email', 'Email'], ['security', 'Security']], start, show), body);
  show(start);
}

export async function account(ctx) {
  ctx.view.replaceChildren(pageHead('My account'),
    card('Profile', h('p', {}, h('strong', {}, state.me.name), ` · ${state.me.email} · ${state.me.role_label}`)),
    card('Change password', h('form', {
      class: 'grid grid--one narrow',
      onsubmit: onSubmit(async (v) => {
        await api('/api/admin/password', { method: 'POST', body: v });
        toast('Password changed. Sign in again.'); state.onUnauthorised();
      }),
    },
      field('Current password', 'current', { type: 'password', required: true, autocomplete: 'current-password' }),
      field(`New password (${state.me.passwordMin}+ characters)`, 'next', { type: 'password', required: true, autocomplete: 'new-password' }),
      h('div', {}, submit('Change password')))));
}
