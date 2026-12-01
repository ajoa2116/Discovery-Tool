import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {CameraModalRequests,cameraModalTargetKey,cameraModalRequestCurrent} from '../shared/camera_configuration.ts';
// Ownership helpers are tested behaviorally; component wiring checks remain source-only.
// This does not claim rendered UI validation.
// Exact reads stay inside APP-012's approved implementation files.
const read=(path:string)=>readFileSync(new URL('../ui/'+path,import.meta.url),'utf8');
const app=read('App.tsx'),actions=read('components/SelectedDeviceActions.tsx');
const network=read('components/BulkReIpModal.tsx'),configuration=read('components/BulkDeviceConfigurationModal.tsx');
test('selection is owner-bound and ambiguous/missing IDs are excluded',()=>{
 assert.ok(app.includes('selection.owner===locationProjectOwner'));
 assert.ok(app.includes('idCounts.get(device.id)===1'));
 assert.ok(app.includes('availableSelections.get(id)===stamp'));
});
test('filter-hidden selections are retained and disclosed',()=>{
 assert.ok(app.includes('toggleVisibleSelection(current, new Set(filteredDevices.map(device => device.id)))'));
 assert.ok(actions.includes('Hidden by filters:'));
 assert.ok(actions.includes('Stale/ambiguous excluded:'));
 assert.ok(actions.includes('Hidden selections participate'));
});
test('both modals reject old generations and changed target snapshots',()=>{
 for(const source of [network,configuration]){
  assert.ok(source.includes('cameraModalTargetKey('));
  assert.ok(source.includes('cameraModalRequestCurrent('));
  assert.ok(source.includes('planState?.targetKey===targetKey?planState.plan:null'));
  assert.ok(source.includes('request.current'));
  assert.ok(source.includes('targetSnapshot'));
 }
});

const target=()=>({id:'a',cameraTargetRevision:1,anchor:{macAddress:'02:00:00:00:00:01',onvifEndpointUuid:'uuid-a',serialNumber:'serial-a'},network:{ipAddress:'192.0.2.10',protocol:'HTTP',port:80,xAddr:'http://192.0.2.10/onvif',xAddrs:['http://192.0.2.10/onvif','http://192.0.2.10/alternate'],subnetMask:'255.255.255.0',gateway:'192.0.2.1',dns:['192.0.2.1']}});
for(const [field,change] of [
 ['protocol',(d:ReturnType<typeof target>)=>{d.network.protocol='HTTPS'}],
 ['port',(d:ReturnType<typeof target>)=>{d.network.port=443}],
 ['endpoint',(d:ReturnType<typeof target>)=>{d.network.xAddr='http://192.0.2.10/new'}],
 ['endpoint list',(d:ReturnType<typeof target>)=>{d.network.xAddrs.push('http://192.0.2.10/new')}],
 ['endpoint order',(d:ReturnType<typeof target>)=>{d.network.xAddrs.reverse()}],
 ['subnet',(d:ReturnType<typeof target>)=>{d.network.subnetMask='255.255.0.0'}],
 ['gateway',(d:ReturnType<typeof target>)=>{d.network.gateway='192.0.2.2'}],
 ['DNS',(d:ReturnType<typeof target>)=>{d.network.dns=['192.0.2.2']}],
 ['replacement',(d:ReturnType<typeof target>)=>{d.cameraTargetRevision++}],
 ['interface',(d:ReturnType<typeof target>)=>{Object.assign(d.network,{interfaceToken:'different-interface'})}],
] as const)test(field+'-only change rejects the old modal result',async()=>{
 const device=target(),key=cameraModalTargetKey('project',[device]),owner={targetKey:key,generation:1,request:1};
 const live={isOpen:true,targetKey:key,generation:1,request:1};
 assert.equal(cameraModalRequestCurrent(owner,live),true);
 let resolve!:(value:{identity:string;proposal:string;result:string})=>void,displayed:unknown=null;
 const pending=new Promise<{identity:string;proposal:string;result:string}>(r=>{resolve=r}).then(result=>{if(cameraModalRequestCurrent(owner,live))displayed=result});
 change(device);live.targetKey=cameraModalTargetKey('project',[device]);assert.notEqual(live.targetKey,key);
 resolve({identity:'old identity',proposal:'old proposal',result:'old result'});await pending;
 assert.equal(displayed,null);
});
test('same target results are accepted only for the same project, lifetime, request and batch',()=>{
 const key=cameraModalTargetKey('project',[target()]),owner={targetKey:key,generation:1,request:2,batchId:'batch-a'},live={isOpen:true,targetKey:key,generation:1,request:2,batchId:'batch-a'};
 assert.equal(cameraModalRequestCurrent(owner,live),true);
 for(const changed of [{isOpen:false},{targetKey:cameraModalTargetKey('new-project',[target()])},{generation:2},{request:3},{batchId:'batch-b'}])
  assert.equal(cameraModalRequestCurrent(owner,{...live,...changed}),false);
});
test('new fields on a network record automatically invalidate modal ownership',()=>{
 const a=target(),b=target();Object.assign(b.network,{futureAddressField:'changed'});
 assert.notEqual(cameraModalTargetKey('project',[a]),cameraModalTargetKey('project',[b]));
});
test('configuration displays plan-bound metadata and no live device lookup',()=>{
 assert.ok(configuration.includes('item.preview?.targetSnapshot?.address'));
 assert.ok(configuration.includes('item.preview?.targetSnapshot?.mac'));
 assert.ok(!configuration.includes('devices.find('));
});
test('cancellation acknowledgement is not labelled terminal cancellation',()=>{
 assert.ok(configuration.includes('Cancellation requested.'));
 assert.ok(!configuration.includes("setPlan({...plan,state:'CANCELLED'})"));
});
test('current write denial and terminal retry are disclosed',()=>{
 assert.ok(configuration.includes('Camera writes are denied'));
 assert.ok(configuration.includes("['COMPLETED','PARTIAL_FAILURE','FAILED','CANCELLED'].includes(plan.state)"));
 assert.ok(network.includes("['COMPLETED','PARTIAL_FAILURE','FAILED','CANCELLED'].includes(plan.state)"));
});

