import assert from 'node:assert/strict';
import { classifyInventoryRequest, projectInventory } from '../server/production_startup.ts';
import { decodeInventoryControl, decodeInventoryFrame, decodeInventorySnapshot, INVENTORY_DOCUMENT_ORIGIN, MAX_INVENTORY_FRAME_BYTES, MAX_INVENTORY_ROWS } from '../shared/production_inventory.ts';
import type { Device } from '../types/index.ts';
import { connectProductionInventory, createInventoryPort, type InventoryPort, type InventoryRendererMessages } from '../ui/production_inventory_transport.ts';
import { createInventoryCapture, INVENTORY_CAPTURE_MS } from '../ui/companion_inventory_fixture_capture.ts';

const headers = ['Host', '127.0.0.1:3001', 'Origin', INVENTORY_DOCUMENT_ORIGIN];
const snapshotRequest = { method: 'GET', httpVersion: '1.1', url: '/api/project/session', rawHeaders: headers };
const eventsRequest = { method: 'GET', httpVersion: '1.1', url: '/ws', rawHeaders: [...headers, 'Upgrade', 'websocket',
  'Connection', 'Upgrade', 'Sec-WebSocket-Key', 'AAAAAAAAAAAAAAAAAAAAAA==', 'Sec-WebSocket-Version', '13'] };
const cases: string[] = [];
function check(name: string, caseFn: () => void) { caseFn(); cases.push(name); }

function captureFixture(visible = true) {
  let frame: (timestamp: number) => void = () => {};
  let reveals = 0, schedules = 0, cancellations = 0;
  const completions: boolean[] = [];
  const capture = createInventoryCapture(
    () => reveals++, () => visible, completed => completions.push(completed),
    callback => {
      schedules++;
      frame = callback;
      return () => { cancellations++; };
    },
  );
  return { capture, completions, tick: (time: number) => frame(time), setVisible: (value: boolean) => { visible = value; },
    counts: () => [reveals, schedules, cancellations] };
}

check('Fixture capture waits for exactly one matching row and one bounded hold', () => {
  const f = captureFixture();
  f.capture.observe(false); f.tick(0);
  assert.deepEqual(f.counts(), [0, 0, 0]);
  f.capture.observe(true); f.capture.observe(true);
  assert.deepEqual(f.counts(), [1, 1, 0]);
  f.tick(100);
  f.tick(100 + INVENTORY_CAPTURE_MS - 1);
  assert.deepEqual(f.completions, []);
  f.tick(100 + INVENTORY_CAPTURE_MS); f.tick(100 + INVENTORY_CAPTURE_MS + 1); f.capture.observe(true);
  assert.deepEqual(f.completions, [true]);
  assert.deepEqual(f.counts(), [1, 3, 0]);
});

check('Fixture capture replacement, invisibility and cancellation suppress proof', () => {
  const changed = captureFixture();
  changed.capture.observe(true); changed.capture.observe(false); changed.tick(INVENTORY_CAPTURE_MS); changed.capture.observe(true);
  assert.deepEqual(changed.completions, [false]);
  const hidden = captureFixture();
  hidden.capture.observe(true); hidden.tick(0); hidden.setVisible(false); hidden.tick(10);
  hidden.setVisible(true); hidden.tick(INVENTORY_CAPTURE_MS);
  assert.deepEqual(hidden.completions, [false]);
  const ended = captureFixture();
  ended.capture.observe(true); ended.capture.cancel(); ended.tick(INVENTORY_CAPTURE_MS); ended.capture.observe(true);
  assert.deepEqual(ended.completions, []);
  assert.deepEqual(ended.counts(), [1, 1, 1]);
});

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
  const owner = new AbortController();
  const port: InventoryPort = {
    ended: owner.signal,
    post: message => { sent.push(message); },
    listen: callback => { listener = callback; return () => { listener = undefined; }; },
  };
  return { port, owner, sent, listener: () => listener };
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
  const port: InventoryPort = { ended: new AbortController().signal, post() { throw Error('lost'); }, listen() { return () => { detached++; }; } };
  connectProductionInventory(port, 'generation-a', () => assert.fail(), () => terminal++)();
  connectProductionInventory(port, '', () => assert.fail(), () => terminal++)();
  assert.equal(terminal, 2);
  assert.equal(detached, 1);
});


