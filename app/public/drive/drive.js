import { api, h } from '/app-static/shared/common.js';

const token = location.pathname.split('/').filter(Boolean)[1];
const button = document.getElementById('toggle');
const state = document.getElementById('state');
const SEND_EVERY = 10_000;
let watch = null; let timer = null; let latest = null; let lastSent = 0; let sending = false; let wakeLock = null;

const say = (text, error = false) => { state.textContent = text; state.classList.toggle('error', error); };

async function send() {
  if (!latest || sending || Date.now() - lastSent < SEND_EVERY) return;
  sending = true;
  try {
    await api(`/api/drive/${token}/position`, { method: 'POST', body: latest });
    lastSent = Date.now();
    say(`Sharing. Last sent ${new Date().toLocaleTimeString()} (±${Math.round(latest.accuracy)} m).`);
  } catch (e) {
    if (e.status === 404 || e.status === 409) { stop(); button.disabled = true; say(e.message, true); }
    else say('Could not send. Retrying…', true);
  } finally { sending = false; }
}

async function keepAwake() {
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* not supported or refused */ }
}

function start() {
  if (!window.isSecureContext || !navigator.geolocation) { say('Location sharing needs a secure (https) connection and a phone with GPS.', true); return; }
  say('Waiting for GPS… allow location access if asked.');
  watch = navigator.geolocation.watchPosition(
    (p) => { latest = { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy }; send(); },
    (e) => { if (e.code === e.PERMISSION_DENIED) { stop(); say('Location permission was refused. Allow it in your browser settings.', true); } else say('No GPS signal yet…', true); },
    { enableHighAccuracy: true, maximumAge: 5000, timeout: 30_000 },
  );
  // Re-send the last fix so a parked vehicle still shows as live.
  timer = setInterval(send, SEND_EVERY);
  button.textContent = 'Stop sharing';
  button.classList.add('is-on');
  keepAwake();
}

function stop() {
  if (watch !== null) navigator.geolocation.clearWatch(watch);
  clearInterval(timer);
  wakeLock?.release().catch(() => {});
  watch = null; latest = null; wakeLock = null;
  button.textContent = 'Start sharing my location';
  button.classList.remove('is-on');
}

button.addEventListener('click', () => { if (watch === null) start(); else { stop(); say('Stopped. Your location is no longer shared.'); } });
document.addEventListener('visibilitychange', () => { if (!document.hidden && watch !== null) keepAwake(); });

try {
  const job = await api(`/api/drive/${token}`);
  document.getElementById('job').append(
    h('dt', {}, 'Shipment'), h('dd', {}, job.tracking_number),
    h('dt', {}, 'Deliver to'), h('dd', {}, job.destination),
    h('dt', {}, 'Status'), h('dd', {}, job.status_label));
  button.disabled = job.finished;
  say(job.finished ? 'This shipment is closed. Nothing to share.' : 'Not sharing yet.');
} catch (e) { say(e.message, true); }
