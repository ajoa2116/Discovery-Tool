import { createRoot } from 'react-dom/client';
import { ProductionInventory } from './ProductionInventory.tsx';
import { createInventoryPort, type InventoryRendererMessages } from './production_inventory_transport.ts';
import { inventoryRecord } from '../shared/production_inventory.ts';
import { createInventoryCapture } from './companion_inventory_fixture_capture.ts';

const fixtureUrl = 'https://companion-fixture.invalid/ready.html';
const webview = (window as Window & { chrome?: { webview?: InventoryRendererMessages } }).chrome?.webview;
const mount = document.getElementById('inventory-fixture-root');
if (window === window.top && location.href === fixtureUrl && webview && mount) {
  const channel = webview;
  const container = mount;
  const ended = new AbortController();
  const root = createRoot(container);
  let completionAllowed = false;
  let unsubscribePosted = false;
  const port = createInventoryPort({
    postMessage(message) {
      // Internal transport errors also unsubscribe. Only a rendered fixture may report completion.
      if (message.type === 'inventory.subscribe') channel.postMessage(message);
      else if (completionAllowed) {
        completionAllowed = false;
        channel.postMessage(message);
        unsubscribePosted = true;
      }
    },
    addEventListener: (type, callback) => channel.addEventListener(type, callback),
    removeEventListener: (type, callback) => channel.removeEventListener(type, callback),
  }, ended.signal);
  const expected = ['Fixture', 'Inventory proof', 'Unknown', 'Unknown'];
  function expectedRow() {
    if (ended.signal.aborted || location.href !== fixtureUrl) return null;
    const rows = container.querySelectorAll<HTMLTableRowElement>('table[aria-label="Device inventory"] tbody tr');
    const cells = rows[0]?.querySelectorAll('td');
    return rows.length === 1 && cells?.length === expected.length &&
      expected.every((text, index) => cells[index].textContent === text) ? rows[0] : null;
  }
  const capture = createInventoryCapture(
    () => expectedRow()?.scrollIntoView({ block: 'end', inline: 'nearest' }),
    () => {
      if (document.visibilityState !== 'visible') return false;
      const bounds = expectedRow()?.getBoundingClientRect();
      return !!bounds && bounds.width > 0 && bounds.height > 0 && bounds.top >= 0 && bounds.left >= 0 &&
        bounds.bottom <= document.documentElement.clientHeight && bounds.right <= document.documentElement.clientWidth;
    },
    retire,
    callback => {
      const frame = window.requestAnimationFrame(callback);
      return () => window.cancelAnimationFrame(frame);
    },
  );
  const observe = new MutationObserver(() => capture.observe(expectedRow() !== null));
  let retired = false;
  function retire(completed: boolean) {
    if (retired) return;
    retired = true;
    capture.cancel();
    window.removeEventListener('pagehide', onPageHide);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    channel.removeEventListener('message', onReady);
    observe.disconnect();
    completionAllowed = completed;
    if (!completed) ended.abort();
    try { root.unmount(); }
    finally { completionAllowed = false; ended.abort(); }
    if (completed && unsubscribePosted) {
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
  function onPageHide() { retire(false); }
  function onVisibilityChange() { if (document.visibilityState !== 'visible') retire(false); }
  window.addEventListener('pagehide', onPageHide, { once: true });
  document.addEventListener('visibilitychange', onVisibilityChange);
  channel.addEventListener('message', onReady);
}
