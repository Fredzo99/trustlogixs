import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const APP_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const SITE_DIR = resolve(APP_DIR, '..');

const envFile = process.env.ENV_FILE || join(APP_DIR, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const env = process.env;
const port = Number(env.PORT || 8000);

export const config = {
  port,
  host: env.HOST || '127.0.0.1',
  appUrl: (env.APP_URL || `http://localhost:${port}`).replace(/\/+$/, ''),
  dataDir: env.DATA_DIR || join(APP_DIR, 'data'),
  trustProxy: env.TRUST_PROXY === '1',
  adminEmail: (env.ADMIN_EMAIL || 'mail@trustlogixs.com').toLowerCase(),
  adminPassword: env.ADMIN_PASSWORD || '',
  smtp: {
    host: env.SMTP_HOST || '',
    port: Number(env.SMTP_PORT || 465),
    secure: env.SMTP_SECURE ? env.SMTP_SECURE === 'true' : Number(env.SMTP_PORT || 465) === 465,
    user: env.SMTP_USER || '',
    pass: env.SMTP_PASS || '',
  },
  mailFrom: env.MAIL_FROM || 'TrustLogix Global <mail@trustlogixs.com>',
  // Optional separate sender for automatic emails; your mail provider must allow the account to send as it.
  mailNoReply: env.MAIL_NOREPLY || '',
  tileUrl: env.TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  tileAttribution: env.TILE_ATTRIBUTION || '© OpenStreetMap contributors',
  geocoderUrl: env.GEOCODER_URL || 'https://nominatim.openstreetmap.org/search',
  geocoderGapMs: Number(env.GEOCODER_GAP_MS ?? 1100),
};

config.secureCookies = config.appUrl.startsWith('https://');

mkdirSync(config.dataDir, { recursive: true });
