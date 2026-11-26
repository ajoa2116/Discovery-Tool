import test from 'node:test';
import assert from 'node:assert/strict';
import {CameraOperationGuard,cameraGuardFor,uniqueCameraIds,immutableCameraData,denyUnverifiedCameraWrite,requireTerminalRetry} from '../core/network/camera_operation_guard.ts';
function fixture(){
 let owner=Symbol(),clock=1000,replacementRevision=1;
 const devices=[{id:'a',anchor:{macAddress:'02:00:00:00:00:01',onvifEndpointUuid:'uuid-a',serialNumber:'serial-a'},network:{ipAddress:'192.0.2.10',port:80,xAddr:'http://192.0.2.10/onvif'},status:'ONLINE'}];
 const session={mode:'PROJECT',project:{id:'project-a'}};
 const db={getDevices:()=>devices,getSession:()=>session,getSessionGeneration:()=>owner,getTargetReplacementRevision:()=>replacementRevision};
 const guard=new CameraOperationGuard(db,()=>clock);
 const capture=()=>guard.capture('a','provider','NTP',{ntp:{fromDhcp:false,servers:['192.0.2.1']}},'credential');
 return {db,guard,capture,devices,session,replace:()=>{replacementRevision++},changeOwner:()=>{owner=Symbol()},age:()=>{clock+=300001}};
}
const code=(value:string)=>(e:unknown)=>Boolean(e&&typeof e==='object'&&'code'in e&&e.code===value);
test('one shared guard for the same store',()=>{const f=fixture();assert.equal(cameraGuardFor(f.db),cameraGuardFor(f.db));});
test('duplicate-only IDs cannot satisfy the two-target minimum',()=>assert.throws(()=>uniqueCameraIds(['a','a']),code('SELECTION_REQUIRED')));
test('empty and malformed selections deny specifically',()=>{
 assert.throws(()=>uniqueCameraIds([]),code('SELECTION_REQUIRED'));
 for(const ids of [[''],['a',null],null])assert.throws(()=>uniqueCameraIds(ids),code('SELECTION_INVALID'));
});
test('deduplication counts actual unique targets',()=>assert.deepEqual(uniqueCameraIds(['a','a','b']),['a','b']));
for(const [name,mutate] of [
 ['project',f=>{f.session.project.id='project-b'}],
 ['generation',f=>{f.changeOwner()}],
 ['MAC',f=>{f.devices[0].anchor.macAddress='02:00:00:00:00:02'}],
 ['UUID',f=>{f.devices[0].anchor.onvifEndpointUuid='other'}],
 ['serial',f=>{f.devices[0].anchor.serialNumber='other'}],
 ['address',f=>{f.devices[0].network.ipAddress='192.0.2.11'}],
 ['endpoint',f=>{f.devices[0].network.xAddr='http://192.0.2.11/onvif'}],
 ['port',f=>{f.devices[0].network.port=443}],
 ['protocol',f=>{Object.assign(f.devices[0].network,{protocol:'HTTPS'})}],
 ['endpoint list',f=>{Object.assign(f.devices[0].network,{xAddrs:['http://192.0.2.10/alternate']})}],
 ['subnet',f=>{Object.assign(f.devices[0].network,{subnetMask:'255.255.0.0'})}],
 ['gateway',f=>{Object.assign(f.devices[0].network,{gateway:'192.0.2.1'})}],
 ['DNS',f=>{Object.assign(f.devices[0].network,{dns:['192.0.2.1']})}],
 ['replacement',f=>{f.replace()}],
 ['expiry',f=>{f.age()}],
] as Array<[string,(f:ReturnType<typeof fixture>)=>void]>){
 test(name+' change permits zero effects',()=>{
  const f=fixture(),b=f.capture();mutate(f);let writes=0;
  const expected=['project','generation'].includes(name)?'PROJECT_CHANGED':name==='expiry'?'PLAN_EXPIRED':'TARGET_CHANGED';
  // Check the identity decision itself, before the always-denied effect boundary.
  assert.throws(()=>{f.guard.claim(b);writes++},code(expected));
  assert.equal(writes,0);
 });
}
test('immutable snapshot is detached and deeply frozen',()=>{
 const input={a:{b:['x']}},copy=immutableCameraData(input);input.a.b[0]='changed';
 assert.equal(copy.a.b[0],'x');assert.ok(Object.isFrozen(copy.a.b));
});
test('one claim per preview and same-target exclusion',()=>{
 const f=fixture(),a=f.capture(),b=f.capture(),c=f.guard.claim(a);
 assert.throws(()=>f.guard.claim(a),code('PLAN_ALREADY_CLAIMED'));
 assert.throws(()=>f.guard.claim(b),code('TARGET_BUSY'));f.guard.close(c);
 assert.throws(()=>f.guard.claim(a),code('PLAN_ALREADY_CLAIMED'));
 const next=f.guard.claim(b);f.guard.close(next);
});
test('accepted pre-effect cancellation permanently denies the claim',()=>{
 const f=fixture(),b=f.capture(),c=f.guard.claim(b);assert.equal(f.guard.cancel(b),true);
 assert.throws(()=>f.guard.beforeWrite(c),code('CLAIM_NOT_ACTIVE'));f.guard.close(c);
 assert.throws(()=>f.guard.claim(b),code('PLAN_ALREADY_CLAIMED'));
});
test('provider proposal and credential substitution deny',()=>{
 for(const part of ['provider','proposal','credential']){
  const f=fixture(),b=f.capture();
  assert.throws(()=>f.guard.assertCurrent(b,part==='provider'?'other':b.provider,part==='proposal'?{}:b.proposal,part==='credential'?'other':b.credentialId),code('PLAN_CHANGED'));
 }
});
test('matching stored MAC and invented observation never grant write authority',()=>{
 const f=fixture(),b=f.capture(),c=f.guard.claim(b);let writes=0;
 try{assert.throws(()=>{f.guard.beforeWrite(c);writes++},code('FRESH_AUTHENTICATED_MAC_UNAVAILABLE'))}finally{f.guard.close(c)}
 assert.equal(writes,0);assert.throws(()=>denyUnverifiedCameraWrite(),code('FRESH_AUTHENTICATED_MAC_UNAVAILABLE'));
});
test('foreign bindings and claims deny',()=>{
 const f=fixture(),other=fixture();assert.throws(()=>other.guard.claim(f.capture()),code('FOREIGN_PLAN'));
 assert.throws(()=>f.guard.beforeWrite({binding:f.capture()}),code('CLAIM_NOT_ACTIVE'));
});
test('retry requires terminal state',()=>{
 for(const state of ['PLANNING','VALIDATING','READY','CONFIRMED','EXECUTING','VERIFYING'])assert.throws(()=>requireTerminalRetry(state),code('BATCH_NOT_TERMINAL'));
 for(const state of ['COMPLETED','PARTIAL_FAILURE','FAILED','CANCELLED'])requireTerminalRetry(state);
});

