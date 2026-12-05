import { randomBytes } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { config } from './config.js';
import { get, insert, now, run } from './db.js';
import { HttpError } from './http.js';

export const UPLOAD_DIR = join(config.dataDir, 'uploads');
mkdirSync(UPLOAD_DIR, { recursive: true });
export const MAX_UPLOAD = 10 * 1024 * 1024;

export const DOC_KINDS = {
  package: 'Package document', customs: 'Customs document', invoice: 'Invoice', attachment: 'Attachment',
  pod_photo: 'Proof of delivery photo', signature: 'Receiver signature', email: 'Email attachment', logo: 'Company logo',
};

const starts = (buf, ...bytes) => bytes.every((b, i) => buf[i] === b);
/** The type is decided by the file's content, not by what the browser claims. */
function sniff(buf, name) {
  const ext = extname(name).toLowerCase();
  if (buf.subarray(0, 5).toString() === '%PDF-') return 'application/pdf';
  if (starts(buf, 0x89, 0x50, 0x4e, 0x47)) return 'image/png';
  if (starts(buf, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  if (starts(buf, 0x50, 0x4b, 0x03, 0x04) && ext === '.docx') return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (starts(buf, 0x50, 0x4b, 0x03, 0x04) && ext === '.xlsx') return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  if ((ext === '.txt' || ext === '.csv') && !buf.includes(0)) return ext === '.csv' ? 'text/csv' : 'text/plain';
  return null;
}

export async function readUpload(req) {
  if (req.headers['content-type'] !== 'application/octet-stream') throw new HttpError(415, 'Expected a file.');
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > MAX_UPLOAD) throw new HttpError(413, 'Files can be up to 10 MB.');
    chunks.push(c);
  }
  if (!size) throw new HttpError(400, 'The file is empty.');
  return Buffer.concat(chunks);
}

export function storeDocument(buffer, { name, kind, packageId = null, visible = false, user }) {
  const clean = basename(String(name || 'file')).replace(/[^\p{L}\p{N} ._()-]/gu, '_').slice(-120) || 'file';
  if (!Object.hasOwn(DOC_KINDS, kind)) throw new HttpError(400, 'Unknown document type.');
  const mime = sniff(buffer, clean);
  if (!mime) throw new HttpError(400, 'Only PDF, PNG, JPG, WEBP, DOCX, XLSX, CSV and TXT files are accepted.');
  if (['pod_photo', 'signature', 'logo'].includes(kind) && !/^image\/(png|jpeg|webp)$/.test(mime)) throw new HttpError(400, 'Please upload an image.');
  const stored = randomBytes(18).toString('hex');
  writeFileSync(join(UPLOAD_DIR, stored), buffer);
  const id = insert('documents', {
    package_id: packageId, kind, name: clean, stored, mime, size: buffer.length, customer_visible: visible ? 1 : 0,
    uploaded_by: user?.id ?? null, uploader_name: user?.name || user?.email || '', created_at: now(),
  });
  return get('SELECT id, package_id, kind, name, mime, size, customer_visible, uploader_name, created_at FROM documents WHERE id = ?', id);
}

export const documentPath = (doc) => join(UPLOAD_DIR, doc.stored);

export function sendDocument(res, doc) {
  if (!existsSync(documentPath(doc))) throw new HttpError(404, 'The file is missing.');
  const inline = /^(image\/|application\/pdf)/.test(doc.mime);
  res.writeHead(200, {
    'Content-Type': doc.mime, 'Content-Length': doc.size, 'Cache-Control': 'private, no-store',
    'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'",
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(doc.name)}`,
  });
  createReadStream(documentPath(doc)).pipe(res);
}

export function removeFiles(docs) {
  for (const d of docs) rmSync(documentPath(d), { force: true });
}

export function deleteDocument(doc) {
  run('DELETE FROM documents WHERE id = ?', doc.id);
  removeFiles([doc]);
}
