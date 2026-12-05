import { api, badge, fmtDate, fmtTime, h, place } from '/app-static/shared/common.js';
import {
  btn, busy, can, card, emailStatus, emailToasts, fail, field, link, modal, onSubmit, openComposer, pageHead, submit, table, toast,
} from '../ui.js';

function customerDialog(c, done) {
  modal(c ? 'Edit customer' : 'New customer', (close) => h('form', {
    class: 'grid',
    onsubmit: onSubmit(async (data) => {
      const res = await api(c ? `/api/admin/customers/${c.id}` : '/api/admin/customers', { method: c ? 'PUT' : 'POST', body: data });
      close(); toast('Customer saved'); done?.(res.id ?? c.id);
    }),
  },
    field('Full name', 'name', { value: c?.name, required: true, maxlength: 200 }), field('Email', 'email', { type: 'email', value: c?.email }),
    field('Phone', 'phone', { type: 'tel', value: c?.phone }), field('Address', 'address', { value: c?.address, maxlength: 300 }),
    field('City', 'city', { value: c?.city }), field('State', 'state', { value: c?.state }), field('Country', 'country', { value: c?.country }),
    h('div', { class: 'field field--wide actions' }, submit('Save customer'))));
}

const accountBadge = (c) => (c.status === 'suspended' ? badge('suspended', 'Suspended') : badge(c.has_account ? 'good' : 'neutral', c.has_account ? 'Active account' : 'Active'));

export async function customers(ctx) {
  const body = h('div', {});
  const search = field('Search', 'q', { type: 'search', placeholder: 'Name, email or phone' });
  const load = async () => {
    const list = await api(`/api/admin/customers?q=${encodeURIComponent(search.querySelector('input').value.trim())}`);
    body.replaceChildren(table(['Name', 'Email', 'Phone', 'Registered', 'Shipments', 'Latest shipment', 'Account'], list.map((c) => [
      h('a', { href: `#/customers/${c.id}` }, h('strong', {}, c.name)), c.email || '—', c.phone || '—', fmtDate(c.created_at), String(c.shipments), c.latest || '—', accountBadge(c),
    ]), { message: 'No customers found.' }));
  };
  let timer;
  search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => load().catch(fail), 250); });
  ctx.view.replaceChildren(
    pageHead('Customers', can('customers.edit') && btn('+ New customer', () => customerDialog(null, (id) => { location.hash = `#/customers/${id}`; }), 'btn btn--red')),
    card(null, h('div', { class: 'filters' }, search), body));
  await load();
}

export async function customerProfile(ctx) {
  const id = ctx.arg;
  const wrap = h('div', { class: 'stack' });
  ctx.view.replaceChildren(wrap);

  const load = async () => {
    const c = await api(`/api/admin/customers/${id}`);
    const edit = can('customers.edit');
    const note = h('div', {});
    const act = (fn) => (e) => busy(e.target, fn);
    wrap.replaceChildren(
      pageHead(c.name, accountBadge(c),
        can('comms') && c.email && btn('✉ Send email', () => openComposer({ contact: c.id, onDone: () => load().catch(fail) }), 'btn btn--red'),
        edit && btn('Edit', () => customerDialog(c, () => load().catch(fail)), 'btn btn--ghost'),
        edit && c.email && c.status === 'active' && btn(c.has_account ? 'Send password reset' : 'Invite to customer account', act(async () => {
          const res = await api(`/api/admin/customers/${id}/password-link`, { method: 'POST' });
          emailToasts(res.emails);
          if (res.link) note.replaceChildren(h('div', { class: 'alert' }, 'Email is not set up, so send this one-time link to the customer yourself (valid 24 hours):', h('input', { readonly: true, value: res.link, onfocus: (e) => e.target.select() })));
        }), 'btn btn--ghost'),
        edit && btn(c.status === 'active' ? 'Suspend' : 'Reactivate', act(async () => {
          if (c.status === 'active' && !confirm(`Suspend ${c.name}? They will be signed out and cannot log in.`)) return;
          await api(`/api/admin/customers/${id}/status`, { method: 'POST', body: { status: c.status === 'active' ? 'suspended' : 'active' } });
          await load();
        }), 'btn btn--ghost'),
        edit && !c.shipments.length && btn('Delete', act(async () => {
          if (!confirm(`Delete ${c.name}?`)) return;
          await api(`/api/admin/customers/${id}`, { method: 'DELETE' }); toast('Customer deleted'); location.hash = '#/customers';
        }), 'btn btn--danger')),
      note,
      card('Details', h('dl', { class: 'info' }, [
        ['Email', c.email || '—'], ['Phone', c.phone || '—'], ['Address', place(c.address, c.city, c.state, c.country) || '—'],
        ['Registered', fmtDate(c.created_at)], ['Last sign-in', fmtTime(c.last_login_at) || 'Never'],
      ].map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]))),
      card('Shipment history', table(['Tracking ID', 'Role', 'Status', 'Created', 'Est. delivery'], c.shipments.map((p) => [
        h('a', { href: `#/shipments/${p.id}`, class: 'tracking' }, p.tracking_number), p.role,
        p.is_draft ? badge('neutral', 'Draft') : badge(p.tone, p.status_label), fmtDate(p.created_at), fmtDate(p.eta) || '—',
      ]), { message: 'No shipments yet.' })),
      card('Communication history', table(['Subject', 'Result', 'Shipment', 'Sent by', 'When'], c.emails.map((m) => [
        can('comms') ? h('a', { href: `#/emails/${m.id}` }, m.subject) : m.subject, emailStatus(m), m.tracking_number || '—', m.sent_by_name || 'Automatic', fmtTime(m.created_at),
      ]), { message: 'No emails to this customer yet.' })),
    );
  };
  await load();
}
