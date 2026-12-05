import { all, get, run } from './db.js';

export const CATEGORIES = {
  documents: 'Documents', packages: 'Packages', vehicles: 'Vehicles', pets: 'Pets',
  commercial: 'Commercial Cargo', other: 'Other',
};

export const DEFAULTS = {
  company: {
    name: 'TrustLogix Global', tagline: 'Global Shipping Services', phone: '+1 307 533 2547', address: '',
    website: 'https://trustlogixs.com', support_email: 'mail@trustlogixs.com', logo_document_id: null,
  },
  shipment: {
    prefix: 'TLX', random_length: 10, currency: 'USD',
    methods: [
      { key: 'air', label: 'Air', days: 5 }, { key: 'sea', label: 'Sea', days: 30 }, { key: 'land', label: 'Land', days: 7 },
      { key: 'express', label: 'Express', days: 2 }, { key: 'rail', label: 'Rail', days: 14 },
    ],
  },
  email: { sender_name: 'TrustLogix Global', sender_email: '', reply_to: '', auto_enabled: true, notify_parties: 'both' },
  security: { password_min: 10, require_mixed: false, session_hours: 12 },
};

export function setting(key) {
  const row = get('SELECT value FROM settings WHERE key = ?', key);
  return { ...DEFAULTS[key], ...(row ? JSON.parse(row.value) : {}) };
}

export function saveSetting(key, value) {
  run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));
}

export const allStatuses = () => all('SELECT * FROM statuses ORDER BY sort, label');
export const statusInfo = (key) =>
  get('SELECT * FROM statuses WHERE key = ?', key) || { key, label: key, stage: -1, tone: 'neutral', bucket: 'other', notify: 0, is_final: 0 };
export const finalKeys = () => all('SELECT key FROM statuses WHERE is_final = 1').map((s) => s.key);
export const methodLabel = (key) => setting('shipment').methods.find((m) => m.key === key)?.label || key;
