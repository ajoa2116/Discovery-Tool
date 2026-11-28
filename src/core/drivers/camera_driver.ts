import { CameraSafetyError, checkVendorReadCredential, denyUnverifiedCameraWrite } from '../network/camera_operation_guard.ts';
import { assessAuthenticatedIdentity } from '../../shared/identity_enrichment.ts';
import { canonicalMac } from '../../shared/identity_policy.ts';
import { Device } from '../../types/index.ts';
import { CameraConfigurationOperation, CameraConfigurationProposal } from '../../shared/camera_configuration.ts';
import { createHash, randomBytes } from 'node:crypto';
import net from 'node:net';

export type DriverCapabilityState = 'SUPPORTED'|'UNSUPPORTED'|'UNKNOWN'|'REQUIRES_AUTHENTICATION'|'TRANSPORT_UNAVAILABLE';
export type DriverErrorCode = 'READ_ONLY_REQUEST_REQUIRED'|'REDIRECT_DENIED'|'AUTHENTICATION_FAILED'|'UNSUPPORTED'|'TIMEOUT'|'REFUSED'|'UNREACHABLE'|'MALFORMED_RESPONSE'|'VENDOR_ERROR'|'TLS_WARNING'|'AMBIGUOUS_IDENTITY'|'IDENTITY_CONFLICT'|'INSUFFICIENT_IDENTITY'|'CANCELLED';
export interface DriverCapability { operation:CameraConfigurationOperation|'IDENTITY'|'NETWORK'; state:DriverCapabilityState; detail:string }
export interface DriverIdentity { manufacturer?:string; model?:string; serial?:string; firmware?:string; macAddress?:string; hostname?:string }
export interface DriverValues { deviceName?:string; ntp?:{fromDhcp:boolean;servers:string[]}; timeZone?:string; onvifEnabled?:boolean }
export interface DriverEvidence { source:'ONVIF_MANUFACTURER'|'ONVIF_SCOPE'|'MAC_OUI'|'MODEL_METADATA'|'VENDOR_RESPONSE'; value:string; confidence:'HIGH'|'MEDIUM' }
export interface DriverSelection { driver:CameraVendorDriver|null; provider:string; evidence:DriverEvidence[]; confidence:'VERIFIED'|'POSITIVE'|'UNKNOWN' }
export interface DriverHttpRequest { url:URL; method:'GET'|'PUT'|'POST'; headers?:Record<string,string>; body?:string; credential:{username:string;password:string}; signal?:AbortSignal; timeoutMs:number }
export interface DriverHttpResponse { status:number; headers?:Record<string,string>; body:string }
export interface DriverHttpTransport { request(request:DriverHttpRequest):Promise<DriverHttpResponse> }

export class CameraDriverError extends Error { constructor(message:string,public readonly code:DriverErrorCode,public readonly diagnostic?:string){super(message)} }

// Exact read requests used by the four approved drivers. Unknown GETs also deny.
const vendorReadPaths=new Set([
  '/ISAPI/System/deviceInfo','/ISAPI/System/time/ntpServers/1','/ISAPI/System/time','/ISAPI/System/Network/ONVIF',
  '/cgi-bin/magicBox.cgi?action=getSystemInfo',
  '/cgi-bin/configManager.cgi?action=getConfig&name=NTP',
  '/cgi-bin/configManager.cgi?action=getConfig&name=General',
  '/cgi-bin/configManager.cgi?action=getConfig&name=Onvif',
  '/stw-cgi/system.cgi?msubmenu=deviceinfo&action=view',
  '/stw-cgi/system.cgi?msubmenu=date&action=view',
  '/stw-cgi/system.cgi?msubmenu=ntp&action=view',
  '/stw-cgi/network.cgi?msubmenu=onvif&action=view',
  '/axis-cgi/basicdeviceinfo.cgi','/axis-cgi/param.cgi?action=list&group=root.Network,root.Time',
]);
function requireVendorRead(url:URL,method:string,body:unknown,headers?:Record<string,string>){
  if(method!=='GET'||body!==undefined||(headers&&Reflect.ownKeys(headers).length)||
    !['http:','https:'].includes(url.protocol)||url.username||url.password||url.hash||
    !net.isIP(url.hostname.replace(/^\[|\]$/g,''))||!vendorReadPaths.has(url.pathname+url.search))
    throw new CameraDriverError('Only explicitly supported vendor read requests are permitted.','READ_ONLY_REQUEST_REQUIRED');
}

