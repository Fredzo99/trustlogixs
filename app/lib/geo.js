// Turns place names into map points (and back), so staff never have to type coordinates.
import { setTimeout as sleep } from 'node:timers/promises';
import { config } from './config.js';

let queue = Promise.resolve();
let last = 0;
/** The free OpenStreetMap geocoder allows one request a second. */
function ask(path, params) {
  const result = queue.then(async () => {
    const wait = last + config.geocoderGapMs - Date.now();
    if (wait > 0) await sleep(wait);
    last = Date.now();
    const target = new URL(path, config.geocoderUrl);
    target.search = new URLSearchParams({ format: 'jsonv2', addressdetails: '1', 'accept-language': 'en', ...params });
    const res = await fetch(target, { headers: { 'User-Agent': 'TrustLogixTracking/1.0' }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`Geocoder replied ${res.status}`);
    return res.json();
  });
  queue = result.catch(() => {});
  return result;
}

const cityOf = (a = {}) => a.city || a.town || a.village || a.state || '';

export async function search(q, limit = 5) {
  const found = await ask('search', { q, limit: String(limit) });
  return found.map((x) => ({ label: x.display_name, lat: Number(x.lat), lng: Number(x.lon), city: cityOf(x.address), country: x.address?.country || '' }));
}

/**
 * Best map point for a location, trying the most precise description first.
 * Resolves to null when nothing matches or the lookup service is unreachable.
 */
export async function locate({ name = '', address = '', city = '', country = '' }) {
  const join = (...parts) => parts.filter(Boolean).join(', ');
  const queries = [join(address, city, country), join(name, city, country), join(city, country)];
  for (const q of new Set(queries.filter(Boolean))) {
    try {
      const [hit] = await search(q, 1);
      if (hit) return hit;
    } catch (e) {
      console.error(`Place lookup failed: ${e.message}`);
      return null;
    }
  }
  return null;
}

/** A short, public-safe name for a GPS point, such as "Ikeja, Lagos, Nigeria". Empty when unknown. */
export async function describe(lat, lng) {
  try {
    const { address: a = {} } = await ask('reverse', { lat: String(lat), lon: String(lng), zoom: '14' });
    return [...new Set([a.suburb || a.neighbourhood || a.road, cityOf(a), a.country].filter(Boolean))].join(', ');
  } catch (e) {
    console.error(`Place lookup failed: ${e.message}`);
    return '';
  }
}

export function distanceKm(a, b) {
  const x = (a.lng - b.lng) * Math.cos(((a.lat + b.lat) / 2) * (Math.PI / 180));
  return Math.hypot(a.lat - b.lat, x) * 111.2;
}
