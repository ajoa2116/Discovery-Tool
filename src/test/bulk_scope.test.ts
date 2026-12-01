import{rejects}from'node:assert/strict';
import{readFileSync}from'node:fs';
import{CameraConfigurationError,CameraConfigurationProvider,CameraConfigurationService,CameraDeviceValues}from'../core/network/camera_configuration_service.ts';
import{SiteProjectDatabase}from'../core/storage/project_db.ts';
import{InMemoryCredentialStore,OSCredentialVault}from'../core/storage/vault.ts';
import{V1_BULK_CAPABILITIES,BULK_EXECUTABLE_CONFIG_OPERATIONS}from'../shared/bulk_capabilities.ts';
import{CameraCapability,CameraConfigurationOperation}from'../shared/camera_configuration.ts';
import{Device}from'../types/index.ts';
import{appStateDb}from'../core/storage/app_db.ts';

const now='2026-09-05T12:00:00.000Z';
const camera=(id:string,ip:string,mac:string):Device=>({id,anchor:{macAddress:mac,onvifEndpointUuid:`uuid-${id}`,serialNumber:`serial-${id}`,vendor:'Axis',model:'P3265'},network:{ipAddress:ip,subnetMask:'255.255.255.0',gateway:'192.168.1.1',port:80,protocol:'ONVIF',xAddr:`http://${ip}/onvif/device_service`,ipAddressHistory:[ip]},status:'ONLINE',discoveredPhase:3,firstSeenAt:now,lastSeenAt:now,technician:{name:`Local ${id}`},configuredState:{inferred:false}});
const capability=(operation:CameraConfigurationOperation,editable=true):CameraCapability=>({operation,state:editable?'SUPPORTED':'UNSUPPORTED',detail:editable?'Authenticated provider support':'Camera does not support this operation.',editable});
class MixedProvider implements CameraConfigurationProvider {
  readonly kind='ONVIF' as const;
  readonly reads:string[]=[];
  writes=0;
  private readonly inspections=new Map<string,object>();
  writeBinding(deviceId:string){return this.inspections.get(deviceId)}
  async inspect(device:Device,credential:{username:string;password:string}){
    if(!credential.username||!credential.password)throw new CameraConfigurationError('A saved credential is required.','UNAUTHORIZED');
    this.reads.push(device.id);
    const inspectionToken=Object.freeze({});
    this.inspections.set(device.id,inspectionToken);
    const operations:CameraConfigurationOperation[]=['DEVICE_NAME','NTP','TIME_ZONE','REBOOT'];
    const capabilities=operations.map(operation=>capability(operation,device.id!=='cam-6'||operation!=='NTP'));
    const values:CameraDeviceValues={deviceName:device.id,ntp:{fromDhcp:true,servers:[]},timeZone:'UTC'};
    return{inspectionToken,capabilities,values};
  }
  async apply():Promise<never>{this.writes++;throw new Error('Unexpected camera write dispatch')}
  async verify():Promise<never>{throw new Error('Unexpected post-write verification')}
}

