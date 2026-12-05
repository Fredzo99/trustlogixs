/* Communication centre and email templates. */
import { api, fmtTime, h } from '/app-static/shared/common.js';
import {
  btn, busy, can, card, emailStatus, emailToasts, empty, fail, field, fileSize, modal, onSubmit, openComposer, pageHead, richEditor,
  submit, table, tabs, toast,
} from '../ui.js';

export async function openEmail(id, onChange) {
  try {
    const m = await api(`/api/admin/emails/${id}`);
    modal(m.subject, (close) => h('div', { class: 'stack' },
      h('dl', { class: 'info' }, [
        ['To', `${m.to_name ? `${m.to_name} · ` : ''}${m.recipient}`], ['Shipment', m.tracking_number || '—'], ['Created', fmtTime(m.created_at)],
        ['Sent', fmtTime(m.sent_at) || '—'], ['Sent by', m.sent_by_name || 'Automatic'], ['Attempts', String(m.attempts)],
      ].map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]), h('dt', {}, 'Result'), h('dd', {}, emailStatus(m))),
      m.error && h('div', { class: 'alert' }, m.error),
      m.attachments.length > 0 && h('div', {}, h('strong', {}, 'Attachments: '), m.attachments.map((a) => h('a', { href: `/api/admin/documents/${a.id}`, target: '_blank', rel: 'noopener', class: 'chip' }, `${a.name} (${fileSize(a.size)})`))),
      m.thread.length > 0 && h('div', {}, h('strong', {}, 'Earlier in this conversation'), h('ul', { class: 'feed' }, m.thread.map((p) => h('li', {}, btn(`${p.subject} · ${fmtTime(p.created_at)}`, () => { close(); openEmail(p.id, onChange); }, 'linkbtn'))))),
      h('iframe', { class: 'mailframe', sandbox: '', srcdoc: m.html, title: 'Email preview' }),
      h('div', { class: 'actions' },
        btn('Follow up', () => { close(); openComposer({ shipment: m.package_id, contact: m.contact_id, parent: m, onDone: onChange }); }, 'btn btn--red'),
        m.kind !== 'system' && btn(m.status === 'sent' ? 'Send again' : 'Retry sending', (e) => busy(e.target, async () => {
          emailToasts([await api(`/api/admin/emails/${m.id}/resend`, { method: 'POST' })]); close(); onChange?.();
        }), 'btn btn--ghost'))), { wide: true });
  } catch (e) { fail(e); }
}

function templateDialog(t, done) {
  const editor = richEditor(t?.body || '<p>Hello {{customer_name}},</p><p></p>', 'Template message');
  modal(t ? `Edit template: ${t.name}` : 'New template', (close) => h('form', {
    class: 'grid',
    onsubmit: onSubmit(async (data) => {
      await api(t ? `/api/admin/templates/${t.key}` : '/api/admin/templates', { method: t ? 'PUT' : 'POST', body: { ...data, body: editor.get() } });
      close(); toast('Template saved'); done();
    }),
  },
    field('Template name', 'name', { required: true, value: t?.name }), field('Subject', 'subject', { required: true, value: t?.subject }),
    h('div', { class: 'field field--wide' }, h('label', {}, 'Message'), editor.node,
      h('p', { class: 'hint' }, 'Available: {{customer_name}} {{tracking_number}} {{status}} {{origin}} {{destination}} {{current_location}} {{eta}} {{tracking_link}} {{note}} {{amount_due}} {{company_name}} {{support_email}} {{support_phone}}')),
    h('div', { class: 'field field--wide actions' }, submit('Save template'))), { wide: true });
}

export async function emails(ctx) {
  const body = h('div', {});
  let filter = ctx.query.get('status') || '';
  const search = field('Search', 'q', { type: 'search', placeholder: 'Customer, email, subject or tracking number' });
  const tabBar = h('div', {});

  async function messages() {
    const { rows, counts } = await api(`/api/admin/emails?${new URLSearchParams({ status: filter, q: search.querySelector('input').value.trim() })}`);
    const pending = (counts.queued || 0) + (counts.not_configured || 0);
    tabBar.replaceChildren(tabs([
      ['', `All (${Object.values(counts).reduce((a, b) => a + b, 0)})`], ['sent', `Sent (${counts.sent || 0})`],
      ['pending', `Pending (${pending})`], ['failed', `Failed (${counts.failed || 0})`],
    ], filter, (key) => { filter = key; messages().catch(fail); }));
    body.replaceChildren(table(['Customer', 'Subject', 'Tracking no.', 'Result', 'Sent by', 'Date'], rows.map((m) => [
      h('div', {}, m.to_name || '—', h('div', { class: 'hint' }, m.recipient)),
      h('div', {}, btn(m.subject, () => openEmail(m.id, () => messages().catch(fail)), 'linkbtn'), m.attachments > 0 && h('span', { class: 'hint' }, ` 📎 ${m.attachments}`)),
      m.package_id ? h('a', { href: `#/shipments/${m.package_id}` }, m.tracking_number) : '—',
      h('div', {}, emailStatus(m), m.error && h('div', { class: 'hint' }, m.error)),
      m.sent_by_name || 'Automatic', fmtTime(m.created_at),
    ]), { message: 'No messages.' }));
  }
  let timer;
  search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => messages().catch(fail), 250); });

  async function templates() {
    const list = await api('/api/admin/templates');
    body.replaceChildren(
      can('settings') ? h('div', { class: 'actions' }, btn('+ New template', () => templateDialog(null, () => templates().catch(fail)), 'btn btn--red'))
        : h('p', { class: 'hint' }, 'Only a super administrator can change templates.'),
      table(['Template', 'Subject', 'Actions'], list.map((t) => [
        h('strong', {}, t.name), t.subject,
        can('settings') ? h('span', { class: 'rowactions' }, btn('Edit', () => templateDialog(t, () => templates().catch(fail))),
          !t.system && btn('Delete', (e) => { if (confirm(`Delete template "${t.name}"?`)) busy(e.target, async () => { await api(`/api/admin/templates/${t.key}`, { method: 'DELETE' }); await templates(); }); }, 'btn btn--danger btn--sm')) : '—',
      ])));
  }

  const searchRow = h('div', { class: 'filters' }, search);
  const view = (key) => {
    searchRow.hidden = tabBar.hidden = key === 'templates';
    body.replaceChildren(empty('Loading…'));
    (key === 'templates' ? templates() : messages()).catch(fail);
  };
  ctx.view.replaceChildren(
    pageHead('Communication centre', btn('✉ New message', () => openComposer({ onDone: () => messages().catch(fail) }), 'btn btn--red')),
    h('p', { class: 'hint' }, 'Outgoing mail only: customer replies arrive in your mailbox. “Sent” means your mail provider accepted the message.'),
    tabs([['messages', 'Messages'], ['templates', 'Templates']], 'messages', view),
    card(null, tabBar, searchRow, body));
  await messages();
  if (ctx.arg) await openEmail(ctx.arg, () => messages().catch(fail));
}
