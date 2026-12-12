import {ModalViewport} from './ModalViewport.tsx';
import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle, RefreshCw, X } from 'lucide-react';
import { Device, ReverificationResult } from '../../types/index.ts';
import { canonicalMac } from '../../shared/identity_policy.ts';

interface Props { isOpen: boolean; projectOwner: object; isOwnerCurrent: (owner:object) => boolean; onClose: () => void; onChanged: () => Promise<'applied'|'failed'|'stale'>; }
const tail = (value?: string | null) => canonicalMac(value)?.replaceAll(':', '').slice(-6).toUpperCase() ?? 'Unknown';
const label = (device: Device) => device.technician?.name || device.anchor.model || device.anchor.vendor || device.network.ipAddress;
const replacementRejection = (value: unknown): string => typeof value === 'string' && [
  'Choose Confirm Replacement, Keep Original, or Decide Later.',
  'This replacement candidate is no longer available. Run Reverify again.',
  'Project session changed. Run Reverify again for the current Project.',
  'Original Project device is no longer available for replacement review.',
].includes(value) ? value : 'Replacement review could not be completed.';

export const ProjectReverifyModal: React.FC<Props> = ({ isOpen, projectOwner, isOwnerCurrent, onClose, onChanged }) => {
  const [busy, setBusy] = useState(false), [result, setResult] = useState<ReverificationResult | null>(null), [error, setError] = useState('');
  const [inventoryUnconfirmed, setInventoryUnconfirmed] = useState(false);
  const [uncertainDecisions, setUncertainDecisions] = useState<ReadonlySet<string>>(new Set());
  const [decisionRejections, setDecisionRejections] = useState<ReadonlyMap<string,string>>(new Map());
  const [cancellationNotice, setCancellationNotice] = useState('');
  const [pendingDecisions, setPendingDecisions] = useState<ReadonlySet<string>>(new Set());
  const started = useRef(false);
  const activeRun = useRef<{owner:object;settled?:boolean;cancellationSubmission?:object;decisions:Map<string,object>}|null>(null), previousOwner = useRef(projectOwner), mounted = useRef(false);
  const context = useRef({isOpen,projectOwner,isOwnerCurrent});context.current={isOpen,projectOwner,isOwnerCurrent};
  const current = (run:{owner:object}) => mounted.current && activeRun.current===run && context.current.isOpen
    && context.current.projectOwner===run.owner && context.current.isOwnerCurrent(run.owner);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  useEffect(()=>{
    if(previousOwner.current===projectOwner)return;
    previousOwner.current=projectOwner;activeRun.current=null;
    setPendingDecisions(new Set());
    setDecisionRejections(new Map());
    setBusy(false);setResult(null);setError('');setInventoryUnconfirmed(false);setUncertainDecisions(new Set());setCancellationNotice('');
    // Invalidate the UI only. Do not cancel backend work or start a run for the new owner.
    if(isOpen){started.current=true;onClose();}
  },[projectOwner]);
  const refreshInventory = async (run:{owner:object}) => {
    if(!current(run))return;
    try { const outcome=await onChanged();if(current(run))setInventoryUnconfirmed(outcome !== 'applied'); }
    catch { if(current(run))setInventoryUnconfirmed(true); }
  };
  const start = async () => {
    if(!isOwnerCurrent(projectOwner))return;
    const run:{owner:object;settled?:boolean;cancellationSubmission?:object;decisions:Map<string,object>}={owner:projectOwner,decisions:new Map()};activeRun.current=run;
    setPendingDecisions(new Set());
    setDecisionRejections(new Map());
    setBusy(true); setError(''); setResult(null); setInventoryUnconfirmed(false);setUncertainDecisions(new Set());setCancellationNotice('');
    let responseUnderstood = false;
    try {
      const response = await fetch('http://localhost:3001/api/project/reverify', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      if(!current(run))return;
      const body = await response.json();
      if(!current(run))return;
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Unusable Reverify response');
      if (!response.ok) { responseUnderstood = true; throw new Error(typeof body.error === 'string' && body.error ? body.error : 'Project reverification could not complete.'); }
      if (!body.result || typeof body.result !== 'object' || !Array.isArray(body.result.possibleReplacements)) throw new Error('Unusable Reverify result');
      responseUnderstood = true; setResult(body.result); await refreshInventory(run);
    }
    catch (reason) { if(current(run))setError(responseUnderstood ? (reason instanceof Error ? reason.message : 'Project reverification could not complete.') : 'Reverify outcome unavailable. The operation may still be running. Check Tasks before retrying.'); }
    finally { if(current(run)){run.settled=true;setCancellationNotice('');setBusy(false);} }
  };
  useEffect(() => { if (isOpen && !started.current) { started.current = true; void start(); } if (!isOpen) { activeRun.current=null;started.current = false;setBusy(false);setResult(null);setError('');setInventoryUnconfirmed(false);setUncertainDecisions(new Set());setCancellationNotice('');setPendingDecisions(new Set());setDecisionRejections(new Map()); } }, [isOpen]);
  if (!isOpen || !activeRun.current || !current(activeRun.current)) return null;
  const cancel = async () => {
    const run=activeRun.current;if(!run||!current(run)||run.settled)return;
    const submission={};run.cancellationSubmission=submission;
    const latest=()=>current(run)&&!run.settled&&run.cancellationSubmission===submission;
    setCancellationNotice('Cancellation requested; waiting for acknowledgment.');
    try {
      const response=await fetch('http://localhost:3001/api/project/reverify/cancel', {method:'POST'});
      if(!latest())return;
      const body=await response.json();if(!latest())return;
      if(!body||typeof body!=='object'||Array.isArray(body))throw new Error('Unusable cancellation response');
      if(!response.ok||body.cancelled===false){setCancellationNotice('Cancellation request was not accepted. The Reverify operation may still be running.');return;}
      if(response.status!==202||body.cancelled!==true)throw new Error('Unconfirmed cancellation acknowledgment');
      setCancellationNotice('Cancellation request accepted. Waiting for the Reverify operation’s terminal result.');
    } catch {
      if(latest())setCancellationNotice('Cancellation acknowledgment unavailable. The Reverify operation may still be running. Check Tasks before retrying.');
    }
  };
  const decide = async (candidateId: string, decision: 'CONFIRMED'|'REJECTED'|'DEFERRED') => {
    const run=activeRun.current;if(!candidateId||!run||!current(run)||run.decisions.has(candidateId))return;
    const submission={};run.decisions.set(candidateId,submission);
    const matching=()=>current(run)&&run.decisions.get(candidateId)===submission;
    setPendingDecisions(value=>new Set(value).add(candidateId));
    setDecisionRejections(value=>{const next=new Map(value);next.delete(candidateId);return next;});
    let uncertain=false;
    try {
      const response = await fetch(`http://localhost:3001/api/project/reverify/replacements/${encodeURIComponent(candidateId)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision }) });if(!matching())return;
      const body = await response.json();if(!matching())return;
      if(!body||typeof body!=='object'||Array.isArray(body))throw new Error('Unusable replacement response');
      if (!response.ok) { setDecisionRejections(value=>new Map(value).set(candidateId,replacementRejection(body.error))); return; }
      if(body.decision!==decision)throw new Error('Unconfirmed replacement decision');
      setResult(value => value ? { ...value, possibleReplacements: value.possibleReplacements.map(candidate => candidate.candidateId === candidateId ? { ...candidate, decision } : candidate) } : value); await refreshInventory(run);
    } catch {
      if(!matching())return;
      // Preserve other candidates' evidence without confirming this decision.
      uncertain=true;setUncertainDecisions(value=>new Set(value).add(candidateId));
    } finally {
      if(matching()){
        // Keep the submission guard after an uncertain outcome; do not permit blind resubmission.
        if(!uncertain)run.decisions.delete(candidateId);
        setPendingDecisions(value=>{const next=new Set(value);next.delete(candidateId);return next;});
      }
    }
  };
  return <ModalViewport className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"><section role="dialog" aria-label="Project Reverify" className="max-h-[90vh] w-full max-w-3xl overflow-auto rounded-xl border border-slate-200 bg-white shadow-xl dark:border-slate-700 dark:bg-slate-900">
    <header className="flex items-start justify-between border-b border-slate-200 p-4 dark:border-slate-700"><div><h2 className="text-sm font-bold">Project Reverify</h2><p className="text-xs text-slate-500">Live discovery is reconciled against saved physical identities. New devices are not added automatically.</p></div><button aria-label="Close" disabled={busy} onClick={onClose}><X className="h-5 w-5"/></button></header>
    <div className="modal-body space-y-4 p-4 text-xs">{busy && <div className="flex items-center gap-2 rounded bg-blue-50 p-3 text-blue-700 dark:bg-blue-950/30 dark:text-blue-300"><RefreshCw className="h-4 w-4 animate-spin"/>Discovering and reconciling Project identities…</div>}{error && <div className="rounded border border-amber-300 bg-amber-50 p-3 text-amber-800 dark:bg-amber-950/30 dark:text-amber-300"><AlertTriangle className="mr-2 inline h-4 w-4"/>{error}</div>}
    {cancellationNotice && <p role="status" className="rounded border border-amber-300 bg-amber-50 p-3 text-amber-800 dark:bg-amber-950/30 dark:text-amber-300">{cancellationNotice}</p>}
    {pendingDecisions.size > 0 && <p role="status" className="rounded border border-amber-300 bg-amber-50 p-3 text-amber-800 dark:bg-amber-950/30 dark:text-amber-300">Closing this panel does not cancel the decision request. It may still be applied. Check the current project state before trying again.</p>}
    {result && <>{inventoryUnconfirmed && <p role="status" className="rounded border border-amber-300 bg-amber-50 p-3 text-amber-800 dark:bg-amber-950/30 dark:text-amber-300">Reverify completed, but the displayed device inventory could not be confirmed as refreshed.</p>}<div className="grid grid-cols-2 gap-2 sm:grid-cols-5">{[['Verified',result.recognizedCount],['Not Verified',result.notVerifiedCount||0],['New',result.newDevicesCount],['Replacements',result.possibleReplacements.length],['Collisions',result.collisionCount||0]].map(([name,count])=><div key={String(name)} className="rounded border border-slate-200 p-3 text-center dark:border-slate-700"><strong className="block text-lg">{count}</strong>{name}</div>)}</div>
      {!!result.verifiedDevices?.length && <div><h3 className="mb-1 font-bold text-emerald-700">Verified</h3>{result.verifiedDevices.map(device=><div key={device.id} className="border-t border-slate-100 py-1 dark:border-slate-800">{label(device)} · {device.network.ipAddress}</div>)}</div>}
      {!!result.notVerifiedDevices?.length && <div><h3 className="mb-1 font-bold text-amber-700">Not Verified</h3>{result.notVerifiedDevices.map(device=><div key={device.id} className="border-t border-slate-100 py-1 dark:border-slate-800">{label(device)} · saved {device.network.ipAddress}</div>)}</div>}
      {!!result.newDevices?.length && <div><h3 className="mb-1 font-bold text-blue-700">New Devices · Not in Project</h3>{result.newDevices.map(device=><div key={device.id} className="border-t border-slate-100 py-1 dark:border-slate-800">{label(device)} · {device.network.ipAddress} · MAC …{tail(device.anchor.macAddress)}</div>)}</div>}
      {!!result.possibleReplacements.length && <div className="space-y-2"><h3 className="font-bold text-rose-700">Possible Replacements · Review Required</h3>{result.possibleReplacements.map(candidate=><div key={candidate.candidateId} className="rounded border border-rose-200 p-3 dark:border-rose-900"><div className="grid gap-2 sm:grid-cols-2"><div><strong>Original Project device</strong><p>{candidate.expectedName}</p><p>Saved IP {candidate.expectedIp} · MAC …{tail(candidate.expectedMac)}</p><p>{candidate.expectedVendor} {candidate.expectedModel} {candidate.expectedSerial ? `· Serial ${candidate.expectedSerial}` : ''}</p></div><div><strong>Possible replacement</strong><p>{candidate.foundVendor} {candidate.model}</p><p>Current IP {candidate.foundIp} · MAC …{tail(candidate.foundMac)}</p><p>{candidate.foundSerial ? `Serial ${candidate.foundSerial}` : 'Serial unknown'}</p></div></div><p className="mt-2 text-slate-500">{candidate.evidence?.join(' ')}</p>{decisionRejections.has(candidate.candidateId!) && <p role="status" className="mt-3 text-amber-800 dark:text-amber-300">{decisionRejections.get(candidate.candidateId!)}</p>}{uncertainDecisions.has(candidate.candidateId!) ? <p role="status" className="mt-3 text-amber-800 dark:text-amber-300">Replacement decision outcome unavailable. The decision may have been applied. Select Done, then Project → History to inspect recorded changes. Project history or displayed device details may not establish whether the decision was applied; device details may be cached. Do not resubmit while the outcome is uncertain.</p> : candidate.decision === 'PENDING' ? <div className="mt-3 flex flex-wrap gap-2">{pendingDecisions.has(candidate.candidateId!) && <p role="status" className="w-full text-slate-500">Awaiting acknowledgment...</p>}<button disabled={pendingDecisions.has(candidate.candidateId!)} onClick={()=>void decide(candidate.candidateId!,'CONFIRMED')} className="rounded bg-rose-700 px-3 py-2 font-bold text-white">Confirm Replacement</button><button disabled={pendingDecisions.has(candidate.candidateId!)} onClick={()=>void decide(candidate.candidateId!,'REJECTED')} className="rounded border px-3 py-2">Keep Original / Do Not Replace</button><button disabled={pendingDecisions.has(candidate.candidateId!)} onClick={()=>void decide(candidate.candidateId!,'DEFERRED')} className="rounded border px-3 py-2">Decide Later</button></div> : <p className="mt-2 font-bold"><CheckCircle className="mr-1 inline h-4 w-4"/>{candidate.decision === 'CONFIRMED' ? 'Replacement confirmed; Project has unsaved changes.' : candidate.decision === 'REJECTED' ? 'Original retained.' : 'Decision deferred.'}</p>}</div>)}</div>}
    </>}</div><footer className="flex justify-end gap-2 border-t border-slate-200 p-4 dark:border-slate-700">{busy ? <button onClick={()=>void cancel()} className="rounded border px-4 py-2 text-xs font-bold">Cancel Reverify</button> : <>{error && uncertainDecisions.size === 0 && <button onClick={()=>void start()} className="rounded bg-blue-600 px-4 py-2 text-xs font-bold text-white">Retry</button>}<button onClick={onClose} className="rounded border px-4 py-2 text-xs font-bold">Done</button></>}</footer>
  </section></ModalViewport>;
};
