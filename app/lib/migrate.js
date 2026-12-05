// Upgrades the existing database in place. Each step runs once (tracked by PRAGMA user_version).
import { join } from 'node:path';
import { existsSync } from 'node:fs';

const columns = (db, table) => db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
function addColumns(db, table, defs) {
  const have = columns(db, table);
  for (const [name, type] of Object.entries(defs)) if (!have.includes(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
}

// key, label, progress step (0-4, -1 = unchanged), colour tone, dashboard bucket, email by default, final
const STATUSES = [
  ['pending', 'Pending', 0, 'neutral', 'pending', 0, 0],
  ['booked', 'Booked', 0, 'neutral', 'booked', 1, 0],
  ['created', 'Shipment Created', 0, 'neutral', 'pending', 1, 0],
  ['confirmed', 'Order Confirmed', 0, 'neutral', 'booked', 1, 0],
  ['received', 'Package Received', 1, 'progress', 'processing', 1, 0],
  ['processing', 'Processing', 1, 'progress', 'processing', 0, 0],
  ['picked_up', 'Picked Up', 1, 'progress', 'processing', 1, 0],
  ['in_transit', 'In Transit', 2, 'progress', 'transit', 1, 0],
  ['departed', 'Departed Origin Facility', 2, 'progress', 'transit', 0, 0],
  ['at_hub', 'Arrived at Transit Facility', 2, 'progress', 'transit', 0, 0],
  ['customs', 'Customs Clearance', 2, 'warn', 'customs', 1, 0],
  ['customs_cleared', 'Customs Cleared', 2, 'progress', 'customs', 1, 0],
  ['arrived_destination', 'Arrived at Destination', 2, 'progress', 'arrived', 1, 0],
  ['out_for_delivery', 'Out for Delivery', 3, 'progress', 'out', 1, 0],
  ['delivered', 'Delivered', 4, 'good', 'delivered', 1, 1],
  ['delivery_attempted', 'Delivery Attempted', 3, 'warn', 'delayed', 1, 0],
  ['exception', 'Delivery Exception', -1, 'bad', 'delayed', 1, 0],
  ['delayed', 'Delayed', -1, 'warn', 'delayed', 1, 0],
  ['on_hold', 'On Hold', -1, 'warn', 'delayed', 1, 0],
  ['cancelled', 'Cancelled', -1, 'bad', 'cancelled', 1, 1],
  ['returned', 'Returned to Sender', -1, 'bad', 'cancelled', 1, 1],
];

const TEMPLATES = [
  ['shipment_confirmation', 'Shipment confirmation', 'Your TrustLogix tracking number: {{tracking_number}}', 'Your shipment from {{origin}} to {{destination}} has been registered. Keep your tracking number safe.'],
  ['status_update', 'Automatic status update', '{{tracking_number}}: {{status}}', 'The status of your shipment is now <strong>{{status}}</strong>.</p><p>{{note}}'],
  ['picked_up', 'Shipment picked up', 'We have collected shipment {{tracking_number}}', 'Your shipment has been picked up and is now in our care.'],
  ['in_transit', 'Shipment in transit', 'Shipment {{tracking_number}} is on its way', 'Your shipment is in transit to {{destination}}. Last recorded location: {{current_location}}.'],
  ['delayed', 'Shipment delayed', 'Delay notice for shipment {{tracking_number}}', 'We are sorry: your shipment is delayed. The current expected delivery date is {{eta}}. We will keep you updated.'],
  ['customs', 'Customs clearance', 'Shipment {{tracking_number}} is in customs clearance', 'Your shipment is being processed by customs. We will contact you if documents or duties are needed.'],
  ['info_required', 'Additional information required', 'Action needed for shipment {{tracking_number}}', 'We need more information to continue with your shipment. Please reply to this email with the details below:</p><ul><li></li></ul><p>'],
  ['payment_reminder', 'Payment reminder', 'Payment reminder for shipment {{tracking_number}}', 'This is a friendly reminder that {{amount_due}} is outstanding for your shipment. Please contact us if you have already paid.'],
  ['out_for_delivery', 'Out for delivery', 'Shipment {{tracking_number}} is out for delivery', 'Your shipment is out for delivery. Please make sure someone is available to receive it.'],
  ['delivered', 'Successful delivery', 'Shipment {{tracking_number}} has been delivered', 'Your shipment has been delivered. Thank you for choosing {{company_name}}.'],
  ['general', 'General message', 'About your shipment {{tracking_number}}', ''],
];
export const templateBody = (text) => `<p>Hello {{customer_name}},</p><p>${text}</p><p>Kind regards,<br>{{company_name}}</p>`;

function toVersion2(db) {
  addColumns(db, 'admins', {
    name: "TEXT NOT NULL DEFAULT ''", role: "TEXT NOT NULL DEFAULT 'super_admin'", phone: "TEXT NOT NULL DEFAULT ''",
    branch_id: 'INTEGER', active: 'INTEGER NOT NULL DEFAULT 1', last_login_at: 'TEXT',
  });
  addColumns(db, 'contacts', {
    state: "TEXT NOT NULL DEFAULT ''", status: "TEXT NOT NULL DEFAULT 'active'", password_hash: "TEXT NOT NULL DEFAULT ''",
    updated_at: 'TEXT', last_login_at: 'TEXT',
  });
  addColumns(db, 'events', {
    event_at: 'TEXT', internal_note: "TEXT NOT NULL DEFAULT ''", admin_id: 'INTEGER', admin_name: "TEXT NOT NULL DEFAULT ''",
    document_id: 'INTEGER', eta: "TEXT NOT NULL DEFAULT ''",
  });
  db.exec('UPDATE events SET event_at = created_at WHERE event_at IS NULL');
  addColumns(db, 'emails', {
    kind: "TEXT NOT NULL DEFAULT 'auto'", contact_id: 'INTEGER', to_name: "TEXT NOT NULL DEFAULT ''", sent_by: 'INTEGER',
    sent_by_name: "TEXT NOT NULL DEFAULT ''", attempts: 'INTEGER NOT NULL DEFAULT 0', retryable: 'INTEGER NOT NULL DEFAULT 0',
    sent_at: 'TEXT', parent_id: 'INTEGER', message_id: "TEXT NOT NULL DEFAULT ''",
  });

  // packages is rebuilt: drafts need sender/receiver/route to be optional.
  const old = columns(db, 'packages');
  db.exec(`
  CREATE TABLE packages_new (
    id INTEGER PRIMARY KEY, tracking_number TEXT NOT NULL UNIQUE, reference TEXT NOT NULL DEFAULT '', is_draft INTEGER NOT NULL DEFAULT 0,
    sender_id INTEGER REFERENCES contacts(id), receiver_id INTEGER REFERENCES contacts(id),
    origin_id INTEGER REFERENCES locations(id), destination_id INTEGER REFERENCES locations(id),
    departure_location_id INTEGER REFERENCES locations(id),
    service TEXT NOT NULL DEFAULT 'air', category TEXT NOT NULL DEFAULT 'packages',
    description TEXT NOT NULL DEFAULT '', internal_notes TEXT NOT NULL DEFAULT '',
    pieces INTEGER NOT NULL DEFAULT 1, weight_kg REAL, length_cm REAL, width_cm REAL, height_cm REAL,
    declared_value_cents INTEGER, shipping_cost_cents INTEGER,
    insured INTEGER NOT NULL DEFAULT 0, insurance_provider TEXT NOT NULL DEFAULT '', insurance_value_cents INTEGER,
    status TEXT NOT NULL DEFAULT 'created', est_departure TEXT NOT NULL DEFAULT '', eta TEXT NOT NULL DEFAULT '', delivered_at TEXT,
    current_lat REAL, current_lng REAL, current_label TEXT NOT NULL DEFAULT '', current_at TEXT, gps_at TEXT,
    driver_token TEXT NOT NULL UNIQUE,
    branch_id INTEGER, assigned_to INTEGER, driver_id INTEGER, vehicle_id INTEGER, created_by INTEGER,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  INSERT INTO packages_new (${old.join(',')}) SELECT ${old.join(',')} FROM packages;
  DROP TABLE packages;
  ALTER TABLE packages_new RENAME TO packages;
  UPDATE packages SET category = 'pets', service = 'land' WHERE service = 'pet';
  UPDATE packages SET category = 'other', service = 'land' WHERE service = 'livestock';
  UPDATE packages SET delivered_at = updated_at WHERE status = 'delivered';

  CREATE INDEX packages_status ON packages(is_draft, status);
  CREATE INDEX packages_created ON packages(created_at);
  CREATE INDEX packages_sender ON packages(sender_id);
  CREATE INDEX packages_receiver ON packages(receiver_id);
  CREATE INDEX packages_driver ON packages(driver_id);
  CREATE INDEX packages_branch ON packages(branch_id);

  CREATE TABLE statuses (
    key TEXT PRIMARY KEY, label TEXT NOT NULL, stage INTEGER NOT NULL, tone TEXT NOT NULL, bucket TEXT NOT NULL,
    notify INTEGER NOT NULL, is_final INTEGER NOT NULL, active INTEGER NOT NULL DEFAULT 1, system INTEGER NOT NULL DEFAULT 0, sort INTEGER NOT NULL
  );
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE templates (key TEXT PRIMARY KEY, name TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL, system INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE branches (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, city TEXT NOT NULL DEFAULT '', country TEXT NOT NULL DEFAULT '',
    address TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
  );
  CREATE TABLE vehicles (
    id INTEGER PRIMARY KEY, plate TEXT NOT NULL UNIQUE, name TEXT NOT NULL DEFAULT '', type TEXT NOT NULL DEFAULT 'van',
    capacity_kg REAL, branch_id INTEGER, driver_id INTEGER, status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL
  );
  CREATE TABLE shipment_stops (
    id INTEGER PRIMARY KEY, package_id INTEGER NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
    location_id INTEGER NOT NULL REFERENCES locations(id), sort INTEGER NOT NULL
  );
  CREATE TABLE shipment_items (
    id INTEGER PRIMARY KEY, package_id INTEGER NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
    description TEXT NOT NULL DEFAULT '', quantity INTEGER NOT NULL, weight_kg REAL, length_cm REAL, width_cm REAL, height_cm REAL
  );
  CREATE TABLE documents (
    id INTEGER PRIMARY KEY, package_id INTEGER REFERENCES packages(id) ON DELETE CASCADE, kind TEXT NOT NULL,
    name TEXT NOT NULL, stored TEXT NOT NULL UNIQUE, mime TEXT NOT NULL, size INTEGER NOT NULL,
    customer_visible INTEGER NOT NULL DEFAULT 0, uploaded_by INTEGER, uploader_name TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
  );
  CREATE INDEX documents_pkg ON documents(package_id);
  CREATE TABLE pod (
    package_id INTEGER PRIMARY KEY REFERENCES packages(id) ON DELETE CASCADE, receiver_name TEXT NOT NULL, delivered_at TEXT NOT NULL,
    photo_id INTEGER, signature_id INTEGER, notes TEXT NOT NULL DEFAULT '', recorded_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
  );
  CREATE TABLE email_attachments (email_id INTEGER NOT NULL REFERENCES emails(id) ON DELETE CASCADE, document_id INTEGER NOT NULL);
  CREATE INDEX emails_pkg ON emails(package_id);
  CREATE INDEX emails_contact ON emails(contact_id);
  CREATE TABLE invoices (
    id INTEGER PRIMARY KEY, number TEXT NOT NULL UNIQUE, package_id INTEGER REFERENCES packages(id) ON DELETE SET NULL,
    contact_id INTEGER, bill_to TEXT NOT NULL, items TEXT NOT NULL, tax_rate REAL NOT NULL DEFAULT 0,
    subtotal_cents INTEGER NOT NULL, tax_cents INTEGER NOT NULL, total_cents INTEGER NOT NULL, currency TEXT NOT NULL,
    status TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '', issued_at TEXT NOT NULL, due_date TEXT NOT NULL DEFAULT '', paid_at TEXT
  );
  CREATE TABLE audit_log (
    id INTEGER PRIMARY KEY, admin_id INTEGER, admin_name TEXT NOT NULL, action TEXT NOT NULL, entity TEXT NOT NULL,
    entity_id INTEGER, label TEXT NOT NULL DEFAULT '', before TEXT NOT NULL DEFAULT '', after TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
  );
  CREATE INDEX audit_entity ON audit_log(entity, entity_id);
  CREATE TABLE login_events (id INTEGER PRIMARY KEY, who TEXT NOT NULL, kind TEXT NOT NULL, ok INTEGER NOT NULL, ip TEXT NOT NULL, created_at TEXT NOT NULL);
  CREATE TABLE customer_sessions (token_hash TEXT PRIMARY KEY, contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL);
  CREATE TABLE tokens (token_hash TEXT PRIMARY KEY, contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL);
  `);

  const status = db.prepare('INSERT INTO statuses (key,label,stage,tone,bucket,notify,is_final,system,sort) VALUES (?,?,?,?,?,?,?,1,?)');
  STATUSES.forEach((s, i) => status.run(...s, (i + 1) * 10));
  const template = db.prepare('INSERT INTO templates (key,name,subject,body,system) VALUES (?,?,?,?,1)');
  for (const [key, name, subject, text] of TEMPLATES) template.run(key, name, subject, templateBody(text));
}

function toVersion3(db) {
  const status = db.prepare('INSERT OR IGNORE INTO statuses (key,label,stage,tone,bucket,notify,is_final,system,sort) VALUES (?,?,?,?,?,1,0,1,?)');
  status.run('stopped', 'Stopped in Transit', 2, 'warn', 'transit', 102);
  status.run('awaiting_clearance', 'Awaiting Clearance', 2, 'warn', 'customs', 105);
}

const STEPS = [toVersion2, toVersion3];

export function migrate(db, dataDir) {
  let version = db.prepare('PRAGMA user_version').get().user_version || 1;
  const target = STEPS.length + 1;
  if (version >= target) return;

  if (db.prepare('SELECT 1 FROM admins LIMIT 1').get()) {
    const backup = join(dataDir, `backup-before-v${target}.db`);
    if (!existsSync(backup)) db.exec(`VACUUM INTO '${backup.replaceAll("'", "''")}'`);
  }
  db.exec('PRAGMA foreign_keys = OFF');
  for (; version < target; version++) {
    db.exec('BEGIN IMMEDIATE');
    try {
      STEPS[version - 1](db);
      db.exec(`PRAGMA user_version = ${version + 1}`);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  db.exec('PRAGMA foreign_keys = ON');
}