check('Wire controls require an exact typed address and carry no authority or credentials', () => {
  const binding = { version: 1, generation: 'generation-a', subscription: 1 };
  const request = { ...binding, type: 'inventory.subscribe' };
  assert.deepEqual(decodeInventoryControl(request), request);
  assert.deepEqual(decodeInventoryControl({ ...request, type: 'inventory.unsubscribe' }),
    { ...request, type: 'inventory.unsubscribe' });
  for (const message of [
    { ...request, token: 'not allowed' }, { ...request, version: 2 }, { ...request, generation: 'foreign space' },
    { ...request, subscription: 0 }, { ...request, subscription: Number.MAX_SAFE_INTEGER + 1 },
    { ...request, subscription: '1' }, { ...request, type: 'inventory.snapshot' },
  ]) assert.equal(decodeInventoryControl(message), null);
});

check('Native frames require matching snapshot generation and an empty terminal payload', () => {
  const binding = { version: 1, generation: 'generation-a', subscription: 1 };
  const data = { ...binding, type: 'inventory.snapshot', snapshot: inventory };
  const terminal = { ...binding, type: 'inventory.closed', snapshot: null };
  assert.deepEqual(decodeInventoryFrame(data), data);
  assert.deepEqual(decodeInventoryFrame(terminal), terminal);
  assert.equal(decodeInventoryFrame({ ...data, snapshot: { ...inventory, generation: 'other' } }), null);
  assert.equal(decodeInventoryFrame({ ...terminal, snapshot: inventory }), null);
  assert.equal(decodeInventoryFrame({ ...data, bearer: 'not allowed' }), null);
});

check('An already ended host port cannot attach a listener or send a subscription', () => {
  const owner = new AbortController();
  owner.abort();
  let closed = 0, attached = 0, sent = 0, received = 0;
  const port: InventoryPort = {
    ended: owner.signal, listen: () => { attached++; return () => {}; }, post: () => sent++,
  };
  connectProductionInventory(port, 'generation-a', () => received++, () => closed++)();
  assert.deepEqual({ closed, attached, sent, received }, { closed: 1, attached: 0, sent: 0, received: 0 });
});

check('Host loss retires an active subscription and discards replay without posting to the ended port', () => {
  const fake = fakePort();
  let closed = 0;
  let received = 0;
  const stop = connectProductionInventory(fake.port, 'generation-a', () => received++, () => closed++);
  const subscription = fake.sent[0];
  const deliver = fake.listener()!;
  deliver(frame(subscription, inventory));
  fake.owner.abort();
  deliver(frame(subscription, { ...inventory, revision: 3 }));
  stop();
  assert.equal(received, 1);
  assert.equal(closed, 1);
  assert.equal(fake.listener(), undefined);
  assert.deepEqual(fake.sent.map(message => message.type), ['inventory.subscribe']);
});

check('Synchronous host loss during listener registration detaches the returned listener', () => {
  const owner = new AbortController();
  let closed = 0;
  let detached = 0, sent = 0, received = 0;
  const port: InventoryPort = {
    ended: owner.signal, listen: () => { owner.abort(); return () => detached++; }, post: () => sent++,
  };
  connectProductionInventory(port, 'generation-a', () => received++, () => closed++)();
  assert.deepEqual({ detached, closed, sent, received }, { detached: 1, closed: 1, sent: 0, received: 0 });
});



