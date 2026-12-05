import { config } from './config.js';

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function sendJson(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}

export async function readJson(req, limit = 64 * 1024) {
  if (!String(req.headers['content-type'] || '').startsWith('application/json')) throw new HttpError(415, 'Expected JSON.');
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new HttpError(413, 'Request is too large.');
    chunks.push(c);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch { /* falls through */ }
  throw new HttpError(400, 'Invalid request body.');
}

export function clientIp(req) {
  if (config.trustProxy) {
    const fwd = String(req.headers['x-forwarded-for'] || '').split(',').pop().trim();
    if (fwd) return fwd;
  }
  return req.socket.remoteAddress || '';
}

const buckets = new Map();
export function rateLimit(key, max, windowMs) {
  const t = Date.now();
  let b = buckets.get(key);
  if (!b || t > b.reset) { b = { n: 0, reset: t + windowMs }; buckets.set(key, b); }
  if (++b.n > max) throw new HttpError(429, 'Too many requests. Please wait a moment and try again.');
}
setInterval(() => { const t = Date.now(); for (const [k, b] of buckets) if (t > b.reset) buckets.delete(k); }, 60_000).unref();

/* ---------- input validation ---------- */
export function str(body, key, { max = 200, required = false, label = key } = {}) {
  const v = String(body[key] ?? '').trim();
  if (required && !v) throw new HttpError(400, `${label} is required.`);
  if (v.length > max) throw new HttpError(400, `${label} is too long (max ${max} characters).`);
  return v;
}

export function num(body, key, { min = -Infinity, max = Infinity, required = false, label = key } = {}) {
  const raw = body[key];
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    if (required) throw new HttpError(400, `${label} is required.`);
    return null;
  }
  const v = Number(raw);
  if (!Number.isFinite(v) || v < min || v > max) throw new HttpError(400, `${label} is not a valid number.`);
  return v;
}

export function email(body, key, { required = false, label = 'Email' } = {}) {
  const v = str(body, key, { max: 200, required, label });
  if (v && !/^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/.test(v)) throw new HttpError(400, `${label} is not a valid email address.`);
  return v;
}
