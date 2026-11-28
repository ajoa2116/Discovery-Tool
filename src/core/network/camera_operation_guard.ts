/** APP-012: controller-owned bookkeeping. No evidence-import or write-grant API. */
export class CameraSafetyError extends Error {
  constructor(public readonly code:string){ super(code); }
}
interface SafetyDevice {
  id:string; anchor:{macAddress:string|null;onvifEndpointUuid?:string;serialNumber?:string};
  network:{ipAddress:string;port?:number;protocol?:string;xAddr?:string;xAddrs?:string[];subnetMask?:string|null;gateway?:string;dns?:string[]};
  status:string;identityConflicts?:unknown[];
  reachability?:{subnetClassification?:string};
}
export interface CameraSafetyStore {
  getSessionGeneration():symbol;
  getTargetReplacementRevision(id:string):number;
  getSession():{mode:string;project:{id:string}};
  getDevices():SafetyDevice[];
}
function need(value:unknown,code:string):asserts value {if(!value)throw new CameraSafetyError(code);}
function mac(value:unknown):string {
  need(typeof value==='string','STORED_MAC_REQUIRED');
  const v=value.trim();
  need(/^(?:[a-f\d]{12}|(?:[a-f\d]{2}:){5}[a-f\d]{2}|(?:[a-f\d]{2}-){5}[a-f\d]{2}|(?:[a-f\d]{4}\.){2}[a-f\d]{4})$/i.test(v),'STORED_MAC_INVALID');
  const h=v.replace(/[:.\-]/g,'').toLowerCase();
  need(h!=='000000000000'&&h!=='ffffffffffff'&&!(parseInt(h.slice(0,2),16)&1),'STORED_MAC_INVALID');
  return h;
}
function canonical(value:unknown,depth=0):unknown {
  need(depth<=8,'PROPOSAL_DEPTH');
  if(value===null||typeof value==='boolean')return value;
  if(typeof value==='string'){need(value.length<=8192,'PROPOSAL_SIZE');return value;}
  if(typeof value==='number'){need(Number.isFinite(value),'PROPOSAL_TYPE');return value;}
  if(Array.isArray(value)){need(value.length<=256,'PROPOSAL_SIZE');return value.map(x=>canonical(x,depth+1));}
  need(typeof value==='object'&&value!==null&&(Object.getPrototypeOf(value)===Object.prototype||Object.getPrototypeOf(value)===null),'PROPOSAL_TYPE');
  const out:Record<string,unknown>={};
  const keys=Object.keys(value).sort();need(keys.length<=64,'PROPOSAL_SIZE');
  for(const key of keys){
    need(!['__proto__','constructor','prototype'].includes(key),'PROPOSAL_KEY');
    const item=(value as Record<string,unknown>)[key];
    if(item!==undefined)out[key]=canonical(item,depth+1);
  }
  return out;
}
export function immutableCameraData<T>(value:T):T {
  const copy=canonical(value) as T;
  const freeze=(v:unknown):void=>{if(v&&typeof v==='object'){for(const x of Object.values(v))freeze(x);Object.freeze(v);}};
  freeze(copy);return copy;
}
const serial=(v?:string)=>v?.trim().toLowerCase()||null;
function target(d:SafetyDevice,replacementRevision:number) {
  need(Number.isSafeInteger(replacementRevision)&&replacementRevision>0,'TARGET_REVISION_UNAVAILABLE');
  return {id:d.id,replacementRevision,mac:mac(d.anchor.macAddress),uuid:serial(d.anchor.onvifEndpointUuid),serial:serial(d.anchor.serialNumber),
    address:d.network.ipAddress,port:d.network.port??null,protocol:d.network.protocol??null,subnetMask:d.network.subnetMask??null,gateway:d.network.gateway??null,dns:[...(d.network.dns||[])],
    endpoint:d.network.xAddr??null,endpoints:[...(d.network.xAddrs||[])]};
}
export function uniqueCameraIds(ids:unknown,minimum=2):string[] {
  need(Array.isArray(ids)&&ids.length<=256,'SELECTION_INVALID');
  need(ids.every(id=>typeof id==='string'&&id.trim().length>0&&id.length<=256),'SELECTION_INVALID');
  const unique=[...new Set(ids as string[])];need(unique.length>=minimum,'SELECTION_REQUIRED');return unique;
}
type CameraCredential = {username:string;password:string};
interface VendorReadAuthorization { readonly origin:string; readonly check:()=>void }
const readChecks = new WeakMap<CameraCredential,()=>void>();
const vendorReadAuthorizations = new WeakMap<CameraCredential,VendorReadAuthorization>();

