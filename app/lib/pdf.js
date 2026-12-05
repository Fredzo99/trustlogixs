// PDF labels, shipment summaries, invoices and reports.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import PDFDocument from 'pdfkit';
import bwip from 'bwip-js';
import { SITE_DIR } from './config.js';
import { get } from './db.js';
import { documentPath } from './files.js';
import { trackUrl } from './mail.js';
import { CATEGORIES, methodLabel, setting, statusInfo } from './settings.js';
import * as S from './shipments.js';

const RED = '#F30A0A';
const INK = '#1D1A1B';
const MUTED = '#6A6162';
// The built-in PDF fonts cover Western European characters only.
const t = (v) => String(v ?? '').replace(/[^\x09\x0A\x20-\x7E -ÿ–—‘’“”•…€]/g, '?');
const join_ = (...p) => p.filter(Boolean).join(', ');
export const money = (cents, currency = setting('shipment').currency) => (cents === null || cents === undefined ? '' : `${currency} ${(cents / 100).toFixed(2)}`);

function logoPath() {
  const custom = setting('company').logo_document_id;
  const doc = custom && get('SELECT * FROM documents WHERE id = ?', custom);
  if (doc && /png|jpeg/.test(doc.mime) && existsSync(documentPath(doc))) return documentPath(doc);
  return join(SITE_DIR, 'assets', 'img', 'logo-print.png');
}
function logo(pdf, x, y, width) {
  const path = logoPath();
  if (existsSync(path)) pdf.image(path, x, y, { fit: [width, width / 3] });
  else pdf.font('Helvetica-Bold').fontSize(14).fillColor(INK).text(t(setting('company').name), x, y);
}

function start(res, filename, options) {
  const pdf = new PDFDocument({ ...options, info: { Title: filename } });
  res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${filename}"`, 'Cache-Control': 'private, no-store' });
  pdf.pipe(res);
  return pdf;
}

/* ---------- 4 x 6 inch shipping labels ---------- */
export async function labels(res, packages) {
  const codes = await Promise.all(packages.map(async (p) => ({
    bar: await bwip.toBuffer({ bcid: 'code128', text: p.tracking_number, scale: 3, height: 14 }),
    qr: await bwip.toBuffer({ bcid: 'qrcode', text: trackUrl(p.tracking_number), scale: 4 }),
  })));
  const pdf = start(res, packages.length === 1 ? `label-${packages[0].tracking_number}.pdf` : 'labels.pdf', { size: [288, 432], margin: 0, autoFirstPage: false });
  packages.forEach((p, i) => {
    pdf.addPage();
    pdf.rect(8, 8, 272, 416).lineWidth(1.2).stroke(INK);
    logo(pdf, 16, 16, 132);
    pdf.font('Helvetica-Bold').fontSize(18).fillColor(RED).text(t(methodLabel(p.service).toUpperCase()), 150, 24, { width: 122, align: 'right' });
    const rule = (y) => pdf.moveTo(8, y).lineTo(280, y).lineWidth(1).stroke(INK);
    const block = (title, y, name, lines, big) => {
      pdf.font('Helvetica-Bold').fontSize(7).fillColor(MUTED).text(title, 16, y);
      pdf.font('Helvetica-Bold').fontSize(big ? 13 : 9).fillColor(INK).text(t(name), 16, y + 10, { width: 256, height: big ? 16 : 11, ellipsis: true });
      pdf.font('Helvetica').fontSize(big ? 10 : 8).text(t(lines.filter(Boolean).join('\n')), 16, y + (big ? 27 : 22), { width: 256, height: big ? 42 : 30, ellipsis: true });
    };
    rule(66);
    block('FROM (SENDER)', 72, p.sender_name, [join_(p.sender_address, p.sender_city, p.sender_state, p.sender_country), p.sender_phone]);
    rule(128);
    block('DELIVER TO (RECEIVER)', 134, p.receiver_name, [join_(p.receiver_address, p.receiver_city, p.receiver_state, p.receiver_country), p.receiver_phone], true);
    rule(206);
    pdf.font('Helvetica-Bold').fontSize(7).fillColor(MUTED).text('ORIGIN', 16, 212).text('DESTINATION', 148, 212);
    pdf.fontSize(10).fillColor(INK)
      .text(t(join_(p.origin_city || p.origin_name, p.origin_country)), 16, 222, { width: 124, height: 24, ellipsis: true })
      .text(t(join_(p.destination_city || p.destination_name, p.destination_country)), 148, 222, { width: 124, height: 24, ellipsis: true });
    rule(250);
    pdf.image(codes[i].qr, 16, 258, { width: 78 });
    pdf.font('Helvetica').fontSize(8).fillColor(INK).text(t([
      `Pieces: ${p.pieces}`, p.weight_kg !== null ? `Weight: ${p.weight_kg} kg` : '', `Category: ${CATEGORIES[p.category] || p.category}`,
      p.reference ? `Ref: ${p.reference}` : '', `Created: ${p.created_at.slice(0, 10)}`,
    ].filter(Boolean).join('\n')), 106, 264, { width: 166, lineGap: 3 });
    rule(344);
    pdf.image(codes[i].bar, 26, 352, { fit: [236, 48], align: 'center' });
    pdf.font('Helvetica-Bold').fontSize(14).fillColor(INK).text(p.tracking_number, 8, 404, { width: 272, align: 'center', characterSpacing: 2 });
  });
  pdf.end();
}

