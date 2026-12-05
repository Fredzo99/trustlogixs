/* Single-series charts: one brand hue, thin marks, hover tooltips and a table view. */
import { h } from '/app-static/shared/common.js';
import { table } from './ui.js';

const NS = 'http://www.w3.org/2000/svg';
const s = (tag, attrs = {}) => {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
};

const tableView = (head, rows) => h('details', { class: 'asTable' }, h('summary', {}, 'View as table'), table([head, 'Shipments'], rows));

/** Columns over time. points: [{label, value}] */
export function columnChart(points, { heading = 'Period', title = 'Shipments over time' } = {}) {
  if (!points.some((p) => p.value)) return h('p', { class: 'empty' }, 'No shipments in this period.');
  // The drawing is kept close to its on-screen width so the tick text is not shrunk on phones.
  const narrow = window.innerWidth < 600;
  const W = narrow ? 340 : 540; const H = 230; const left = 34; const bottom = 24; const top = 14;
  const max = Math.max(...points.map((p) => p.value));
  const step = Math.max(1, Math.ceil(max / 4));
  const ceil = step * Math.ceil(max / step);
  const y = (v) => top + (H - top - bottom) * (1 - v / ceil);
  const slot = (W - left) / points.length;
  const width = Math.max(1, Math.min(34, slot - 2));
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': title });
  for (let v = 0; v <= ceil; v += step) {
    svg.append(s('line', { x1: left, x2: W, y1: y(v), y2: y(v), class: v ? 'chart__grid' : 'chart__base' }));
    const label = s('text', { x: left - 8, y: y(v) + 4, class: 'chart__tick', 'text-anchor': 'end' });
    label.textContent = v;
    svg.append(label);
  }
  const tip = h('div', { class: 'tip', hidden: true });
  const every = Math.ceil(points.length / (narrow ? 5 : 8));
  points.forEach((p, i) => {
    const x = left + i * slot + (slot - width) / 2;
    if (p.value) {
      const top_ = y(p.value); const base = y(0); const r = Math.min(4, width / 2, base - top_);
      svg.append(s('path', { class: 'chart__bar', d: `M${x},${base}V${top_ + r}Q${x},${top_} ${x + r},${top_}H${x + width - r}Q${x + width},${top_} ${x + width},${top_ + r}V${base}Z` }));
    }
    if (i % every === 0) {
      const t = s('text', { x: x + width / 2, y: H - 6, class: 'chart__tick', 'text-anchor': 'middle' });
      t.textContent = p.label;
      svg.append(t);
    }
    // Hit area is the whole slot, so thin columns stay easy to hover.
    const hit = s('rect', { x: left + i * slot, y: top, width: slot, height: H - top - bottom, class: 'chart__hit', tabindex: '0' });
    const show = () => {
      tip.hidden = false;
      tip.textContent = `${p.label}: ${p.value}`;
      tip.style.left = `${((x + width / 2) / W) * 100}%`;
      tip.style.top = `${(y(p.value) / H) * 100}%`;
    };
    hit.addEventListener('pointerenter', show);
    hit.addEventListener('focus', show);
    hit.addEventListener('pointerleave', () => { tip.hidden = true; });
    hit.addEventListener('blur', () => { tip.hidden = true; });
    svg.append(hit);
  });
  return h('div', {}, h('div', { class: 'chartwrap' }, svg, tip), tableView(heading, points.map((p) => [p.label, String(p.value)])));
}

/** Ranked horizontal bars. Anything beyond `limit` is folded into "Other". */
export function barList(items, { heading = 'Group', limit = 7 } = {}) {
  if (!items.length) return h('p', { class: 'empty' }, 'No data yet.');
  const shown = items.slice(0, limit);
  const rest = items.slice(limit).reduce((n, i) => n + i.value, 0);
  if (rest) shown.push({ label: 'Other', value: rest });
  const max = Math.max(...shown.map((i) => i.value));
  const total = items.reduce((n, i) => n + i.value, 0);
  return h('div', {}, h('ul', { class: 'bars' }, shown.map((i) => h('li', { title: `${i.label}: ${i.value} (${Math.round((i.value / total) * 100)}%)` },
    h('span', { class: 'bars__label' }, i.label),
    h('span', { class: 'bars__track' }, h('span', { class: 'bars__fill', style: `width:${(i.value / max) * 100}%` })),
    h('span', { class: 'bars__value' }, String(i.value))))),
  tableView(heading, items.map((i) => [i.label, String(i.value)])));
}
