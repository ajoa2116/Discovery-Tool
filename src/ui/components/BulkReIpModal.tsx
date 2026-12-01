import {ModalViewport} from './ModalViewport.tsx';
import { requestJson } from '../bounded_request.ts';
import React,{useEffect,useState,useRef}from'react';
import { Device } from '../../types/index.ts';
import { BulkNetworkPlan } from '../../shared/bulk_reip.ts';
import { cameraModalTargetKey,cameraModalRequestCurrent,type CameraModalRequestOwner } from '../../shared/camera_configuration.ts';
import { X, Network, CheckCircle, AlertTriangle, RefreshCw, ShieldCheck } from 'lucide-react';

interface Props{projectKey?:string;isOpen:boolean;onClose:()=>void;selectedDevices:Device[];onProjectChanged:()=>Promise<void>}
const api=async(path:string,options?:RequestInit)=>{const response=await fetch(`http://localhost:3001${path}`,options);const data=await response.json();if(!response.ok)throw new Error(data.error||'Bulk network operation failed.');return data};

export const BulkReIpModal:React.FC<Props>=({isOpen,onClose,selectedDevices,onProjectChanged,projectKey=''})=>{
  const[startIp,setStartIp]=useState('192.168.1.101'),[prefix,setPrefix]=useState(24),[gateway,setGateway]=useState('192.168.1.1'),[dhcp,setDhcp]=useState(false),[planState,setPlanState]=useState<{targetKey:string;plan:BulkNetworkPlan}|null>(null),[manualTargets,setManualTargets]=useState<Record<string,string>>({}),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const lifetime=useRef(0),request=useRef(0),busyRef=useRef(false),cancellationOwner=useRef<CameraModalRequestOwner|null>(null);
  const targetKey=cameraModalTargetKey(projectKey,selectedDevices);
  // Hide an obsolete plan in this render, before the invalidation effect runs.
  const plan=planState?.targetKey===targetKey?planState.plan:null;
  const setPlan=(update:React.SetStateAction<BulkNetworkPlan|null>)=>setPlanState(previous=>{
    const current=previous?.targetKey===targetKey?previous.plan:null;
    const next=typeof update==='function'?update(current):update;
    return next?{targetKey,plan:next}:null;
  });
  const live=useRef({isOpen,targetKey,batchId:plan?.batchId});live.current={isOpen,targetKey,batchId:plan?.batchId};
  useEffect(()=>{lifetime.current++;request.current++;busyRef.current=false;cancellationOwner.current=null;setBusy(false);setPlan(null);setConfirmed(false);setManualTargets({});},[isOpen,targetKey]);
  useEffect(()=>{return()=>{lifetime.current++;request.current++;live.current.isOpen=false}},[]);
  useEffect(()=>{if(!isOpen){setPlan(null);setConfirmed(false);setError('');setManualTargets({})}},[isOpen]);
  useEffect(()=>{
    if(!isOpen||!plan||!['EXECUTING','VERIFYING','CONFIRMED'].includes(plan.state))return;
    const batchId=plan.batchId,controller=new AbortController(),generation=lifetime.current,key=targetKey;let timer:ReturnType<typeof setTimeout>;
    const poll=async()=>{try{const {response,body}=await requestJson(`http://localhost:3001/api/bulk/network/${batchId}`,{signal:controller.signal},fetch,5000);if(response.ok&&!controller.signal.aborted&&cameraModalRequestCurrent({targetKey:key,generation,batchId},{...live.current,generation:lifetime.current,request:request.current}))setPlan(current=>current?.batchId===batchId&&['EXECUTING','VERIFYING','CONFIRMED'].includes(current.state)?body as BulkNetworkPlan:current);}catch{/* Apply result or the next bounded status read remains authoritative. */}finally{if(!controller.signal.aborted)timer=setTimeout(poll,600)}};
    void poll();return()=>{controller.abort();clearTimeout(timer)};
  },[isOpen,targetKey,plan?.batchId,plan?.state]);
  if(!isOpen)return null;
  const dirtyOverrides=Object.keys(manualTargets).length>0;
  const perform=async(action:(current:()=>boolean)=>Promise<void>)=>{
    if(busyRef.current)return;
    const generation=lifetime.current,revision=++request.current,key=targetKey;
    busyRef.current=true;setBusy(true);setError('');
    const current=()=>cameraModalRequestCurrent({targetKey:key,generation,request:revision},{...live.current,generation:lifetime.current,request:request.current});
    try{await action(current)}catch(e){if(current())setError((e as Error).message)}
    finally{if(current()){busyRef.current=false;setBusy(false)}}
  };
  const build=(overrides=manualTargets)=>perform(async current=>{
    setConfirmed(false);
    const ids=[...new Set(selectedDevices.map(d=>d.id))];
    if(ids.length<2||ids.length!==selectedDevices.length)throw Error('Select at least two unique current devices.');
    const next=await api('/api/bulk/network/plan',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({deviceIds:ids,targetStamps:selectedDevices.map(device=>device.cameraReadStamp),startIp,prefixLength:prefix,gateway:gateway||undefined,dhcp,manualTargets:overrides})});
    if(current()){setPlan(next);setManualTargets({})}
  });
  const apply=()=>perform(async current=>{
    if(!plan||plan.state!=='READY'||dirtyOverrides||!confirmed||!plan.readyCount)return;
    const batchId=plan.batchId;setConfirmed(false);setPlan({...plan,state:'EXECUTING'});
    const result=await api('/api/bulk/network/'+batchId+'/apply',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({confirmed:true})});
    if(current()){setPlan(result);await onProjectChanged()}
  });
  const cancel=async()=>{
    if(!plan){onClose();return}
    const {batchId}=plan;
    const owner={targetKey,generation:lifetime.current,batchId};
    const isCurrent=(candidate:CameraModalRequestOwner)=>cameraModalRequestCurrent(candidate,{...live.current,generation:lifetime.current,request:request.current});
    const active=cancellationOwner.current;
    if(!isCurrent(owner)||(active&&isCurrent(active)))return;
    cancellationOwner.current=owner;
    setConfirmed(false);
    const current=()=>cancellationOwner.current===owner&&isCurrent(owner);
    try{
      await api('/api/bulk/network/'+batchId+'/cancel',{method:'POST'});
      if(!current())return;
      const observed=await api('/api/bulk/network/'+batchId);
      if(current())setPlan(previous=>{
        if(previous?.batchId!==batchId)return previous;
        const terminal=['COMPLETED','PARTIAL_FAILURE','FAILED','CANCELLED'];
        return terminal.includes(previous.state)&&!terminal.includes(observed.state)?previous:observed;
      });
    }catch(e){if(current())setError('Cancellation outcome unavailable. Review Tasks before retrying.')}
    finally{
      if(cancellationOwner.current===owner)cancellationOwner.current=null;
    }
  };
  const retry=()=>perform(async current=>{
    if(!plan||!['COMPLETED','PARTIAL_FAILURE','FAILED','CANCELLED'].includes(plan.state))return;
    const next=await api('/api/bulk/network/'+plan.batchId+'/retry',{method:'POST'});
    if(current()){setPlan(next);setConfirmed(false)}
  });
  const terminal=plan&&['COMPLETED','PARTIAL_FAILURE','FAILED','CANCELLED'].includes(plan.state);
  return <ModalViewport className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3 backdrop-blur-sm"><div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl dark:border-slate-700 dark:bg-slate-900">
    <div className="flex items-center justify-between border-b border-slate-200 p-4 dark:border-slate-800"><div className="flex items-center gap-2"><Network className="h-5 w-5 text-blue-600"/><div><h3 className="text-sm font-bold">Bulk Network Configuration</h3><p className="text-[11px] text-slate-500">Plan targets: {plan?.totalSelected??selectedDevices.length}. Includes filter-hidden selections. Camera writes are currently denied without authenticated MAC evidence.</p></div></div><button aria-label="Close" onClick={onClose} disabled={busy&&plan?.state==='EXECUTING'} className="rounded p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"><X className="h-5 w-5"/></button></div>
    <div className="modal-body flex-1 space-y-4 overflow-y-auto p-4 text-xs">
      {!plan&&<><div className="grid gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3 sm:grid-cols-4 dark:border-slate-800 dark:bg-slate-950"><label>Mode<select value={dhcp?'DHCP':'STATIC'} onChange={e=>setDhcp(e.target.value==='DHCP')} className="mt-1 w-full rounded border border-slate-300 bg-white p-2 dark:border-slate-700 dark:bg-slate-900"><option value="STATIC">Static IPv4</option><option value="DHCP">DHCP</option></select></label><label>Starting IP<input disabled={dhcp} value={startIp} onChange={e=>setStartIp(e.target.value)} className="mt-1 w-full rounded border border-slate-300 bg-white p-2 font-mono disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900"/></label><label>Prefix<input type="number" min="8" max="30" value={prefix} onChange={e=>setPrefix(Number(e.target.value))} className="mt-1 w-full rounded border border-slate-300 bg-white p-2 font-mono dark:border-slate-700 dark:bg-slate-900"/></label><label>Gateway<input value={gateway} onChange={e=>setGateway(e.target.value)} className="mt-1 w-full rounded border border-slate-300 bg-white p-2 font-mono dark:border-slate-700 dark:bg-slate-900"/></label></div><p className="text-slate-500">Addresses are checked against project devices, collisions, local adapters, neighbor evidence, and bounded targeted probes. The PC adapter is never changed automatically.</p></>}
      {error&&<div className="rounded border border-rose-300 bg-rose-50 p-3 text-rose-700 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-300">{error}</div>}
      {plan&&<><div className="grid grid-cols-5 gap-2">{[['Selected',plan.totalSelected],['Eligible',plan.eligibleCount],['Blocked',plan.blockedCount],['Ready',plan.readyCount],['Operations',plan.estimatedOperationCount]].map(([label,value])=><div key={label} className="rounded border border-slate-200 p-2 text-center dark:border-slate-800"><div className="text-[10px] uppercase text-slate-500">{label}</div><strong>{value}</strong></div>)}</div><div className="flex items-center gap-2 text-slate-600 dark:text-slate-300">{busy?<RefreshCw className="h-4 w-4 animate-spin"/>:<ShieldCheck className="h-4 w-4 text-blue-600"/>}<strong>Batch state: {plan.state.replaceAll('_',' ')}</strong></div>
      <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800"><table className="w-full text-left"><thead className="bg-slate-100 text-[10px] uppercase text-slate-500 dark:bg-slate-950"><tr><th className="p-2">Name</th><th className="p-2">Stored target identity</th><th className="p-2">Current IP</th><th className="p-2">Target IP</th><th className="p-2">Prefix / Gateway</th><th className="p-2">Credential</th><th className="p-2">Validation / Result</th></tr></thead><tbody>{plan.items.map(item=><tr key={item.deviceId} className="border-t border-slate-100 dark:border-slate-800"><td className="p-2 font-medium">{item.name}</td><td className="p-2 font-mono">{item.targetSnapshot?.id||item.deviceId}<br/>{item.targetSnapshot?.mac||"MAC unavailable"}</td><td className="p-2 font-mono">{item.currentIp}</td><td className="p-2"><input aria-label={`Target IP for ${item.name}`} disabled={plan.state!=='READY'||item.validation!=='READY'||dhcp} value={manualTargets[item.deviceId]??item.targetIp} onChange={e=>{setManualTargets(v=>({...v,[item.deviceId]:e.target.value}));setConfirmed(false)}} className="w-32 rounded border border-slate-200 bg-transparent p-1 font-mono disabled:border-transparent dark:border-slate-700"/></td><td className="p-2 font-mono">/{item.targetPrefix}<br/>{item.targetGateway||'None'}</td><td className="p-2">{item.credentialLabel||'Missing'}</td><td className="p-2">{item.validation==='READY'?<span className="inline-flex items-center gap-1 text-emerald-600"><CheckCircle className="h-3.5 w-3.5"/>{item.state}</span>:<span className="inline-flex items-start gap-1 text-amber-600"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0"/>{item.errors.join('; ')}</span>} {item.resultMessage&&<div className="mt-1 text-[10px] text-slate-500">{item.resultMessage}</div>}</td></tr>)}</tbody></table></div>
      {plan.state==='READY'&&<label className="flex items-start gap-2 rounded border border-blue-200 bg-blue-50 p-3 dark:border-blue-900 dark:bg-blue-950/20"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)} className="mt-0.5"/><span>I confirm this validated batch. Cameras may temporarily disappear while their network configuration is applied. Pair remains a separate technician-controlled action.</span></label>}</>}
    </div>
    <div className="flex items-center justify-between border-t border-slate-200 p-4 dark:border-slate-800"><button onClick={()=>void cancel().catch(e=>setError(e.message))} className="rounded px-3 py-2 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800">{plan?.state==='EXECUTING'?'Stop After Current Operations':'Cancel'}</button><div className="flex gap-2">{!plan&&<button disabled={busy||selectedDevices.length<2} onClick={()=>void build()} className="rounded bg-blue-600 px-4 py-2 font-bold text-white disabled:opacity-50">Build & Validate Plan</button>}{plan?.state==='READY'&&dirtyOverrides&&<button disabled={busy} onClick={()=>void build()} className="rounded border border-slate-300 px-4 py-2 font-semibold dark:border-slate-700">Validate Overrides</button>}{plan?.state==='READY'&&<button disabled={busy||dirtyOverrides||!confirmed||plan.readyCount===0} onClick={()=>void apply()} className="rounded bg-emerald-600 px-4 py-2 font-bold text-white disabled:opacity-50">Apply Network Changes</button>}{terminal&&plan.items.some(x=>['FAILED','NEEDS_ATTENTION'].includes(x.state))&&<button disabled={busy} onClick={()=>void retry()} className="rounded bg-blue-600 px-4 py-2 font-bold text-white disabled:opacity-50">Retry Failed</button>}{terminal&&<button onClick={onClose} className="rounded border border-slate-300 px-4 py-2 font-semibold dark:border-slate-700">Done</button>}</div></div>
  </div></ModalViewport>
};
