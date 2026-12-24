import { normalizeIPv4 } from '../shared/address_validation.ts';
import { canonicalAnchor } from '../shared/identity_policy.ts';
import { decodeInventorySnapshot, INVENTORY_DOCUMENT_ORIGIN, INVENTORY_PROTOCOL_VERSION, MAX_INVENTORY_ROWS, type InventorySnapshot } from '../shared/production_inventory.ts';
import type { Device } from '../types/index.ts';

export const INVENTORY_BACKEND_HOST = '127.0.0.1:3001';

interface RawInventoryRequest {
  method?: string;
  httpVersion: string;
  url?: string;
  rawHeaders: readonly string[];
}

/** Classifies raw request shape only. The production owner, listener and receipt must be verified separately. */
export function classifyInventoryRequest(request: RawInventoryRequest): 'snapshot' | 'events' | null {
  if (request.method !== 'GET' || request.httpVersion !== '1.1' || (request.url !== '/api/project/session' && request.url !== '/ws')
    || request.rawHeaders.length % 2 !== 0 || request.rawHeaders.length > 48) return null;
  const headers = new Map<string, string>();
  for (let index = 0; index < request.rawHeaders.length; index += 2) {
    const name = request.rawHeaders[index].toLowerCase();
    const value = request.rawHeaders[index + 1];
    if (!/^[a-z0-9-]+$/.test(name) || headers.has(name) || value.length > 1024 || /[\r\n]/.test(value)) return null;
    headers.set(name, value);
  }
  if (headers.get('host') !== INVENTORY_BACKEND_HOST || headers.get('origin') !== INVENTORY_DOCUMENT_ORIGIN
    || ['cookie', 'transfer-encoding', 'content-length', 'expect', 'proxy-authorization', 'sec-websocket-protocol',
      'sec-websocket-extensions'].some(name => headers.has(name))) return null;

  const websocketHeaders = ['upgrade', 'sec-websocket-key', 'sec-websocket-version'];
  const connection = headers.get('connection')?.trim().toLowerCase();
  if (request.url === '/api/project/session') {
    return (connection === undefined || connection === 'keep-alive' || connection === 'close')
      && !websocketHeaders.some(name => headers.has(name)) ? 'snapshot' : null;
  }
  return connection === 'upgrade' && headers.get('upgrade')?.toLowerCase() === 'websocket'
    && headers.get('sec-websocket-version') === '13'
    && /^[A-Za-z0-9+/]{21}[AQgw]==$/.test(headers.get('sec-websocket-key') ?? '') ? 'events' : null;
}

/** Projects inventory data for a read-only response. An oversized or invalid result is never presented as complete. */
export function projectInventory(devices: readonly Device[], generation: string, revision: number): InventorySnapshot | null {
  if (devices.length > MAX_INVENTORY_ROWS) return null;
  const rows = devices.map(device => {
    const anchor = canonicalAnchor(device.anchor);
    return {
      id: device.id,
      ipAddress: normalizeIPv4(device.network.ipAddress),
      macAddress: anchor.macAddress,
      manufacturer: anchor.vendor.trim() || null,
      model: anchor.model?.trim() || null,
    };
  });
  return decodeInventorySnapshot({ version: INVENTORY_PROTOCOL_VERSION, generation, revision, rows });
}
