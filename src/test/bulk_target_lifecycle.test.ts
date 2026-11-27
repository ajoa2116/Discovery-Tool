import {createHash} from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {HikvisionIsapiDriver} from '../core/drivers/hikvision.ts';
import {DahuaDriver} from '../core/drivers/dahua.ts';
import {HanwhaSunapiDriver} from '../core/drivers/hanwha.ts';
import {AxisDriver} from '../core/drivers/axis.ts';
import {OnvifDeviceConfigurationProvider,CameraConfigurationService} from '../core/network/camera_configuration_service.ts';
import {CameraNetworkConfigurationService,OnvifCameraConfigurationTransport,TargetedCameraReverifier} from '../core/network/camera_network_service.ts';
import type {NetworkPreview} from '../core/network/camera_network_service.ts';
import {BulkNetworkConfigurationService} from '../core/engine/bulk_reip.ts';
import type {Device} from '../types/index.ts';
import {BoundedFetchTransport,CameraDriverResolver} from '../core/drivers/camera_driver.ts';
import type {DriverHttpRequest} from '../core/drivers/camera_driver.ts';
import {SiteProjectDatabase} from '../core/storage/project_db.ts';
import {CameraOperationGuard} from '../core/network/camera_operation_guard.ts';
import {VendorCameraConfigurationProvider,PreferredCameraConfigurationProvider} from '../core/drivers/vendor_configuration_provider.ts';
import type {CameraConfigurationProvider} from '../core/network/camera_configuration_service.ts';
const errorCode=(value:string)=>(e:unknown)=>Boolean(e&&typeof e==='object'&&'code'in e&&e.code===value);
// Prepared only. Dependency top levels still require separate execution/confinement review.
const readRequest=(path='/ISAPI/System/deviceInfo'):DriverHttpRequest=>({url:new URL('http://192.0.2.10'+path),method:'GET',credential:{username:'synthetic',password:'synthetic'},timeoutMs:1000});
for(const path of [
 '/ISAPI/System/deviceInfo','/cgi-bin/magicBox.cgi?action=getSystemInfo',
 '/stw-cgi/system.cgi?msubmenu=deviceinfo&action=view','/axis-cgi/param.cgi?action=list&group=root.Network,root.Time',
])test('explicit vendor read remains available: '+path,async()=>{
 let calls=0;const transport=new BoundedFetchTransport((async(_url,init)=>{calls++;assert.equal(init?.method,'GET');assert.equal(init?.redirect,'manual');return new Response('synthetic')}) as typeof fetch);
 assert.equal((await transport.request(readRequest(path))).body,'synthetic');assert.equal(calls,1);
});
for(const [name,change] of [
 ['PUT',(r:DriverHttpRequest)=>{r.method='PUT'}],['POST',(r:DriverHttpRequest)=>{r.method='POST'}],
 ['body',(r:DriverHttpRequest)=>{r.body='override'}],
 ['method override header',(r:DriverHttpRequest)=>{r.headers={'X-HTTP-Method-Override':'PUT'}}],
 ['caller authorization',(r:DriverHttpRequest)=>{r.headers={Authorization:'Basic invented'}}],
 ['host header',(r:DriverHttpRequest)=>{r.headers={Host:'192.0.2.99'}}],
 ['URL credentials',(r:DriverHttpRequest)=>{r.url.username='other'}],
 ['hostname',(r:DriverHttpRequest)=>{r.url.hostname='camera.invalid'}],
 ['URL fragment',(r:DriverHttpRequest)=>{r.url.hash='#ignored'}],
] as const)test('raw transport denies '+name+' with zero transmissions',async()=>{
 let calls=0;const transport=new BoundedFetchTransport((async()=>{calls++;throw Error('MUST_NOT_TRANSMIT')}) as typeof fetch),request=readRequest();change(request);
 await assert.rejects(transport.request(request),errorCode('READ_ONLY_REQUEST_REQUIRED'));assert.equal(calls,0);
});
for(const path of [
 '/unknown','/cgi-bin/magicBox.cgi?action=reboot','/cgi-bin/configManager.cgi?action=setConfig&NTP.Address=192.0.2.1',
 '/stw-cgi/system.cgi?msubmenu=restart&action=control','/axis-cgi/restart.cgi',
 '/axis-cgi/param.cgi?action=update','/cgi-bin/magicBox.cgi?action=getSystemInfo&action=reboot',
 '/cgi-bin/magicBox.cgi?action=%72eboot','/ISAPI/System/deviceInfo?method=PUT',
])test('unknown or state-changing GET denies before transmission: '+path,async()=>{
 let calls=0;const transport=new BoundedFetchTransport((async()=>{calls++;throw Error('MUST_NOT_TRANSMIT')}) as typeof fetch);
 await assert.rejects(transport.request(readRequest(path)),errorCode('READ_ONLY_REQUEST_REQUIRED'));assert.equal(calls,0);
});
for(const challenge of ['Basic realm="synthetic"','Digest realm="synthetic", nonce="inert", qop="auth"']){
 test(challenge.split(' ')[0]+' retry uses detached URL/method/credentials and no caller headers',async()=>{
  const request=readRequest(),original=request.url.href,calls:Array<{url:string;init:RequestInit|undefined}>=[];
  const transport=new BoundedFetchTransport((async(url,init)=>{
   calls.push({url:String(url),init});
   if(calls.length===1){request.url.pathname='/axis-cgi/restart.cgi';request.method='POST';request.headers={'X-HTTP-Method-Override':'PUT'};request.credential.username='replaced';return new Response('',{status:401,headers:{'www-authenticate':challenge}})}
   return new Response('read');
  }) as typeof fetch);
  assert.equal((await transport.request(request)).body,'read');assert.equal(calls.length,2);
  for(const call of calls){assert.equal(call.url,original);assert.equal(call.init?.method,'GET');assert.equal(call.init?.redirect,'manual');assert.equal(call.init?.body,undefined)}
  const headers=calls[1].init?.headers as Record<string,string>;assert.deepEqual(Object.keys(headers),['Authorization']);
  if(challenge.startsWith('Basic'))assert.equal(headers.Authorization,'Basic '+Buffer.from('synthetic:synthetic').toString('base64'));
  else {assert.match(headers.Authorization,/username="synthetic"/);assert.match(headers.Authorization,/uri="\/ISAPI\/System\/deviceInfo"/)}
 });
 test(challenge.split(' ')[0]+' challenge followed by cancellation permits no retry',async()=>{
  const controller=new AbortController();let calls=0;
  const transport=new BoundedFetchTransport((async()=>{calls++;controller.abort();return new Response('',{status:401,headers:{'www-authenticate':challenge}})}) as typeof fetch);
  await assert.rejects(transport.request({...readRequest(),signal:controller.signal}),errorCode('CANCELLED'));assert.equal(calls,1);
 });
 test(challenge.split(' ')[0]+' authentication response cannot redirect to a mutation',async()=>{
  let calls=0;const transport=new BoundedFetchTransport((async(_url,init)=>{calls++;assert.equal(init?.redirect,'manual');return calls===1?new Response('',{status:401,headers:{'www-authenticate':challenge}}):new Response('',{status:302,headers:{Location:'/axis-cgi/restart.cgi'}})}) as typeof fetch);
  await assert.rejects(transport.request(readRequest()),errorCode('REDIRECT_DENIED'));assert.equal(calls,2);
 });
}
test('initial redirect never schedules a redirected transmission',async()=>{
 let calls=0;const transport=new BoundedFetchTransport((async(_url,init)=>{calls++;assert.equal(init?.redirect,'manual');return new Response('',{status:307,headers:{Location:'http://192.0.2.99/cgi-bin/magicBox.cgi?action=reboot'}})}) as typeof fetch);
 await assert.rejects(transport.request(readRequest()),errorCode('REDIRECT_DENIED'));assert.equal(calls,1);
});
test('already-aborted read permits zero transmissions',async()=>{
 const controller=new AbortController();controller.abort();let calls=0;
 const transport=new BoundedFetchTransport((async()=>{calls++;throw Error('MUST_NOT_TRANSMIT')}) as typeof fetch);
 await assert.rejects(transport.request({...readRequest(),signal:controller.signal}),errorCode('CANCELLED'));assert.equal(calls,0);
});
test('ONVIF network read rejects redirects before parsing or a second request',async()=>{
 let calls=0;const transport=new OnvifCameraConfigurationTransport(1000,(async(_url,init)=>{calls++;assert.equal(init?.redirect,'manual');return new Response('',{status:302,headers:{Location:'/axis-cgi/restart.cgi'}})}) as typeof fetch);
 await assert.rejects(transport.readCurrent(device(),new URL('http://192.0.2.10/onvif'),{username:'synthetic',password:'synthetic'}),errorCode('REDIRECT_DENIED'));assert.equal(calls,1);
});
test('ONVIF configuration read discloses redirect denial without following it',async()=>{
 let calls=0;const provider=new OnvifDeviceConfigurationProvider(1000,1,0,(async(_url,init)=>{calls++;assert.equal(init?.redirect,'manual');return new Response('',{status:302,headers:{Location:'/axis-cgi/restart.cgi'}})}) as typeof fetch);
 const result=await provider.inspect(device(),{username:'synthetic',password:'synthetic'});
 assert.equal(calls,4);assert.ok(result.capabilities.filter(x=>['DEVICE_NAME','NTP','TIME_ZONE','PASSWORD'].includes(x.operation)).every(x=>x.state==='UNKNOWN'&&x.detail==='ONVIF read redirects are denied.'));
});
const denial=(e:unknown)=>Boolean(e&&typeof e==='object'&&'code'in e&&e.code==='FRESH_AUTHENTICATED_MAC_UNAVAILABLE');
const device=()=>({id:'a',anchor:{macAddress:'02:00:00:00:00:01',vendor:'Hikvision',serialNumber:'a'},network:{ipAddress:'192.0.2.10',port:80,xAddr:'http://192.0.2.10/onvif'},status:'ONLINE'} as Device);
function deferred<T>(){let resolve!:(value:T)=>void;const promise=new Promise<T>(r=>{resolve=r});return{promise,resolve}}
test('actual store replacement A -> B -> A invalidates an old plan with the same row ID',()=>{
 const db=new SiteProjectDatabase('ISOLATED_TEST');db.getDevices().push(device());
 const guard=new CameraOperationGuard(db),old=guard.capture('a','MOCK','NTP',{},'credential'),generation=db.getSessionGeneration();
 const a=structuredClone(db.getDeviceById('a')!),b=device();b.id='replacement';b.anchor.macAddress='02:00:00:00:00:02';b.anchor.serialNumber='b';
 db.confirmProjectReplacement('a',b);const middle=db.getTargetReplacementRevision('a');
 db.confirmProjectReplacement('a',a);const last=db.getTargetReplacementRevision('a');
 assert.equal(db.getSessionGeneration(),generation);assert.equal(db.getDeviceById('a')?.id,'a');
 assert.ok(middle>old.target.replacementRevision&&last>middle);
 assert.throws(()=>guard.claim(old),errorCode('TARGET_CHANGED'));
 const fresh=guard.capture('a','MOCK','NTP',{},'credential'),claim=guard.claim(fresh);
 assert.throws(()=>guard.beforeWrite(claim),denial);guard.close(claim);
 assert.equal((db.getProject().devices[0] as Device & {cameraTargetRevision:number}).cameraTargetRevision,last);
});
test('overlapping vendor inspections reject the older returned observation',async()=>{
 const first=deferred<{identity:{manufacturer:string;serial:string;macAddress:string};values:{}}>(),second=deferred<{identity:{manufacturer:string;serial:string;macAddress:string};values:{}}>();let reads=0,writes=0;
 const driver={id:'HIKVISION_ISAPI' as const,label:'Hikvision',vendorTokens:['hikvision'],capabilities:()=>[{operation:'NTP' as const,state:'SUPPORTED' as const,detail:'synthetic'}],
  inspect:()=>++reads===1?first.promise:second.promise,apply:async()=>{writes++},verify:async()=>false};
 const provider=new VendorCameraConfigurationProvider(new CameraDriverResolver([driver])),credential={username:'synthetic',password:'synthetic'};
 const old=provider.inspect(device(),credential),oldRejected=assert.rejects(old,errorCode('PROVIDER_CHANGED'));
 const current=provider.inspect(device(),credential),result={identity:{manufacturer:'Hikvision',serial:'a',macAddress:'02:00:00:00:00:01'},values:{}};
 second.resolve(result);const observation=await current;first.resolve(result);await oldRejected;
 assert.equal(provider.writeBinding('a','NTP'),observation.inspectionToken);assert.equal(writes,0);
});
test('preferred observation detects a child superseded during fallback',async()=>{
 const waiting=deferred<void>(),fallback=deferred<Awaited<ReturnType<CameraConfigurationProvider['inspect']>>>();
 let primaryToken=Object.freeze({});const vendorToken=Object.freeze({});let writes=0;
 const primary:CameraConfigurationProvider={kind:'PRIMARY',writeBinding:()=>primaryToken,inspect:async()=>({inspectionToken:primaryToken,capabilities:[{operation:'NTP',state:'UNSUPPORTED',editable:false,detail:'synthetic'}],values:{}}),apply:async()=>{writes++},verify:async()=>false};
 const vendor:CameraConfigurationProvider={kind:'VENDOR',writeBinding:()=>vendorToken,inspect:async()=>{waiting.resolve();return fallback.promise},apply:async()=>{writes++},verify:async()=>false};
 const provider=new PreferredCameraConfigurationProvider(primary,vendor),pending=provider.inspect(device(),{username:'synthetic',password:'synthetic'}),rejected=assert.rejects(pending,errorCode('PROVIDER_CHANGED'));
 await waiting.promise;primaryToken=Object.freeze({});
 fallback.resolve({inspectionToken:vendorToken,capabilities:[{operation:'NTP',state:'SUPPORTED',editable:true,detail:'synthetic'}],values:{}});
 await rejected;assert.equal(provider.writeBinding('a','NTP'),undefined);assert.equal(writes,0);
});
for(const Driver of [HikvisionIsapiDriver,DahuaDriver,HanwhaSunapiDriver,AxisDriver]){
 for(const operation of ['NTP','TIME_ZONE','REBOOT','DEVICE_NAME','ONVIF_ENABLE','PASSWORD'] as const){
  test(Driver.name+' '+operation+' without admitted identity: zero transport calls',async()=>{
   let calls=0;const transport={request:async()=>{calls++;throw Error('MUST_NOT_CALL')}};
   const driver=new Driver(transport);
   await assert.rejects(driver.apply(device(),{username:'synthetic',password:'synthetic'},operation,{}),denial);
   assert.equal(calls,0);
  });
 }
}
test('direct ONVIF provider write denies before HTTP',async()=>{
 let calls=0;const provider=new OnvifDeviceConfigurationProvider(8000,8,500,(async()=>{calls++;throw Error('MUST_NOT_TRANSMIT')}) as typeof fetch);
 await assert.rejects(provider.apply(device(),{username:'synthetic',password:'synthetic'},'REBOOT',{}),denial);assert.equal(calls,0);
});
test('direct network transport write denies before HTTP',async()=>{
 let calls=0;const transport=new OnvifCameraConfigurationTransport(8000,(async()=>{calls++;throw Error('MUST_NOT_TRANSMIT')}) as typeof fetch);
 await assert.rejects(transport.apply(device(),new URL('http://192.0.2.10/onvif'),{username:'synthetic',password:'synthetic'},{ipAddress:'192.0.2.20',prefixLength:24},'synthetic'),denial);assert.equal(calls,0);
});
function serviceFixture(){
 let owner=Symbol(),generation=0,revision=1,release:(value:{username:string;password:string})=>void=()=>{};
 const devices=[device()];
 const db={getDevices:()=>devices,getDeviceById:(id:string)=>devices.find(d=>d.id===id),getSession:()=>({mode:'PROJECT',project:{id:'project-a'}}),getSessionGeneration:()=>owner,getTargetReplacementRevision:()=>revision,getCameraReadStamp:(id:string)=>{
  const target=devices.find(d=>d.id===id);
  if(!target)return undefined;
  return createHash('sha256').update(JSON.stringify([generation,revision,target.anchor,target.network])).digest('hex');
 },upsertDevice:()=>{},getCollisions:()=>[],recordConfigurationHistory:()=>{}};
 const vault={hasCredential:()=>true,getCredential:()=>({label:'synthetic'}),getAssociation:()=> 'credential',
  resolveCredentialMaterial:()=>new Promise<{username:string;password:string}>(r=>{release=r})};
 let writes=0;
 const providerToken=Object.freeze({});const provider={kind:'MOCK',writeBinding:()=>providerToken,inspect:async()=>({inspectionToken:providerToken,capabilities:[{operation:'NTP',state:'SUPPORTED',editable:true,detail:'synthetic'}],values:{}}),apply:async()=>{writes++},verify:async()=>true};
 const credential=()=>release({username:'synthetic',password:'synthetic'});
 return {devices,db,vault,provider,credential,changeOwner:()=>{owner=Symbol();generation++},replace:()=>{revision++},writes:()=>writes};
}
test('preview rejects a token rotated between its snapshot and plan storage',async()=>{
 const f=serviceFixture(),original=(await f.provider.inspect()).inspectionToken;let token=original;
 f.provider.writeBinding=()=>token;f.db.upsertDevice=()=>{token=Object.freeze({})};
 const svc=new CameraConfigurationService(f.db as never,f.vault as never,f.provider as never),pending=svc.preview('a','credential','NTP',{ntp:{fromDhcp:true,servers:[]}});
 const rejected=assert.rejects(pending,errorCode('PROVIDER_CHANGED'));f.credential();await rejected;assert.equal(f.writes(),0);
});
test('provider supersession during Apply is denied for its specific reason',async()=>{
 const f=serviceFixture(),svc=new CameraConfigurationService(f.db as never,f.vault as never,f.provider as never);
 const pending=svc.preview('a','credential','NTP',{ntp:{fromDhcp:true,servers:[]}});f.credential();const plan=await pending;
 const applying=svc.apply(plan.planId,true),rejected=assert.rejects(applying,errorCode('PROVIDER_CHANGED'));
 f.provider.writeBinding=()=>Object.freeze({});f.credential();await rejected;assert.equal(f.writes(),0);
});
test('credential failure releases ownership, deletes the plan and forbids replay',async()=>{
 const f=serviceFixture(),svc=new CameraConfigurationService(f.db as never,f.vault as never,f.provider as never);
 const pending=svc.preview('a','credential','NTP',{ntp:{fromDhcp:true,servers:[]}});f.credential();const plan=await pending;
 f.vault.hasCredential=()=>false;
 await assert.rejects(svc.apply(plan.planId,true),errorCode('CREDENTIAL_NOT_FOUND'));
 assert.equal(svc.hasActiveOperation(),false);await assert.rejects(svc.apply(plan.planId,true),errorCode('PREVIEW_REQUIRED'));
 f.vault.hasCredential=()=>true;
 const next=svc.preview('a','credential','NTP',{ntp:{fromDhcp:true,servers:[]}});f.credential();const fresh=await next;
 assert.notEqual(fresh.planId,plan.planId);const apply=svc.apply(fresh.planId,true);f.credential();await assert.rejects(apply,denial);assert.equal(f.writes(),0);
});
test('false confirmation does not claim a plan; cancelled plans cannot be replayed',async()=>{
 const f=serviceFixture(),svc=new CameraConfigurationService(f.db as never,f.vault as never,f.provider as never);
 const pending=svc.preview('a','credential','NTP',{ntp:{fromDhcp:true,servers:[]}});f.credential();const plan=await pending;
 await assert.rejects(svc.apply(plan.planId,false),errorCode('CONFIRMATION_REQUIRED'));
 assert.equal(svc.cancel(plan.planId),true);assert.equal(svc.cancel(plan.planId),false);
 await assert.rejects(svc.apply(plan.planId,true),errorCode('PREVIEW_REQUIRED'));assert.equal(f.writes(),0);
});
test('preview cancelled during credential resolution cannot mint a plan',async()=>{
 const f=serviceFixture(),controller=new AbortController(),svc=new CameraConfigurationService(f.db as never,f.vault as never,f.provider as never);let reads=0;
 const inspect=f.provider.inspect;f.provider.inspect=async()=>{reads++;return inspect()};
 const pending=svc.preview('a','credential','NTP',{ntp:{fromDhcp:true,servers:[]}},controller.signal),rejected=assert.rejects(pending,errorCode('CANCELLED'));
 controller.abort();f.credential();await rejected;assert.equal(reads,0);assert.equal(f.writes(),0);
});
test('unbound provider observations cannot create a preview',async()=>{
 const f=serviceFixture(),svc=new CameraConfigurationService(f.db as never,f.vault as never,f.provider as never);
 f.provider.writeBinding=()=>Object.freeze({});
 const pending=svc.preview('a','credential','NTP',{ntp:{fromDhcp:true,servers:[]}}),rejected=assert.rejects(pending,errorCode('PROVIDER_CHANGED'));
 f.credential();await rejected;assert.equal(f.writes(),0);
});
test('legacy arbitrary-endpoint GET reverification remains denied',async t=>{
 let calls=0;t.mock.method(globalThis,'fetch',async()=>{calls++;throw Error('MUST_NOT_TRANSMIT')});
 await assert.rejects(new TargetedCameraReverifier().verify(device(),'192.0.2.20'),denial);assert.equal(calls,0);
});
test('planning cancellation remains terminal when a provider ignores abort',async()=>{
 const f=serviceFixture(),b=device();b.id='b';b.anchor.macAddress='02:00:00:00:00:02';b.network.ipAddress='192.0.2.11';f.devices.push(b);
 const waiting=deferred<NetworkPreview>();let reads=0,writes=0;
 const svc=new BulkNetworkConfigurationService(f.db as never,f.vault as never,{preview:async()=>{reads++;return waiting.promise},apply:async()=>{writes++;throw Error('MUST_NOT_WRITE')}});
 const internal=svc as unknown as {batches:Map<string,unknown>;controllers:Map<string,unknown>;audit:()=>void};internal.audit=()=>{}; // Prevent persistent audit calls in this inert scenario.
 const pending=svc.createPlan({deviceIds:['a','b'],startIp:'192.0.2.20',prefixLength:24}),rejected=assert.rejects(pending,errorCode('CANCELLED'));
 const batchId=[...internal.batches.keys()][0];assert.ok(batchId);assert.equal(svc.cancel(batchId),true);
 waiting.resolve({planId:'synthetic',current:{ipAddress:'192.0.2.10',prefixLength:24}} as NetworkPreview);
 await rejected;assert.equal(svc.get(batchId).state,'CANCELLED');assert.equal(internal.controllers.size,0);assert.equal(reads,1);assert.equal(writes,0);
});
test('terminal retry creates a distinct denied plan and still requires confirmation',async()=>{
 const f=serviceFixture();f.vault.resolveCredentialMaterial=async()=>({username:'synthetic',password:'synthetic'});
 const svc=new CameraConfigurationService(f.db as never,f.vault as never,f.provider as never);
 const internal=svc as unknown as {bulk:Map<string,unknown>;bulkOwners:Map<string,symbol>;bulkProposals:Map<string,unknown>;bulkTargetStamps:Map<string,Map<string,string>>;auditBulk:()=>void};internal.auditBulk=()=>{};
 const proposal={ntp:{fromDhcp:true,servers:[]}},preview=await svc.preview('a','credential','NTP',proposal);
 internal.bulk.set('old',{batchId:'old',operation:'NTP',state:'PARTIAL_FAILURE',items:[{deviceId:'a',name:'a',state:'UNKNOWN',eligibility:'READY',errors:[],preview}],readyCount:1,blockedCount:0});
 internal.bulkOwners.set('old',f.db.getSessionGeneration());internal.bulkProposals.set('old',proposal);
 internal.bulkTargetStamps.set('old',new Map([['a',f.db.getCameraReadStamp('a')!]]));
 const next=await svc.retryBulk('old');assert.notEqual(next.batchId,'old');assert.notEqual(next.items[0].preview?.planId,preview.planId);
 assert.equal(next.state,'FAILED');assert.equal(next.readyCount,0);assert.equal(svc.getBulk('old')?.items[0].state,'UNKNOWN');
 await assert.rejects(svc.applyBulk(next.batchId,false),errorCode('CONFIRMATION_REQUIRED'));
 await assert.rejects(svc.applyBulk(next.batchId,true),errorCode('PLAN_NOT_READY'));assert.equal(f.writes(),0);
});
test('single-preview concurrent Apply has one claim and no writes',async()=>{
 const f=serviceFixture(),svc=new CameraConfigurationService(f.db as never,f.vault as never,f.provider as never);
 // Preview uses the same asynchronous credential resolver; settle it explicitly.
 const previewPromise=svc.preview('a','credential','NTP',{ntp:{fromDhcp:false,servers:['192.0.2.1']}});
 f.credential();const p=await previewPromise;
 const first=svc.apply(p.planId,true);
 await assert.rejects(svc.apply(p.planId,true),e=>Boolean(e&&typeof e==='object'&&'code'in e&&e.code==='PLAN_ALREADY_CLAIMED'));
 f.credential();await assert.rejects(first,denial);assert.equal(f.writes(),0);
});
test('cancel during credential await prevents all subsequent writes',async()=>{
 const f=serviceFixture(),svc=new CameraConfigurationService(f.db as never,f.vault as never,f.provider as never);
 const pending=svc.preview('a','credential','NTP',{ntp:{fromDhcp:false,servers:['192.0.2.1']}});
 f.credential();const p=await pending;
 const applying=svc.apply(p.planId,true);assert.equal(svc.cancel(p.planId),true);f.credential();
 await assert.rejects(applying,errorCode('CLAIM_NOT_ACTIVE'));assert.equal(f.writes(),0);
});
test('project change during Apply preflight denies',async()=>{
 const f=serviceFixture(),svc=new CameraConfigurationService(f.db as never,f.vault as never,f.provider as never);
 const pending=svc.preview('a','credential','NTP',{ntp:{fromDhcp:false,servers:['192.0.2.1']}});
 f.credential();const p=await pending;
 const applying=svc.apply(p.planId,true);f.changeOwner();f.credential();await assert.rejects(applying,errorCode('PROJECT_CHANGED'));assert.equal(f.writes(),0);
});
test('duplicate-only bulk selections deny before provider reads',async()=>{
 const f=serviceFixture(),svc=new CameraConfigurationService(f.db as never,f.vault as never,f.provider as never);
 await assert.rejects(svc.createBulkPlan(['a','a'],{},'NTP',{ntp:{fromDhcp:true,servers:[]}}),errorCode('SELECTION_REQUIRED'));
 const network=new BulkNetworkConfigurationService(f.db as never,f.vault as never,{preview:async()=>{throw Error('MUST_NOT_CALL')},apply:async()=>{throw Error('MUST_NOT_CALL')}});
 await assert.rejects(network.createPlan({deviceIds:['a','a'],startIp:'192.0.2.20',prefixLength:24}),errorCode('SELECTION_REQUIRED'));
 assert.equal(f.writes(),0);
});

