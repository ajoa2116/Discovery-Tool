import {createHash} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {ConnectService} from '../core/connect/connect_service.ts';
import {InMemoryCredentialStore,OSCredentialVault} from '../core/storage/vault.ts';
import {CameraRequestLifetimes} from '../server/camera_request_lifetime.ts';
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
import {appStateDb} from '../core/storage/app_db.ts';
import {SiteProjectDatabase} from '../core/storage/project_db.ts';
import {CameraOperationGuard,bindCameraReadCredential} from '../core/network/camera_operation_guard.ts';
import {VendorCameraConfigurationProvider,PreferredCameraConfigurationProvider} from '../core/drivers/vendor_configuration_provider.ts';
import type {CameraConfigurationProvider} from '../core/network/camera_configuration_service.ts';
const errorCode=(value:string)=>(e:unknown)=>Boolean(e&&typeof e==='object'&&'code'in e&&e.code===value);
// Prepared only. Dependency top levels still require separate execution/confinement review.
const bindVendorFixture=()=>bindCameraReadCredential({username:'synthetic',password:'synthetic'},()=>{},
 {origin:'https://192.0.2.10',check:()=>{}});
const readRequest=(path='/ISAPI/System/deviceInfo'):DriverHttpRequest=>({url:new URL('https://192.0.2.10'+path),method:'GET',credential:bindVendorFixture(),timeoutMs:1000});
function vendorFixtureDevice(){
 const target=device();
 target.network={...target.network,port:443,xAddr:'https://192.0.2.10/onvif'};
 return target;
}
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
   if(calls.length===1){request.url.pathname='/axis-cgi/restart.cgi';request.method='POST';request.headers={'X-HTTP-Method-Override':'PUT'};request.credential={username:'replaced',password:'replaced'};return new Response('',{status:401,headers:{'www-authenticate':challenge}})}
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
 test(challenge.split(' ')[0]+' authenticated vendor retry denies a cross-origin redirect',async()=>{
  const request=readRequest(),approvedUrl=request.url.href;
  const calls:Array<{url:string;method:string|undefined;redirect:RequestRedirect|undefined;authorization:string|null}>=[];
  const transport=new BoundedFetchTransport((async(url,init)=>{
   calls.push({url:String(url),method:init?.method,redirect:init?.redirect,authorization:new Headers(init?.headers).get('Authorization')});
   return calls.length===1
    ?new Response('',{status:401,headers:{'www-authenticate':challenge}})
    :new Response('',{status:302,headers:{Location:'https://192.0.2.99/ISAPI/System/deviceInfo'}});
  }) as typeof fetch);
  await assert.rejects(transport.request(request),errorCode('REDIRECT_DENIED'));
  assert.deepEqual(calls.map(({url,method,redirect})=>({url,method,redirect})),[
   {url:approvedUrl,method:'GET',redirect:'manual'},
   {url:approvedUrl,method:'GET',redirect:'manual'},
  ]);
  assert.equal(calls[0].authorization,null);
  assert.ok(calls[1].authorization?.startsWith(challenge.split(' ')[0]+' '));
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
 const provider=new VendorCameraConfigurationProvider(new CameraDriverResolver([driver])),credential=bindVendorFixture();
 const old=provider.inspect(vendorFixtureDevice(),credential),oldRejected=assert.rejects(old,errorCode('PROVIDER_CHANGED'));
 const current=provider.inspect(vendorFixtureDevice(),credential),result={identity:{manufacturer:'Hikvision',serial:'a',macAddress:'02:00:00:00:00:01'},values:{}};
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
 let vaultCalls=0;
 const vaultSignals:Array<AbortSignal|undefined>=[];
 const vault={hasCredential:()=>true,getAssociation:()=> 'saved',getCredential:()=>({label:'fixture'}),
  resolveCredentialMaterial:(_id:string,signal?:AbortSignal)=>{vaultCalls++;vaultSignals.push(signal);entered.resolve();return credential.promise}};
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
 const buildConfiguration=(targetStamps=selected,signal?:AbortSignal)=>configuration.createBulkPlan(
  ['a','b'],{},'NTP',{ntp:{fromDhcp:true,servers:[]}},false,targetStamps,signal);
 const bulkBatchCount=()=> (configuration as unknown as {bulk:Map<string,unknown>}).bulk.size;
 return {db,selected,entered,release,calls,vaultCalls:()=>vaultCalls,vaultSignals:()=>vaultSignals,
  bulkBatchCount,replace,network,buildNetwork,buildConfiguration};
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

async function assertRestoredSelectionDenied(fixture:ReturnType<typeof staleReadFixture>){
 // Let any mistakenly admitted read settle so a regression fails instead of hanging on the fixture.
 fixture.release();
 await assert.rejects(fixture.network.readCurrent('a','saved',undefined,fixture.selected[0]),errorCode('TARGET_CHANGED'));
 await assert.rejects(fixture.buildNetwork(),errorCode('TARGET_CHANGED'));
 await assert.rejects(fixture.buildConfiguration(),errorCode('TARGET_CHANGED'));
 assert.equal(fixture.vaultCalls(),0);
 assert.deepEqual(fixture.calls,[]);
}

test('runtime discovery endpoint A -> B -> A cannot restore a selection or read plan',async()=>{
 const fixture=staleReadFixture();
 const original=structuredClone(fixture.db.getDeviceById('a')!);
 const revision=fixture.db.getTargetReplacementRevision('a');
 const changed=structuredClone(original);
 changed.network.xAddr='http://192.0.2.10/other-onvif';
 fixture.db.upsertDevice(changed,'DEVICE_ADDED',true);
 fixture.db.upsertDevice(original,'DEVICE_ADDED',true);
 assert.equal(fixture.db.getDeviceById('a')?.network.xAddr,original.network.xAddr);
 assert.ok(fixture.db.getTargetReplacementRevision('a')>=revision+2);
 await assertRestoredSelectionDenied(fixture);
});

test('discovery identity A -> B -> A cannot restore a selection with the same MAC and endpoint',async()=>{
 const fixture=staleReadFixture();
 const original=structuredClone(fixture.db.getDeviceById('a')!);
 const revision=fixture.db.getTargetReplacementRevision('a');
 fixture.db.upsertDevice({...original,anchor:{...original.anchor,serialNumber:'other-serial'}},'DEVICE_ADDED',true);
 fixture.db.upsertDevice(original,'DEVICE_ADDED',true);
 assert.equal(fixture.db.getDeviceById('a')?.anchor.serialNumber,original.anchor.serialNumber);
 assert.ok(fixture.db.getTargetReplacementRevision('a')>=revision+2);
 await assertRestoredSelectionDenied(fixture);
});

test('reverification restoring an endpoint changed by discovery preserves invalidation',async()=>{
 const fixture=staleReadFixture();
 const original=structuredClone(fixture.db.getDevices());
 const revision=fixture.db.getTargetReplacementRevision('a');
 const changed=structuredClone(original[0]);
 changed.network.ipAddress='192.0.2.20';
 changed.network.xAddr='http://192.0.2.20/onvif';
 fixture.db.upsertDevice(changed,'DEVICE_ADDED',true);
 fixture.db.applyReverification(original,[],true,false);
 assert.equal(fixture.db.getDeviceById('a')?.network.ipAddress,original[0].network.ipAddress);
 assert.ok(fixture.db.getTargetReplacementRevision('a')>=revision+2);
 assert.equal(fixture.db.getCameraReadStamp('b'),fixture.selected[1]);
 await assertRestoredSelectionDenied(fixture);
});

test('endpoint changes and restoration during vault resolution prevent the first transmission',async()=>{
 const fixture=staleReadFixture();
 const original=structuredClone(fixture.db.getDevices());
 const pending=fixture.network.readCurrent('a','saved',undefined,fixture.selected[0]);
 const rejected=assert.rejects(pending,errorCode('TARGET_CHANGED'));
 await Promise.race([fixture.entered.promise,rejected.then(()=>{throw Error('Read settled before vault resolution')})]);
 const changed=structuredClone(original);
 changed[0].network.xAddr='http://192.0.2.10/other-onvif';
 fixture.db.applyReverification(changed,[],true,false);
 fixture.db.applyReverification(original,[],true,false);
 fixture.release();
 await rejected;
 assert.equal(fixture.vaultCalls(),1);
 assert.deepEqual(fixture.calls,[]);
});

test('technician and observation metadata leave the target revision and selection intact',()=>{
 const fixture=staleReadFixture();
 const revision=fixture.db.getTargetReplacementRevision('a');
 fixture.db.updateDeviceTechnicianFields('a',{name:'North camera',notes:'Technician note'});
 const observed=structuredClone(fixture.db.getDeviceById('a')!);
 observed.lastSeenAt='2026-11-27T12:00:00.000Z';
 observed.anchor.firmwareVersion='fixture-version';
 fixture.db.upsertDevice(observed,'DEVICE_ADDED',true);
 fixture.db.applyReverification(structuredClone(fixture.db.getDevices()),[],false,false);
 assert.equal(fixture.db.getTargetReplacementRevision('a'),revision);
 assert.equal(fixture.db.getCameraReadStamp('a'),fixture.selected[0]);
});

class FixtureCameraResponse extends EventEmitter {
 destroyed=false;
 writableFinished=false;
 disconnect(){this.destroyed=true;this.emit('close')}
}

test('settling an overlapping same-device request leaves the other controller registered',()=>{
 const lifetimes=new CameraRequestLifetimes();
 const firstResponse=new FixtureCameraResponse(),secondResponse=new FixtureCameraResponse();
 const first=lifetimes.start(firstResponse,'a'),second=lifetimes.start(secondResponse,'a');
 first.finish();
 firstResponse.disconnect();
 assert.equal(first.signal.aborted,false);
 assert.equal(lifetimes.size,1);
 secondResponse.disconnect();
 assert.equal(second.signal.aborted,true);
 second.finish();
 assert.equal(lifetimes.size,0);
});

test('disconnect cancels only its own overlapping camera read before credentialed transmission',async()=>{
 const f=staleReadFixture(),lifetimes=new CameraRequestLifetimes();
 const firstResponse=new FixtureCameraResponse(),secondResponse=new FixtureCameraResponse();
 const first=lifetimes.start(firstResponse,'a'),second=lifetimes.start(secondResponse,'a');
 const firstRead=f.network.readCurrent('a','saved',first.signal,f.selected[0]);
 const firstRejected=assert.rejects(firstRead,errorCode('CANCELLED'));
 const secondRead=f.network.readCurrent('a','saved',second.signal,f.selected[0]);
 assert.equal(f.vaultCalls(),2);
 firstResponse.disconnect();
 assert.equal(second.signal.aborted,false);
 f.release();
 await firstRejected;
 await secondRead;
 first.finish();second.finish();
 assert.deepEqual(f.calls,['http://192.0.2.10/onvif']);
 assert.deepEqual(f.vaultSignals(),[first.signal,second.signal]);
});

test('project switch during bulk credential resolution prevents all transmissions and batch creation',async()=>{
 const f=staleReadFixture();
 const pending=f.buildConfiguration(),rejected=assert.rejects(pending,errorCode('PROJECT_CHANGED'));
 await Promise.race([f.entered.promise,rejected.then(()=>{throw Error('Planning settled before vault resolution')})]);
 f.db.startQuickWork();
 f.release();await rejected;
 assert.equal(f.vaultCalls(),1);
 assert.deepEqual(f.calls,[]);
 assert.equal(f.bulkBatchCount(),0);
});

test('bulk planning with an already closed response denies before the vault or batch creation',async()=>{
 const f=staleReadFixture(),lifetimes=new CameraRequestLifetimes(),response=new FixtureCameraResponse();
 response.disconnect();
 const request=lifetimes.start(response);
 f.release();
 await assert.rejects(f.buildConfiguration(undefined,request.signal),errorCode('CANCELLED'));
 request.finish();
 assert.equal(f.vaultCalls(),0);
 assert.deepEqual(f.calls,[]);
 assert.equal(f.bulkBatchCount(),0);
});

test('closing bulk planning propagates a dropped response before a batch ID exists',async()=>{
 const f=staleReadFixture(),lifetimes=new CameraRequestLifetimes(),response=new FixtureCameraResponse();
 const browserRequest=new AbortController();
 browserRequest.signal.addEventListener('abort',()=>response.disconnect(),{once:true});
 const request=lifetimes.start(response);
 const pending=f.buildConfiguration(undefined,request.signal);
 const rejected=assert.rejects(pending,errorCode('CANCELLED'));
 await Promise.race([f.entered.promise,rejected.then(()=>{throw Error('Planning settled before vault resolution')})]);
 browserRequest.abort();
 assert.equal(request.signal.aborted,true);
 assert.deepEqual(f.vaultSignals(),[request.signal]);
 f.release();await rejected;
 request.finish();
 assert.equal(f.vaultCalls(),1);
 assert.deepEqual(f.calls,[]);
 assert.equal(f.bulkBatchCount(),0);
});

for(const challenge of ['Basic realm="synthetic"','Digest realm="synthetic", nonce="fixture", qop="auth"']){
 test('bulk cancellation between '+challenge.split(' ')[0]+' challenge and retry prevents further transmissions',async()=>{
  const f=staleReadFixture(),lifetimes=new CameraRequestLifetimes(),response=new FixtureCameraResponse();
  const request=lifetimes.start(response);
  f.db.upsertDevice(vendorFixtureDevice(),'DEVICE_ADDED',true);
  const selected=f.db.getProject().devices.map(d=>d.cameraReadStamp!);
  const binding={};
  const transmissions:Array<{url:string;authorization:string|null}>=[];
  const transport=new BoundedFetchTransport(async(url,options)=>{
   transmissions.push({url:String(url),authorization:new Headers(options?.headers).get('Authorization')});
   const challengeResponse=new Response('',{status:401,headers:{'www-authenticate':challenge}});
   const readBody=challengeResponse.text.bind(challengeResponse);
   challengeResponse.text=async()=>{
    const body=await readBody();
    response.disconnect();
    return body;
   };
   return challengeResponse;
  });
  const vendor=new VendorCameraConfigurationProvider(new CameraDriverResolver([new HikvisionIsapiDriver(transport)]));
  const vault={hasCredential:()=>true,getAssociation:()=> 'saved',getVendorReadBinding:()=>binding,
   resolveCredentialMaterial:async(_id:string,signal?:AbortSignal)=>{
    assert.equal(signal,request.signal);
    return {username:'fixture',password:'fixture'};
   }};
  const service=new CameraConfigurationService(f.db,vault as never,vendor);
  await assert.rejects(service.createBulkPlan(['a','b'],{},'NTP',{ntp:{fromDhcp:true,servers:[]}},false,selected,request.signal),errorCode('CANCELLED'));
  request.finish();
  assert.deepEqual(transmissions,[{url:'https://192.0.2.10/ISAPI/System/deviceInfo',authorization:null}]);
 });
}

function applyOwnershipFixture(){
 const db=new SiteProjectDatabase('ISOLATED_TEST');
 const origin=db.createNewProject('Origin');
 const a=device(),b=structuredClone(a);
 b.id='b';b.anchor.macAddress='02:00:00:00:00:02';b.anchor.serialNumber='b';
 b.network.ipAddress='192.0.2.11';b.network.xAddr='http://192.0.2.11/onvif';
 db.upsertDevice(a);db.upsertDevice(b);
 let vaultCalls=0,writes=0,holdCredential=false;
 const entered=deferred<void>(),material=deferred<{username:string;password:string}>();
 const credential={username:'fixture',password:'fixture'};
 const vault={hasCredential:()=>true,getCredential:()=>({label:'fixture'}),async resolveCredentialMaterial(){
  vaultCalls++;
  if(!holdCredential)return credential;
  entered.resolve();
  return material.promise;
 }};
 const transport={
  async readCurrent(d:Device){return {interfaceToken:'eth0',ipAddress:d.network.ipAddress,prefixLength:24,dhcp:true}},
  async apply(){writes++;return {acknowledged:true}},
 };
 const token={};
 const provider:CameraConfigurationProvider={kind:'MOCK',writeBinding:()=>token,async inspect(){
  return {inspectionToken:token,capabilities:[{operation:'NTP',state:'SUPPORTED',detail:'fixture',editable:true}],values:{}};
 },async apply(){writes++},async verify(){return false}};
 const network=new CameraNetworkConfigurationService(db,vault as never,transport);
 const configuration=new CameraConfigurationService(db,vault as never,provider);
 const networkPlan=()=>network.preview('b','fixture',{ipAddress:'192.0.2.11',prefixLength:24,dhcp:true});
 const configurationPlan=()=>configuration.preview('b','fixture','NTP',{ntp:{fromDhcp:true,servers:[]}});
 return {db,a,b,origin,entered,network,configuration,networkPlan,configurationPlan,
  hold:()=>{holdCredential=true},release:()=>material.resolve(credential),vaultCalls:()=>vaultCalls,writes:()=>writes};
}

for(const kind of ['network','configuration'] as const){
 test(kind+' rejects a plan for B on the A route without consuming the plan',async t=>{
  t.mock.method(appStateDb,'logAudit',()=>{});
  const f=applyOwnershipFixture(),plan=await f[kind==='network'?'networkPlan':'configurationPlan']();
  const service=f[kind],before=f.vaultCalls();
  await assert.rejects(service.applyForDevice('a',plan.planId,true),errorCode('PLAN_DEVICE_MISMATCH'));
  assert.equal(f.vaultCalls(),before);
  assert.equal(f.writes(),0);
  // Correctly routed reuse reaches the existing deny fence exactly once.
  await assert.rejects(service.applyForDevice('b',plan.planId,true),denial);
  assert.equal(f.vaultCalls(),before+1);
  await assert.rejects(service.applyForDevice('b',plan.planId,true),errorCode('PREVIEW_REQUIRED'));
  assert.equal(f.writes(),0);
 });
}

for(const change of ['different project','reopened project','cancellation','target invalidation'] as const){
 test('network Apply denies '+change+' during credential resolution with session-owned history only',async t=>{
  const audit:Array<Parameters<typeof appStateDb.logAudit>[0]>=[];
  t.mock.method(appStateDb,'logAudit',(entry:Parameters<typeof appStateDb.logAudit>[0])=>audit.push(entry));
  const f=applyOwnershipFixture(),plan=await f.networkPlan();
  const originalBundle=f.db.exportProjectJson();
  f.hold();
  const applying=f.network.applyForDevice('b',plan.planId,true);
  const switched=change==='different project'||change==='reopened project';
  const rejected=assert.rejects(applying,errorCode(switched?'PROJECT_CHANGED':
   change==='cancellation'?'CLAIM_NOT_ACTIVE':'TARGET_CHANGED'));
  await Promise.race([f.entered.promise,rejected.then(()=>{throw Error('Apply settled before vault resolution')})]);
  if(change==='different project'){
   f.db.createNewProject('Other');
   f.db.upsertDevice(structuredClone(f.b));
  }
  if(change==='reopened project'){
   f.db.importProjectJson(originalBundle);
   assert.equal(f.db.getProject().id,f.origin.id);
  }
  if(change==='cancellation')assert.equal(f.network.cancel('b'),true);
  if(change==='target invalidation'){
   const changed=structuredClone(f.db.getDeviceById('b')!);
   changed.network.xAddr='http://192.0.2.11/changed';
   f.db.upsertDevice(changed,'DEVICE_ADDED',true);
  }
  const before=f.db.getProject().auditLogs;
  f.release();
  await rejected;
  const after=f.db.getProject().auditLogs;
  if(switched){
   assert.deepEqual(after,before);
   assert.equal(f.network.state('b'),'IDLE');
   assert.equal(f.network.hasActiveOperation(),false);
  }
  else{
   assert.equal(after.length,before.length+1);
   assert.equal(after.filter(entry=>entry.deviceId==='b').length,before.filter(entry=>entry.deviceId==='b').length+1);
  }
  assert.equal(f.writes(),0);
  assert.equal(audit.length,1);
  assert.equal(audit[0].details?.projectId,f.origin.id);
  assert.equal(audit[0].details?.result,'DENIED_BEFORE_EFFECT');
  await assert.rejects(f.network.applyForDevice('b',plan.planId,true),errorCode('PREVIEW_REQUIRED'));
 });
}

test('vendor transport rejects an unapproved IP, port, scheme, or missing binding before fetch',async()=>{
 const transport=new BoundedFetchTransport(async()=>{assert.fail('Unauthorized vendor transport was reached')});
 for(const location of ['https://192.0.2.99','https://192.0.2.10:8443','http://192.0.2.10']){
  const request=readRequest();
  request.url=new URL(location+request.url.pathname);
  await assert.rejects(transport.request(request),errorCode('VENDOR_DESTINATION_NOT_AUTHORIZED'));
 }
 const request=readRequest();
 request.credential={username:'fixture',password:'fixture'};
 await assert.rejects(transport.request(request),errorCode('VENDOR_DESTINATION_NOT_AUTHORIZED'));
});

async function vendorTrustFixture(fetchRead:typeof fetch){
 const db=new SiteProjectDatabase('ISOLATED_TEST'),target=vendorFixtureDevice();
 db.upsertDevice(target);
 const store=new InMemoryCredentialStore(),vault=new OSCredentialVault(store);
 const saved=await vault.saveCredential({label:'fixture',username:'fixture',password:'fixture'});
 const connect=new ConnectService(db,undefined,vault);
 const driver=new HikvisionIsapiDriver(new BoundedFetchTransport(fetchRead));
 const provider=new VendorCameraConfigurationProvider(new CameraDriverResolver([driver]));
 const configuration=new CameraConfigurationService(db,vault,provider);
 const stamp=db.getCameraReadStamp(target.id)!;
 const inspect=(targetStamp:unknown=stamp)=>configuration.inspect(target.id,saved.id,undefined,targetStamp);
 const authorize=()=>connect.associateCredential(target.id,saved.id,stamp);
 return {db,target,store,vault,connect,saved,stamp,inspect,authorize,configuration};
}

test('vendor credentials require approval of the exact current selection and credential reference',async()=>{
 let transmissions=0;
 const f=await vendorTrustFixture(async()=>{transmissions++;return new Response('')});
 f.connect.associateCredential('a',f.saved.id);
 await assert.rejects(f.inspect(),errorCode('VENDOR_DESTINATION_NOT_AUTHORIZED'));
 f.authorize();
 const unrelated=await f.vault.saveCredential({label:'other',username:'other',password:'other'});
 await assert.rejects(f.configuration.inspect('a',unrelated.id,undefined,f.stamp),errorCode('VENDOR_DESTINATION_NOT_AUTHORIZED'));
 await assert.rejects(f.inspect('old-selection'),errorCode('VENDOR_DESTINATION_NOT_AUTHORIZED'));
 const updated=structuredClone(f.db.getDeviceById('a')!);
 updated.network.xAddr='https://192.0.2.10/changed';
 f.db.upsertDevice(updated,'DEVICE_ADDED',true);
 assert.throws(f.authorize,errorCode('VENDOR_DESTINATION_NOT_AUTHORIZED'));
 await assert.rejects(f.inspect(f.db.getCameraReadStamp('a')),errorCode('VENDOR_DESTINATION_NOT_AUTHORIZED'));
 assert.equal(transmissions,0);
});

for(const change of ['endpoint','same-IP peer','collision status','project switch','replacement'] as const){
 test('vendor '+change+' during vault resolution permits zero transmissions',async()=>{
  let transmissions=0;
  const f=await vendorTrustFixture(async()=>{transmissions++;return new Response('')});
  f.authorize();
  const entered=deferred<void>(),material=deferred<string>();
  f.store.resolveSecret=async()=>{entered.resolve();return material.promise};
  const pending=f.inspect(),code=change==='same-IP peer'||change==='collision status'?'DUPLICATE_AMBIGUOUS':'TARGET_CHANGED';
  const rejected=assert.rejects(pending,errorCode(code));
  await Promise.race([entered.promise,rejected.then(()=>{throw Error('Inspection settled before vault resolution')})]);
  const current=f.db.getDeviceById('a')!;
  if(change==='endpoint'){
   const edited=structuredClone(current);
   edited.network.xAddr='https://192.0.2.10/new-onvif';
   f.db.upsertDevice(edited,'DEVICE_ADDED',true);
  }
  if(change==='same-IP peer'){
   const peer=structuredClone(current);
   peer.id='peer';peer.anchor.macAddress='02:00:00:00:00:02';peer.anchor.serialNumber='peer';
   f.db.getDevices().push(peer);
  }
  if(change==='collision status')current.status='COLLISION';
  if(change==='project switch')f.db.createNewProject('Other');
  if(change==='replacement'){
   const replacement=structuredClone(current);
   replacement.id='replacement';replacement.anchor.macAddress='02:00:00:00:00:02';
   f.db.confirmProjectReplacement('a',replacement);
  }
  material.resolve('fixture');
  await rejected;
  assert.equal(transmissions,0);
 });
}

test('an approved vendor response without MAC and serial cannot establish physical identity or enrich the row',async()=>{
 const f=await vendorTrustFixture(async()=>new Response('<DeviceInfo><manufacturer>Hikvision</manufacturer><model>Unverified</model></DeviceInfo>'));
 f.authorize();
 const before=structuredClone(f.db.getDeviceById('a')!.anchor);
 await assert.rejects(f.inspect(),errorCode('INSUFFICIENT_IDENTITY'));
 assert.deepEqual(f.db.getDeviceById('a')!.anchor,before);
});

test('vendor challenge cannot use credentials after the destination becomes ambiguous',async()=>{
 const authorization:Array<string|null>=[];
 const f=await vendorTrustFixture(async(_url,options)=>{
  authorization.push(new Headers(options?.headers).get('Authorization'));
  const response=new Response('',{status:401,headers:{'www-authenticate':'Basic realm="fixture"'}});
  const readBody=response.text.bind(response);
  response.text=async()=>{
   const result=await readBody();
   f.db.getDeviceById('a')!.status='COLLISION';
   return result;
  };
  return response;
 });
 f.authorize();
 await assert.rejects(f.inspect(),errorCode('DUPLICATE_AMBIGUOUS'));
 assert.deepEqual(authorization,[null]);
});
