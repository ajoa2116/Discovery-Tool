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
  return Object.keys(record).length === keys.length && keys.every(key => Object.hasOwn(record, key)) ? record : null;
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
  if (!object || object.version !== INVENTORY_PROTOCOL_VERSION || !isInventoryGeneration(object.generation)
    || typeof object.revision !== 'number' || !Number.isSafeInteger(object.revision) || object.revision < 0
    || !Array.isArray(object.rows) || object.rows.length > MAX_INVENTORY_ROWS) return null;
  const rows: InventoryRow[] = [];
  const ids = new Set<string>();
  for (const raw of object.rows) {
    const row = decodeRow(raw);
    if (!row || ids.has(row.id)) return null;
    ids.add(row.id);
    rows.push(row);
  }
  const snapshot: InventorySnapshot = { version: INVENTORY_PROTOCOL_VERSION, generation: object.generation, revision: object.revision, rows };
  return new TextEncoder().encode(JSON.stringify(snapshot)).length <= MAX_INVENTORY_FRAME_BYTES ? snapshot : null;
}