test('bulk dialog aborts pre-batch planning on close, invalidation, or explicit cancellation',()=>{
 assert.ok(configuration.includes('useLayoutEffect(()=>()=>planning.current?.abort(),[isOpen,targetKey])'));
 assert.ok(configuration.includes('const close=()=>{planning.current?.abort();onClose()}'));
 assert.ok(configuration.includes('onClick={cancelPlanning}>Cancel planning'));
 assert.ok(configuration.includes('await api(path,body,controller.signal)'));
 assert.ok(configuration.includes('await requestPlan(\'/api/bulk/configuration/plan\',current'));
 assert.ok(configuration.includes("await requestPlan('/api/bulk/configuration/'+plan.batchId+'/retry',current)"));
});

const singleNetwork=read('components/NetworkConfigModal.tsx');
test('single network dialog uses the live project target and a fresh mounted lifetime per opening',()=>{
 assert.ok(app.includes('networkDialog.owner===locationProjectOwnerRef.current'));
 assert.ok(app.includes('networkDialogMatches.length===1'));
 assert.ok(app.includes("cameraModalTargetKey('',networkDialogMatches)===networkDialog.targetKey"));
 assert.ok(app.includes('key={networkDialog.lifetime}'));
 assert.ok(singleNetwork.includes('mounted.current=false;requests.cancel()'));
 assert.ok(singleNetwork.includes('requests.run(()=>mounted.current&&(isOwnerCurrent?.()??true)'));
 assert.ok(singleNetwork.includes("{method,signal,headers:"));
});

function delayedModalResponse<T>(){
 let resolve!:(value:T)=>void,reject!:(error:unknown)=>void;
 const promise=new Promise<T>((ok,fail)=>{resolve=ok;reject=fail});
 return {promise,resolve,reject};
}

function dialogOutput(){
 const state={settings:'',preview:'',error:'',busy:false};
 return {state,handlers:{
  start:()=>{state.busy=true;state.error=''},
  success:(value:{settings:string;preview:string})=>{state.settings=value.settings;state.preview=value.preview},
  failure:(error:unknown)=>{state.error=String(error)},
  finish:()=>{state.busy=false},
 }};
}

