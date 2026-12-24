import assert from 'node:assert/strict';
import { classifyInventoryRequest, projectInventory } from '../server/production_startup.ts';
import { decodeInventorySnapshot, INVENTORY_DOCUMENT_ORIGIN, MAX_INVENTORY_ROWS } from '../shared/production_inventory.ts';
import type { Device } from '../types/index.ts';
import { connectProductionInventory, type InventoryPort } from '../ui/production_inventory_transport.ts';

const headers = ['Host', '127.0.0.1:3001', 'Origin', INVENTORY_DOCUMENT_ORIGIN];
const snapshotRequest = { method: 'GET', httpVersion: '1.1', url: '/api/project/session', rawHeaders: headers };
const eventsRequest = { method: 'GET', httpVersion: '1.1', url: '/ws', rawHeaders: [...headers, 'Upgrade', 'websocket',
  'Connection', 'Upgrade', 'Sec-WebSocket-Key', 'AAAAAAAAAAAAAAAAAAAAAA==', 'Sec-WebSocket-Version', '13'] };
const cases: string[] = [];
function check(name: string, caseFn: () => void) { caseFn(); cases.push(name); }

check('Only the literal inventory GET and receive-only upgrade shapes classify', () => {
  assert.equal(classifyInventoryRequest(snapshotRequest), 'snapshot');
  assert.equal(classifyInventoryRequest(eventsRequest), 'events');
  assert.equal(classifyInventoryRequest({ ...eventsRequest, httpVersion: '1.0' }), null);
  for (const rawHeaders of [
    eventsRequest.rawHeaders.map(value => value === 'Upgrade' ? 'bad token, upgrade' : value),
    eventsRequest.rawHeaders.map(value => value === 'AAAAAAAAAAAAAAAAAAAAAA==' ? 'AAAAAAAAAAAAAAAAAAAAAB==' : value),
  ]) assert.equal(classifyInventoryRequest({ ...eventsRequest, rawHeaders }), null);
  for (const method of ['HEAD', 'POST', 'OPTIONS']) {
    assert.equal(classifyInventoryRequest({ ...snapshotRequest, method }), null);
    assert.equal(classifyInventoryRequest({ ...eventsRequest, method }), null);
  }
  for (const url of ['/api/project/session?x=1', '/api/project/session/', '/api/project/%73ession', '/api/tasks', '/ws?x=1']) {
    assert.equal(classifyInventoryRequest({ ...snapshotRequest, url }), null);
  }
});
check('Foreign host or origin, duplicate fields, cookie and ambiguous framing are rejected', () => {
  for (const rawHeaders of [
    ['Host', 'localhost:3001', 'Origin', INVENTORY_DOCUMENT_ORIGIN],
    ['Host', '127.0.0.1:3001', 'Origin', 'http://localhost:3001'],
    [...headers, 'HOST', '127.0.0.1:3001'],
    [...headers, 'Cookie', 'ambient=x'],
    [...headers, 'Content-Length', '0'],
    [...headers, 'Transfer-Encoding', 'chunked'],
    [...headers, 'Sec-WebSocket-Protocol', 'arbitrary'],
    [...headers, 'Authorization', 'one', 'authorization', 'two'],
  ]) assert.equal(classifyInventoryRequest({ ...snapshotRequest, rawHeaders }), null);
  assert.equal(classifyInventoryRequest({ ...eventsRequest, rawHeaders: headers }), null);
  assert.equal(classifyInventoryRequest({ ...eventsRequest, rawHeaders: [...eventsRequest.rawHeaders, 'Sec-WebSocket-Extensions', 'x'] }), null);
  assert.equal(classifyInventoryRequest({ ...snapshotRequest, rawHeaders: eventsRequest.rawHeaders }), null);
});

