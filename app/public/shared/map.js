/* Leaflet helpers (window.L is loaded by a normal script tag before the modules). */
import { h, place } from './common.js';

const L = window.L;

export function createMap(el, cfg) {
  const map = L.map(el, { scrollWheelZoom: false, worldCopyJump: true }).setView([20, 0], 2);
  L.tileLayer(cfg.tileUrl, { attribution: cfg.attribution, maxZoom: 19 }).addTo(map);
  map.on('focus click', () => map.scrollWheelZoom.enable());
  map.on('blur', () => map.scrollWheelZoom.disable());
  // Containers are often attached or resized after creation.
  const observer = new ResizeObserver(() => map.invalidateSize());
  observer.observe(el);
  map.on('unload', () => observer.disconnect());
  return map;
}

export const pin = (kind) => L.divIcon({ className: `pin pin--${kind}`, iconSize: [22, 22], iconAnchor: [11, 11], popupAnchor: [0, -12] });

const popup = (title, ...lines) => h('div', {}, h('strong', {}, title), lines.filter(Boolean).map((l) => h('div', {}, l)));

/** Draws the route: travelled path (solid), what is still to come (dashed) and where the package is. */
export function drawShipment(map, layer, s, { fit = true } = {}) {
  layer.clearLayers();
  const at = (x) => [x.lat, x.lng];
  const origin = at(s.origin);
  const dest = at(s.destination);
  const delivered = s.status === 'delivered';

  // Checkpoints in time order, then GPS fixes.
  const checkpoints = [...s.events].reverse().filter((e) => e.lat !== null);
  const current = s.current ? at(s.current) : origin;
  const travelled = [origin, ...checkpoints.map(at), ...(s.trail || []), current];
  const stops = s.route || [];
  const ahead = [current, ...stops.filter((t) => t.state === 'ahead').map(at), dest];

  L.polyline(travelled, { color: '#F30A0A', weight: 4, opacity: .85 }).addTo(layer);
  if (!delivered) L.polyline(ahead, { color: '#1D1A1B', weight: 3, dashArray: '6 8', opacity: .65 }).addTo(layer);

  for (const e of checkpoints) {
    L.circleMarker(at(e), { radius: 5, color: '#F30A0A', fillColor: '#fff', fillOpacity: 1, weight: 2 })
      .bindPopup(popup(e.label, e.place)).addTo(layer);
  }
  stops.forEach((t, i) => {
    L.circleMarker(at(t), { radius: 7, color: t.state === 'ahead' ? '#1D1A1B' : '#F30A0A', fillColor: '#fff', fillOpacity: 1, weight: 3 })
      .bindPopup(popup(`Stop ${i + 1}`, t.name, place(t.city, t.country))).addTo(layer);
  });
  L.marker(origin, { icon: pin('origin'), title: 'Origin' }).bindPopup(popup('Origin', s.origin.name, place(s.origin.city, s.origin.country))).addTo(layer);
  L.marker(dest, { icon: pin('dest'), title: 'Destination' }).bindPopup(popup('Destination', s.destination.name, place(s.destination.city, s.destination.country))).addTo(layer);
  const here = L.marker(current, { icon: pin(s.live ? 'live' : 'current'), title: 'Package position', zIndexOffset: 500 })
    .bindPopup(popup(s.live ? 'Live position' : 'Last known position', s.current?.label)).addTo(layer);
  // Passed as an element, so a typed place name is never read as HTML.
  here.bindTooltip(h('span', {}, `Package: ${s.current?.label || s.origin.name || 'origin'}`), { permanent: true, direction: 'top', offset: [0, -12], className: 'herelabel' });

  if (!fit) return;
  // Room for the position label, scaled down on narrow maps.
  const side = Math.round(Math.min(110, map.getSize().x * .12));
  map.fitBounds(L.latLngBounds([...travelled, ...ahead, dest]), { paddingTopLeft: [side, 60], paddingBottomRight: [side, 30], maxZoom: 13 });
}
