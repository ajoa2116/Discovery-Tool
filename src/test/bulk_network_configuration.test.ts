import{BulkNetworkConfigurationService}from'../core/engine/bulk_reip.ts';
import{CameraNetworkError,NetworkPreview,NetworkTarget}from'../core/network/camera_network_service.ts';
import{appStateDb}from'../core/storage/app_db.ts';
import{SiteProjectDatabase}from'../core/storage/project_db.ts';
import{InMemoryCredentialStore,OSCredentialVault}from'../core/storage/vault.ts';
import{Device}from'../types/index.ts';

const camera=(id:string,ip:string,status:Device['status']='ONLINE'):Device=>({id,anchor:{macAddress:`00:40:8c:00:00:${id.slice(-2).padStart(2,'0')}`,onvifEndpointUuid:`uuid-${id}`,serialNumber:`serial-${id}`,vendor:'Axis',model:'P3265'},network:{ipAddress:ip,subnetMask:'255.255.255.0',gateway:'192.168.1.1',port:80,protocol:'ONVIF',xAddr:`http://${ip}/onvif/device_service`,ipAddressHistory:[ip]},status,discoveredPhase:3,firstSeenAt:new Date().toISOString(),lastSeenAt:new Date().toISOString(),technician:{name:`Camera ${id}`,notes:'Preserve'}});
class FakeSingleService{
  previews=new Map<string,{deviceId:string;target:NetworkTarget}>();writes=0;
  async preview(deviceId:string,credentialId:string,target:NetworkTarget){if(deviceId==='unsupported')throw new CameraNetworkError('Unsupported ONVIF network operation.','UNSUPPORTED');if(!credentialId)throw new CameraNetworkError('Credential missing.','CREDENTIAL_NOT_FOUND');const last=Number(target.ipAddress.split('.').at(-1));if(!target.dhcp&&[0,1,2,3,4,5,6,255].includes(last))throw new CameraNetworkError('Target has positive conflict evidence.','IP_CONFLICT');const planId=`single-${deviceId}-${target.ipAddress}`;this.previews.set(planId,{deviceId,target});return{planId,state:'READY_FOR_CONFIRMATION',deviceId,identity:{},current:{interfaceToken:'eth0',ipAddress:deviceId==='one'?'192.168.1.20':'192.168.1.21',prefixLength:24,dhcp:false,gateway:'192.168.1.1'},proposed:target,credentialId,protocol:'ONVIF',expectedEffect:'temporary',warning:'No automatic Pair',pcNetworkChange:false,createdAt:new Date().toISOString()}as NetworkPreview}
  async apply():Promise<never>{this.writes++;throw new Error('Unexpected single-camera write dispatch');}
}