test('network retry rejects a nonterminal batch before replanning',async()=>{
 const f=serviceFixture();
 const svc=new BulkNetworkConfigurationService(f.db as never,f.vault as never,{preview:async()=>{throw Error('MUST_NOT_CALL')},apply:async()=>{throw Error('MUST_NOT_CALL')}});
 // Test-only fault-state injection; not an application plan-admission path.
 const state=svc as unknown as {batches:Map<string,unknown>;owners:Map<string,symbol>};
 state.batches.set('old',{batchId:'old',state:'EXECUTING',items:[{deviceId:'a',state:'FAILED'}]});
 state.owners.set('old',f.db.getSessionGeneration());
 await assert.rejects(svc.retry('old'),e=>Boolean(e&&typeof e==='object'&&'code'in e&&e.code==='BATCH_NOT_TERMINAL'));
});
test('legacy uncertain result snapshots are preserved and detached',()=>{
 const f=serviceFixture(),svc=new BulkNetworkConfigurationService(f.db as never,f.vault as never,{preview:async()=>{throw Error('MUST_NOT_CALL')},apply:async()=>{throw Error('MUST_NOT_CALL')}});
 const state=svc as unknown as {batches:Map<string,unknown>};
 state.batches.set('legacy',{batchId:'legacy',state:'PARTIAL_FAILURE',items:[{deviceId:'a',state:'NEEDS_ATTENTION',verified:false,resultMessage:'synthetic uncertainty'}]});
 const first=svc.get('legacy');assert.equal(first.state,'PARTIAL_FAILURE');assert.equal(first.items[0].verified,false);
 first.items[0].verified=true;assert.equal(svc.get('legacy').items[0].verified,false);
});
test('even a fault-injected READY batch cannot invoke a single-camera write',async()=>{
 const f=serviceFixture();let calls=0;
 const svc=new BulkNetworkConfigurationService(f.db as never,f.vault as never,{preview:async()=>{throw Error('MUST_NOT_CALL')},apply:async()=>{calls++;return {state:'SUCCESS',verified:true,acknowledged:true}}});
 const state=svc as unknown as {batches:Map<string,unknown>;owners:Map<string,symbol>};
 state.batches.set('fault',{batchId:'fault',state:'READY',items:[]});state.owners.set('fault',f.db.getSessionGeneration());
 await assert.rejects(svc.execute('fault',true),denial);assert.equal(calls,0);
});
for(const changed of ['MAC','address','provider'] as const){
 test('configuration '+changed+' substitution during preflight permits zero writes',async()=>{
  const f=serviceFixture(),svc=new CameraConfigurationService(f.db as never,f.vault as never,f.provider as never);
  const pending=svc.preview('a','credential','NTP',{ntp:{fromDhcp:false,servers:['192.0.2.1']}});
  f.credential();const p=await pending;
  const applying=svc.apply(p.planId,true);
  if(changed==='MAC')f.devices[0].anchor.macAddress='02:00:00:00:00:02';
  if(changed==='address')f.devices[0].network.ipAddress='192.0.2.11';
  if(changed==='provider')f.provider.kind='OTHER';
  f.credential();await assert.rejects(applying,errorCode(changed==='provider'?'PLAN_CHANGED':'TARGET_CHANGED'));assert.equal(f.writes(),0);
 });
}

