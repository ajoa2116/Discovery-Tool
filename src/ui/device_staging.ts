import { canonicalAnchor, hasIdentity, mergeAnchors, sameIdentity } from '../shared/identity_policy.ts';
import type { Device, DevicePhysicalAnchor } from '../types/index.ts';

export interface StagingReference {
  id: string;
  anchor: DevicePhysicalAnchor;
}

export function stagingReference(device: Device): StagingReference | null {
  if (!device.id.trim() || !hasIdentity(device) || device.identityConflicts?.length) return null;
  const { macAddress, onvifEndpointUuid, serialNumber, vendor } = canonicalAnchor(device.anchor);
  return { id: device.id, anchor: { macAddress, onvifEndpointUuid, serialNumber, vendor } };
}

function matchesReference(device: Device, reference: StagingReference): boolean {
  return sameIdentity(device, { ...device, anchor: reference.anchor });
}

/** Bind to a current row and unique physical identity, never to a network address. */
export function resolveStagedDevice(devices: readonly Device[], reference: StagingReference): Device | undefined {
  const rows = devices.filter(device => device.id === reference.id);
  if (rows.length !== 1) return undefined;
  const [device] = rows;
  if (device.identityConflicts?.length || !matchesReference(device, reference)) return undefined;
  const ambiguous = devices.some(other => other !== device
    && (matchesReference(other, reference) || sameIdentity(other, device)));
  return ambiguous ? undefined : device;
}

/** Inventory details for the identity-bound staging row. Missing rows retain their established identifier. */
export function describeStagedDevice(devices: readonly Device[], reference: StagingReference) {
  const device = resolveStagedDevice(devices, reference);
  const anchor = device ? mergeAnchors(reference.anchor, device.anchor) : reference.anchor;
  const name = device?.technician?.name?.trim() || anchor.model?.trim() || anchor.vendor.trim() || 'Staged device';
  const identity = anchor.macAddress ? `MAC ${anchor.macAddress}`
    : anchor.onvifEndpointUuid ? `ONVIF UUID ${anchor.onvifEndpointUuid}`
    : anchor.serialNumber ? `Serial ${anchor.serialNumber}` : `Inventory ID ${reference.id}`;
  return { name, identity, ipAddress: device?.network.ipAddress };
}

export interface StagingNotice {
  ip: string;
  vendor: string;
  evidence: string;
  sourceAdapter?: string;
  generation?: string;
  target: StagingReference | null;
}

export interface DeviceStagingState {
  owner: number;
  notice: StagingNotice | null;
  entries: StagingReference[];
  error: string;
}

export function emptyDeviceStaging(owner: number): DeviceStagingState {
  return { owner, notice: null, entries: [], error: '' };
}

export function dismissStagingNotice(state: DeviceStagingState, notice: StagingNotice): DeviceStagingState {
  return state.notice === notice ? { ...state, notice: null, error: '' } : state;
}

export function stageNotifiedDevice(
  state: DeviceStagingState,
  notice: StagingNotice,
  owner: number,
  generation: string | undefined,
  devices: readonly Device[],
): DeviceStagingState {
  if (state.owner !== owner || state.notice !== notice) return state;
  const device = generation && notice.generation === generation && notice.target
    ? resolveStagedDevice(devices, notice.target)
    : undefined;
  const reference = device && stagingReference(device);
  const failure = { ...state, error: 'This device could not be matched to a unique identity in the current workspace.' };
  if (!device || !reference) return failure;
  const matches = state.entries.filter(entry => matchesReference(device, entry));
  if (matches.length > 1 || state.entries.some(entry => entry.id === reference.id && !matches.includes(entry))) return failure;

  const [existing] = matches;
  if (!existing) return { ...dismissStagingNotice(state, notice), entries: [...state.entries, reference] };
  // A fresh notice may reconnect one verified identity after its old row disappears.
  if (existing.id !== reference.id && devices.some(row => row.id === existing.id)) return failure;
  // Fill missing anchor fields without replacing previously established evidence.
  const anchor = mergeAnchors(reference.anchor, existing.anchor);
  const refreshed = { id: reference.id, anchor };
  if (!resolveStagedDevice(devices, refreshed)) return failure;
  if (existing.id === refreshed.id && anchor.macAddress === existing.anchor.macAddress
    && anchor.onvifEndpointUuid === existing.anchor.onvifEndpointUuid
    && anchor.serialNumber === existing.anchor.serialNumber) return dismissStagingNotice(state, notice);
  const entries = state.entries.map(entry => entry === existing ? refreshed : entry);
  return { ...dismissStagingNotice(state, notice), entries };
}

export function removeStagedDevice(state: DeviceStagingState, owner: number, reference: StagingReference): DeviceStagingState {
  if (state.owner !== owner || !state.entries.includes(reference)) return state;
  return { ...state, entries: state.entries.filter(entry => entry !== reference) };
}
