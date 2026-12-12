import { createHash } from 'node:crypto';
import {SessionSuppression} from './session_suppression.ts';
import { MetadataWriteContext, isMetadataWriteContext, MetadataWriteConflictError } from '../../shared/metadata_write_context.ts';
import { reconcileCollisionState } from '../engine/collision_reconciliation.ts';
import { canonicalAnchor, canonicalMac, hasIdentity, mergeAnchors, selectIdentity, sameIdentity } from '../../shared/identity_policy.ts';
import { promises as fs } from 'node:fs';
import { dirname } from 'node:path';
import { CctvProjectBundle, Device, IPCollisionRecord, ProjectSession, ReachabilityEvidence, RogueDHCPOffer, SiteProject } from '../../types/index.ts';
import { appStateDb } from './app_db.ts';
import { AppendProjectHistory, ProjectHistoryFilter, ProjectHistoryService } from './project_history.ts';
import { createProjectReplacementProtection, ProjectReplacementAuthorityError, type ProjectExportOperation } from '../projects/project_replacement_authority.ts';

const PROJECT_FORMAT = 'CCTV_DISCOVERY_PROJECT' as const;
const PROJECT_SCHEMA_VERSION = 1 as const;
const APPLICATION_VERSION = '1.6.0';
const protectedConstruction=Symbol('private protected store construction');
const protectedStores=new WeakMap<SiteProjectDatabase,ReturnType<typeof createProjectReplacementProtection>>();
const SECRET_KEY = /(password|passwd|credential|authorization|token|secret|api[_-]?key|session[_-]?key)/i;

export class ProjectValidationError extends Error {}

/** Constructor-only test seam; correlation/permission is never authentication. */
export type ProjectReplacementOperation = 'startQuickWork'|'createNewProject'|'createProjectFromCurrentResults'|'importProjectJson';
export type IsolatedProjectReplacementCheck = (context:Readonly<{
  store:SiteProjectDatabase;generation:symbol;operation:ProjectReplacementOperation;args:readonly unknown[];
}>,permission:unknown)=>boolean;

/** Only supplied when the caller recomputed topology for this diagnostic run. */
export type DiagnosticNetworkRelationship = Pick<ReachabilityEvidence,
  'subnetClassification' | 'relationshipAdapter' | 'pairEligibility'>;

const clone = <T>(value: T): T => structuredClone(value);
const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function sanitize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitize);
  if (!isObject(value)) return value;
  const safe: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    if (!SECRET_KEY.test(key)) safe[key] = sanitize(child);
  }
  return safe;
}

function validateDevice(value: unknown, index: number): asserts value is Device {
  if (!isObject(value) || typeof value.id !== 'string' || !value.id) throw new ProjectValidationError(`Device ${index} is missing a stable id.`);
  if (!isObject(value.anchor) || !('macAddress' in value.anchor) || typeof value.anchor.vendor !== 'string') throw new ProjectValidationError(`Device ${index} has an invalid physical identity.`);
  if (!isObject(value.network) || typeof value.network.ipAddress !== 'string') throw new ProjectValidationError(`Device ${index} has invalid network information.`);
}

function validateProject(value: unknown): asserts value is SiteProject {
  if (!isObject(value) || typeof value.id !== 'string' || typeof value.name !== 'string') throw new ProjectValidationError('Project metadata is missing an id or name.');
  if (!Array.isArray(value.devices)) throw new ProjectValidationError('Project devices must be an array.');
  value.devices.forEach(validateDevice);
  if(new Set(value.devices.map(device=>(device as Device).id)).size!==value.devices.length)throw new ProjectValidationError('Project contains duplicate device IDs.');
  for (const key of ['collisions', 'rogueDhcpEvents'] as const) {
    if (!Array.isArray(value[key])) throw new ProjectValidationError(`Project ${key} must be an array.`);
  }
  if (value.auditLogs !== undefined && !Array.isArray(value.auditLogs)) throw new ProjectValidationError('Project auditLogs must be an array when present.');
}

function makeProject(name: string, location = '', description = ''): SiteProject {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(), name, description: description || undefined, siteLocation: location,
    technicianName: appStateDb.getTechnicianName(), createdAt: now, updatedAt: now,
    totalDevices: 0, devices: [], collisions: [], rogueDhcpEvents: [], auditLogs: [],
  };
}

function prepareDeviceForSave(device: Device): Device {
  const saved = sanitize(clone(device)) as Device;
  delete saved.cameraReadStamp;
  delete (saved as Device & {cameraTargetRevision?:number}).cameraTargetRevision;
  saved.anchor = canonicalAnchor(saved.anchor);
  const status = device.sessionVerification === 'NOT_FOUND' && device.savedStatusSnapshot ? device.savedStatusSnapshot : device.status;
  saved.status = status;
  saved.savedStatusSnapshot = status;
  delete saved.sessionVerification;
  if (saved.customStaticProfile) delete saved.customStaticProfile.appliedCredentialsId;
  return saved;
}

function prepareLoadedDevice(device: Device): Device {
  const loaded = clone(device);
  delete loaded.cameraReadStamp;
  delete (loaded as Device & {cameraTargetRevision?:number}).cameraTargetRevision;
  loaded.anchor = canonicalAnchor(loaded.anchor);
  loaded.savedStatusSnapshot = device.savedStatusSnapshot || device.status;
  loaded.status = 'UNKNOWN';
  loaded.sessionVerification = 'NOT_VERIFIED';
  delete loaded.reachability;
  delete loaded.telemetry;
  delete loaded.diagnostics;
  return loaded;
}

