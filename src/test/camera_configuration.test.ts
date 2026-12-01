import{isDeepStrictEqual}from'node:util';
import{rejects}from'node:assert/strict';
import{CameraConfigurationError,CameraConfigurationProvider,CameraConfigurationService,CameraDeviceValues}from'../core/network/camera_configuration_service.ts';
import{SiteProjectDatabase}from'../core/storage/project_db.ts';
import{InMemoryCredentialStore,OSCredentialVault}from'../core/storage/vault.ts';
import{CameraCapability,CameraConfigurationOperation}from'../shared/camera_configuration.ts';
import{Device}from'../types/index.ts';
import{appStateDb}from'../core/storage/app_db.ts';
const device=(id:string,ip:string):Device=>({id,anchor:{macAddress:`00:40:8c:00:00:${id==='one'?'01':'02'}`,onvifEndpointUuid:`uuid-${id}`,serialNumber:`serial-${id}`,vendor:'Axis',model:'P3265'},network:{ipAddress:ip,subnetMask:'255.255.255.0',port:80,protocol:'ONVIF',xAddr:`http://${ip}/onvif/device_service`,ipAddressHistory:[ip]},status:'ONLINE',discoveredPhase:3,firstSeenAt:new Date().toISOString(),lastSeenAt:new Date().toISOString(),technician:{name:`Local ${id}`,notes:'Keep'},configuredState:{inferred:false,manualOverride:false}});
const supported=(operation:CameraConfigurationOperation):CameraCapability=>({operation,state:'SUPPORTED',detail:'Fake authenticated capability',editable:true});
class FakeProvider implements CameraConfigurationProvider {
  readonly kind='ONVIF' as const;
  readonly values=new Map<string,CameraDeviceValues>([
    ['one',{deviceName:'Camera One',ntp:{fromDhcp:false,servers:['time.example.com']},timeZone:'UTC'}],
    ['two',{deviceName:'Camera Two',ntp:{fromDhcp:true,servers:[]},timeZone:'UTC'}],
  ]);
  readonly reads:string[]=[];
  readonly unsupported=new Set<string>();
  writes=0;
  private readonly inspections=new Map<string,object>();
  writeBinding(deviceId:string){return this.inspections.get(deviceId)}
  async inspect(device:Device,credential:{username:string;password:string}){
    this.reads.push(device.id);
    if(credential.password==='bad')throw new CameraConfigurationError('Camera authentication failed.','UNAUTHORIZED');
    const operations:CameraConfigurationOperation[]=['DEVICE_NAME','NTP','TIME_ZONE','REBOOT','PASSWORD'];
    const capabilities=operations.map(operation=>this.unsupported.has(device.id+':'+operation)
      ?{operation,state:'UNSUPPORTED' as const,detail:'Unsupported',editable:false}:supported(operation));
    capabilities.push({operation:'ONVIF_ENABLE',state:'VENDOR_NATIVE_REQUIRED',detail:'Vendor native required',editable:false});
    const inspectionToken=Object.freeze({});
    this.inspections.set(device.id,inspectionToken);
    return{inspectionToken,capabilities,values:this.values.get(device.id)!};
  }
  async apply():Promise<never>{this.writes++;throw new Error('Unexpected camera write dispatch')}
  async verify():Promise<never>{throw new Error('Unexpected post-write verification')}
}
async function run(){let p=0,f=0;const a=(v:unknown,n:string)=>{if(v){console.log(`  PASS: ${n}`);p++}else{console.error(`  FAIL: ${n}`);f++}};const db=new SiteProjectDatabase();db.createNewProject('Configuration');db.upsertDevice(device('one','192.168.1.20'));db.upsertDevice(device('two','192.168.1.21'));const store=new InMemoryCredentialStore(),vault=new OSCredentialVault(store),refs:Record<string,string>={};for(const id of['one','two']){const ref=await vault.saveCredential({label:`${id} credential`,username:'tech',password:'old-secret',deviceIdentity:id});refs[id]=ref.id}const provider=new FakeProvider(),service=new CameraConfigurationService(db,vault,provider,2);
const snapshot=await service.inspect('one',refs.one);a(snapshot.capabilities.find(x=>x.operation==='NTP')?.state==='SUPPORTED','capability detection uses authenticated provider evidence');a(snapshot.capabilities.find(x=>x.operation==='ONVIF_ENABLE')?.state==='VENDOR_NATIVE_REQUIRED'&&!snapshot.capabilities.find(x=>x.operation==='ONVIF_ENABLE')?.editable,'unsupported ONVIF enablement stays disabled and truthful');a(snapshot.values.deviceName==='Camera One'&&provider.reads.includes('one'),'current values are read before write');a(!JSON.stringify(snapshot).includes('old-secret'),'capability response contains no credential secret');
const expectRejection=async(pending:Promise<unknown>,code:string,label:string)=>{await rejects(pending,{code});a(true,label)};
const deniedWrite='FRESH_AUTHENTICATED_MAC_UNAVAILABLE';

const ntpPreview=await service.preview('one',refs.one,'NTP',{ntp:{fromDhcp:false,servers:['ntp.example.com']}});
a(isDeepStrictEqual(ntpPreview.current,{fromDhcp:false,servers:['time.example.com']})&&ntpPreview.writeAuthorization==='DENIED','NTP preview contains the current value and discloses write denial');
await expectRejection(service.apply(ntpPreview.planId,false),'CONFIRMATION_REQUIRED','NTP requires explicit confirmation');
a(provider.writes===0,'NTP sends no write before confirmation');
await expectRejection(service.apply(ntpPreview.planId,true),deniedWrite,'confirmed NTP is denied without fresh authenticated MAC evidence');
a(provider.values.get('one')?.ntp?.servers[0]==='time.example.com','denied NTP leaves the current server intact');
await expectRejection(service.preview('one',refs.one,'NTP',{ntp:{fromDhcp:false,servers:['bad host!']}}),'INVALID_NTP','invalid NTP server is rejected');

const tzPreview=await service.preview('one',refs.one,'TIME_ZONE',{timeZone:'UTC-05:00'});
await expectRejection(service.apply(tzPreview.planId,true),deniedWrite,'confirmed time-zone write fails closed');
a(provider.values.get('one')?.timeZone==='UTC','denied time-zone write leaves the current value intact');
await expectRejection(service.preview('one',refs.one,'TIME_ZONE',{timeZone:'Eastern Standard Time'}),'AMBIGUOUS_TIMEZONE','ambiguous Windows time-zone mapping is rejected');

const namePreview=await service.preview('one',refs.one,'DEVICE_NAME',{deviceName:'Camera-side Lobby'});
await expectRejection(service.apply(namePreview.planId,true),deniedWrite,'confirmed physical hostname write fails closed');
a(provider.values.get('one')?.deviceName==='Camera One'&&db.getDeviceById('one')?.technician?.name==='Local one','physical hostname and local technician name stay separate and unchanged');

const rebootPreview=await service.preview('one',refs.one,'REBOOT',{});
a(rebootPreview.strongConfirmation,'reboot requires stronger confirmation in the preview');
await expectRejection(service.apply(rebootPreview.planId,false),'CONFIRMATION_REQUIRED','reboot requires explicit confirmation');
await expectRejection(service.apply(rebootPreview.planId,true),deniedWrite,'confirmed reboot fails closed');
a(db.getDeviceById('one')?.status==='ONLINE','denied reboot leaves live status intact');

const passwordPreview=await service.preview('one',refs.one,'PASSWORD',{newPassword:'new-secret-value',rememberCredential:false});
a(!JSON.stringify(passwordPreview).includes('new-secret-value'),'new password never appears in the preview');
await expectRejection(service.apply(passwordPreview.planId,true),deniedWrite,'confirmed password change fails closed');
a((await vault.resolveCredentialMaterial(refs.one))?.password==='old-secret','denied password change leaves the saved credential intact');
const activationBefore=db.getDeviceById('one')?.activationState;
const remembered=await service.preview('one',refs.one,'PASSWORD',{newPassword:'remembered-secret',rememberCredential:true});
await expectRejection(service.apply(remembered.planId,true),deniedWrite,'Remember does not authorize a camera password change');
a((await vault.resolveCredentialMaterial(refs.one))?.password==='old-secret','denied Remember request leaves the saved credential intact');
a(db.getDeviceById('one')?.activationState===activationBefore,'denied password change leaves first-login state intact');
const evidenceText=JSON.stringify([snapshot,passwordPreview,remembered,appStateDb.getAuditLogs(),db.exportProjectJson()]);
a(!evidenceText.includes('new-secret-value')&&!evidenceText.includes('remembered-secret'),'responses, audit, and project expose no submitted passwords');

const bad=await vault.saveCredential({label:'bad',username:'tech',password:'bad'});
await expectRejection(service.inspect('one',bad.id),'UNAUTHORIZED','bad current credential fails authentication safely');
await expectRejection(service.preview('one',refs.one,'ONVIF_ENABLE',{enabled:true}),'VENDOR_NATIVE_REQUIRED','ONVIF enablement requires a supported vendor provider');
a(provider.kind==='ONVIF'&&typeof provider.inspect==='function'&&typeof provider.apply==='function','provider abstraction separates transport from service/UI');

provider.unsupported.add('two:NTP');
const bulk=await service.createBulkPlan(['one','two'],{},'NTP',{ntp:{fromDhcp:true,servers:[]}});
const [previewed,unsupported]=bulk.items;
a(bulk.readyCount===0&&bulk.blockedCount===2&&previewed.deviceId==='one'&&previewed.eligibility==='BLOCKED'&&previewed.preview?.writeAuthorization==='DENIED'&&unsupported.deviceId==='two'&&unsupported.eligibility==='UNSUPPORTED','bulk preflight distinguishes write denial from an unsupported capability');
await expectRejection(service.applyBulk(bulk.batchId,true),'PLAN_NOT_READY','confirmed bulk execution cannot start with zero ready devices');
await expectRejection(service.retryBulk(bulk.batchId),'NOTHING_TO_RETRY','preflight denial creates no failed write to retry');

const evidence=db.getDeviceById('one')!;
a((evidence.configurationEvidence?.verifiedOperations.length||0)===0&&evidence.configuredState?.inferred===false,'denied writes create no verified Configured evidence');
a(evidence.configuredState?.manualOverride===false,'manual Configured override is preserved');
a(evidence.status==='ONLINE','online status remains separate from Configured state');
const cancelled=await service.preview('one',refs.one,'NTP',{ntp:{fromDhcp:true,servers:[]}});
a(service.cancel(cancelled.planId),'pre-write cancellation is accepted');
await expectRejection(service.apply(cancelled.planId,true),'PREVIEW_REQUIRED','cancelled plan cannot write');
a(db.getDeviceById('one')?.id==='one','stable identity survives previews and denied operations');
a(db.getSession().mode==='PROJECT'&&db.getSession().dirty,'Project behavior preserves dirty state');
const quickDb=new SiteProjectDatabase();
quickDb.startQuickWork();
quickDb.upsertDevice(device('one','192.168.1.20'));
const quick=new CameraConfigurationService(quickDb,vault,provider);
const quickSnapshot=await quick.inspect('one',refs.one);
a(quickDb.getSession().mode==='QUICK_WORK'&&quickSnapshot.deviceId==='one','Quick Work still supports authenticated inspection');
a(provider.writes===0,'all denied and cancelled operations dispatch zero mocked camera writes');
console.log(`\nCamera configuration summary: ${p} passed, ${f} failed`);if(f)process.exit(1)}run().catch(e=>{console.error(e);process.exit(1)});