check('A snapshot near the size cap is rejected if its complete frame exceeds it', () => {
  const rows = Array.from({ length: MAX_INVENTORY_ROWS }, (_, i) => ({
    id: String(i).padEnd(128, '界'), ipAddress: null, macAddress: null,
    manufacturer: '界'.repeat(128), model: '界'.repeat(128) as string | null,
  }));
  const snapshot = { ...inventory, rows };
  const bytes = () => new TextEncoder().encode(JSON.stringify(snapshot)).length;
  for (const row of rows) {
    const excess = bytes() - (MAX_INVENTORY_FRAME_BYTES - 8);
    if (excess <= 0) break;
    row.model = row.model!.slice(0, Math.max(0, row.model!.length - Math.ceil(excess / 3))) || null;
  }
  const frame = { version: 1, generation: snapshot.generation, subscription: 1, type: 'inventory.snapshot', snapshot };
  assert.ok(decodeInventorySnapshot(snapshot));
  assert.ok(new TextEncoder().encode(JSON.stringify(frame)).length > MAX_INVENTORY_FRAME_BYTES);
  assert.equal(decodeInventoryFrame(frame), null);
});

check('A frame cannot deliver after synchronous loss during decoding', () => {
  const fake = fakePort();
  let closed = 0, received = 0;
  connectProductionInventory(fake.port, 'generation-a', () => received++, () => closed++);
  const message = frame(fake.sent[0], inventory);
  Object.defineProperty(message, 'snapshot', { get() { fake.owner.abort(); return inventory; } });
  fake.listener()!(message);
  assert.equal(received, 0);
  assert.equal(closed, 1);
});

check('A decoded frame cannot change the binding after the preliminary header check', () => {
  const fake = fakePort();
  let closed = 0, received = 0, reads = 0;
  connectProductionInventory(fake.port, 'generation-a', () => received++, () => closed++);
  const message = frame(fake.sent[0], { ...inventory, generation: 'foreign' });
  Object.defineProperty(message, 'generation', { get() { return reads++ ? 'foreign' : 'generation-a'; } });
  fake.listener()!(message);
  assert.equal(received, 0);
  assert.equal(closed, 1);
});

check('A synchronous terminal reply retires only after the subscribe call returns', () => {
  const fake = fakePort();
  const post = fake.port.post;
  const order: string[] = [];
  fake.port.post = message => {
    post(message);
    if (message.type === 'inventory.subscribe') {
      order.push('subscribe entered');
      fake.listener()!(frame(message, null, 'inventory.closed'));
      order.push('subscribe returned');
    } else {
      order.push('unsubscribe');
    }
  };
  let closed = 0;
  connectProductionInventory(fake.port, 'generation-a', () => {}, () => closed++)();
  assert.deepEqual(order, ['subscribe entered', 'subscribe returned', 'unsubscribe']);
  assert.equal(closed, 1);
});

check('Loss during subscribe retires once without sending a message to the ended port', () => {
  const fake = fakePort();
  const post = fake.port.post;
  fake.port.post = message => { post(message); fake.owner.abort(); };
  let closed = 0;
  connectProductionInventory(fake.port, 'generation-a', () => {}, () => closed++)();
  assert.equal(closed, 1);
  assert.deepEqual(fake.sent.map(message => message.type), ['inventory.subscribe']);
});



check('Wire records reject hidden extra keys and only decode discriminators and revisions once', () => {
  const binding = { version: 1, generation: 'generation-a', subscription: 1 };
  const control = { ...binding, type: 'inventory.subscribe' };
  const misleading = { ...control, unexpected: true };
  Object.defineProperty(misleading, 'subscription', { enumerable: false });
  assert.equal(decodeInventoryControl(misleading), null);

  let controlReads = 0;
  Object.defineProperty(control, 'type', { get: () => controlReads++ ? 'invalid' : 'inventory.subscribe' });
  assert.equal(decodeInventoryControl(control)?.type, 'inventory.subscribe');
  assert.equal(controlReads, 1);

  let frameReads = 0, revisionReads = 0;
  const snapshot = { ...inventory, rows: [...inventory.rows] };
  snapshot.rows[Symbol.iterator] = () => assert.fail('unexpected iterator');
  Object.defineProperty(snapshot, 'revision', { get: () => revisionReads++ ? NaN : inventory.revision });
  const message = { ...binding, type: 'inventory.snapshot', snapshot };
  Object.defineProperty(message, 'type', { get: () => frameReads++ ? 'invalid' : 'inventory.snapshot' });
  const decoded = decodeInventoryFrame(message);
  assert.equal(decoded?.type, 'inventory.snapshot');
  assert.equal(decoded?.snapshot?.revision, inventory.revision);
  assert.equal(frameReads, 1);
  assert.equal(revisionReads, 1);
});


