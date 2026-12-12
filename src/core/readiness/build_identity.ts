import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
export interface BuildIdentity {version:string;commit:string|null;dirty:boolean|null;sourceDigest:string|null;runtimeMode:string}
const packageVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
export function readBuildIdentity(manifest=fileURLToPath(new URL('../../../dist/build-info.json',import.meta.url))):BuildIdentity {
  const version=(()=>{try{const value=JSON.parse(readFileSync(new URL('../../../package.json',import.meta.url),'utf8')).version;return typeof value==='string'&&value.trim()===value&&packageVersion.test(value)?value:null;}catch{return null;}})();
  const unknown={version:version??'Unknown',commit:null,dirty:null,sourceDigest:null,runtimeMode:process.env.NODE_ENV==='production'?'production':'development'};
  if(version===null)return unknown;
  try{const value=JSON.parse(readFileSync(manifest,'utf8'));if(value.version!==version||typeof value.sourceDigest!=='string'||!/^[a-f0-9]{64}$/.test(value.sourceDigest)||!(value.commit===null||(typeof value.commit==='string'&&/^[a-f0-9]{40}$/.test(value.commit)))||!(value.dirty===null||typeof value.dirty==='boolean'))return unknown;return {...unknown,commit:value.commit,dirty:value.dirty,sourceDigest:value.sourceDigest};}catch{return unknown;}
}
