import assert from 'node:assert/strict';
import type { Device } from '../types/index.ts';
import { describeStagedDevice, dismissStagingNotice, emptyDeviceStaging, removeStagedDevice, resolveStagedDevice, stageNotifiedDevice, stagingReference, type StagingNotice } from '../ui/device_staging.ts';

const owner = 3;
const generation = 'workspace-generation';
const camera = (id: string, mac: string | null, ipAddress = '192.0.2.2'): Device => ({
  id,
  anchor: { vendor: 'Fixture', macAddress: mac },
  network: { protocol: 'ONVIF', ipAddress, port: 80, subnetMask: null },
  status: 'UNKNOWN',
  sessionVerification: 'NOT_VERIFIED',
  technician: { name: 'North door', notes: 'Keep these notes' },
  configuredState: { inferred: null, manualOverride: false },
  discoveredPhase: 3,
  firstSeenAt: '2026-01-01T00:00:00.000Z',
  lastSeenAt: '2026-01-01T00:00:00.000Z',
});
const device = camera('camera-a', '02:00:00:00:00:11');
const noticeFor = (row: Device): StagingNotice => ({
  ip: row.network.ipAddress, vendor: row.anchor.vendor, evidence: 'Synthetic',
  generation, target: stagingReference(row),
});
const first = noticeFor(device);
const initial = { ...emptyDeviceStaging(owner), notice: first };
const cases: string[] = [];
function check(name: string, run: () => void) { run(); cases.push(name); }

check('Ignore dismisses only its own notice without staging', () => {
  const ignored = dismissStagingNotice(initial, first);
  assert.equal(ignored.notice, null);
  assert.equal(ignored.entries.length, 0);
  assert.equal(dismissStagingNotice(initial, noticeFor(device)), initial);
});