export function bindCameraReadCredential(credential:CameraCredential,check:()=>void,vendor?:VendorReadAuthorization):CameraCredential {
  const bound=Object.freeze({username:credential.username,password:credential.password});
  readChecks.set(bound,check);
  if(vendor)vendorReadAuthorizations.set(bound,Object.freeze({...vendor}));
  return bound;
}

export function checkCameraReadCredential(credential:CameraCredential):void {
  readChecks.get(credential)?.();
}

export function checkVendorReadCredential(credential:CameraCredential,destination:URL|undefined):void {
  const authorization=vendorReadAuthorizations.get(credential);
  need(authorization && destination?.protocol==='https:' && destination.origin===authorization.origin,
    'VENDOR_DESTINATION_NOT_AUTHORIZED');
  checkCameraReadCredential(credential);
  authorization.check();
}

export function assertCameraReadStamp(store: {getCameraReadStamp(id:string):string|undefined}, id:string, expected:unknown):string {
  const stamp=store.getCameraReadStamp(id);
  need(stamp && (expected===undefined || stamp===expected),'TARGET_CHANGED');
  return stamp;
}

export function captureCameraReadSelection(store: {getCameraReadStamp(id:string):string|undefined}, ids:readonly string[], expected:unknown):string[] {
  need(expected===undefined || (Array.isArray(expected) && expected.length===ids.length &&
    expected.every(stamp=>typeof stamp==='string' && /^[a-f0-9]{64}$/.test(stamp))), 'SELECTION_INVALID');
  return ids.map((id,index)=>assertCameraReadStamp(store,id,Array.isArray(expected)?expected[index]??null:undefined));
}

