import {ModalViewport} from './ModalViewport.tsx';
import React,{useEffect,useLayoutEffect,useRef,useState} from 'react';
import {Device} from '../../types/index.ts';
import {BulkCameraConfigurationPlan,CameraConfigurationOperation,cameraModalTargetKey,cameraModalRequestCurrent,type CameraModalRequestOwner} from '../../shared/camera_configuration.ts';
import {BULK_EXECUTABLE_CONFIG_OPERATIONS,bulkCapability} from '../../shared/bulk_capabilities.ts';
interface Props{projectKey?:string;isOpen:boolean;onClose:()=>void;devices:Device[];onChanged:()=>Promise<void>}
const api=async(path:string,body?:unknown,signal?:AbortSignal)=>{
 const response=await fetch('http://localhost:3001'+path,{method:'POST',signal,headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
 const data=await response.json();
 if(!response.ok)throw Error(data.error?.presentation?.message||data.error||'Bulk configuration outcome unavailable.');
 return data;
};
export const BulkDeviceConfigurationModal:React.FC<Props>=({isOpen,onClose,devices,onChanged,projectKey=''})=>{
 const [operation,setOperation]=useState<CameraConfigurationOperation>('NTP');
 const [deviceName,setDeviceName]=useState(''),[servers,setServers]=useState(''),[fromDhcp,setFromDhcp]=useState(false),[timeZone,setTimeZone]=useState('UTC');
 const [planState,setPlanState]=useState<{targetKey:string;plan:BulkCameraConfigurationPlan}|null>(null),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const lifetime=useRef(0),request=useRef(0),pending=useRef(false),cancellationOwner=useRef<CameraModalRequestOwner|null>(null);
 const [cancellation,setCancellation]=useState<'idle'|'pending'|'settled'>('idle');
 const cancellationPending=cancellation!=='idle';
 const planning=useRef<AbortController|null>(null);
 const targetKey=cameraModalTargetKey(projectKey,devices);
  // Hide an obsolete plan in this render, before the invalidation effect runs.
  const plan=planState?.targetKey===targetKey?planState.plan:null;
  const setPlan=(update:React.SetStateAction<BulkCameraConfigurationPlan|null>)=>setPlanState(previous=>{
    const current=previous?.targetKey===targetKey?previous.plan:null;
    const next=typeof update==='function'?update(current):update;
    return next?{targetKey,plan:next}:null;
  });
 const live=useRef({isOpen,targetKey,batchId:plan?.batchId});live.current={isOpen,targetKey,batchId:plan?.batchId};
 useEffect(()=>{lifetime.current++;request.current++;pending.current=false;setBusy(false);setPlan(null);setConfirmed(false);cancellationOwner.current=null;setCancellation('idle');setMessage('Selection changed or dialog opened: build a new plan.');},[isOpen,targetKey]);
 useEffect(()=>()=>{lifetime.current++;request.current++;live.current.isOpen=false},[]);
 useLayoutEffect(()=>()=>planning.current?.abort(),[isOpen,targetKey]);
 const close=()=>{planning.current?.abort();onClose()};
 const cancelPlanning=()=>{
  planning.current?.abort();
  setMessage('Planning cancelled.');
 };
 const run=async(fn:(current:()=>boolean)=>Promise<void>)=>{
  if(pending.current)return;
  const generation=lifetime.current,revision=++request.current,key=targetKey;
  pending.current=true;setBusy(true);setMessage('');
  const current=()=>cameraModalRequestCurrent({targetKey:key,generation,request:revision},{...live.current,generation:lifetime.current,request:request.current});
  try{await fn(current)}catch(e){if(current())setMessage((e as Error).message)}
  finally{if(current()){pending.current=false;setBusy(false)}}
 };
 const requestPlan=async(path:string,current:()=>boolean,body?:unknown)=>{
  const controller=new AbortController();
  planning.current=controller;
  try{
   const result=await api(path,body,controller.signal);
   if(!controller.signal.aborted&&current()){setPlan(result);setConfirmed(false)}
  }catch(error){if(!controller.signal.aborted)throw error}
  finally{if(planning.current===controller)planning.current=null}
 };
 const build=()=>run(async current=>{
  setConfirmed(false);
  const ids=[...new Set(devices.map(d=>d.id))];
  if(ids.length<2||ids.length!==devices.length)throw Error('Select at least two unique current devices.');
  const proposal=operation==='DEVICE_NAME'?{deviceName}:operation==='NTP'?{ntp:{fromDhcp,servers:servers.split(',').map(x=>x.trim()).filter(Boolean)}}:operation==='TIME_ZONE'?{timeZone}:{};
  await requestPlan('/api/bulk/configuration/plan',current,{deviceIds:ids,targetStamps:devices.map(device=>device.cameraReadStamp),operation,proposal});
 });
 const apply=()=>run(async current=>{
  if(!plan||plan.state!=='READY'||!confirmed||!plan.readyCount||cancellationPending)return;
  const batchId=plan.batchId;setConfirmed(false);setPlan({...plan,state:'EXECUTING'});
  const result=await api('/api/bulk/configuration/'+batchId+'/apply',{confirmed:true});
  if(current()){setPlan(result);await onChanged()}
 });
 const cancel=async()=>{
  if(!plan||cancellationPending)return;
  const {batchId}=plan;
  const owner={targetKey,generation:lifetime.current,batchId};
  const isCurrent=(candidate:CameraModalRequestOwner)=>cameraModalRequestCurrent(candidate,{...live.current,generation:lifetime.current,request:request.current});
  const active=cancellationOwner.current;
  if(!isCurrent(owner)||(active&&isCurrent(active)))return;
  cancellationOwner.current=owner;
  setCancellation('pending');setConfirmed(false);
  const current=()=>cancellationOwner.current===owner&&isCurrent(owner);
  try{
   const receipt=await api('/api/bulk/configuration/'+batchId+'/cancel');
   if(current())setMessage(receipt.cancelled?'Cancellation requested. In-flight effects and final cancellation are not independently confirmed. Close this view before preparing a fresh plan.':'Cancellation was not confirmed. Review Tasks before retrying.');
  }catch(e){if(current())setMessage('Cancellation outcome unavailable. Review Tasks before retrying.')}
  finally{
   if(cancellationOwner.current===owner){
    cancellationOwner.current=null;
    if(isCurrent(owner))setCancellation('settled');
   }
  }
 };
 const retry=()=>run(async current=>{
  if(!plan||!['COMPLETED','PARTIAL_FAILURE','FAILED','CANCELLED'].includes(plan.state))return;
  await requestPlan('/api/bulk/configuration/'+plan.batchId+'/retry',current);
 });
 if(!isOpen)return null;
 const terminal=plan&&['COMPLETED','PARTIAL_FAILURE','FAILED','CANCELLED'].includes(plan.state);
 return <ModalViewport className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"><div className="max-h-[90vh] w-full max-w-3xl overflow-auto rounded-xl border bg-white p-4 text-xs dark:bg-slate-900">
  <header className="flex justify-between"><h2>Bulk Device Configuration</h2><button onClick={close}>Close</button></header>
  <p>Includes filter-hidden selections. Camera writes are denied: no fresh authenticated matching-MAC source is admitted.</p>
  {!plan&&<div><label>Operation<select disabled={busy} value={operation} onChange={e=>setOperation(e.target.value as CameraConfigurationOperation)}>{BULK_EXECUTABLE_CONFIG_OPERATIONS.map(id=><option key={id} value={id}>{bulkCapability(id)?.label}</option>)}</select></label>
   {operation==='DEVICE_NAME'&&<label>Physical camera hostname<input value={deviceName} onChange={e=>setDeviceName(e.target.value)}/></label>}
   {operation==='NTP'&&<><label><input type="checkbox" checked={fromDhcp} onChange={e=>setFromDhcp(e.target.checked)}/>DHCP-provided NTP</label><label>NTP servers<input value={servers} onChange={e=>setServers(e.target.value)}/></label></>}
   {operation==='TIME_ZONE'&&<label>Camera/ONVIF TZ value<input value={timeZone} onChange={e=>setTimeZone(e.target.value)}/></label>}
   {operation==='REBOOT'&&<p>Reboot is camera-changing and remains denied. Pair is never automatic.</p>}
   <button disabled={busy||new Set(devices.map(d=>d.id)).size<2} onClick={()=>void build()}>Build &amp; Validate Plan</button></div>}
  {plan&&<section><p>Operation: {plan.operation} · State: {plan.state} · Ready: {plan.readyCount} · Blocked: {plan.blockedCount}</p>
   {plan.items.map(item=><div key={item.deviceId}><strong>{item.name}</strong><p>Planned ID: {item.preview?.targetSnapshot?.id||item.deviceId} · MAC: {item.preview?.targetSnapshot?.mac||'Unavailable'} · Planned IP: {item.preview?.targetSnapshot?.address||'Unavailable'}</p>
    <p>Stored snapshot, not proof of fresh physical identity. Provider: {item.preview?.provider||'Unavailable'}</p>
    <p>Proposal: {item.preview?JSON.stringify(item.preview.proposed):'Unavailable'}</p><p>{item.errors.join('; ')||item.result?.message||item.state}</p></div>)}
   {plan.state==='READY'&&<><label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>Confirm this displayed plan; blocked devices will not execute.</label><button disabled={busy||!confirmed||!plan.readyCount||cancellationPending} onClick={()=>void apply()}>Apply and Verify</button><button aria-busy={cancellation==='pending'} disabled={cancellationPending} onClick={()=>void cancel()}>Request cancellation</button></>}
   {terminal&&<><button onClick={close}>Done</button>{plan.items.some(x=>['FAILED','UNKNOWN','NEEDS_ATTENTION'].includes(x.state))&&<button disabled={busy} onClick={()=>void retry()}>Create fresh retry plan</button>}</>}
  </section>}
  {busy&&<p>Preparing or reconciling a plan…</p>}{busy&&planning.current&&<button onClick={cancelPlanning}>Cancel planning</button>}{message&&<p role="status">{message}</p>}
 </div></ModalViewport>;
};
