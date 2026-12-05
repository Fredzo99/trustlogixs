import { HttpError } from './http.js';

export const ROLES = {
  super_admin: 'Super Administrator', operations_manager: 'Operations Manager', shipment_manager: 'Shipment Manager',
  support: 'Customer Support', branch_manager: 'Branch Manager', driver: 'Driver',
};

const OPERATIONS = [
  'dashboard', 'shipments.view', 'shipments.edit', 'shipments.delete', 'tracking.update', 'customers.view', 'customers.edit',
  'locations.edit', 'comms', 'documents', 'invoices', 'reports', 'fleet', 'employees.view', 'audit',
];
const ALL = [...OPERATIONS, 'employees.edit', 'settings'];

export const GRANTS = {
  super_admin: ALL,
  operations_manager: OPERATIONS,
  shipment_manager: ['dashboard', 'shipments.view', 'shipments.edit', 'shipments.delete', 'tracking.update', 'customers.view', 'customers.edit', 'locations.edit', 'comms', 'documents'],
  support: ['dashboard', 'shipments.view', 'customers.view', 'customers.edit', 'comms'],
  branch_manager: ['dashboard', 'shipments.view', 'shipments.edit', 'tracking.update', 'customers.view', 'customers.edit', 'comms', 'documents', 'invoices', 'reports'],
  driver: ['shipments.view', 'tracking.update'],
};

export const permissionsFor = (user) => GRANTS[user.role] || [];
export const can = (user, perm) => permissionsFor(user).includes(perm);
export function need(user, perm) {
  if (!can(user, perm)) throw new HttpError(403, 'Your role does not allow this.');
}

/** Statuses a driver may set. */
export const DRIVER_STATUSES = ['picked_up', 'in_transit', 'stopped', 'at_hub', 'out_for_delivery', 'delivered', 'delivery_attempted', 'delayed', 'exception'];

/** SQL condition limiting which shipments (alias p) a user can reach. */
export function scope(user) {
  if (user.role === 'driver') return { sql: 'p.driver_id = ? AND p.is_draft = 0', params: [user.id] };
  if (user.role === 'branch_manager') return { sql: 'p.branch_id = ?', params: [user.branch_id ?? -1] };
  return { sql: '1 = 1', params: [] };
}
export const isScoped = (user) => user.role === 'driver' || user.role === 'branch_manager';