function staleReadFixture(){
 const db=new SiteProjectDatabase('ISOLATED_TEST');
 const a=device(),b=structuredClone(a);
 b.id='b';b.anchor.macAddress='02:00:00:00:00:02';b.anchor.serialNumber='b';
 b.network.ipAddress='192.0.2.11';b.network.xAddr='http://192.0.2.11/onvif';
 db.getDevices().push(a,b);
 const selected=db.getProject().devices.map(d=>d.cameraReadStamp!);
 const entered=deferred<void>(),credential=deferred<{username:string;password:string}>();
 const vault={hasCredential:()=>true,getAssociation:()=> 'saved',getCredential:()=>({label:'fixture'}),
  resolveCredentialMaterial:()=>{entered.resolve();return credential.promise}};
 const calls:string[]=[];
 const transport={
  async readCurrent(d:Device,endpoint:URL){calls.push(endpoint.href);return {interfaceToken:'eth0',ipAddress:d.network.ipAddress,prefixLength:24,dhcp:false}},
  async apply(){throw Error('Write boundary reached')}
 };
 const network=new CameraNetworkConfigurationService(db,vault as never,transport);
 const providerToken={};
 const provider:CameraConfigurationProvider={kind:'MOCK',writeBinding:()=>providerToken,
  async inspect(d){calls.push(d.network.xAddr!);return {inspectionToken:providerToken,
   capabilities:[{operation:'NTP',state:'SUPPORTED',detail:'fixture',editable:true}],values:{}}},
  async apply(){throw Error('Write boundary reached')},async verify(){return false}};
 const configuration=new CameraConfigurationService(db,vault as never,provider);
 const bulkNetwork=new BulkNetworkConfigurationService(db,vault as never,network);
 Object.assign(configuration,{auditBulk:()=>{}});
 Object.assign(bulkNetwork,{audit:()=>{}});
 const replace=(id:string)=>{
  const replacement=structuredClone(db.getDeviceById(id)!);
  replacement.id='replacement';replacement.anchor.macAddress='02:00:00:00:00:03';
  db.confirmProjectReplacement(id,replacement);
 };
 const release=()=>credential.resolve({username:'fixture',password:'fixture'});
 // DHCP previews bypass address probing. All transport and vault calls use fixtures.
 const buildNetwork=(targetStamps=selected)=>bulkNetwork.createPlan({
  deviceIds:['a','b'],targetStamps,startIp:'',prefixLength:24,dhcp:true});
 const buildConfiguration=(targetStamps=selected)=>configuration.createBulkPlan(
  ['a','b'],{},'NTP',{ntp:{fromDhcp:true,servers:[]}},false,targetStamps);
 return {db,selected,entered,release,calls,replace,network,buildNetwork,buildConfiguration};
}
for(const planner of ['buildNetwork','buildConfiguration'] as const){
 test(planner+' rejects a stale second selection before reading either target',async()=>{
  const f=staleReadFixture();f.replace('b');
  await assert.rejects(f[planner](),errorCode('TARGET_CHANGED'));
  assert.deepEqual(f.calls,[]);
 });
 test(planner+' keeps a later target bound while resolving an earlier credential',async()=>{
  const f=staleReadFixture(),pending=f[planner]();
  const result=pending.then(plan=>({plan}),error=>({error}));
  await Promise.race([f.entered.promise,result.then(()=>{throw Error('Planning settled before vault resolution')})]);f.replace('b');f.release();
  const observed=await result;
  if('plan' in observed)assert.ok(observed.plan.items.find(item=>item.deviceId==='b')?.errors.includes('TARGET_CHANGED'));
  else assert.ok(errorCode('TARGET_CHANGED')(observed.error));
  assert.deepEqual(f.calls,['http://192.0.2.10/onvif']);
 });
}
for(const change of ['replacement','project switch','endpoint change','cancellation'] as const){
 test('network read denies '+change+' during credential resolution with zero transmissions',async()=>{
  const f=staleReadFixture(),controller=new AbortController();
  const pending=f.network.readCurrent('a','saved',controller.signal,f.selected[0]);
  const rejected=assert.rejects(pending,errorCode(change==='project switch'?'PROJECT_CHANGED':change==='cancellation'?'CANCELLED':'TARGET_CHANGED'));
  await Promise.race([f.entered.promise,rejected.then(()=>{throw Error('Read settled before vault resolution')})]);
  if(change==='replacement')f.replace('a');
  if(change==='project switch')f.db.startQuickWork();
  if(change==='endpoint change')f.db.getDeviceById('a')!.network.xAddr='http://192.0.2.10/different';
  if(change==='cancellation')controller.abort();
  f.release();await rejected;
  assert.deepEqual(f.calls,[]);
 });
}