const special = {
  id: 'camera-a', anchor: { vendor:'Example', model:'A', macAddress:'02-00-00-00-00-01', serialNumber:'not projected' },
  network: { ipAddress:'192.0.2.2' }, technician: {notes:'not projected'},
  status:'ONLINE', manufacturerParams: {private:'not projected'},
} as unknown as Device;
const inventory = projectInventory([special], 'generation-a', 2);
assert.ok(inventory);
check('Projection emits only reviewed inventory fields and validated identities', () => {
  assert.deepEqual(inventory.rows[0], {id:'camera-a', ipAddress:'192.0.2.2', macAddress:'02:00:00:00:00:01', manufacturer:'Example', model:'A'});
  assert.equal(JSON.stringify(inventory).includes('not projected'), false);
  assert.equal(projectInventory([special,special], 'generation-a', 2), null);
  assert.equal(projectInventory(Array(MAX_INVENTORY_ROWS+1).fill(special), 'generation-a', 2), null);
});
check('DTO rejects foreign fields, invalid generation, bad rows and revisions', () => {
  assert.equal(decodeInventorySnapshot({ ...inventory, credential:'unknown' }), null);
  assert.equal(decodeInventorySnapshot({ ...inventory, generation:'a b' }), null);
  assert.equal(decodeInventorySnapshot({ ...inventory, revision:-1 }), null);
  assert.equal(decodeInventorySnapshot({ ...inventory, rows:[{...inventory.rows[0], status:'ONLINE'}] }), null);
  assert.equal(decodeInventorySnapshot({ ...inventory, rows:[{...inventory.rows[0], ipAddress:'999.0.0.1'}] }), null);
});

function fakePort() {
  const sent: Parameters<InventoryPort['post']>[0][] = [];
  let listener: ((message: unknown) => void) | undefined;
  const port: InventoryPort = {
    post: message => { sent.push(message); },
    listen: callback => { listener = callback; return () => { listener = undefined; }; },
  };
  return { port, sent, listener: () => listener };
}
function frame(request: Parameters<InventoryPort['post']>[0], snapshot: unknown, type = 'inventory.snapshot') {
  return { ...request, type, snapshot };
}
check('Foreign generation and stale revision cannot repopulate inventory', () => {
  const fake = fakePort();
  const revisions: number[] = [];
  const stop = connectProductionInventory(fake.port,'generation-a',value=>revisions.push(value.revision),()=>assert.fail('unexpected close'));
  const subscription = fake.sent[0];
  const deliver = fake.listener()!;
  deliver({ ...frame(subscription, inventory), generation:'foreign' });
  deliver(frame(subscription, inventory));
  deliver(frame(subscription, { ...inventory, revision:1 }));
  deliver(frame(subscription, inventory));
  stop();
  stop();
  deliver(frame(subscription, {...inventory, revision:3}));
  assert.deepEqual(revisions, [2]);
  assert.equal(fake.sent[1].type, 'inventory.unsubscribe');
  assert.equal(fake.sent[1].subscription, subscription.subscription);
  assert.equal(fake.sent.length, 2);
});
check('A replaced subscription never accepts events addressed to its predecessor', () => {
  const fake = fakePort();
  const stopBefore = connectProductionInventory(fake.port,'generation-a',()=>assert.fail(),()=>assert.fail());
  const old = fake.sent[0];
  stopBefore();
  let received = 0;
  const stop = connectProductionInventory(fake.port,'generation-a',()=>received++,()=>assert.fail());
  fake.listener()!(frame(old, inventory));
  fake.listener()!(frame(fake.sent[2], inventory));
  assert.equal(received, 1);
  stop();
});
check('Terminal and malformed owned messages close, discard late output and never reconnect', () => {
  for (const type of ['inventory.closed','invalid']) {
    const fake = fakePort();
    let closed = 0;
    const stop = connectProductionInventory(fake.port,'generation-a',()=>assert.fail(),()=>closed++);
    const deliver = fake.listener()!;
    deliver(frame(fake.sent[0], null, type));
    deliver(frame(fake.sent[0], inventory));
    stop();
    assert.equal(closed, 1);
    assert.deepEqual(fake.sent.map(message=>message.type), ['inventory.subscribe','inventory.unsubscribe']);
  }
});
check('A failing port and invalid generation create no durable subscription', () => {
  let terminal = 0, detached = 0;
  const port: InventoryPort = { post() { throw Error('lost'); }, listen() { return () => { detached++; }; } };
  connectProductionInventory(port, 'generation-a', () => assert.fail(), () => terminal++)();
  connectProductionInventory(port, '', () => assert.fail(), () => terminal++)();
  assert.equal(terminal, 2);
  assert.equal(detached, 1);
});

console.log(JSON.stringify({ cases }));
