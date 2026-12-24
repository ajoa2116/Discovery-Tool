import { decodeInventorySnapshot, inventoryRecord, INVENTORY_PROTOCOL_VERSION, isInventoryGeneration, type InventorySnapshot } from '../shared/production_inventory.ts';

type InventoryControl = {
  version: typeof INVENTORY_PROTOCOL_VERSION;
  type: 'inventory.subscribe' | 'inventory.unsubscribe';
  generation: string;
  subscription: number;
};

export interface InventoryPort {
  post(message: InventoryControl): void;
  listen(callback: (message: unknown) => void): () => void;
}

let nextSubscription = 0;

/** Uses only the explicitly supplied port. The native owner verifies the document and authorizes the actual subscription. */
export function connectProductionInventory(port: InventoryPort, generation: string,
  onSnapshot: (snapshot: InventorySnapshot) => void, onClosed: () => void): () => void {
  if (!isInventoryGeneration(generation) || nextSubscription === Number.MAX_SAFE_INTEGER) {
    onClosed();
    return () => {};
  }
  const subscription = ++nextSubscription;
  const identity = { version: INVENTORY_PROTOCOL_VERSION, generation, subscription } as const;
  let active = true;
  let requested = false;
  let revision = -1;
  let detach: (() => void) | undefined;

  const close = (notify: boolean) => {
    if (!active) return;
    active = false;
    try { detach?.(); } catch { /* Retirement still blocks late messages if the port is gone. */ }
    if (requested) {
      try { port.post({ ...identity, type: 'inventory.unsubscribe' }); } catch { /* The owned port can already be gone. */ }
    }
    if (notify) onClosed();
  };
  try {
    detach = port.listen(message => {
      if (!active || !requested || !message || typeof message !== 'object') return;
      const header = message as Record<string, unknown>;
      if (header.generation !== generation || header.subscription !== subscription) return;
      const frame = inventoryRecord(message, ['version', 'type', 'generation', 'subscription', 'snapshot']);
      if (!frame || frame.version !== INVENTORY_PROTOCOL_VERSION) { close(true); return; }
      if (frame.type === 'inventory.closed') { close(true); return; }
      const snapshot = frame.type === 'inventory.snapshot' ? decodeInventorySnapshot(frame.snapshot) : null;
      if (!snapshot || snapshot.generation !== generation) { close(true); return; }
      if (snapshot.revision <= revision) return;
      revision = snapshot.revision;
      onSnapshot(snapshot);
    });
    requested = true;
    port.post({ ...identity, type: 'inventory.subscribe' });
  } catch {
    close(true);
  }
  return () => close(false);
}