/* ---------- A4 helpers ---------- */
function header(pdf, title, subtitle) {
  const company = setting('company');
  logo(pdf, 40, 34, 150);
  pdf.font('Helvetica-Bold').fontSize(18).fillColor(INK).text(t(title), 250, 38, { width: pdf.page.width - 290, align: 'right' });
  pdf.font('Helvetica').fontSize(9).fillColor(MUTED).text(t(subtitle), 250, 62, { width: pdf.page.width - 290, align: 'right' });
  pdf.text(t(join_(company.address, company.phone, company.support_email, company.website)), 40, 92, { width: pdf.page.width - 80 });
  pdf.moveTo(40, 108).lineTo(pdf.page.width - 40, 108).lineWidth(2).stroke(RED);
  pdf.x = 40; pdf.y = 120;
}

/** Simple table with wrapping and page breaks. widths are fractions of the usable width. */
function table(pdf, head, rows, widths) {
  const usable = pdf.page.width - 80;
  const draw = (cells, bold) => {
    pdf.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5);
    const w = widths.map((f) => f * usable);
    const height = Math.max(...cells.map((c, i) => pdf.heightOfString(t(c) || ' ', { width: w[i] - 8 }))) + 8;
    if (pdf.y + height > pdf.page.height - 50) { pdf.addPage(); pdf.y = 40; if (!bold) draw(head, true); pdf.font('Helvetica').fontSize(8.5); }
    const y = pdf.y;
    if (bold) pdf.rect(40, y, usable, height).fill('#F0F0F0');
    let x = 40;
    cells.forEach((c, i) => { pdf.fillColor(INK).text(t(c), x + 4, y + 4, { width: w[i] - 8 }); x += w[i]; });
    pdf.moveTo(40, y + height).lineTo(40 + usable, y + height).lineWidth(.5).stroke('#D5D1D1');
    pdf.x = 40; pdf.y = y + height;
  };
  draw(head, true);
  rows.forEach((r) => draw(r, false));
}

function heading(pdf, text) {
  if (pdf.y > pdf.page.height - 110) { pdf.addPage(); pdf.y = 40; }
  pdf.moveDown(1).font('Helvetica-Bold').fontSize(11).fillColor(INK).text(t(text), 40).moveDown(.4);
}

