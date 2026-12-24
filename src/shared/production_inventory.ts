import { normalizeIPv4 } from './address_validation.ts';
import { canonicalMac } from './identity_policy.ts';

export const INVENTORY_DOCUMENT_ORIGIN = 'https://cctv-app.invalid';
export const INVENTORY_PROTOCOL_VERSION = 1;
export const MAX_INVENTORY_ROWS = 256;
export const MAX_INVENTORY_FRAME_BYTES = 256 * 1024;

export interface InventoryRow {
  id: string;
  ipAddress: string | null;
  macAddress: string | null;
  manufacturer: string | null;
  model: string | null;
}

export interface InventorySnapshot {
  version: typeof INVENTORY_PROTOCOL_VERSION;
  generation: string;
  revision: number;
  rows: InventoryRow[];
}

export function inventoryRecord(value: unknown, keys: readonly string[]): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  return Reflect.ownKeys(record).length === keys.length && keys.every(key => Object.hasOwn(record, key)) ? record : null;
}

export function isInventoryGeneration(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9-]{1,80}$/.test(value);
}

function isDisplayText(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= 128 && !/[\u0000-\u001f\u007f]/.test(value);
}

function decodeRow(value: unknown): InventoryRow | null {
  const row = inventoryRecord(value, ['id', 'ipAddress', 'macAddress', 'manufacturer', 'model']);
  if (!row) return null;
  const { id, ipAddress, macAddress, manufacturer, model } = row;
  if (!isDisplayText(id)
    || !(ipAddress === null || (typeof ipAddress === 'string' && normalizeIPv4(ipAddress) === ipAddress))
    || !(macAddress === null || (typeof macAddress === 'string' && canonicalMac(macAddress) === macAddress))
    || !(manufacturer === null || isDisplayText(manufacturer))
    || !(model === null || isDisplayText(model))) return null;
  return { id, ipAddress, macAddress, manufacturer, model };
}

export function decodeInventorySnapshot(value: unknown): InventorySnapshot | null {
  const object = inventoryRecord(value, ['version', 'generation', 'revision', 'rows']);
  if (!object) return null;
  const { version, generation, revision, rows: inputRows } = object;
  if (version !== INVENTORY_PROTOCOL_VERSION || !isInventoryGeneration(generation)
    || typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0
    || !Array.isArray(inputRows)) return null;
  const count = inputRows.length;
  if (!Number.isSafeInteger(count) || count < 0 || count > MAX_INVENTORY_ROWS) return null;
  const rows: InventoryRow[] = [];
  const ids = new Set<string>();
  for (let index = 0; index < count; index++) {
    const row = decodeRow(inputRows[index]);
    if (!row || ids.has(row.id)) return null;
    ids.add(row.id);
    rows.push(row);
  }
  const snapshot: InventorySnapshot = { version: INVENTORY_PROTOCOL_VERSION, generation, revision, rows };
  return new TextEncoder().encode(JSON.stringify(snapshot)).length <= MAX_INVENTORY_FRAME_BYTES ? snapshot : null;
}

export interface InventoryBinding {
  version: typeof INVENTORY_PROTOCOL_VERSION;
  generation: string;
  subscription: number;
}

export type InventoryControl = InventoryBinding & {
  type: 'inventory.subscribe' | 'inventory.unsubscribe';
};

export type InventoryFrame = InventoryBinding & (
  | { type: 'inventory.snapshot'; snapshot: InventorySnapshot }
  | { type: 'inventory.closed'; snapshot: null }
);

/** Validates the wire address only. The native owner must independently admit the sender. */
function decodeInventoryBinding(record: Record<string, unknown>): InventoryBinding | null {
  const { version, generation, subscription } = record;
  if (version !== INVENTORY_PROTOCOL_VERSION || !isInventoryGeneration(generation)
    || typeof subscription !== 'number' || !Number.isSafeInteger(subscription) || subscription < 1) return null;
  return { version, generation, subscription };
}

export function decodeInventoryControl(value: unknown): InventoryControl | null {
  const record = inventoryRecord(value, ['version', 'type', 'generation', 'subscription']);
  if (!record) return null;
  const type = record.type;
  if (type !== 'inventory.subscribe' && type !== 'inventory.unsubscribe') return null;
  const binding = decodeInventoryBinding(record);
  return binding ? { ...binding, type } : null;
}

export function decodeInventoryFrame(value: unknown): InventoryFrame | null {
  const record = inventoryRecord(value, ['version', 'type', 'generation', 'subscription', 'snapshot']);
  if (!record) return null;
  const binding = decodeInventoryBinding(record);
  if (!binding) return null;
  const type = record.type;
  if (type === 'inventory.closed') {
    return record.snapshot === null ? { ...binding, type, snapshot: null } : null;
  }
  if (type !== 'inventory.snapshot') return null;
  const snapshot = decodeInventorySnapshot(record.snapshot);
  if (!snapshot || snapshot.generation !== binding.generation) return null;
  const frame: InventoryFrame = { ...binding, type, snapshot };
  return new TextEncoder().encode(JSON.stringify(frame)).length <= MAX_INVENTORY_FRAME_BYTES ? frame : null;
}