check('Explicit renderer channel carries native frames and detaches on host loss', () => {
  const host = new AbortController();
  const sent: Parameters<InventoryRendererMessages['postMessage']>[0][] = [];
  const callbacks = new Set<(event: { readonly data: unknown }) => void>();
  const channel: InventoryRendererMessages = {
    postMessage(message) { sent.push(message); },
    addEventListener(_, callback) { callbacks.add(callback); },
    removeEventListener(_, callback) { callbacks.delete(callback); },
  };
  const port = createInventoryPort(channel, host.signal);
  let delivered = 0;
  let closed = 0;
  const stop = connectProductionInventory(port, 'generation-a', () => delivered++, () => closed++);
  assert.equal(sent[0].type, 'inventory.subscribe');
  assert.equal(callbacks.size, 1);
  const receive = [...callbacks][0];
  const message = frame(sent[0], inventory);
  receive({ data: message });
  assert.equal(delivered, 1);
  receive({ data: message });
  assert.equal(delivered, 1);
  host.abort();
  receive({ data: frame(sent[0], { ...inventory, revision: inventory.revision + 1 }) });
  assert.equal(delivered, 1);
  assert.equal(closed, 1);
  assert.equal(callbacks.size, 0);
  assert.equal(sent.length, 1);
  assert.throws(() => port.post(sent[0]), /unavailable/);
  stop();
});

check('Disposing a live renderer subscription sends only its matching unsubscribe', () => {
  const host = new AbortController();
  const sent: Parameters<InventoryRendererMessages['postMessage']>[0][] = [];
  const port = createInventoryPort({
    postMessage(message) { sent.push(message); },
    addEventListener() {},
    removeEventListener() {},
  }, host.signal);
  const stop = connectProductionInventory(port, 'generation-a', () => assert.fail(), () => assert.fail());
  stop();
  stop();
  assert.deepEqual(sent, [sent[0], { ...sent[0], type: 'inventory.unsubscribe' }]);
  assert.equal(sent[0].type, 'inventory.subscribe');
});


check('Partial renderer listener registration is retired even when adding the listener throws', () => {
  const host = new AbortController();
  let retained: ((event: { readonly data: unknown }) => void) | undefined;
  let removed = 0;
  const port = createInventoryPort({
    postMessage() { assert.fail('a failed attachment must not subscribe'); },
    addEventListener(_, listener) { retained = listener; throw Error('attach failed'); },
    removeEventListener(_, listener) { assert.equal(listener, retained); removed++; throw Error('remove failed'); },
  }, host.signal);
  let closed = 0;
  connectProductionInventory(port, 'generation-a', () => assert.fail('retired listener delivered'), () => closed++);
  assert.equal(removed, 1);
  assert.equal(closed, 1);
  assert.ok(retained);
  retained({ data: {} });
});

check('Renderer channel removes its listener when host loss occurs during registration', () => {
  const host = new AbortController();
  let retained: ((event: { readonly data: unknown }) => void) | undefined;
  let removed = 0;
  const port = createInventoryPort({
    postMessage() { assert.fail('an ended attachment must not subscribe'); },
    addEventListener(_, listener) { retained = listener; host.abort(); },
    removeEventListener(_, listener) { assert.equal(listener, retained); removed++; },
  }, host.signal);
  let closed = 0;
  connectProductionInventory(port, 'generation-a', () => assert.fail('ended listener delivered'), () => closed++);
  assert.equal(removed, 1);
  assert.equal(closed, 1);
  assert.ok(retained);
  retained({ data: {} });
});

console.log(JSON.stringify({ cases }));
