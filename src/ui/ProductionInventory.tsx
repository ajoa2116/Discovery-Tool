import React, { useLayoutEffect, useMemo, useState } from 'react';
import type { InventorySnapshot } from '../shared/production_inventory.ts';
import { connectProductionInventory, type InventoryPort } from './production_inventory_transport.ts';

interface Props {
  port: InventoryPort;
  generation: string;
}

type InventoryView =
  | { phase: 'loading' | 'closed' }
  | { phase: 'ready'; snapshot: InventorySnapshot };

export function ProductionInventory({ port, generation }: Props) {
  const owner = useMemo(() => ({ port, generation }), [port, generation]);
  const [view, setView] = useState<{ owner: typeof owner; data: InventoryView } | null>(null);
  useLayoutEffect(() => {
    setView({ owner, data: { phase: 'loading' } });
    return connectProductionInventory(owner.port, owner.generation,
      snapshot => setView({ owner, data: { phase: 'ready', snapshot } }),
      () => setView({ owner, data: { phase: 'closed' } }));
  }, [owner]);
  const current = view?.owner === owner ? view.data : null;
  const rows = current?.phase === 'ready' ? current.snapshot.rows : null;
  return <main className="mx-auto max-w-5xl space-y-3 p-4">
    <h1 className="text-lg font-semibold">Device Inventory</h1>
    <p className="text-sm text-slate-500">Read only</p>
    {current?.phase === 'closed'
      ? <p role="alert">The authenticated inventory session ended.</p>
      : rows === null ? <p role="status">Waiting for an authenticated inventory snapshot.</p>
      : rows.length === 0 ? <p>No devices in this inventory.</p>
      : <div className="overflow-x-auto">
        <table aria-label="Device inventory" className="w-full text-left text-sm">
          <thead><tr>
            <th scope="col">Manufacturer</th><th scope="col">Model</th><th scope="col">IP address</th><th scope="col">MAC address</th>
          </tr></thead>
          <tbody>{rows.map(row => <tr key={row.id} className="border-t border-slate-300 dark:border-slate-700">
            <td>{row.manufacturer ?? 'Unknown'}</td><td>{row.model ?? 'Unknown'}</td>
            <td>{row.ipAddress ?? 'Unknown'}</td><td>{row.macAddress ?? 'Unknown'}</td>
          </tr>)}</tbody>
        </table>
      </div>}
  </main>;
}