const interfaceReadReply='<s:Envelope><NetworkInterfaces token="eth0"><Address>192.0.2.10</Address><PrefixLength>24</PrefixLength></NetworkInterfaces></s:Envelope>';
const gatewayReadReply='<s:Envelope><IPv4Address>192.0.2.1</IPv4Address></s:Envelope>';

function recordingOnvifRead(afterInterfaces:()=>void=()=>{}){
 const db=new SiteProjectDatabase('ISOLATED_TEST');
 const selected=device();
 db.getDevices().push(selected);
 const transmissions:Array<{url:string;body:string}>=[];
 const fetchRead:typeof fetch=async(url,options)=>{
  const body=String(options?.body);
  transmissions.push({url:String(url),body});
  if(body.includes('<tds:GetNetworkInterfaces/>')){
   const response=new Response(interfaceReadReply);
   const readBody=response.text.bind(response);
   response.text=async()=>{
    const xml=await readBody();
    afterInterfaces();
    return xml;
   };
   return response;
  }
  return new Response(gatewayReadReply);
 };
 const vault={hasCredential:()=>true,resolveCredentialMaterial:async()=>({username:'synthetic',password:'synthetic'})};
 const service=new CameraNetworkConfigurationService(db,vault as never,new OnvifCameraConfigurationTransport(1000,fetchRead));
 return {db,selected,transmissions,service};
}