async function run(){let passed=0,failed=0;const a=(v:unknown,n:string)=>{if(v){passed++;console.log(`  PASS: ${n}`)}else{failed++;console.error(`  FAIL: ${n}`)}};
const classifications=Object.fromEntries(V1_BULK_CAPABILITIES.map(x=>[x.id,x.classification]));a(V1_BULK_CAPABILITIES.length===10,'capability matrix covers every V1 bulk candidate');a(classifications.NETWORK_IP==='PRODUCTION_READY'&&classifications.SUBNET_MASK==='PRODUCTION_READY'&&classifications.GATEWAY==='PRODUCTION_READY'&&classifications.DEVICE_NAME==='IMPLEMENTABLE_EXISTING_PROVIDER','network fields and physical name classifications are deterministic');a(classifications.ONVIF_ENABLE==='PROVIDER_HARDWARE_DEPENDENT'&&classifications.PASSWORD==='PROVIDER_HARDWARE_DEPENDENT','high-risk capabilities are formally narrowed');a(classifications.REPORT_SELECTED==='NOT_BULK_CONFIGURATION','report selection remains outside physical configuration');a(BULK_EXECUTABLE_CONFIG_OPERATIONS.join(',')==='DEVICE_NAME,NTP,TIME_ZONE,REBOOT','the bulk planning operation list stays bounded');a(V1_BULK_CAPABILITIES.every(x=>typeof x.reason==='string'&&x.reason.length>10),'every capability has a technician-explainable contract');
const ui=readFileSync(new URL('../ui/components/BulkDeviceConfigurationModal.tsx',import.meta.url),'utf8');a(ui.includes('BULK_EXECUTABLE_CONFIG_OPERATIONS')&&!ui.includes('<option value="PASSWORD"')&&!ui.includes('<option value="ONVIF_ENABLE"'),'UI consumes the bulk planning operation list');a(ui.includes('Physical camera hostname')&&V1_BULK_CAPABILITIES.some(x=>x.id==='DEVICE_NAME'&&x.reason.includes('technician-local Name')),'physical camera name is distinguished from local metadata');
const db=new SiteProjectDatabase();db.createNewProject('Bulk Scope');const ids=Array.from({length:10},(_,i)=>`cam-${i+1}`);for(let i=0;i<10;i++)db.upsertDevice(camera(ids[i],`192.168.1.${20+i}`,`00:40:8c:00:00:${String(i+1).padStart(2,'0')}`));db.upsertDevice({...db.getDeviceById('cam-7')!,network:{...db.getDeviceById('cam-7')!.network,ipAddress:'192.168.1.220',ipAddressHistory:['192.168.1.26','192.168.1.220']}});db.upsertDevice({...db.getDeviceById('cam-8')!,reachability:{subnetClassification:'DIFFERENT_SUBNET'}});db.upsertDevice({...db.getDeviceById('cam-9')!,network:{...db.getDeviceById('cam-9')!.network,ipAddress:'192.168.1.250'}});db.upsertDevice({...db.getDeviceById('cam-10')!,network:{...db.getDeviceById('cam-10')!.network,ipAddress:'192.168.1.250'}});
const store=new InMemoryCredentialStore(),vault=new OSCredentialVault(store);for(const id of ids.filter(id=>id!=='cam-3'))await vault.saveCredential({label:`Explicit ${id}`,username:'technician',password:'vault-only-secret',deviceIdentity:id});const provider=new MixedProvider();const service=new CameraConfigurationService(db,vault,provider,2);const selected=['cam-1','cam-2','cam-3','cam-4','cam-5','cam-6','cam-7','cam-8','cam-9','cam-10'];const plan=await service.createBulkPlan(selected,{},'NTP',{ntp:{fromDhcp:true,servers:[]}});
const item=(id:string)=>plan.items.find(entry=>entry.deviceId===id);
const expectRejection=async(pending:Promise<unknown>,code:string,label:string)=>{await rejects(pending,{code});a(true,label)};
a(plan.totalSelected===10&&plan.items.map(x=>x.deviceId).join(',')===selected.join(','),'mixed fixture preserves exact stable selection');
a(item('cam-7')?.preview?.targetSnapshot?.id==='cam-7'&&db.getDeviceById('cam-7')?.network.ipAddress==='192.168.1.220','changed IP remains bound to the same stable selected device');
a(item('cam-6')?.eligibility==='UNSUPPORTED','provider-unsupported camera is preflight Unsupported');
a(item('cam-8')?.eligibility==='NEEDS_ATTENTION'&&item('cam-8')?.errors.some(error=>error.includes('Different Network')),'Different Network remains a truthful preflight classification');
a(['cam-9','cam-10'].every(id=>!item(id)?.preview&&!provider.reads.includes(id)&&item(id)?.errors.some(error=>error==='TARGET_NOT_ELIGIBLE'||error.includes('Duplicate IP'))),'both duplicate-IP identities are rejected before provider access');
a(item('cam-3')?.eligibility==='BLOCKED'&&item('cam-3')?.errors.includes('PLAN_BINDING_INCOMPLETE')&&!provider.reads.includes('cam-3'),'missing credential blocks the binding before provider access');
a(['cam-1','cam-2','cam-4','cam-5','cam-7'].every(id=>{
  const entry=item(id);
  return entry?.eligibility==='BLOCKED'&&entry.preview?.writeAuthorization==='DENIED'&&entry.errors.some(error=>error.startsWith('FRESH_AUTHENTICATED_MAC_UNAVAILABLE:'));
}),'all successful previews are blocked without fresh authenticated MAC evidence');
a(plan.readyCount===0&&plan.blockedCount===10,'the batch has zero ready devices');
a(provider.writes===0,'preview performs zero writes');
await expectRejection(service.applyBulk(plan.batchId,false),'CONFIRMATION_REQUIRED','explicit confirmation is required');
await expectRejection(service.applyBulk(plan.batchId,true),'PLAN_NOT_READY','explicit confirmation cannot execute a failed plan');
const denied=service.getBulk(plan.batchId);
const batchAudit=appStateDb.getAuditLogs().filter(entry=>entry.details?.batchId===plan.batchId);
a(denied?.state==='FAILED'&&denied.confirmedAt===undefined&&denied.completedCount===0&&batchAudit.every(entry=>entry.details?.event!=='TECHNICIAN_CONFIRMED'),'failed planning records no confirmation or execution progress');
a(provider.writes===0&&db.listProjectHistory('CONFIGURATION').length===0,'denied batch dispatches zero writes and records no attempted devices');
a(!db.exportProjectJson().includes('vault-only-secret')&&!JSON.stringify(appStateDb.getAuditLogs()).includes('vault-only-secret'),'credential secrets remain absent from Project and support evidence');
a(batchAudit.some(entry=>entry.details?.event==='PLAN_VALIDATED'),'support evidence includes safe batch correlation');

const subset=['cam-1','cam-2'];
const subsetPlan=await service.createBulkPlan(subset,{},'TIME_ZONE',{timeZone:'UTC'});
a(subsetPlan.items.map(entry=>entry.deviceId).join(',')===subset.join(','),'subset planning only includes selected devices');
a(!service.cancelBulk(subsetPlan.batchId)&&service.getBulk(subsetPlan.batchId)?.state==='FAILED','the failed preview batch is already terminal');
const controller=new AbortController();
controller.abort();
const readsBefore=provider.reads.length;
await expectRejection(service.createBulkPlan(subset,{},'TIME_ZONE',{timeZone:'UTC'},false,undefined,controller.signal),'CANCELLED','cancelled planning is rejected');
await expectRejection(service.createBulkPlan(subset,{},'PASSWORD',{newPassword:'do-not-execute'}),'BULK_OPERATION_NOT_EXECUTABLE','bulk password change is rejected');
await expectRejection(service.createBulkPlan(subset,{},'ONVIF_ENABLE',{enabled:true}),'BULK_OPERATION_NOT_EXECUTABLE','bulk ONVIF enablement is rejected');
a(provider.reads.length===readsBefore&&provider.writes===0,'cancelled and excluded operations never reach the provider');

const quick=new SiteProjectDatabase();
quick.startQuickWork();
quick.upsertDevice(camera('q1','10.0.0.2','00:40:8c:00:10:01'));
quick.upsertDevice(camera('q2','10.0.0.3','00:40:8c:00:10:02'));
const qVault=new OSCredentialVault(new InMemoryCredentialStore());
for(const id of['q1','q2'])await qVault.saveCredential({label:id,username:'tech',password:'secret',deviceIdentity:id});
const qProvider=new MixedProvider();
const qService=new CameraConfigurationService(quick,qVault,qProvider,2);
const qPlan=await qService.createBulkPlan(['q1','q2'],{},'REBOOT',{});
await expectRejection(qService.applyBulk(qPlan.batchId,true),'PLAN_NOT_READY','Quick Work also denies the bulk write');
a(qProvider.writes===0&&quick.getProject().auditLogs.length===0,'Quick Work dispatches no writes and persists no Project History');
a(db.getDevices().length===10&&db.getDeviceById('cam-7')?.id==='cam-7','bulk planning and denial preserve Project identities');

console.log(`\nBulk scope summary: ${passed} passed, ${failed} failed`);if(failed)process.exit(1)}run().catch(e=>{console.error(e);process.exit(1)});
