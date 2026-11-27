import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {cameraModalTargetKey,cameraModalRequestCurrent} from '../shared/camera_configuration.ts';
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
