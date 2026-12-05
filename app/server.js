import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { createRequire } from 'node:module';
import { stat } from 'node:fs/promises';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { APP_DIR, SITE_DIR, config } from './lib/config.js';
import { ensureAdmin } from './lib/auth.js';
import { HttpError, sendJson } from './lib/http.js';
import { handleApi } from './lib/routes/core.js';
import './lib/routes/public.js';
import './lib/routes/customers.js';
import './lib/routes/operations.js';
import './lib/routes/shipments.js';
import './lib/routes/comms.js';
import './lib/routes/insights.js';
import { retryPending, smtpConfigured } from './lib/mail.js';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ico': 'image/x-icon',
};

const PUBLIC = join(APP_DIR, 'public');
// Only these folders are ever served. The project root (and the database) is not reachable.
const FOLDERS = [
  ['/css/', join(SITE_DIR, 'css')],
  ['/js/', join(SITE_DIR, 'js')],
  ['/assets/', join(SITE_DIR, 'assets')],
  ['/app-static/', PUBLIC],
  ['/vendor/leaflet/', join(dirname(createRequire(import.meta.url).resolve('leaflet/package.json')), 'dist')],
];

const tileOrigin = new URL(config.tileUrl.replace(/\{[^}]+\}/g, 'a')).origin;
const CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", `img-src 'self' data: ${tileOrigin}`,
  "connect-src 'self'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'self'",
].join('; ');

function resolvePage(pathname) {
  if (pathname === '/' || pathname === '/index.html') return { file: join(SITE_DIR, 'index.html') };
  const info = pathname.match(/^\/(services|about|faq|contact|blog|terms|privacy|refunds|blog\/[a-z0-9-]+)\/?$/);
  if (info) return { file: join(SITE_DIR, 'pages', `${info[1]}.html`) };
  if (/^\/admin\/?$/.test(pathname)) return { file: join(PUBLIC, 'admin', 'index.html'), app: true };
  if (/^\/(track|track-form)\/?$/.test(pathname)) return { file: join(PUBLIC, 'track', 'index.html'), app: true };
  if (/^\/account\/?$/.test(pathname)) return { file: join(PUBLIC, 'account', 'index.html'), app: true };
  if (/^\/drive\/[A-Za-z0-9_-]+\/?$/.test(pathname)) return { file: join(PUBLIC, 'drive', 'index.html'), app: true };
  for (const [prefix, dir] of FOLDERS) {
    if (!pathname.startsWith(prefix)) continue;
    const file = resolve(dir, '.' + sep + pathname.slice(prefix.length));
    return file.startsWith(dir + sep) ? { file } : null;
  }
  return null;
}

async function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed.');
  const page = resolvePage(pathname);
  const type = page && TYPES[extname(page.file).toLowerCase()];
  const info = type && await stat(page.file).catch(() => null);
  if (!info?.isFile()) throw new HttpError(404, 'Not found.');

  const headers = { 'Content-Type': type, 'Content-Length': info.size, 'Last-Modified': info.mtime.toUTCString(), 'Cache-Control': 'no-cache' };
  if (page.app) Object.assign(headers, { 'Content-Security-Policy': CSP, 'X-Frame-Options': 'DENY', 'Cache-Control': 'no-store' });
  const since = Date.parse(req.headers['if-modified-since'] || '');
  if (!page.app && since >= Math.floor(info.mtimeMs / 1000) * 1000) { res.writeHead(304); res.end(); return; }
  res.writeHead(200, headers);
  if (req.method === 'HEAD') { res.end(); return; }
  createReadStream(page.file).on('error', () => res.destroy()).pipe(res);
}

export const server = createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  try {
    const url = new URL(req.url, 'http://localhost');
    let pathname;
    try { pathname = decodeURIComponent(url.pathname); } catch { throw new HttpError(400, 'Bad address.'); }
    if (url.pathname.startsWith('/api/')) await handleApi(req, res, url);
    else await serveStatic(req, res, pathname);
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    if (status === 500) console.error(e);
    if (res.headersSent) { res.end(); return; }
    sendJson(res, status, { error: status === 500 ? 'Something went wrong on the server.' : e.message });
  }
});

const adminMessage = ensureAdmin();
server.listen(config.port, config.host, () => {
  console.log(`TrustLogix running at ${config.appUrl}`);
  console.log(`  Website:  ${config.appUrl}/\n  Admin:    ${config.appUrl}/admin\n  Tracking: ${config.appUrl}/track`);
  if (adminMessage) console.log(adminMessage);
  retryPending().catch(console.error);
  if (!smtpConfigured()) console.log('Email: SMTP is not configured, so emails are saved in the admin Emails page but not sent. See app/.env.example.');
});