test('serial-only and cached status cannot replace a stored valid MAC',()=>{
 const f=fixture();Object.assign(f.devices[0].anchor,{macAddress:null,serialNumber:'serial-a'});
 assert.throws(()=>f.capture(),code('STORED_MAC_REQUIRED'));
});
test('duplicate IDs and duplicate physical MACs deny',()=>{
 const f=fixture();f.devices.push(structuredClone(f.devices[0]));
 assert.throws(()=>f.capture(),code('TARGET_MISSING_OR_AMBIGUOUS'));
 f.devices[1].id='other';assert.throws(()=>f.capture(),code('TARGET_MAC_AMBIGUOUS'));
});
test('identity conflicts deny even with matching stored MAC',()=>{
 const f=fixture();Object.assign(f.devices[0],{identityConflicts:[{reason:'synthetic conflict'}]});
 assert.throws(()=>f.capture(),code('TARGET_IDENTITY_CONFLICT'));
});
test('contradictory in-flight evidence cannot be repaired into eligibility',()=>{
 const f=fixture(),b=f.capture(),c=f.guard.claim(b);f.devices[0].network.ipAddress='192.0.2.99';
 assert.throws(()=>f.guard.check(c),code('TARGET_CHANGED'));f.devices[0].network.ipAddress='192.0.2.10';
 assert.throws(()=>f.guard.check(c),code('CLAIM_NOT_ACTIVE'));f.guard.close(c);
 assert.throws(()=>f.guard.claim(b),code('PLAN_ALREADY_CLAIMED'));
});

test('unchanged binding passes ownership checks, but never the write fence',()=>{
 const f=fixture(),b=f.capture();assert.doesNotThrow(()=>f.guard.assertCurrent(b));
 const c=f.guard.claim(b);assert.doesNotThrow(()=>f.guard.check(c));
 assert.throws(()=>f.guard.beforeWrite(c),code('FRESH_AUTHENTICATED_MAC_UNAVAILABLE'));f.guard.close(c);
});
test('replacement revision is irreversible even when every target field returns to A',()=>{
 const f=fixture(),old=f.capture(),a=structuredClone(f.devices[0]);
 f.devices[0].anchor.macAddress='02:00:00:00:00:02';f.replace();
 f.devices[0]=a;f.replace();
 assert.throws(()=>f.guard.claim(old),code('TARGET_CHANGED'));
 const fresh=f.capture();assert.equal(fresh.target.replacementRevision,3);
 const claim=f.guard.claim(fresh);f.guard.close(claim);
});
test('cancellation before a claim consumes the plan and cannot be replayed',()=>{
 const f=fixture(),b=f.capture();assert.equal(f.guard.cancel(b),true);
 assert.equal(f.guard.cancel(b),false);assert.throws(()=>f.guard.claim(b),code('PLAN_ALREADY_CLAIMED'));
});