/** The observed XAddr must corroborate the HTTPS authority the existing driver would use. */
export function vendorCameraOrigin(device:Device):URL|undefined {
  if(net.isIP(device.network.ipAddress)!==4||!device.network.xAddr?.startsWith('https:'))return undefined;
  try{
    const observed=new URL(device.network.xAddr);
    if(observed.protocol!=='https:'||observed.hostname!==device.network.ipAddress||
      Number(observed.port||443)!==(device.network.port||443)||observed.username||observed.password||observed.hash)return undefined;
    return new URL(observed.origin);
  }catch{return undefined}
}

export class BoundedFetchTransport implements DriverHttpTransport {
  constructor(private readonly fetchRead:typeof fetch=globalThis.fetch){}
  async request(request:DriverHttpRequest):Promise<DriverHttpResponse>{
    // Detach everything used after an await. Caller mutation cannot retarget an auth retry.
    const url=new URL(request.url.href),href=url.href,signal=request.signal,timeoutMs=request.timeoutMs;
    const method=request.method,body=request.body,headers=request.headers;
    requireVendorRead(url,method,body,headers);
    const sourceCredential=request.credential;
    const credential=Object.freeze({username:sourceCredential.username,password:sourceCredential.password});
    if(signal?.aborted)throw new CameraDriverError('Vendor request cancelled.','CANCELLED');
    const controller=new AbortController(),abort=()=>controller.abort(),timer=setTimeout(()=>controller.abort(),timeoutMs);
    signal?.addEventListener('abort',abort,{once:true});
    const transmit=async(authorization?:string)=>{
      requireVendorRead(new URL(href),'GET',undefined);
      checkVendorReadCredential(sourceCredential,url);
      if(process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0'){
        throw new CameraDriverError('Vendor reads require normal TLS certificate validation.','TLS_WARNING');
      }
      if(signal?.aborted||controller.signal.aborted)throw new CameraDriverError('Vendor read cancelled or timed out.',signal?.aborted?'CANCELLED':'TIMEOUT');
      const response=await this.fetchRead(href,{method:'GET',headers:authorization?{Authorization:authorization}:undefined,redirect:'manual',signal:controller.signal});
      if(response.status>=300&&response.status<400)throw new CameraDriverError('Vendor read redirects are denied.','REDIRECT_DENIED');
      return response;
    };
    try{
      let response=await transmit();
      const challenge=response.headers.get('www-authenticate');
      if(response.status===401&&challenge?.toLowerCase().startsWith('digest ')){
        const params=new Map([...challenge.matchAll(/(\w+)=(?:"([^"]*)"|([^,\s]+))/g)].map(x=>[x[1].toLowerCase(),x[2]||x[3]]));
        const realm=params.get('realm'),nonce=params.get('nonce');if(!realm||!nonce)return{status:401,headers:Object.fromEntries(response.headers.entries()),body:await response.text()};
        const algorithm=(params.get('algorithm')||'MD5').toUpperCase();if(algorithm!=='MD5')throw new CameraDriverError(`Unsupported Digest algorithm ${algorithm}.`,'UNSUPPORTED');
        const qop=(params.get('qop')||'auth').split(',').map(x=>x.trim()).find(x=>x==='auth'),nc='00000001',cnonce=randomBytes(8).toString('hex'),uri=url.pathname+url.search,md5=(v:string)=>createHash('md5').update(v).digest('hex');
        const ha1=md5(`${credential.username}:${realm}:${credential.password}`),ha2=md5(`GET:${uri}`),digest=qop?md5(`${ha1}:${nonce}:${nc}:${cnonce}:${qop}:${ha2}`):md5(`${ha1}:${nonce}:${ha2}`);
        const safeUsername=credential.username.replace(/["\\]/g,'');
        const auth=`Digest username="${safeUsername}",realm="${realm}",nonce="${nonce}",uri="${uri}",response="${digest}",algorithm=MD5${qop?`,qop=${qop},nc=${nc},cnonce="${cnonce}"`:''}${params.get('opaque')?`,opaque="${params.get('opaque')}"`:''}`;
        await response.text();response=await transmit(auth);
      }else if(response.status===401&&challenge?.toLowerCase().startsWith('basic ')){
        const auth=`Basic ${Buffer.from(`${credential.username}:${credential.password}`).toString('base64')}`;
        await response.text();response=await transmit(auth);
      }
      return{status:response.status,headers:Object.fromEntries(response.headers.entries()),body:await response.text()};
    }catch(error){
      if(error instanceof CameraDriverError||error instanceof CameraSafetyError)throw error;
      if((error as Error).name==='AbortError')throw new CameraDriverError(signal?.aborted?'Vendor request cancelled.':'Vendor request timed out.',signal?.aborted?'CANCELLED':'TIMEOUT');
      const message=(error as Error).message;
      if(/certificate|self signed|tls/i.test(message))throw new CameraDriverError('The camera TLS certificate is not trusted.','TLS_WARNING');
      if(/refused/i.test(message))throw new CameraDriverError('The camera refused the connection.','REFUSED');
      throw new CameraDriverError('The vendor service could not be reached.','UNREACHABLE');
    }finally{controller.abort();clearTimeout(timer);signal?.removeEventListener('abort',abort)}
  }
}

export interface CameraVendorDriver {
  readonly id:'HIKVISION_ISAPI'|'DAHUA_CGI'|'HANWHA_SUNAPI'|'AXIS_VAPIX';
  readonly label:string;
  readonly vendorTokens:string[];
  capabilities():DriverCapability[];
  inspect(device:Device,credential:{username:string;password:string},signal?:AbortSignal):Promise<{identity:DriverIdentity;values:DriverValues}>;
  apply(device:Device,credential:{username:string;password:string},operation:CameraConfigurationOperation,proposal:CameraConfigurationProposal,signal?:AbortSignal):Promise<void>;
  verify(device:Device,credential:{username:string;password:string},operation:CameraConfigurationOperation,proposal:CameraConfigurationProposal,signal?:AbortSignal):Promise<boolean>;
}

const clean=(value?:string)=>value?.trim()||undefined;
export const xmlText=(xml:string,name:string)=>clean(xml.match(new RegExp(`<(?:\\w+:)?${name}(?:\\s[^>]*)?>([^<]*)<\\/(?:\\w+:)?${name}>`,'i'))?.[1]);
export const queryMap=(body:string)=>new Map(body.split(/\r?\n|&/).map(line=>line.trim()).filter(Boolean).map(line=>{const i=line.indexOf('=');return i<0?[line,'']:[line.slice(0,i),decodeURIComponent(line.slice(i+1))]}));
export const escapeXml=(value:string)=>value.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]!));
export function normalizeMac(value?:string){return canonicalMac(value)||undefined}
export async function boundedReverify(signal:AbortSignal|undefined,probe:()=>Promise<unknown>,attempts=6,delayMs=750){for(let i=0;i<attempts;i++){if(signal?.aborted)throw new CameraDriverError('Vendor verification cancelled.','CANCELLED');await new Promise(resolve=>setTimeout(resolve,delayMs));try{await probe();return true}catch{}}return false}

export abstract class HttpCameraVendorDriver implements CameraVendorDriver {
  abstract readonly id:CameraVendorDriver['id']; abstract readonly label:string; abstract readonly vendorTokens:string[];
  constructor(protected readonly transport:DriverHttpTransport=new BoundedFetchTransport(),protected readonly timeoutMs=7000){}
  abstract capabilities():DriverCapability[];
  abstract inspect(device:Device,credential:{username:string;password:string},signal?:AbortSignal):Promise<{identity:DriverIdentity;values:DriverValues}>;
  abstract apply(device:Device,credential:{username:string;password:string},operation:CameraConfigurationOperation,proposal:CameraConfigurationProposal,signal?:AbortSignal):Promise<void>;
  abstract verify(device:Device,credential:{username:string;password:string},operation:CameraConfigurationOperation,proposal:CameraConfigurationProposal,signal?:AbortSignal):Promise<boolean>;
  protected url(device:Device,path:string){const scheme=device.network.xAddr?.startsWith('https:')?'https':'http',port=device.network.port||(scheme==='https'?443:80);return new URL(path,`${scheme}://${device.network.ipAddress}:${port}`)}
  protected async change(_device:Device,_credential:{username:string;password:string},_path:string,_method:'GET'|'PUT'|'POST'='GET',_body?:string,_signal?:AbortSignal,_headers:Record<string,string>={}):Promise<string>{return denyUnverifiedCameraWrite();}
  protected async request(device:Device,credential:{username:string;password:string},path:string,method:'GET'|'PUT'|'POST'='GET',body?:string,signal?:AbortSignal,headers:Record<string,string>={}){
    const url=this.url(device,path);requireVendorRead(url,method,body,headers);
    checkVendorReadCredential(credential,url);
    const response=await this.transport.request({url,method,body,signal,timeoutMs:this.timeoutMs,credential,headers});
    if(response.status===401||response.status===403)throw new CameraDriverError('Camera authentication failed.','AUTHENTICATION_FAILED');
    if(response.status===404||response.status===405||response.status===501)throw new CameraDriverError('The vendor endpoint does not support this operation.','UNSUPPORTED');
    if(response.status<200||response.status>=300)throw new CameraDriverError(`Vendor request failed with HTTP ${response.status}.`,'VENDOR_ERROR',response.body.slice(0,300));
    return response.body;
  }
}

export class CameraDriverResolver {
  constructor(private readonly drivers:CameraVendorDriver[]){}
  resolve(device:Device):DriverSelection{
    const evidence:DriverEvidence[]=[];const candidates=new Set<CameraVendorDriver>();
    const fields=[device.anchor.vendor,device.anchor.model,...(device.network.xAddrs||[]),device.network.xAddr].filter(Boolean).join(' ').toLowerCase();
    for(const driver of this.drivers)if(driver.vendorTokens.some(token=>fields.includes(token.toLowerCase()))){candidates.add(driver);evidence.push({source:device.anchor.vendor&&driver.vendorTokens.some(t=>device.anchor.vendor.toLowerCase().includes(t.toLowerCase()))?'ONVIF_MANUFACTURER':'ONVIF_SCOPE',value:driver.label,confidence:'HIGH'})}
    if(candidates.size>1)return{driver:null,provider:'Unsupported / ambiguous vendor',evidence,confidence:'UNKNOWN'};
    const driver=[...candidates][0];return driver?{driver,provider:driver.label,evidence,confidence:'POSITIVE'}:{driver:null,provider:'Unsupported / unknown vendor',evidence:[],confidence:'UNKNOWN'};
  }
  confirm(device:Device,driver:CameraVendorDriver,identity:DriverIdentity):DriverSelection{const binding=assessAuthenticatedIdentity(device,identity);if(binding==='CONFLICT'||binding==='INVALID')throw new CameraDriverError('Provider identity conflicts with established physical evidence.','IDENTITY_CONFLICT');if(binding==='INSUFFICIENT')throw new CameraDriverError('Provider response is not bound to the intended physical identity.','INSUFFICIENT_IDENTITY');const value=identity.manufacturer||driver.label;if(!driver.vendorTokens.some(t=>value.toLowerCase().includes(t.toLowerCase())))throw new CameraDriverError('Vendor response conflicts with the selected driver.','AMBIGUOUS_IDENTITY');return{driver,provider:driver.label,evidence:[{source:'VENDOR_RESPONSE',value,confidence:'HIGH'}],confidence:'VERIFIED'}}
}
