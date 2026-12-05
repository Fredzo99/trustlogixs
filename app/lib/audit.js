import { insert, now } from './db.js';

const text = (v) => (v === undefined || v === null || v === '' ? '' : typeof v === 'string' ? v : JSON.stringify(v)).slice(0, 4000);

export function audit(user, action, entity, entityId, label = '', before = '', after = '') {
  insert('audit_log', {
    admin_id: user?.id ?? null, admin_name: user ? user.name || user.email : 'System', action, entity,
    entity_id: entityId ?? null, label: String(label), before: text(before), after: text(after), created_at: now(),
  });
}

/** Only the fields that changed, as [before, after]. */
export function diff(before, after, ignore = ['updated_at', 'password_hash', 'driver_token']) {
  const a = {}; const b = {};
  for (const key of Object.keys(after)) {
    if (ignore.includes(key) || String(before?.[key] ?? '') === String(after[key] ?? '')) continue;
    a[key] = before?.[key] ?? null; b[key] = after[key];
  }
  return Object.keys(b).length ? [a, b] : ['', ''];
}