async function run(){let passed=0,failed=0;const check=(value:unknown,name:string)=>{if(value){console.log(`  PASS: ${name}`);passed++}else{console.error(`  FAIL: ${name}`);failed++}};
  const db=new SiteProjectDatabase();db.createNewProject('Bulk');for(const d of [camera('one','192.168.1.20'),camera('two','192.168.1.21'),camera('three','192.168.1.22'),camera('duplicate','192.168.1.30','COLLISION'),camera('unsupported','192.168.1.31'),camera('missing','192.168.1.32')])db.upsertDevice(d);
  const vault=new OSCredentialVault(new InMemoryCredentialStore());for(const id of ['one','two','three','duplicate','unsupported']){const ref=await vault.saveCredential({label:`Credential ${id}`,username:'tech',password:'fixture-secret',deviceIdentity:id});check(vault.getAssociation(id)===ref.id,`credential associated with stable ID ${id}`)}
  const fake=new FakeSingleService(),service=new BulkNetworkConfigurationService(db,vault,fake,2,32);const plan=await service.createPlan({deviceIds:['one','two','three','duplicate','unsupported','missing'],startIp:'192.168.1.0',prefixLength:24,gateway:'192.168.1.1'});
  check(plan.items.length===6,'multi-select planning retains every selected device');check(plan.items.every((x,i)=>x.deviceId===['one','two','three','duplicate','unsupported','missing'][i]),'plan uses stable device IDs and preserves order');check(plan.items.find(x=>x.deviceId==='duplicate')?.errors.includes('Duplicate IP must be resolved first'),'duplicate-IP device is visibly blocked');check(plan.items.find(x=>x.deviceId==='unsupported')?.errors.some(x=>x.includes('Unsupported')),'unsupported transport is blocked');check(plan.items.find(x=>x.deviceId==='missing')?.errors.some(x=>x.includes('credential')),'the device without a credential reports its specific blocker');
  const previewed=plan.items.filter(item=>item.targetIp!=='');
  check(previewed.map(item=>item.deviceId).join(',')==='one,two,three'&&fake.previews.size===3,'the three successfully previewed devices retain their proposed targets');
  const targets=previewed.map(item=>item.targetIp);
  check(new Set(targets).size===targets.length,'target assignment is unique');
  check(targets[0]==='192.168.1.7','bounded allocation skips network, gateway, local, discovered, collision, neighbor, and occupied addresses');
  check(targets.every(ip=>!['192.168.1.0','192.168.1.1','192.168.1.2','192.168.1.3','192.168.1.4','192.168.1.5','192.168.1.6','192.168.1.255'].includes(ip)),'unsafe target evidence is avoided');
  check(previewed.every(item=>item.eligibility==='BLOCKED'&&item.validation==='BLOCKED'),'successful previews remain blocked for writes');
  check(previewed.every(item=>item.errors.some(error=>error.startsWith('FRESH_AUTHENTICATED_MAC_UNAVAILABLE:'))),'successful previews report missing fresh authenticated MAC evidence');
  check(plan.state==='FAILED'&&plan.readyCount===0&&plan.blockedCount===6,'zero ready devices leave the batch failed');
  check(plan.estimatedOperationCount===0,'failed planning schedules no apply or verification work');
  check(!JSON.stringify(plan).includes('fixture-secret'),'plan contains credential metadata but no secret');
  let confirmation=false;try{await service.execute(plan.batchId,false)}catch(e){confirmation=(e as CameraNetworkError).code==='CONFIRMATION_REQUIRED'}check(confirmation,'explicit confirmation is required');check(fake.writes===0,'no camera write occurs before confirmation');
  let executionDenied=false;
  try{await service.execute(plan.batchId,true)}catch(error){executionDenied=error instanceof CameraNetworkError&&error.code==='PLAN_NOT_READY';if(!executionDenied)throw error}
  check(executionDenied,'explicit confirmation cannot execute a batch with zero ready devices');
  const denied=service.get(plan.batchId);
  const wasConfirmed=appStateDb.getAuditLogs().some(log=>log.details?.batchId===plan.batchId&&log.details?.event==='TECHNICIAN_CONFIRMED');
  check(denied.state==='FAILED'&&denied.confirmedAt===undefined&&!wasConfirmed,'the batch never transitions to CONFIRMED');
  check(fake.writes===0,'failed planning and confirmed execution dispatch zero mocked camera writes');
  let retryDenied=false;
  try{await service.retry(plan.batchId)}catch(error){retryDenied=error instanceof CameraNetworkError&&error.code==='NOTHING_TO_RETRY';if(!retryDenied)throw error}
  check(retryDenied,'a batch denied in planning has no failed writes to retry');
  check(!service.cancel(plan.batchId),'the failed batch is already terminal');
  const duplicateTargets=await service.createPlan({deviceIds:['one','two'],startIp:'192.168.1.7',prefixLength:24,gateway:'192.168.1.1',manualTargets:{one:'192.168.1.9',two:'192.168.1.9'}});check(duplicateTargets.items[0].targetIp==='192.168.1.9'&&duplicateTargets.items[1].errors.includes('Duplicate target IP in batch'),'duplicate manual target is rejected');const badManual=await service.createPlan({deviceIds:['one','two'],startIp:'192.168.1.7',prefixLength:24,gateway:'192.168.1.1',manualTargets:{one:'192.168.1.1',two:'192.168.1.10'}});check(badManual.items[0].errors.includes('Target has positive conflict evidence.'),'manual override receives full conflict validation');
  const scarce=new BulkNetworkConfigurationService(db,vault,new FakeSingleService(),1,2);const insufficient=await scarce.createPlan({deviceIds:['one','two'],startIp:'192.168.1.0',prefixLength:24,gateway:'192.168.1.1'});check(insufficient.readyCount===0&&insufficient.items.every(x=>x.errors.some(e=>e.includes('bounded'))),'insufficient bounded candidates block the plan');
  check(db.getSession().mode==='PROJECT'&&db.getSession().dirty,'fixture project changes remain project-owned and dirty');check(!db.exportProjectJson().includes('fixture-secret'),'project export stays secret-free');check(!JSON.stringify(db.getProject().auditLogs).includes('fixture-secret'),'project audit stays secret-free');check(!('adapters' in service),'bulk service exposes no Windows adapter mutation or automatic Pair path');
  console.log(`\nBulk network configuration summary: ${passed} passed, ${failed} failed`);if(failed)process.exit(1)
}run().catch(error=>{console.error(error);process.exit(1)});
