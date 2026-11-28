import {ModalViewport} from './ModalViewport.tsx';
import React,{useEffect,useLayoutEffect,useRef,useState} from 'react';
import {AlertTriangle,RefreshCw,X} from 'lucide-react';
import {CameraModalRequests,cameraModalTargetKey} from '../../shared/camera_configuration.ts';
import type {Device} from '../../types/index.ts';
import {DeviceConfigurationPanel} from './DeviceConfigurationPanel.tsx';

interface Props {isOpen:boolean;onClose:()=>void;device:Device|null;isOwnerCurrent?:()=>boolean}
interface Ref {id:string;label:string;usernameHint:string}
interface Current {ipAddress:string;prefixLength:number;dhcp:boolean;gateway?:string;interfaceToken:string}
interface Candidate {ipAddress:string;label:string;evidence:string[];checkedAt:string}
interface Preview {planId:string;current:Current;proposed:{ipAddress:string;prefixLength:number;gateway?:string};credentialLabel?:string;warning:string;expectedEffect:string}
interface Result {verified:boolean;state:string;recoveryGuidance?:string}

async function api<T>(path:string,signal:AbortSignal,method='GET',body?:unknown):Promise<T>{
 const response=await fetch('http://localhost:3001'+path,{method,signal,headers:{'Content-Type':'application/json'},
  body:body===undefined?undefined:JSON.stringify(body)});
 const data=await response.json();
 if(!response.ok)throw Error(data.error?.presentation?.message||data.error||'Request failed');
 return data as T;
}

export const NetworkConfigModal:React.FC<Props>=({isOpen,onClose,device,isOwnerCurrent})=>{
 if(!isOpen||!device)return null;
 return <NetworkConfigDialog key={cameraModalTargetKey('',[device])}
  device={device} onClose={onClose} isOwnerCurrent={isOwnerCurrent}/>;
};