export interface CameraPlanBinding {
  readonly owner:symbol;readonly projectId:string;readonly mode:string;readonly target:Readonly<ReturnType<typeof target>>;
  readonly provider:string;readonly operation:string;readonly credentialId:string;readonly proposal:unknown;
  readonly createdAt:number;readonly expiresAt:number;
}
export type CameraClaimState='CLAIMED'|'EFFECT_STARTED'|'CANCELLED'|'CLOSED'|'DENIED';
export interface CameraClaim { readonly binding:CameraPlanBinding }
interface ClaimRecord {state:CameraClaimState;cancelled:boolean;effectStarted:boolean}
export class CameraOperationGuard {
  private readonly bindings=new WeakSet<object>();
  private readonly consumed=new WeakSet<object>();
  private readonly claims=new WeakMap<object,ClaimRecord>();
  private readonly active=new Map<string,CameraClaim>();
  constructor(private readonly db:CameraSafetyStore,private readonly now:()=>number=Date.now){}
  private device(id:string) {
    const all=this.db.getDevices(),matches=all.filter(d=>d.id===id);need(matches.length===1,'TARGET_MISSING_OR_AMBIGUOUS');
    const d=matches[0],m=mac(d.anchor.macAddress);
    need(all.filter(x=>{try{return mac(x.anchor.macAddress)===m;}catch{return false;}}).length===1,'TARGET_MAC_AMBIGUOUS');
    need(!d.identityConflicts?.length,'TARGET_IDENTITY_CONFLICT');
    need(!['LOCAL','DIFFERENT_SUBNET'].includes(d.reachability?.subnetClassification||'')&&!['COLLISION','OFFLINE','UNREACHABLE','UNRESPONSIVE','UNKNOWN','DIFFERENT_SUBNET','ERROR','PROVISIONING'].includes(d.status),'TARGET_NOT_ELIGIBLE');
    return d;
  }
  capture(id:string,provider:string,operation:string,proposal:unknown,credentialId:string):CameraPlanBinding {
    need(provider&&operation&&credentialId,'PLAN_BINDING_INCOMPLETE');
    const d=this.device(id),session=this.db.getSession(),at=this.now();
    need(Number.isFinite(at),'CLOCK_INVALID');
    const b=Object.freeze({owner:this.db.getSessionGeneration(),projectId:session.project.id,mode:session.mode,
      target:immutableCameraData(target(d,this.db.getTargetReplacementRevision(id))),provider,operation,credentialId,proposal:immutableCameraData(proposal),createdAt:at,expiresAt:at+300000});
    this.bindings.add(b);return b;
  }
  assertCurrent(b:CameraPlanBinding,provider=b.provider,proposal=b.proposal,credentialId=b.credentialId):void {
    need(this.bindings.has(b),'FOREIGN_PLAN');
    const session=this.db.getSession(),at=this.now();
    need(Number.isFinite(at)&&at>=b.createdAt&&at<=b.expiresAt,'PLAN_EXPIRED');
    need(this.db.getSessionGeneration()===b.owner&&session.project.id===b.projectId&&session.mode===b.mode,'PROJECT_CHANGED');
    need(JSON.stringify(canonical(target(this.device(b.target.id),this.db.getTargetReplacementRevision(b.target.id))))===JSON.stringify(b.target),'TARGET_CHANGED');
    need(provider===b.provider&&credentialId===b.credentialId&&JSON.stringify(canonical(proposal))===JSON.stringify(b.proposal),'PLAN_CHANGED');
  }
  claim(b:CameraPlanBinding):CameraClaim {
    this.assertCurrent(b);need(!this.consumed.has(b),'PLAN_ALREADY_CLAIMED');
    need(!this.active.has(b.target.mac),'TARGET_BUSY');
    const c=Object.freeze({binding:b});this.consumed.add(b);this.claims.set(c,{state:'CLAIMED',cancelled:false,effectStarted:false});this.active.set(b.target.mac,c);return c;
  }
  check(c:CameraClaim):void {
    const r=this.claims.get(c);need(r&&r.state==='CLAIMED'&&!r.cancelled,'CLAIM_NOT_ACTIVE');try{this.assertCurrent(c.binding)}catch(error){r.state='DENIED';r.cancelled=true;throw error;}
  }
  cancel(b:CameraPlanBinding):boolean {
    need(this.bindings.has(b),'FOREIGN_PLAN');
    const c=this.active.get(b.target.mac);
    if(c&&c.binding===b){const r=this.claims.get(c)!;r.cancelled=true;if(!r.effectStarted)r.state='CANCELLED';return !r.effectStarted;}
    if(this.consumed.has(b))return false;
    this.consumed.add(b);return true;
  }
  beforeWrite(c:CameraClaim):never {
    this.check(c);
    // No production provider in the approved evidence has authenticated MAC provenance.
    // Do not add a Boolean, imported receipt or mock bypass to this fence.
    throw new CameraSafetyError('FRESH_AUTHENTICATED_MAC_UNAVAILABLE');
  }
  close(c:CameraClaim):void {
    const r=this.claims.get(c);need(r,'FOREIGN_CLAIM');
    if(r.state==='CLOSED')return;
    if(this.active.get(c.binding.target.mac)===c)this.active.delete(c.binding.target.mac);
    r.state=r.cancelled?'DENIED':'CLOSED';
  }
}
const guards=new WeakMap<object,CameraOperationGuard>();
export function cameraGuardFor(db:CameraSafetyStore):CameraOperationGuard {
  let g=guards.get(db);if(!g){g=new CameraOperationGuard(db);guards.set(db,g);}return g;
}
/** Defence in depth for direct provider/driver calls; never grants write authority. */
export function denyUnverifiedCameraWrite():never {throw new CameraSafetyError('FRESH_AUTHENTICATED_MAC_UNAVAILABLE');}
export function requireTerminalRetry(state:string):void {
  need(['COMPLETED','PARTIAL_FAILURE','FAILED','CANCELLED'].includes(state),'BATCH_NOT_TERMINAL');
}