for(const reason of ['project switch','device replacement','revision change','endpoint change'] as const){
 test('single network ignores a late response after '+reason,async()=>{
  const requests=new CameraModalRequests(),output=dialogOutput(),selected=target();
  let project='project-a',live=target();
  const origin=cameraModalTargetKey(project,[selected]);
  const ownerCurrent=()=>origin===cameraModalTargetKey(project,[live]);
  const reply=delayedModalResponse<{settings:string;preview:string}>();
  const pending=requests.run(ownerCurrent,()=>reply.promise,output.handlers);
  if(reason==='project switch')project='project-b';
  if(reason==='device replacement')live.anchor.macAddress='02:00:00:00:00:02';
  if(reason==='revision change')live.cameraTargetRevision++;
  if(reason==='endpoint change')live.network.xAddr='http://192.0.2.10/restored';
  assert.equal(ownerCurrent(),false);
  reply.resolve({settings:'obsolete settings',preview:'obsolete preview'});
  await pending;
  assert.deepEqual(output.state,{settings:'',preview:'',error:'',busy:true});
 });
}

for(const outcome of ['success','failure'] as const){
 test('closing and reopening ignores an old '+outcome+' without clearing the new request loading state',async()=>{
  const before=new CameraModalRequests(),after=new CameraModalRequests(),output=dialogOutput();
  const oldReply=delayedModalResponse<{settings:string;preview:string}>();
  const newReply=delayedModalResponse<{settings:string;preview:string}>();
  let oldSignal:AbortSignal|undefined,newSignal:AbortSignal|undefined;
  const old=before.run(()=>true,signal=>{oldSignal=signal;return oldReply.promise},output.handlers);
  before.cancel();
  const current=after.run(()=>true,signal=>{newSignal=signal;return newReply.promise},output.handlers);
  assert.equal(oldSignal?.aborted,true);
  assert.equal(newSignal?.aborted,false);
  if(outcome==='success')oldReply.resolve({settings:'obsolete settings',preview:'obsolete plan'});
  else oldReply.reject(new Error('obsolete request error'));
  await old;
  assert.deepEqual(output.state,{settings:'',preview:'',error:'',busy:true});
  newReply.resolve({settings:'current settings',preview:'current plan'});
  await current;
  assert.deepEqual(output.state,{settings:'current settings',preview:'current plan',error:'',busy:false});
 });
}

test('a superseded request cannot change settings, preview, errors, or loading after the replacement finishes',async()=>{
 const requests=new CameraModalRequests(),output=dialogOutput();
 const oldReply=delayedModalResponse<{settings:string;preview:string}>();
 let oldSignal:AbortSignal|undefined;
 const old=requests.run(()=>true,signal=>{oldSignal=signal;return oldReply.promise},output.handlers);
 await requests.run(()=>true,async()=>({settings:'current settings',preview:'current plan'}),output.handlers);
 assert.equal(oldSignal?.aborted,true);
 oldReply.resolve({settings:'obsolete settings',preview:'obsolete plan'});
 await old;
 assert.deepEqual(output.state,{settings:'current settings',preview:'current plan',error:'',busy:false});
});

test('bulk modal discards a stale response after cameraReadStamp changes', async () => {
  const device = { ...target(), cameraReadStamp: 'stamp-a' };
  const project = 'project-a';
  const capturedKey = cameraModalTargetKey(project, [device]);
  const owner = { targetKey: capturedKey, generation: 1, request: 2 };
  const live = { isOpen: true, targetKey: capturedKey, generation: 1, request: 2 };
  const isCurrent = () => cameraModalRequestCurrent(owner, live);
  assert.strictEqual(isCurrent(), true);

  const delayed = delayedModalResponse<{ settings: string; preview: string }>();
  let output: { settings: string; preview: string } | null = null;
  const continuation = delayed.promise.then(value => {
    if (isCurrent()) {
      output = value;
    }
  });

  device.cameraReadStamp = 'stamp-b';
  live.targetKey = cameraModalTargetKey(project, [device]);
  assert.notStrictEqual(live.targetKey, capturedKey);
  assert.strictEqual(isCurrent(), false);
  delayed.resolve({ settings: 'settings-a', preview: 'preview-a' });
  await continuation;
  assert.strictEqual(output, null);
});