for(const change of ['same-IP peer','collision status'] as const){
 test('ONVIF denies the gateway transmission after '+change+' changes with the same stamp',async()=>{
  const fixture=recordingOnvifRead(()=>{
   if(change==='same-IP peer'){
    const peer=device();
    peer.id='peer';peer.anchor.macAddress='02:00:00:00:00:02';peer.anchor.serialNumber='peer';
    fixture.db.getDevices().push(peer);
   }else{
    fixture.selected.status='COLLISION';
   }
   assert.equal(fixture.db.getCameraReadStamp('a'),stamp);
  });
  const stamp=fixture.db.getCameraReadStamp('a');
  assert.ok(stamp);
  await assert.rejects(fixture.service.readCurrent('a','saved',undefined,stamp),errorCode('DUPLICATE_AMBIGUOUS'));
  assert.equal(fixture.transmissions.length,1);
  assert.equal(fixture.transmissions[0].url,'http://192.0.2.10/onvif');
  assert.match(fixture.transmissions[0].body,/<tds:GetNetworkInterfaces\/>/);
  assert.match(fixture.transmissions[0].body,/<wsse:Username>synthetic<\/wsse:Username>/);
  assert.ok(fixture.transmissions.every(({body})=>!body.includes('<tds:GetNetworkDefaultGateway/>')));
 });
}

