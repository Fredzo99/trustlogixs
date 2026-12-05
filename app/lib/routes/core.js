import { currentUser } from '../auth.js';
import { HttpError, sendJson } from '../http.js';
import { publish } from '../live.js';
import { need } from '../permissions.js';
import { findPackage, publicView } from '../shipments.js';

const routes = [];

export function route(method, pattern, handler, { auth = false, perm = null } = {}) {
  const keys = [];
  const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}$`);
  routes.push({ method, re, keys, handler, auth, perm });
}
/** Staff-only route. `perm` null means any signed-in employee. */
export const admin = (method, pattern, perm, handler) => route(method, `/api/admin${pattern}`, handler, { auth: true, perm });

export async function handleApi(req, res, url) {
  for (const r of routes) {
    const m = r.method === req.method && url.pathname.match(r.re);
    if (!m) continue;
    // A custom header forces a CORS preflight (never granted), which blocks cross-site form posts.
    if (req.method !== 'GET' && req.headers['x-requested-with'] !== 'tlx') throw new HttpError(403, 'Request blocked.');
    const user = r.auth ? currentUser(req) : null;
    if (r.auth && !user) throw new HttpError(401, 'Please sign in.');
    if (r.perm) need(user, r.perm);
    const params = Object.fromEntries(r.keys.map((k, i) => [k, m[i + 1]]));
    const query = Object.fromEntries(url.searchParams);
    const out = await r.handler({ req, res, url, params, query, user });
    if (out !== undefined) sendJson(res, 200, out);
    return;
  }
  throw new HttpError(404, 'Not found.');
}

/** Tell open screens that a shipment changed. */
export function broadcast(id) {
  const p = findPackage(id);
  if (p && !p.is_draft) publish(`track:${p.tracking_number}`, publicView(p));
  publish('admin', { type: 'shipment', id: Number(id) });
}

export function mustGet(row, label) {
  if (!row) throw new HttpError(404, `${label} not found.`);
  return row;
}