export class SiteProjectDatabase {
  readonly #testReplacementCheck?:IsolatedProjectReplacementCheck;
  #checkingReplacement=false;
  constructor(private readonly isolation: 'TECHNICIAN' | 'ISOLATED_TEST' = 'TECHNICIAN',replacementCheck?:IsolatedProjectReplacementCheck,protection?:symbol) {
    if(protection!==undefined){
      if(protection!==protectedConstruction||replacementCheck!==undefined)throw new ProjectValidationError('Invalid protected store construction.');
      const boundary=createProjectReplacementProtection(this,ProjectValidationError,(json,permission,filePath)=>{
        const project=this.importProjectJson(json,permission);
        if(filePath!==undefined)this.session.filePath=filePath;
        return project;
      });
      this.#testReplacementCheck=boundary.check;protectedStores.set(this,boundary);
    }
    if(replacementCheck!==undefined){
      if(isolation!=='ISOLATED_TEST'||typeof replacementCheck!=='function')
        throw new ProjectValidationError('Replacement permission hooks require a fresh isolated test store.');
      this.#testReplacementCheck=replacementCheck;
    }
  }
  #requireReplacement(operation:ProjectReplacementOperation,args:readonly unknown[],permission:unknown):void {
    if(!this.#testReplacementCheck)return;
    if(this.#checkingReplacement)throw new ProjectValidationError('Project replacement permission denied.');
    this.#checkingReplacement=true;
    try{
      const context=Object.freeze({store:this,generation:this.sessionGeneration,operation,args:Object.freeze([...args])});
      if(this.#testReplacementCheck(context,permission)!==true)
        throw new ProjectValidationError('Project replacement permission denied.');
    }finally{this.#checkingReplacement=false;}
  }
  public acceptsEvidence(device: Device): boolean {
    return device.evidenceProvenance === undefined || device.evidenceProvenance === 'PHYSICAL_NETWORK' || this.isolation === 'ISOLATED_TEST';
  }
  // Process-local lifetime only; never part of ProjectSession or saved bundles.
  private sessionGeneration = Symbol();
  private cameraReadSession = crypto.randomUUID();

  public getCameraReadStamp(id: string): string | undefined {
    const matches = this.getDevices().filter(device => device.id === id);
    const device = matches.length === 1 ? matches[0] : undefined;
    // Invalid external IDs must not allocate revision records.
    if (!device && !this.targetReplacementRevisions.has(id)) return undefined;
    const fingerprint = device && this.cameraTargetFingerprint(device);
    const revision = this.observeTargetRevision(id, fingerprint);
    if (!device || !fingerprint || !hasIdentity(device) || device.identityConflicts?.length) return undefined;
    return this.cameraReadStamp(id, revision, fingerprint);
  }

  private cameraTargetFingerprint(device: Device): string {
    const { macAddress, onvifEndpointUuid, serialNumber, vendor, model } = device.anchor;
    const { ipAddress, port, protocol, xAddr, xAddrs } = device.network;
    return JSON.stringify([macAddress, onvifEndpointUuid, serialNumber, vendor, model,
      ipAddress, port, protocol, xAddr, xAddrs, Boolean(device.identityConflicts?.length)]);
  }

  private cameraReadStamp(id: string, revision: number, fingerprint: string): string {
    return createHash('sha256').update(JSON.stringify([this.cameraReadSession, id, revision, fingerprint])).digest('hex');
  }

  public getSessionGeneration(): symbol { return this.sessionGeneration; }
  // Store-owned, never imported or reset to an earlier value, including A -> B -> A.
  private targetRevisionCounter=0;
  private targetReplacementRevisions = new Map<string, {revision: number; fingerprint: string | undefined}>();

  private advanceTargetReplacementRevision(id: string, fingerprint: string | undefined): number {
    if (this.targetRevisionCounter >= Number.MAX_SAFE_INTEGER) {
      throw new ProjectValidationError('Target revision exhausted; target change denied.');
    }
    const revision = ++this.targetRevisionCounter;
    this.targetReplacementRevisions.set(id, {revision, fingerprint});
    return revision;
  }

  private observeTargetRevision(id: string, fingerprint: string | undefined): number {
    const previous = this.targetReplacementRevisions.get(id);
    if (previous && previous.fingerprint === fingerprint) return previous.revision;
    return this.advanceTargetReplacementRevision(id, fingerprint);
  }

  private cameraTargetsById(devices: readonly Device[], ids?: ReadonlySet<string>): Map<string, Device | undefined> {
    const targets = new Map<string, Device | undefined>();
    for (const device of devices) {
      if (!ids || ids.has(device.id)) {
        targets.set(device.id, targets.has(device.id) ? undefined : device);
      }
    }
    return targets;
  }

  private observeInventoryChanges(ids: ReadonlySet<string>, devices: readonly Device[]): void {
    const tracked = new Set([...ids].filter(id => this.targetReplacementRevisions.has(id)));
    if (!tracked.size) return;
    const targets = this.cameraTargetsById(devices, tracked);
    for (const id of tracked) {
      const device = targets.get(id);
      this.observeTargetRevision(id, device && this.cameraTargetFingerprint(device));
    }
  }

  public getTargetReplacementRevision(id: string): number {
    const device = this.cameraTargetsById(this.getDevices(), new Set([id])).get(id);
    return this.observeTargetRevision(id, device && this.cameraTargetFingerprint(device));
  }
  private metadataContext?: { owner: symbol; value: MetadataWriteContext };
  public getMetadataWriteContext(): MetadataWriteContext {
    const owner = this.getSessionGeneration();
    if (!this.metadataContext || this.metadataContext.owner !== owner) {
      this.metadataContext = { owner, value: { version: 1, projectId: this.session.project.id,
        mode: this.session.mode, generation: crypto.randomUUID() } };
    }
    return { ...this.metadataContext.value };
  }
  public requireMetadataWriteContext(value: unknown): void {
    const current = this.getMetadataWriteContext();
    if (!isMetadataWriteContext(value) || value.projectId !== current.projectId || value.mode !== current.mode
      || value.generation !== current.generation) throw new MetadataWriteConflictError();
  }
  private session: ProjectSession = { mode: 'QUICK_WORK', project: makeProject('Quick Work'), dirty: false };
  private hiddenCurrentDeviceIds = new Set<string>(); // Weak identity: row-only hiding, no physical suppression claim.
  private suppression = new SessionSuppression();
  private awaitingRediscovery = new SessionSuppression();
  private currentOnlyDeviceIds = new Set<string>();
  private removedProjectIdentities: Array<{ id: string; mac?: string; uuid?: string; serial?: string }> = [];

  public getSession(): ProjectSession { const project=this.getProject(),visible=new Set(project.devices.map(d=>d.id));return { ...clone(this.session), metadataWriteContext:this.getMetadataWriteContext(), project, projectMemberDeviceIds:this.session.mode==='PROJECT'?this.getProjectMemberDevices().map(device=>device.id):[], currentListSuppression:{count:this.suppression.count,awaitingRediscovery:this.awaitingRediscovery.count,hiddenDeviceIds:this.getDevices().filter(d=>!visible.has(d.id)).map(d=>d.id)} }; }
  public getProject(): SiteProject {
    const project = clone(this.session.project);
    const targets = this.cameraTargetsById(this.getDevices());
    project.devices = project.devices.filter(device => !this.hiddenCurrentDeviceIds.has(device.id)&&!this.suppression.hides(device,this.getDevices())&&!this.awaitingRediscovery.hides(device,this.getDevices()))
      .map(device => {
        const current = targets.get(device.id);
        const fingerprint = current && this.cameraTargetFingerprint(current);
        const revision = this.observeTargetRevision(device.id, fingerprint);
        return {...device, cameraTargetRevision: revision,
          cameraReadStamp: fingerprint && this.cameraReadStamp(device.id, revision, fingerprint)};
      });
    project.totalDevices = project.devices.length;
    return project;
  }

  private resetTransientDeviceState(): void {
    this.sessionGeneration = Symbol();
    this.cameraReadSession = crypto.randomUUID();
    this.targetReplacementRevisions.clear();
    this.hiddenCurrentDeviceIds.clear(); this.currentOnlyDeviceIds.clear(); this.removedProjectIdentities = [];
  }

  public startQuickWork(permission?:unknown): SiteProject {
    this.#requireReplacement('startQuickWork',[],permission);
    this.resetTransientDeviceState();
    this.session = { mode: 'QUICK_WORK', project: makeProject('Quick Work'), dirty: false };
    return this.session.project;
  }

  public createNewProject(name: string, location = '', description = '',permission?:unknown): SiteProject {
    this.#requireReplacement('createNewProject',[name,location,description],permission);
    if (!name.trim()) throw new ProjectValidationError('Project name is required.');
    this.resetTransientDeviceState(); this.session = { mode: 'PROJECT', project: makeProject(name.trim(), location.trim(), description.trim()), dirty: true };
    this.appendHistory({ type:'PROJECT_CREATED', title:'Project Created', summary:`Project “${this.session.project.name}” was created.`, details:{ creationMethod:'NEW_PROJECT' } });
    return this.session.project;
  }

  public createProjectFromCurrentResults(name: string, description = '',permission?:unknown): SiteProject {
    this.#requireReplacement('createProjectFromCurrentResults',[name,description],permission);
    if (!name.trim()) throw new ProjectValidationError('Project name is required.');
    const current = this.getProject();
    const project = makeProject(name.trim(), current.siteLocation, description.trim());
    project.devices = clone(current.devices);
    project.totalDevices = project.devices.length;
    project.collisions = clone(current.collisions);
    project.rogueDhcpEvents = clone(current.rogueDhcpEvents);
    project.auditLogs = clone(current.auditLogs);
    this.resetTransientDeviceState(); this.session = { mode: 'PROJECT', project, dirty: true };
    this.appendHistory({ type:'PROJECT_CREATED', title:'Project Created from Current Results', summary:`Project “${project.name}” was created with ${project.devices.length} device(s).`, details:{ creationMethod:'CURRENT_RESULTS', deviceCount:project.devices.length } });
    for (const device of project.devices) this.appendHistory({ type:'DEVICE_ADDED', title:'Added to Project', summary:'Device was added when the Project was created from current results.', deviceId:device.id });
    return project;
  }

  public upsertDevice(device: Device, membershipHistory: 'DEVICE_ADDED'|'DEVICE_RE_ADDED' = 'DEVICE_ADDED', runtime = false): Device {
    if (!this.acceptsEvidence(device)) throw new ProjectValidationError('Nonphysical discovery evidence requires an isolated test inventory.');
    const devices = this.session.project.devices;
    device.anchor = canonicalAnchor(device.anchor);
    const selection = selectIdentity(devices,device);
    const affectedTargets = new Set(selection.related.map(related => related.id));
    // Scope only record continuity to provenance; ordinary storage selection remains unchanged.
    const continuityEligible = devices.filter(existing => (existing.evidenceProvenance || 'PHYSICAL_NETWORK') === (device.evidenceProvenance || 'PHYSICAL_NETWORK'));
    const continuitySelection = selectIdentity(continuityEligible, device);
    if (continuitySelection.index < 0 && continuitySelection.ambiguous) {
      const typedAnchors = (value: Device) => {
        const anchor = canonicalAnchor(value.anchor);
        return JSON.stringify([anchor.macAddress, anchor.onvifEndpointUuid ?? null, anchor.serialNumber ?? null]);
      };
      const repeated = continuityEligible.filter(existing => existing.id === device.id
        && existing.network.ipAddress === device.network.ipAddress
        && (existing.evidenceProvenance || 'PHYSICAL_NETWORK') === (device.evidenceProvenance || 'PHYSICAL_NETWORK')
        && typedAnchors(existing) === typedAnchors(device)
        && existing.identityConflicts?.some(conflict => conflict.reason === 'Ambiguous physical identity matches'));
      if (repeated.length === 1) {
        // Do not consume incoming status, anchors, conflict diagnostics or technician metadata.
        repeated[0].lastSeenAt = device.lastSeenAt;
        return repeated[0];
      }
    }
    const existingIndex = selection.index;
    if (existingIndex < 0 && selection.related.length) {
      const conflict = { detectedAt:new Date().toISOString(), reason:selection.ambiguous ? 'Ambiguous physical identity matches' : 'Conflicting physical identity evidence', existingMac:selection.related[0].anchor.macAddress, incomingMac:device.anchor.macAddress, existingUuid:selection.related[0].anchor.onvifEndpointUuid, incomingUuid:device.anchor.onvifEndpointUuid };
      for (const related of selection.related) related.identityConflicts=[...(related.identityConflicts||[]),conflict];
      device={...device,identityConflicts:[...(device.identityConflicts||[]),conflict]};
      if(devices.some(d=>d.id===device.id)) device.id=`${device.id}:conflict:${crypto.randomUUID()}`;
    }

    let storedDevice: Device;
    const previousIp = existingIndex >= 0 ? devices[existingIndex].network.ipAddress : undefined;
    if (existingIndex >= 0) {
      const existing = devices[existingIndex];
      const history = Array.from(new Set([...(existing.network.ipAddressHistory || [existing.network.ipAddress]), existing.network.ipAddress, device.network.ipAddress]));
      devices[existingIndex] = {
        ...existing, ...device, id: existing.id,
        anchor: mergeAnchors(existing.anchor, device.anchor),
        network: { ...existing.network, ...device.network, ipAddressHistory: history },
        technician: { ...device.technician, ...existing.technician },
        // Retain old observations only when this update keeps the observed address.
        reachability: {
          ...(previousIp === device.network.ipAddress ? existing.reachability :
            { neighborObservations: existing.reachability?.neighborObservations }),
          ...device.reachability,
        },
        diagnostics: device.diagnostics ?? (previousIp === device.network.ipAddress ?
          existing.diagnostics : existing.diagnostics && { checks: existing.diagnostics.checks }),
        sessionVerification: device.sessionVerification ?? (device.reachability?.lastSuccessfulResponseAt || device.reachability?.wsDiscoveryRespondedAt
          ? 'VERIFIED' : previousIp === device.network.ipAddress ? existing.sessionVerification : 'NOT_VERIFIED'),
        lastSeenAt: new Date().toISOString(),
      };
      storedDevice = devices[existingIndex];
    } else {
      device.network.ipAddressHistory = device.network.ipAddressHistory || [device.network.ipAddress];
      devices.push(device);
      storedDevice = device;
    }

    for (let i = devices.length - 1; i >= 0; i--) {
      const candidate = devices[i];
      if (candidate === storedDevice) continue;
      if (selection.ambiguous || existingIndex < 0 || !sameIdentity(storedDevice,candidate)) continue;
      storedDevice.anchor = mergeAnchors(candidate.anchor,storedDevice.anchor);
      storedDevice.network.ipAddressHistory = Array.from(new Set([...(candidate.network.ipAddressHistory || [candidate.network.ipAddress]), ...(storedDevice.network.ipAddressHistory || [storedDevice.network.ipAddress])]));
      storedDevice.technician = { ...candidate.technician, ...storedDevice.technician };
      storedDevice.reachability = {
        ...(candidate.network.ipAddress === storedDevice.network.ipAddress ? candidate.reachability :
          { neighborObservations: candidate.reachability?.neighborObservations }),
        ...storedDevice.reachability,
      };
      affectedTargets.add(candidate.id);
      devices.splice(i, 1);
    }
    affectedTargets.add(storedDevice.id);
    this.observeInventoryChanges(affectedTargets, devices);
    this.session.project.totalDevices=devices.length;
    // Read-only discovery can surface a new row without adding it to saved membership.
    if(runtime&&existingIndex<0&&this.session.mode==='PROJECT')this.currentOnlyDeviceIds.add(storedDevice.id);
    if(!runtime)this.currentOnlyDeviceIds.delete(storedDevice.id);
    if(!runtime)this.markDirty();
    if (!runtime && this.session.mode === 'PROJECT') {
      if (existingIndex < 0) this.appendHistory({ type:membershipHistory, title:membershipHistory==='DEVICE_RE_ADDED'?'Re-added to Project':'Added to Project', summary:membershipHistory==='DEVICE_RE_ADDED'?'A previously removed stable identity was explicitly re-added to the Project.':'A stable device identity was added to the Project.', deviceId:storedDevice.id, details:{operation:'ADD_TO_EXISTING_PROJECT',result:membershipHistory==='DEVICE_RE_ADDED'?'RE_ADDED':'ADDED'} });
      else if (previousIp !== storedDevice.network.ipAddress) this.appendHistory({ type:'IP_ADDRESS_CHANGED', title:'IP Address Changed', summary:`IP changed from ${previousIp} to ${storedDevice.network.ipAddress}.`, deviceId:storedDevice.id, details:{ previousIp, currentIp:storedDevice.network.ipAddress } });
    }
    return storedDevice;
  }

  public applyDiagnosticRefresh(observed:Device, relationship?:DiagnosticNetworkRelationship):Device|undefined {
    const current=this.getDeviceById(observed.id);
    if(!current||current.network.ipAddress!==observed.network.ipAddress)return;
    // Background diagnostics carry a cloned, possibly older discovery snapshot.
    // Only explicit freshly recomputed relationship fields may replace current topology.
    const reachability=relationship?{...current.reachability,
      subnetClassification:relationship.subnetClassification,
      relationshipAdapter:clone(relationship.relationshipAdapter),
      pairEligibility:clone(relationship.pairEligibility)}:current.reachability;
    const diagnostic=observed.diagnostics;
    const runStart=Date.parse(diagnostic?.lastRunStartedAt ?? '');
    const runEnd=Date.parse(diagnostic?.lastRunCompletedAt ?? '');
    const overlappedCollision=this.session.project.collisions.some(record=>{
      if(record.ipAddress!==current.network.ipAddress)return false;
      const detected=Date.parse(record.detectedAt);
      const transition=Date.parse(record.updatedAt ?? record.detectedAt);
      return detected<=runEnd&&transition>=runStart;
    });
    const sharedAddress=overlappedCollision||current.status==='COLLISION'||this.getDevices().some(device=>
      device.id!==current.id&&device.network.ipAddress===current.network.ipAddress);
    const diagnostics=sharedAddress&&diagnostic ? {
      ...diagnostic,
      lastSuccessfulContactAt:current.diagnostics?.lastSuccessfulContactAt,
      checks:diagnostic.checks.map(check=>check.targetIp===current.network.ipAddress&&
        (!diagnostic.lastRunStartedAt||check.timestamp>=diagnostic.lastRunStartedAt)
        ? {...check,ambiguousIdentity:true} : check),
    } : diagnostic;
    return this.upsertDevice({...current,diagnostics,
      reachability,
      status:sharedAddress?current.status:observed.status,
      statusMessage:sharedAddress?current.statusMessage:observed.statusMessage,
      sessionVerification:sharedAddress?current.sessionVerification:observed.sessionVerification},'DEVICE_ADDED',true);
  }

  public updateDeviceTechnicianFields(id: string, fields: { name?: string; location?: string; notes?: string }): Device {
    const device = this.getDeviceById(id);
    if (!device) throw new ProjectValidationError('Device not found.');
    if(fields.name!==undefined && (typeof fields.name!=='string'||fields.name.length>100))throw new ProjectValidationError('Name must be text with at most 100 characters.');
    if(fields.notes!==undefined && (typeof fields.notes!=='string'||fields.notes.length>1000))throw new ProjectValidationError('Notes must be text with at most 1000 characters.');
    if(Object.keys(fields).length===1 && fields.notes!==undefined && fields.notes===(device.technician?.notes||''))return device;
    if(Object.keys(fields).length===1 && fields.name!==undefined && fields.name===(device.technician?.name||''))return device;
    const before = clone(device.technician || {}); device.technician = { ...device.technician, ...fields };
    this.markDirty();
    if (this.session.mode === 'PROJECT') {
      if (fields.name !== undefined && fields.name !== before.name) this.appendHistory({type:'TECHNICIAN_NAME_CHANGED',title:'Device Name Changed',summary:'Technician changed the device name.',deviceId:id,details:{before:before.name||'',after:fields.name}});
      if (fields.location !== undefined && fields.location !== before.location) this.appendHistory({type:'LOCATION_CHANGED',title:'Device Location Changed',summary:'Technician changed the device location.',deviceId:id,details:{before:before.location||'',after:fields.location}});
      if (fields.notes !== undefined && fields.notes !== before.notes) this.appendHistory({type:'NOTES_UPDATED',title:'Notes Updated',summary:'Technician updated device notes.',deviceId:id});
    }
    return device;
  }

  public getDevices(): Device[] { return this.session.project.devices; }
  public getProjectMemberDevices(): Device[] { return this.session.project.devices.filter(device => !this.currentOnlyDeviceIds.has(device.id)); }
  public isProjectMember(id: string): boolean { return this.getProjectMemberDevices().some(device => device.id === id); }
  public applyReverification(memberDevices: Device[], liveOnlyDevices: Device[], persistentChanged: boolean, _dirtyBefore: boolean): void {
    const memberIds = new Set(memberDevices.map(device => device.id));
    const devices = [...clone(memberDevices), ...clone(liveOnlyDevices).filter(device => !memberIds.has(device.id))];
    this.observeInventoryChanges(new Set(this.targetReplacementRevisions.keys()), devices);
    this.session.project.devices = devices;
    this.currentOnlyDeviceIds = new Set(liveOnlyDevices.filter(device => !memberIds.has(device.id)).map(device => device.id));
    for (const device of memberDevices) if (device.sessionVerification === 'VERIFIED') this.restoreDiscoveredDevice(device);
    this.session.project.totalDevices = this.session.project.devices.length;
    reconcileCollisionState(this.session.project.devices,this.session.project.collisions);
    // Current store state is authoritative; a pre-discovery dirty snapshot may be obsolete.
    this.session.dirty = this.session.dirty || persistentChanged;
    if (persistentChanged) this.session.project.updatedAt = new Date().toISOString();
  }
  public confirmProjectReplacement(originalId: string, replacement: Device): Device {
    const index = this.session.project.devices.findIndex(device => device.id === originalId && !this.currentOnlyDeviceIds.has(device.id));
    if (index < 0) throw new ProjectValidationError('Original Project device is no longer available for replacement review.');
    const original = this.session.project.devices[index];
    if (this.getProjectMemberDevices().some(device => device !== original && sameIdentity(device, replacement))) {
      throw Object.assign(new ProjectValidationError('This replacement candidate is no longer available. Run Reverify again.'), { code: 'REPLACEMENT_ALREADY_OWNED' });
    }
    const timestamp = new Date().toISOString();
    const history = Array.from(new Set([...(original.network.ipAddressHistory || [original.network.ipAddress]), original.network.ipAddress, replacement.network.ipAddress]));
    const updated: Device = { ...original, ...clone(replacement), id: original.id, technician: clone(original.technician), firstSeenAt: original.firstSeenAt, anchor: clone(replacement.anchor), network: { ...clone(replacement.network), ipAddressHistory: history }, sessionVerification: 'VERIFIED', lastSeenAt: replacement.lastSeenAt || timestamp };
    this.advanceTargetReplacementRevision(originalId, this.cameraTargetFingerprint(updated));
    this.session.project.devices[index] = updated;
    const duplicateIndex = this.session.project.devices.findIndex((device, candidateIndex) => candidateIndex !== index && device.id === replacement.id && this.currentOnlyDeviceIds.has(device.id));
    if (duplicateIndex >= 0) {
      this.session.project.devices.splice(duplicateIndex, 1);
      this.observeInventoryChanges(new Set([replacement.id]), this.getDevices());
    }
    this.currentOnlyDeviceIds.delete(replacement.id); this.hiddenCurrentDeviceIds.delete(original.id);
    this.appendHistory({ type:'REPLACEMENT_CONFIRMED', title:'Replacement Confirmed', summary:'Technician confirmed Project device replacement.', deviceId:original.id, timestamp, level:'SUCCESS', category:'EDGE_CASE', result:'SUCCESS', details: { previousIdentity: { macAddress: original.anchor.macAddress, onvifEndpointUuid: original.anchor.onvifEndpointUuid, serialNumber: original.anchor.serialNumber, ipAddress: original.network.ipAddress }, replacementIdentity: { macAddress: replacement.anchor.macAddress, onvifEndpointUuid: replacement.anchor.onvifEndpointUuid, serialNumber: replacement.anchor.serialNumber, ipAddress: replacement.network.ipAddress } } });
    this.markDirty();
    return clone(updated);
  }
  public removeDeviceFromCurrentList(id: string): Device {
    const device = this.getDeviceById(id);
    if (!device) throw new ProjectValidationError('Device not found.');
    this.advanceTargetReplacementRevision(id, this.cameraTargetFingerprint(device));
    if(!this.suppression.add(device,this.getDevices()))this.hiddenCurrentDeviceIds.add(id);
    return clone(device);
  }
  public removeDeviceFromProject(id: string): Device {
    if (this.session.mode !== 'PROJECT') throw new ProjectValidationError('Remove from Project is available only for a saved Project session.');
    const index = this.session.project.devices.findIndex(device => device.id === id);
    if (index < 0) throw new ProjectValidationError('Device not found.');
    this.advanceTargetReplacementRevision(id, undefined);
    const [device] = this.session.project.devices.splice(index, 1);
    this.appendHistory({ type:'DEVICE_REMOVED', title:'Removed from Project', summary:'Technician explicitly removed this device from Project membership.', deviceId:device.id, details:{ operation:'REMOVE_FROM_PROJECT', identity:{ macAddress:device.anchor.macAddress,onvifEndpointUuid:device.anchor.onvifEndpointUuid,serialNumber:device.anchor.serialNumber } } });
    this.hiddenCurrentDeviceIds.delete(id); this.currentOnlyDeviceIds.delete(id);
    this.removedProjectIdentities.push({ id, mac: device.anchor.macAddress?.toLowerCase(), uuid: device.anchor.onvifEndpointUuid?.toLowerCase(), serial: device.anchor.serialNumber?.toLowerCase() });
    this.markDirty();
    return clone(device);
  }
  public getSuppressionDiagnostics(){return {...this.suppression.diagnostics(),awaitingRediscovery:this.awaitingRediscovery.count,weakHiddenRows:this.hiddenCurrentDeviceIds.size};}
  public rediscoverManuallyRemoved():void {
    // Clearing intent does not turn retained database snapshots into new observations.
    this.suppression.moveTo(this.awaitingRediscovery);
  }
  public restoreDiscoveredDevice(device: Device): void {
    this.suppression.hides(device,this.getDevices());
    this.awaitingRediscovery.releaseObserved(device,this.getDevices());
    this.hiddenCurrentDeviceIds.delete(device.id);
    const mac=device.anchor.macAddress?.toLowerCase(),uuid=device.anchor.onvifEndpointUuid?.toLowerCase(),serial=device.anchor.serialNumber?.toLowerCase();
    const removed = this.removedProjectIdentities.find(identity => identity.id===device.id || Boolean((mac&&identity.mac===mac)||(uuid&&identity.uuid===uuid)||(serial&&identity.serial===serial)));
    if (removed) this.currentOnlyDeviceIds.add(device.id);
  }
  public getDeviceByMac(mac: string): Device | undefined { const matches=this.getDevices().filter(d => Boolean(canonicalMac(mac)) && canonicalMac(d.anchor.macAddress) === canonicalMac(mac)); return matches.length===1 ? matches[0] : undefined; }
  public getDeviceById(id: string): Device | undefined { return this.getDevices().find(device => device.id === id); }
  public getDeviceByIdentifier(identifier: string): Device | undefined { return this.getDeviceById(identifier) || this.getDeviceByMac(identifier); }
  public recordCollision(collision: IPCollisionRecord): void { const existing = this.session.project.collisions.find(c => (collision.id&&c.id===collision.id)||c.ipAddress === collision.ipAddress); if (existing) { const id=existing.id||collision.id,detectedAt=existing.detectedAt;Object.assign(existing,collision,{id,detectedAt}); } else this.session.project.collisions.push(collision); this.markDirty(); }
  public getCollisions(): IPCollisionRecord[] { return this.session.project.collisions; }
  public recordRogueDhcp(event: RogueDHCPOffer): void { this.session.project.rogueDhcpEvents.push(event); this.markDirty(); }
  public getRogueDhcpEvents(): RogueDHCPOffer[] { return this.session.project.rogueDhcpEvents; }
  // Operational observations remain visible and are captured by the next explicit Save,
  // like monitoring snapshots. They do not independently represent a document edit.
  public appendHistory(event: AppendProjectHistory, runtime = false): void { if (this.session.mode !== 'PROJECT') return; this.session.project.auditLogs = ProjectHistoryService.bounded([...this.session.project.auditLogs, ProjectHistoryService.create(event)]); if(!runtime)this.markDirty(); }
  public recordProjectAudit(entry: SiteProject['auditLogs'][number]): void { if (this.session.mode !== 'PROJECT') return; this.session.project.auditLogs = ProjectHistoryService.bounded([...this.session.project.auditLogs, clone(entry)]); this.markDirty(); }
  public listProjectHistory(filter: ProjectHistoryFilter = 'ALL', deviceId?: string) { return this.session.mode === 'PROJECT' ? ProjectHistoryService.list(this.session.project.auditLogs, filter, deviceId) : []; }
  public recordConfigurationHistory(deviceId:string, operation:string, result:'SUCCESS'|'FAILED'|'CANCELLED'|'UNKNOWN', details:Record<string,unknown>={}) { this.appendHistory({type:'CONFIGURATION',title:'Configuration Operation',summary:`${operation} completed with result ${result}.`,deviceId,result,level:result==='SUCCESS'?'SUCCESS':result==='FAILED'?'ERROR':'INFO',category:'PROVISIONING',details:{operation,...details}}); }

  #requireExport(operation:ProjectExportOperation,args:readonly unknown[],permission:unknown){
    const boundary=protectedStores.get(this);
    if(boundary&&!boundary.checkExport(operation,args,permission))throw new ProjectReplacementAuthorityError('BLOCKED','EXPORT_PERMISSION_DENIED');
  }
  #serializeProject():string{
    if (this.session.mode !== 'PROJECT') throw new ProjectValidationError('Create a project before saving Quick Work results.');
    return JSON.stringify(this.toBundle(), null, 2);
  }
  public exportProjectJson(permission?:unknown): string {
    this.#requireExport('exportProjectJson',[],permission);return this.#serializeProject();
  }

  public exportProjectJsonForSave(permission?:unknown): string {
    this.#requireExport('exportProjectJsonForSave',[],permission);
    if (this.session.mode !== 'PROJECT') throw new ProjectValidationError('Create a project before saving Quick Work results.');
    const hadSavedAt = Object.prototype.hasOwnProperty.call(this.session.project, 'lastSavedAt');
    const previousSavedAt = this.session.project.lastSavedAt, previousUpdatedAt = this.session.project.updatedAt;
    const now = new Date().toISOString();
    this.session.project.lastSavedAt = now;
    this.session.project.updatedAt = now;
    let content: string;
    try { content = JSON.stringify(this.toBundle(), null, 2); }
    catch (error) {
      if (hadSavedAt) this.session.project.lastSavedAt = previousSavedAt;
      else delete this.session.project.lastSavedAt;
      this.session.project.updatedAt = previousUpdatedAt;
      throw error;
    }
    this.session.dirty = false;
    return content;
  }

  public importProjectJson(jsonData: string,permission?:unknown): SiteProject {
    this.#requireReplacement('importProjectJson',[jsonData],permission);
    let parsed: unknown;
    try { parsed = JSON.parse(jsonData); } catch { throw new ProjectValidationError('The project file is not valid JSON.'); }
    const project = this.parseBundle(parsed);
    this.resetTransientDeviceState(); this.session = { mode: 'PROJECT', project, dirty: false };
    return this.getProject();
  }

  public async openProject(filePath: string): Promise<SiteProject> {
    const boundary=protectedStores.get(this);
    if(boundary)return boundary.openProject(filePath,()=>fs.readFile(filePath,'utf8'));
    const project = this.importProjectJson(await fs.readFile(filePath, 'utf8')); this.session.filePath = filePath; return project;
  }

  public async saveProject(filePath?:string,permission?:unknown): Promise<string> {
    this.#requireExport('saveProject',[filePath],permission);
    if(filePath===undefined)filePath=this.session.filePath;
    if (!filePath) throw new ProjectValidationError('Choose a .cctvproj file location first.');
    if (!filePath.toLowerCase().endsWith('.cctvproj')) throw new ProjectValidationError('Project filename must use the .cctvproj extension.');
    if (this.session.mode !== 'PROJECT') throw new ProjectValidationError('Quick Work is not persisted automatically. Create a project first.');
    if (filePath !== this.session.filePath) {
      try {
        const parsed = JSON.parse(await fs.readFile(filePath, 'utf8')) as Record<string, unknown>;
        const existingId = parsed.format === PROJECT_FORMAT && isObject(parsed.project) ? parsed.project.id : parsed.id;
        if (existingId !== this.session.project.id) throw new ProjectValidationError('Refusing to overwrite an unrelated file. Choose another filename.');
      } catch (error) {
        if (error instanceof ProjectValidationError) throw error;
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    const hadSavedAt = Object.prototype.hasOwnProperty.call(this.session.project, 'lastSavedAt');
    const previousSavedAt = this.session.project.lastSavedAt, previousUpdatedAt = this.session.project.updatedAt;
    const now = new Date().toISOString();
    this.session.project.lastSavedAt = now;
    this.session.project.updatedAt = now;
    let json: string;
    try { json = this.#serializeProject(); }
    catch (error) {
      if (hadSavedAt) this.session.project.lastSavedAt = previousSavedAt;
      else delete this.session.project.lastSavedAt;
      this.session.project.updatedAt = previousUpdatedAt;
      throw error;
    }
    const tempPath = `${filePath}.${crypto.randomUUID()}.tmp`;
    let renameStarted = false;
    try {
      await fs.mkdir(dirname(filePath), { recursive: true });
      await fs.writeFile(tempPath, json, { encoding: 'utf8', flag: 'wx' });
      renameStarted = true;
      await fs.rename(tempPath, filePath);
    } catch (error) {
      // Only a definite pre-rename failure with unchanged content permits restoration.
      if (!renameStarted) {
        let matchesAttemptedSnapshot = false;
        try { matchesAttemptedSnapshot = this.#serializeProject() === json; } catch { /* Preserve unconfirmed state. */ }
        if (matchesAttemptedSnapshot) {
          if (hadSavedAt) this.session.project.lastSavedAt = previousSavedAt;
          else delete this.session.project.lastSavedAt;
          this.session.project.updatedAt = previousUpdatedAt;
        }
      }
      await fs.rm(tempPath, { force: true }).catch(() => undefined);
      throw error;
    }
    this.session.filePath = filePath;
    // File I/O may overlap accepted edits. Only the exact persisted snapshot is clean.
    let matchesSavedSnapshot = false;
    try { matchesSavedSnapshot = this.#serializeProject() === json; } catch { /* Unconfirmed content stays dirty. */ }
    this.session.dirty = !matchesSavedSnapshot;
    return filePath;
  }

  public async saveAs(filePath: string): Promise<string> { return this.saveProject(filePath); }

  private toBundle(): CctvProjectBundle {
    const project = sanitize(clone(this.session.project)) as SiteProject;
    project.devices = this.session.project.devices.filter(device => !this.currentOnlyDeviceIds.has(device.id)).map(prepareDeviceForSave);
    project.totalDevices = project.devices.length;
    validateProject(project);
    return { format: PROJECT_FORMAT, schemaVersion: PROJECT_SCHEMA_VERSION, applicationVersion: APPLICATION_VERSION, project };
  }

  private parseBundle(value: unknown): SiteProject {
    let project: unknown;
    if (isObject(value) && value.format === PROJECT_FORMAT) {
      if (value.schemaVersion !== PROJECT_SCHEMA_VERSION) throw new ProjectValidationError(`Unsupported project schema version: ${String(value.schemaVersion)}.`);
      project = value.project;
    } else if (isObject(value) && typeof value.id === 'string' && Array.isArray(value.devices)) {
      project = value;
    } else throw new ProjectValidationError('Unsupported project file format.');
    validateProject(project);
    const loaded = sanitize(clone(project)) as SiteProject;
    loaded.auditLogs = ProjectHistoryService.bounded(Array.isArray(loaded.auditLogs) ? loaded.auditLogs : []);
    loaded.totalDevices = loaded.devices.length;
    if (loaded.devices.some(device=>!this.acceptsEvidence(device))) throw new ProjectValidationError('Nonphysical evidence cannot be opened in technician inventory.');
    loaded.devices = loaded.devices.map(prepareLoadedDevice);
    return loaded;
  }

  private markDirty(): void { this.session.project.totalDevices = this.session.project.devices.length; this.session.project.updatedAt = new Date().toISOString(); this.session.dirty = true; }
}

/** Fresh composition only; ordinary staging stores and isolated hooks stay independent. */
export function createProtectedProjectStore(isolation:'TECHNICIAN'|'ISOLATED_TEST'='TECHNICIAN'){
  return new SiteProjectDatabase(isolation,undefined,protectedConstruction);
}
export function claimProjectReplacementAuthority(store:SiteProjectDatabase){
  const boundary=protectedStores.get(store);
  if(!boundary)throw new ProjectReplacementAuthorityError('BLOCKED','UNPROTECTED_STORE');
  return boundary.claim();
}
export const projectDb = createProtectedProjectStore();