test('existing isolated-duplicate authorization still counts one use per multi-request read',async()=>{
 const {db,selected,transmissions,service}=recordingOnvifRead();
 selected.status='COLLISION';
 const peer=device();
 peer.id='peer';peer.anchor.macAddress='02:00:00:00:00:02';peer.anchor.serialNumber='peer';peer.status='OFFLINE';
 db.getDevices().push(peer);
 service.authorizeIsolatedDuplicate('a');
 for(let read=0;read<3;read++){
  const current=await service.readCurrent('a','saved');
  assert.equal(current.gateway,'192.0.2.1');
 }
 await assert.rejects(service.readCurrent('a','saved'),errorCode('DUPLICATE_AMBIGUOUS'));
 assert.equal(transmissions.length,6);
 assert.equal(transmissions.filter(({body})=>body.includes('<tds:GetNetworkDefaultGateway/>')).length,3);
});

test('revoking isolated-duplicate authorization stops the next ONVIF transmission',async()=>{
 const fixture=recordingOnvifRead(()=>fixture.service.revokeDuplicateAuthorization('a'));
 fixture.selected.status='COLLISION';
 fixture.service.authorizeIsolatedDuplicate('a');
 await assert.rejects(fixture.service.readCurrent('a','saved'),errorCode('DUPLICATE_AMBIGUOUS'));
 assert.equal(fixture.transmissions.length,1);
 assert.match(fixture.transmissions[0].body,/<tds:GetNetworkInterfaces\/>/);
});