function NetworkConfigDialog({device,onClose,isOwnerCurrent}:Omit<Props,'device'|'isOpen'>&{device:Device}){
 const [refs,setRefs]=useState<Ref[]>([]),[credentialId,setCredentialId]=useState('');
 const [current,setCurrent]=useState<Current|null>(null),[candidates,setCandidates]=useState<Candidate[]>([]);
 const [ip,setIp]=useState(''),[prefix,setPrefix]=useState(24),[gateway,setGateway]=useState('');
 const [preview,setPreview]=useState<Preview|null>(null),[result,setResult]=useState<Result|null>(null);
 const [busy,setBusy]=useState(false),[message,setMessage]=useState(''),[section,setSection]=useState<'NETWORK'|'DEVICE'>('NETWORK');
 const [requests]=useState(()=>new CameraModalRequests());
 const mounted=useRef(false);
 const id=encodeURIComponent(device.id),route='/api/device/'+id+'/network';

 useLayoutEffect(()=>{
  mounted.current=true;
  return ()=>{mounted.current=false;requests.cancel()};
 },[requests]);

 const run=<T,>(request:(signal:AbortSignal)=>Promise<T>,success:(value:T)=>void)=>
  requests.run(()=>mounted.current&&(isOwnerCurrent?.()??true),request,{
   start:()=>{setBusy(true);setMessage('')},
   success,
   failure:error=>setMessage(error instanceof Error?error.message:'Request failed'),
   finish:()=>setBusy(false),
  });

 useEffect(()=>{
  void run(signal=>api<{references?:Ref[];selectedCredentialId?:string}>('/api/connect/'+id+'/credentials',signal),
   data=>{setRefs(data.references||[]);setCredentialId(data.selectedCredentialId||'')});
 },[id]);

 const close=()=>{mounted.current=false;requests.cancel();onClose()};
 const read=()=>run(signal=>api<Current>(route+'/current?credentialId='+encodeURIComponent(credentialId)+
  '&targetStamp='+encodeURIComponent(device.cameraReadStamp??''),signal),
 data=>{setCurrent(data);setIp(data.ipAddress);setPrefix(data.prefixLength);setGateway(data.gateway||'')});
 const find=()=>run(signal=>api<{candidates?:Candidate[]}>(route+'/candidates',signal,'POST',{prefixLength:prefix,gateway}),
  data=>{setCandidates(data.candidates||[]);setMessage('Candidates are evidence-based, not guaranteed free. Disconnect equipment and Rescan if occupancy is ambiguous.')});
 const makePreview=()=>run(signal=>api<Preview>(route+'/preview',signal,'POST',{credentialId,
  targetStamp:device.cameraReadStamp,target:{ipAddress:ip,prefixLength:prefix,gateway:gateway||undefined,dhcp:false}}),setPreview);
 const apply=()=>{
  if(!preview)return;
  return run(signal=>api<Result>(route+'/apply',signal,'POST',{planId:preview.planId,confirmed:true}),
   data=>{setResult(data);setPreview(null)});
 };
 return <ModalViewport className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-5"><div className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-3xl max-h-[90vh] overflow-auto p-5 space-y-4 text-sm"><div className="flex justify-between"><div><h2 className="font-bold text-lg">Device Configuration</h2><p className="text-slate-400">{device.technician?.name||device.anchor.vendor} · {device.network.ipAddress} · stable ID {device.id}</p></div><button onClick={close}><X/></button></div><div className="modal-body space-y-4"><div className="flex gap-2 border-b border-slate-700"><button onClick={()=>setSection('NETWORK')} className={`px-3 py-2 ${section==='NETWORK'?'border-b-2 border-sky-500 text-sky-400':'text-slate-400'}`}>Network</button><button onClick={()=>setSection('DEVICE')} className={`px-3 py-2 ${section==='DEVICE'?'border-b-2 border-sky-500 text-sky-400':'text-slate-400'}`}>Identity, Time, Credentials & Maintenance</button></div><div className="grid grid-cols-2 gap-3"><label>Use existing credential<select disabled={busy} value={credentialId} onChange={e=>setCredentialId(e.target.value)} className="block w-full bg-slate-950 border border-slate-700 p-2 rounded"><option value="">No saved credential selected</option>{refs.map(r=><option key={r.id} value={r.id}>{r.label} ({r.usernameHint})</option>)}</select></label>{section==='NETWORK'&&<button disabled={busy||!credentialId} onClick={read} className="self-end p-2 bg-sky-700 rounded disabled:opacity-40">Read current configuration</button>}</div>{section==='DEVICE'?<DeviceConfigurationPanel device={device} credentialId={credentialId} credentials={refs} onChanged={async()=>{}}/>:<>{device.status==='COLLISION'&&<div className="text-amber-300 flex gap-2"><AlertTriangle/>Duplicate address is ambiguous. Use Duplicate Assistant before configuration.</div>}{current&&<div className="bg-slate-950 p-3 rounded grid grid-cols-4 gap-2"><span>IP: {current.ipAddress}</span><span>Prefix: /{current.prefixLength}</span><span>{current.dhcp?'DHCP':'Static'}</span><span>Gateway: {current.gateway||'Unknown'}</span></div>}<div className="grid grid-cols-4 gap-3"><label>New IPv4<input disabled={busy} value={ip} onChange={e=>setIp(e.target.value)} className="block w-full bg-slate-950 border border-slate-700 p-2 rounded"/></label><label>Prefix<input type="number" disabled={busy} value={prefix} onChange={e=>setPrefix(Number(e.target.value))} className="block w-full bg-slate-950 border border-slate-700 p-2 rounded"/></label><label>Gateway<input disabled={busy} value={gateway} onChange={e=>setGateway(e.target.value)} className="block w-full bg-slate-950 border border-slate-700 p-2 rounded"/></label><button disabled={busy} onClick={find} className="self-end p-2 bg-slate-700 rounded"><RefreshCw className="inline w-4"/> Find up to 3</button></div>{candidates.map(c=><button key={c.ipAddress} onClick={()=>setIp(c.ipAddress)} className="block w-full text-left bg-slate-950 p-2 rounded"><strong>{c.ipAddress}</strong> — {c.label}<span className="block text-xs text-slate-400">{c.evidence.join(' · ')}</span></button>)}<button disabled={busy||!current||!credentialId} onClick={makePreview} className="p-2 bg-sky-700 rounded disabled:opacity-40">Preview change</button>{preview&&<div className="border border-amber-700 p-4 rounded space-y-2"><strong>Explicit confirmation required</strong><p>{preview.current.ipAddress}/{preview.current.prefixLength} → {preview.proposed.ipAddress}/{preview.proposed.prefixLength}</p><p>Gateway: {preview.current.gateway||'Unknown'} → {preview.proposed.gateway||'None'} · ONVIF · Credential: {preview.credentialLabel||'saved reference'}</p><p className="text-amber-300">{preview.expectedEffect} {preview.warning}</p><button disabled={busy} onClick={apply} className="p-2 bg-red-700 rounded">Confirm and apply to this camera</button></div>}{result&&<div className={result.verified?'text-emerald-300':'text-amber-300'}><strong>{result.state}</strong>: {result.verified?'The same camera was verified at the new address.':result.recoveryGuidance}</div>}</>}{busy&&<p>Working… configuration writes cannot be interrupted mid-transaction.</p>}{message&&<p className="text-amber-300">{message}</p>}<p className="text-xs text-slate-400">The PC network is never changed automatically. Pair PC to Camera Network remains a separate technician-controlled action.</p></div></div></ModalViewport>}