export function summary(res, p, { financial = true } = {}) {
  const pdf = start(res, `shipment-${p.tracking_number}.pdf`, { size: 'A4', margin: 40 });
  header(pdf, 'Shipment summary', `${p.tracking_number} | ${statusInfo(p.status).label}${p.is_draft ? ' (DRAFT)' : ''}`);
  heading(pdf, 'Shipment');
  table(pdf, ['Field', 'Value'], [
    ['Reference', p.reference || '-'], ['Created', p.created_at.slice(0, 10)], ['Method', methodLabel(p.service)],
    ['Category', CATEGORIES[p.category] || p.category], ['Description', p.description || '-'], ['Pieces', p.pieces],
    ['Weight', p.weight_kg !== null ? `${p.weight_kg} kg` : '-'],
    ['Dimensions', p.length_cm ? `${p.length_cm} x ${p.width_cm || '-'} x ${p.height_cm || '-'} cm` : '-'],
    ...(financial ? [['Declared value', money(p.declared_value_cents) || '-'], ['Shipping cost', money(p.shipping_cost_cents) || '-'],
      ['Insurance', p.insured ? join_(p.insurance_provider || 'Insured', money(p.insurance_value_cents)) : 'Not insured']] : []),
  ], [.28, .72]);
  heading(pdf, 'Parties');
  table(pdf, ['', 'Sender', 'Receiver'], ['name', 'email', 'phone', 'address', 'city', 'state', 'country']
    .map((k) => [k[0].toUpperCase() + k.slice(1), p[`sender_${k}`] || '-', p[`receiver_${k}`] || '-']), [.18, .41, .41]);
  heading(pdf, 'Route');
  table(pdf, ['Point', 'Location / date'], [
    ['Origin', join_(p.origin_name, p.origin_city, p.origin_country)], ['Departure from', p.departure_name || '-'],
    ...S.stops(p.id).map((s, i) => [`Transit ${i + 1}`, join_(s.name, s.city, s.country)]),
    ['Destination', join_(p.destination_name, p.destination_city, p.destination_country)],
    ['Estimated departure', p.est_departure || '-'], ['Estimated delivery', p.eta || '-'], ['Delivered', p.delivered_at?.slice(0, 10) || '-'],
  ], [.28, .72]);
  const list = S.items(p.id);
  if (list.length) {
    heading(pdf, 'Packages');
    table(pdf, ['Description', 'Qty', 'Weight (kg)', 'L x W x H (cm)'], list.map((i) => [i.description || '-', i.quantity, i.weight_kg ?? '-', [i.length_cm, i.width_cm, i.height_cm].map((v) => v ?? '-').join(' x ')]), [.5, .1, .15, .25]);
  }
  heading(pdf, 'Tracking history');
  table(pdf, ['Date (UTC)', 'Status', 'Location', 'Update'], S.events(p.id).map((e) => [e.event_at.slice(0, 16).replace('T', ' '), statusInfo(e.status).label, e.place, e.note]), [.18, .22, .25, .35]);
  const pod = get('SELECT * FROM pod WHERE package_id = ?', p.id);
  if (pod) {
    heading(pdf, 'Proof of delivery');
    table(pdf, ['Received by', 'Delivered (UTC)', 'Notes'], [[pod.receiver_name, pod.delivered_at.slice(0, 16).replace('T', ' '), pod.notes]], [.3, .25, .45]);
    let x = 40;
    const y = pdf.y + 10;
    for (const id of [pod.photo_id, pod.signature_id]) {
      const doc = id && get('SELECT * FROM documents WHERE id = ?', id);
      if (!doc || !/png|jpeg/.test(doc.mime) || !existsSync(documentPath(doc))) continue;
      if (y + 130 > pdf.page.height - 40) break;
      pdf.image(documentPath(doc), x, y, { fit: [220, 130] });
      x += 240;
    }
  }
  pdf.end();
}

export function invoice(res, inv) {
  const pdf = start(res, `${inv.number}.pdf`, { size: 'A4', margin: 40 });
  header(pdf, inv.status === 'void' ? 'VOID INVOICE' : 'Invoice', `${inv.number} | ${inv.status.toUpperCase()}`);
  const bill = JSON.parse(inv.bill_to);
  heading(pdf, 'Bill to');
  pdf.font('Helvetica').fontSize(10).fillColor(INK).text(t([bill.name, join_(bill.address, bill.city, bill.state, bill.country), bill.email, bill.phone].filter(Boolean).join('\n')));
  pdf.moveDown(.6).fillColor(MUTED).text(t([`Issued: ${inv.issued_at.slice(0, 10)}`, inv.due_date && `Due: ${inv.due_date}`, inv.paid_at && `Paid: ${inv.paid_at.slice(0, 10)}`, inv.tracking_number && `Shipment: ${inv.tracking_number}`].filter(Boolean).join('   ')));
  heading(pdf, 'Charges');
  table(pdf, ['Description', `Amount (${inv.currency})`], JSON.parse(inv.items).map((i) => [i.description, (i.amount_cents / 100).toFixed(2)]), [.75, .25]);
  pdf.moveDown(.8).font('Helvetica').fontSize(10).fillColor(INK)
    .text(`Subtotal: ${money(inv.subtotal_cents, inv.currency)}`, { align: 'right' })
    .text(`Tax (${inv.tax_rate}%): ${money(inv.tax_cents, inv.currency)}`, { align: 'right' })
    .font('Helvetica-Bold').fontSize(13).text(`Total: ${money(inv.total_cents, inv.currency)}`, { align: 'right' });
  if (inv.notes) { heading(pdf, 'Notes'); pdf.font('Helvetica').fontSize(9).text(t(inv.notes)); }
  pdf.end();
}

export function report(res, { title, subtitle, sections }) {
  const pdf = start(res, 'report.pdf', { size: 'A4', layout: 'landscape', margin: 40 });
  header(pdf, title, subtitle);
  for (const s of sections) { heading(pdf, s.heading); table(pdf, s.head, s.rows, s.widths); }
  pdf.end();
}