const staged = stageNotifiedDevice(initial, first, owner, generation, [device]);
check('Success adds an identity reference and dismisses the notice', () => {
  assert.equal(staged.notice, null);
  assert.deepEqual(staged.entries.map(entry => entry.id), [device.id]);
});
check('Repeated actions and rediscovery of the same identity are idempotent', () => {
  assert.equal(stageNotifiedDevice(staged, first, owner, generation, [device]), staged);
  const reappeared = camera('camera-a-rediscovered', '02-00-00-00-00-11');
  const notice = noticeFor(reappeared);
  const state = stageNotifiedDevice({ ...staged, notice }, notice, owner, generation, [reappeared]);
  assert.equal(state.entries.length, 1);
  assert.equal(state.entries[0].id, reappeared.id);
  assert.equal(resolveStagedDevice([reappeared], state.entries[0]), reappeared);
  assert.equal(state.notice, null);
});
check('An IP refresh keeps the same staged identity and returns the latest row', () => {
  const moved = { ...device, network: { ...device.network, ipAddress: '192.0.2.25' } };
  assert.equal(resolveStagedDevice([moved], staged.entries[0]), moved);
  assert.equal(stageNotifiedDevice(initial, first, owner, generation, [moved]).notice, null);
});
check('A same-IP peer cannot satisfy the original stable identity', () => {
  const peer = camera('camera-b', '02:00:00:00:00:22');
  assert.equal(resolveStagedDevice([peer], staged.entries[0]), undefined);
  const result = stageNotifiedDevice(initial, first, owner, generation, [peer]);
  assert.equal(result.entries.length, 0);
  assert.equal(result.notice, first);
  assert.ok(result.error);
  assert.equal(resolveStagedDevice([device, peer], staged.entries[0]), device);
});
check('Conflicted evidence and duplicate compatible rows are rejected', () => {
  const ambiguous = camera('other-id', '02:00:00:00:00:11');
  assert.equal(stageNotifiedDevice(initial, first, owner, generation, [device, ambiguous]).entries.length, 0);
  assert.equal(stageNotifiedDevice(initial, first, owner, generation, [device, device]).entries.length, 0);
  const conflicted = { ...device, identityConflicts: [{}] as NonNullable<Device['identityConflicts']> };
  assert.equal(resolveStagedDevice([conflicted], staged.entries[0]), undefined);
  const noIdentity = camera('no-anchor', null);
  const notice = noticeFor(noIdentity);
  assert.equal(stageNotifiedDevice({ ...initial, notice }, notice, owner, generation, [noIdentity]).entries.length, 0);
});
check('A partial anchor cannot choose between conflicting enriched identities', () => {
  const partial = { ...camera(device.id, null), anchor: { vendor: 'Fixture', macAddress: null, serialNumber: 'serial-1' } };
  const exact = { ...device, anchor: { ...device.anchor, serialNumber: 'serial-1' } };
  const peer = { ...camera('peer', '02:00:00:00:00:22'), anchor: { vendor: 'Fixture', macAddress: '02:00:00:00:00:22', serialNumber: 'serial-1' } };
  const notice = noticeFor(partial);
  assert.ok(notice.target);
  assert.equal(resolveStagedDevice([exact, peer], notice.target), undefined);
  assert.equal(stageNotifiedDevice({ ...initial, notice }, notice, owner, generation, [exact, peer]).notice, notice);
});
check('A fresh same-ID notice can strengthen a partial reference without duplicating it', () => {
  const partial = { ...camera(device.id, null), anchor: { vendor: 'Fixture', macAddress: null, serialNumber: 'serial-1' } };
  const partialNotice = noticeFor(partial);
  const prior = stageNotifiedDevice({ ...initial, notice: partialNotice }, partialNotice, owner, generation, [partial]);
  const exact = { ...device, anchor: { ...device.anchor, serialNumber: 'serial-1' } };
  const peer = { ...camera('peer', '02:00:00:00:00:22'), anchor: { vendor: 'Fixture', macAddress: '02:00:00:00:00:22', serialNumber: 'serial-1' } };
  const notice = noticeFor(exact);
  const refreshed = stageNotifiedDevice({ ...prior, notice }, notice, owner, generation, [exact, peer]);
  assert.equal(refreshed.notice, null);
  assert.equal(refreshed.entries.length, 1);
  assert.equal(refreshed.entries[0].anchor.macAddress, exact.anchor.macAddress);
  assert.equal(resolveStagedDevice([exact, peer], refreshed.entries[0]), exact);
});
check('A fresh row cannot collapse two previous staging references', () => {
  const serialOnly = { ...camera('serial-only', null), anchor: { vendor: 'Fixture', macAddress: null, serialNumber: 'serial-1' } };
  const bridge = { ...device, anchor: { ...device.anchor, serialNumber: 'serial-1' } };
  const notice = noticeFor(bridge);
  const serialReference = stagingReference(serialOnly);
  assert.ok(serialReference);
  const prior = { ...staged, entries: [...staged.entries, serialReference], notice };
  const result = stageNotifiedDevice(prior, notice, owner, generation, [bridge]);
  assert.equal(result.entries, prior.entries);
  assert.equal(result.notice, notice);
  assert.ok(result.error);
});
check('Workspace rotation, stale notice, and missing generation cannot stage', () => {
  const next = emptyDeviceStaging(owner + 1);
  assert.equal(stageNotifiedDevice(next, first, owner + 1, generation, [device]), next);
  assert.equal(next.entries.length, 0);
  const currentWorkspace = { ...next, notice: { ...first, generation: "different-generation" } };
  assert.equal(stageNotifiedDevice(currentWorkspace, first, owner, generation, [device]), currentWorkspace);
  const stale = stageNotifiedDevice(initial, first, owner, 'different-generation', [device]);
  assert.equal(stale.entries.length, 0);
  assert.equal(stale.notice, first);
  assert.equal(stageNotifiedDevice(initial, first, owner, undefined, [device]).entries.length, 0);
  assert.equal(stageNotifiedDevice(initial, noticeFor(device), owner, generation, [device]), initial);
});
check('A reused stable ID cannot silently replace an already staged physical identity', () => {
  const replacement = camera(device.id, '02:00:00:00:00:33');
  const notice = noticeFor(replacement);
  const result = stageNotifiedDevice({ ...staged, notice }, notice, owner, generation, [replacement]);
  assert.equal(result.entries, staged.entries);
  assert.equal(result.notice, notice);
  assert.ok(result.error);
});
check('Individual removal affects staging only, and stale owner cannot remove', () => {
  const peer = camera('camera-b', '02:00:00:00:00:22');
  const notice = noticeFor(peer);
  const two = stageNotifiedDevice({ ...staged, notice }, notice, owner, generation, [device, peer]);
  assert.equal(removeStagedDevice(two, owner + 1, two.entries[1]), two);
  const currentInventory = [device, peer];
  assert.deepEqual(removeStagedDevice(two, owner, two.entries[0]).entries.map(entry => entry.id), [peer.id]);
  assert.deepEqual(currentInventory, [device, peer]);
});
check('An old removal action cannot remove a newly staged entry that reused its row ID', () => {
  const oldEntry = staged.entries[0];
  const cleared = removeStagedDevice(staged, owner, oldEntry);
  const restaged = stageNotifiedDevice({ ...cleared, notice: first }, first, owner, generation, [device]);
  assert.equal(restaged.entries.length, 1);
  assert.equal(restaged.entries[0].id, oldEntry.id);
  assert.equal(removeStagedDevice(restaged, owner, oldEntry), restaged);
  assert.equal(removeStagedDevice(restaged, owner, restaged.entries[0]).entries.length, 0);
});
check('Same-name devices at a shared IP have distinct staging descriptions', () => {
  const peer = camera('camera-b', '02:00:00:00:00:22');
  const peerReference = stagingReference(peer);
  assert.ok(peerReference);
  const a = describeStagedDevice([device, peer], staged.entries[0]);
  const b = describeStagedDevice([device, peer], peerReference);
  assert.equal(a.name, b.name);
  assert.equal(a.ipAddress, b.ipAddress);
  assert.equal(a.identity, 'MAC 02:00:00:00:00:11');
  assert.equal(b.identity, 'MAC 02:00:00:00:00:22');
});
check('An unavailable row shows its retained identity with no IP from a same-address peer', () => {
  const peer = camera('camera-b', '02:00:00:00:00:22');
  const row = describeStagedDevice([peer], staged.entries[0]);
  assert.equal(row.identity, 'MAC 02:00:00:00:00:11');
  assert.equal(row.ipAddress, undefined);
});
check('Staging descriptions can use an established UUID or serial when MAC is unavailable', () => {
  const uuidOnly = { ...camera('uuid-only', null), anchor: { vendor: 'Fixture', macAddress: null, onvifEndpointUuid: 'CASE-UUID' } };
  const serialOnly = { ...camera('serial-only', null), anchor: { vendor: 'Fixture', macAddress: null, serialNumber: 'S123' } };
  const uuidReference = stagingReference(uuidOnly), serialReference = stagingReference(serialOnly);
  assert.ok(uuidReference && serialReference);
  assert.equal(describeStagedDevice([uuidOnly], uuidReference).identity, 'ONVIF UUID case-uuid');
  assert.equal(describeStagedDevice([], serialReference).identity, 'Serial S123');
});
check('Staging leaves discovery data, IP, status, configuration and technician data alone', () => {
  const row = structuredClone(device);
  const original = structuredClone(row);
  const notice = noticeFor(row);
  const result = stageNotifiedDevice({ ...initial, notice }, notice, owner, generation, [row]);
  assert.deepEqual(row, original);
  assert.deepEqual(Object.keys(result.entries[0]).sort(), ['anchor', 'id']);
  assert.ok(!('network' in result.entries[0]) && !('technician' in result.entries[0]));
  assert.equal(emptyDeviceStaging(owner).entries.length, 0);
});

console.log(JSON.stringify({ passed: cases.length, cases }));
