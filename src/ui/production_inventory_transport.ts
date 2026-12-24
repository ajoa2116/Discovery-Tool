import { decodeInventoryFrame, INVENTORY_PROTOCOL_VERSION, isInventoryGeneration,
  type InventoryControl, type InventorySnapshot } from '../shared/production_inventory.ts';

export interface InventoryPort {
  /** One-way loss notification supplied by the admitted host adapter. It grants no authority. */
  readonly ended: AbortSignal;
  post(message: InventoryControl): void;
  listen(callback: (message: unknown) => void): () => void;
}

let nextSubscription = 0;

/** Uses only the explicitly supplied port. The native owner verifies the document and authorizes the actual subscription. */
export function connectProductionInventory(port: InventoryPort, generation: string,
  onSnapshot: (snapshot: InventorySnapshot) => void, onClosed: () => void): () => void {
  const ended = port.ended;
  if (ended.aborted || !isInventoryGeneration(generation) || nextSubscription === Number.MAX_SAFE_INTEGER) {
    onClosed();
    return () => {};
  }
  const subscription = ++nextSubscription;
  const identity = { version: INVENTORY_PROTOCOL_VERSION, generation, subscription } as const;
  let active = true;
  let requested = false;
  let postingSubscribe = false;
  let revision = -1;
  let detach: (() => void) | undefined;

  const unsubscribe = () => {
    if (!requested || ended.aborted) return;
    requested = false;
    try { port.post({ ...identity, type: 'inventory.unsubscribe' }); } catch { /* The owned port can already be gone. */ }
  };
  const close = (notify: boolean) => {
    if (!active) return;
    active = false;
    ended.removeEventListener('abort', onEnded);
    try { detach?.(); } catch { /* Retirement still blocks late messages if the port is gone. */ }
    if (!postingSubscribe) unsubscribe();
    if (notify) onClosed();
  };
  const onEnded = () => close(true);

  ended.addEventListener('abort', onEnded, { once: true });
  try {
    detach = port.listen(message => {
      if (!active || !requested) return;
      if (ended.aborted) { close(true); return; }
      if (!message || typeof message !== 'object') return;
      let frame: ReturnType<typeof decodeInventoryFrame>;
      try {
        const header = message as Record<string, unknown>;
        if (header.generation !== generation || header.subscription !== subscription) return;
        frame = decodeInventoryFrame(message);
      } catch {
        close(true);
        return;
      }
      if (!active) return;
      if (ended.aborted || !frame || frame.generation !== generation || frame.subscription !== subscription
        || frame.type === 'inventory.closed') { close(true); return; }
      if (frame.snapshot.revision <= revision) return;
      revision = frame.snapshot.revision;
      onSnapshot(frame.snapshot);
    });
    if (!active) {
      // Loss can be reported synchronously before listen returns its disposer.
      try { detach(); } catch { /* The retired callback still ignores input. */ }
    } else if (ended.aborted) {
      close(true);
    } else {
      requested = true;
      postingSubscribe = true;
      try {
        port.post({ ...identity, type: 'inventory.subscribe' });
      } finally {
        postingSubscribe = false;
        // Synchronous host replies may retire the subscription before post returns.
        if (!active) unsubscribe();
      }
    }
  } catch {
    close(true);
  }
  return () => close(false);
}
