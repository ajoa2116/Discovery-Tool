import { createRoot } from 'react-dom/client';
import { ProductionInventory } from './ProductionInventory.tsx';
import { createInventoryPort, type InventoryRendererMessages } from './production_inventory_transport.ts';
import { inventoryRecord } from '../shared/production_inventory.ts';

const fixtureUrl = 'https://companion-fixture.invalid/ready.html';
const webview = (window as Window & { chrome?: { webview?: InventoryRendererMessages } }).chrome?.webview;
const mount = document.getElementById('inventory-fixture-root');
if (window === window.top && location.href === fixtureUrl && webview && mount) {
  const channel = webview;
  const container = mount;
  const ended = new AbortController();
  const root = createRoot(container);
  let completionAllowed = false;
  const port = createInventoryPort({
    postMessage(message) {
      // Internal transport errors also unsubscribe. Only a rendered fixture may report completion.
      if (message.type === 'inventory.subscribe' || completionAllowed) channel.postMessage(message);
    },
    addEventListener: (type, callback) => channel.addEventListener(type, callback),
    removeEventListener: (type, callback) => channel.removeEventListener(type, callback),
  }, ended.signal);
  const expected = ['Fixture', 'Inventory proof', 'Unknown', 'Unknown'];
  const observe = new MutationObserver(() => {
    if (ended.signal.aborted || location.href !== fixtureUrl) return;
    const rows = container.querySelectorAll('table[aria-label="Device inventory"] tbody tr');
    const cells = rows[0]?.querySelectorAll('td');
    if (rows.length !== 1 || cells?.length !== expected.length ||
        !expected.every((text, index) => cells[index].textContent === text)) return;

    observe.disconnect();
    // Let the fixture paint the real view, then allow its normal unsubscribe
    // to drive the existing native completion proof.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (!ended.signal.aborted && location.href === fixtureUrl) retire(true);
    }));
  });
  let retired = false;
  function retire(completed: boolean) {
    if (retired) return;
    retired = true;
    channel.removeEventListener('message', onReady);
    observe.disconnect();
    completionAllowed = completed;
    if (!completed) ended.abort();
    root.unmount();
    ended.abort();
    if (completed) {
      const proof = document.getElementById('fixture-proof');
      if (proof) proof.textContent = 'React inventory snapshot rendered';
    }
  }
  function onReady(event: { readonly data: unknown }) {
    const ready = inventoryRecord(event.data, ['type', 'generation']);
    if (retired || location.href !== fixtureUrl || ready?.type !== 'INVENTORY_FIXTURE_READY' ||
        ready.generation !== 'fixture-1') return;
    channel.removeEventListener('message', onReady);
    observe.observe(container, { childList: true, subtree: true });
    root.render(<ProductionInventory generation={ready.generation} port={port} />);
  }
  window.addEventListener('pagehide', () => retire(false), { once: true });
  channel.addEventListener('message', onReady);
}
