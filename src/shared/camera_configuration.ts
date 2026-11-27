export type CameraConfigurationOperation='DEVICE_NAME'|'NTP'|'TIME_ZONE'|'ONVIF_ENABLE'|'REBOOT'|'PASSWORD';
export type CapabilityState='SUPPORTED'|'UNSUPPORTED'|'UNKNOWN'|'REQUIRES_AUTHENTICATION'|'VENDOR_NATIVE_REQUIRED'|'TRANSPORT_UNAVAILABLE';
export type ConfigurationOutcome='VERIFIED'|'APPLIED_UNVERIFIED'|'UNSUPPORTED'|'AUTHENTICATION_FAILED'|'FAILED'|'NEEDS_ATTENTION';
export interface CameraCapability{operation:CameraConfigurationOperation;state:CapabilityState;detail:string;editable:boolean}
export interface CameraConfigurationSnapshot{deviceId:string;provider:string;credentialId:string;credentialLabel?:string;capabilities:CameraCapability[];values:{deviceName?:string;ntp?:{fromDhcp:boolean;servers:string[]};timeZone?:string;onvifEnabled?:boolean};providers?:Record<string,string>}
export interface CameraConfigurationProposal{deviceName?:string;ntp?:{fromDhcp:boolean;servers:string[]};timeZone?:string;enabled?:boolean;newPassword?:string;rememberCredential?:boolean}
export interface CameraConfigurationPreview{targetSnapshot?:Readonly<{id:string;replacementRevision?:number;mac:string;uuid:string|null;serial:string|null;address:string}>;writeAuthorization?:'DENIED';planId:string;deviceId:string;operation:CameraConfigurationOperation;provider:string;credentialId:string;credentialLabel?:string;current:unknown;proposed:unknown;expectedEffect:string;verificationPlan:string;strongConfirmation:boolean;createdAt:string}
export interface CameraConfigurationResult{deviceId:string;operation:CameraConfigurationOperation;outcome:ConfigurationOutcome;verified:boolean;message:string;pairAvailable:false}
export interface BulkCameraConfigurationPlan{batchId:string;operation:CameraConfigurationOperation;state:'READY'|'EXECUTING'|'COMPLETED'|'PARTIAL_FAILURE'|'FAILED'|'CANCELLED';items:Array<{deviceId:string;name:string;eligibility:'READY'|'NEEDS_ATTENTION'|'UNSUPPORTED'|'BLOCKED';errors:string[];state:'PENDING'|'APPLYING'|'VERIFIED'|'FAILED'|'UNKNOWN'|'NEEDS_ATTENTION'|'UNSUPPORTED'|'CANCELLED'|'SKIPPED';preview?:CameraConfigurationPreview;result?:CameraConfigurationResult}>;readyCount:number;blockedCount:number;totalSelected?:number;completedCount?:number;startedAt?:string;completedAt?:string;confirmedAt?:string;cancellationRequested?:boolean}

/** APP-012: no current provider has admitted authenticated MAC provenance. */
export interface CameraWriteDenialEvidence { writeAuthorization:'DENIED'; reason:'FRESH_AUTHENTICATED_MAC_UNAVAILABLE' }

/** Shared by both modals. Include the entire network record, even fields added later. */
export function cameraModalTargetKey(projectKey:string,devices:readonly {id:string;anchor:object;network:object;cameraTargetRevision?:number;cameraReadStamp?:string}[]):string {
  return JSON.stringify([projectKey,devices.map(d=>({id:d.id,anchor:d.anchor,network:d.network,replacementRevision:d.cameraTargetRevision??null,readStamp:d.cameraReadStamp??null}))
    .sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0)]);
}
export interface CameraModalRequestOwner {targetKey:string;generation:number;request?:number;batchId?:string}
export function cameraModalRequestCurrent(owner:CameraModalRequestOwner,current:{isOpen:boolean;targetKey:string;generation:number;request:number;batchId?:string}):boolean {
  return current.isOpen&&owner.targetKey===current.targetKey&&owner.generation===current.generation&&
    (owner.request===undefined||owner.request===current.request)&&(owner.batchId===undefined||owner.batchId===current.batchId);
}
