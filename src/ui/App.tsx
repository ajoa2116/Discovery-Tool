import { isMetadataWriteContext, MetadataWriteConflictError } from '../shared/metadata_write_context.ts';
import { cameraModalTargetKey } from '../shared/camera_configuration.ts';
import { toggleVisibleSelection } from '../shared/device_selection.ts';
import {SelectedDeviceActions} from './components/SelectedDeviceActions.tsx';
import { isActiveCollision } from '../shared/collision_state.ts';
import { isAdapterCollection } from '../shared/advanced_scan_contract.ts';
import { normalizeIPv4, prefixMask } from '../shared/address_validation.ts';
import { AttentionActions } from './components/AttentionActions.tsx';
import { activeCollisionChoices, diagnosticPresentation, DiagnosticRequest, hasUnsavedAttention } from '../shared/technician_attention.ts';
import { TaskSnapshot } from '../shared/tasks.ts';
import {ReportSetPanel} from './components/ReportSetPanel.tsx';
import {ReportSetSnapshot} from '../shared/report_set.ts';
import { Tasks } from './components/Tasks.tsx';
import { NetworkAdapterModal } from './components/NetworkAdapterModal.tsx';
import { pairAdapterInterfaces } from '../shared/pair_adapter.ts';
import { ForegroundSnapshot, foregroundFailed, foregroundActive, isForegroundSnapshot, reconcileForeground } from '../shared/discovery_session.ts';
import { connectProgress, ProgressConnectionState } from './progress_connection.ts';
import { requestJson } from './bounded_request.ts';
import { discoveryNotification } from '../shared/discovery_evidence.ts';
import { describeStagedDevice, dismissStagingNotice, emptyDeviceStaging, removeStagedDevice, stageNotifiedDevice, stagingReference, type StagingNotice } from './device_staging.ts';
import React, { useState, useEffect, useRef } from 'react';
import {
  SiteProject,
  Device,
  IPCollisionRecord,
  RogueDHCPOffer,
  NICInfo,
  ProjectSession,
  PairSessionState,
} from '../types/index.ts';
import { MasterDeviceTable } from './components/MasterDeviceTable.tsx';
import { collisionKeyForDevice } from '../shared/duplicate_assistant.ts';
import { DuplicateDrawer } from './components/DuplicateDrawer.tsx';
import { RogueDhcpBanner } from './components/RogueDhcpBanner.tsx';
import { LegacyOnboardModal } from './components/LegacyOnboardModal.tsx';
import { NetworkConfigModal } from './components/NetworkConfigModal.tsx';
import { CameraBrowserWorkspace } from './components/CameraBrowserWorkspace.tsx';
import { NewDeviceNotification } from './components/NewDeviceNotification.tsx';
import { CameraLocationRefreshError, DeviceInspectorDrawer } from './components/DeviceInspectorDrawer.tsx';
import { BulkReIpModal } from './components/BulkReIpModal.tsx';
import { BulkDeviceConfigurationModal } from './components/BulkDeviceConfigurationModal.tsx';
import { SiteSurveyReportModal } from './components/SiteSurveyReportModal.tsx';
import { AdvancedScanModal } from './components/AdvancedScanModal.tsx';
import { PairNetworkModal } from './components/PairNetworkModal.tsx';
import { ProjectReverifyModal } from './components/ProjectReverifyModal.tsx';
import { AddExistingPreview, AddToExistingProjectModal } from './components/AddToExistingProjectModal.tsx';
import { ProjectHistoryModal } from './components/ProjectHistory.tsx';
import { SettingsMenu, isUiPreflight, UiMonitoringStatus, UiPreflight } from './components/SettingsMenu.tsx';
import {
  ShieldCheck,
  Search,
  RefreshCw,
  FolderOpen,
  Save,
  Layers,
  SlidersHorizontal,
  Plus,
  Play,
  Network,
  Activity,
  CheckCircle,
  HardDrive,
  FileCheck,
  Printer,
  Hash,
  Wrench,
  Settings,
  Filter,
  ChevronDown,
} from 'lucide-react';
import { applyTheme } from './theme.ts';
import { saveProjectDownload } from './project_download.ts';
import { ApplicationPreferences, persistApplicationPreferences, readApplicationPreferences, resolveOpenPreference, shouldNotifyForDiscovery, updateApplicationPreferences } from './preferences.ts';

class ProjectCreationError extends Error {
  constructor(readonly outcome:'rejected'|'blocked'|'uncertain'|'refresh'|'obsolete'){super(outcome);}
}

export default function App() {
  // Regression markers: obsolete useState<TaskItem[]>([]) activity state and unsafe global Available IPs finder are intentionally absent.
  // Appearance retains ['LIGHT','DARK','SYSTEM'] through SettingsMenu; persistence remains browser-local.
  const [inventorySnapshot, setInventorySnapshot] = useState<{ project: SiteProject | null; revision: number }>({ project: null, revision: 0 });
  const project = inventorySnapshot.project;
  const projectSessionContext=useRef<ProjectSession['metadataWriteContext']>(undefined);
  const [projectSession, setProjectSession] = useState<ProjectSession | null>(null);
  // Only the latest session read may apply, while this subscription lifetime owns it.
  // Explicit project updates/transitions supersede reads even when device IDs match.
  const sessionReads = useRef({ revision: 0, active: false });
  const setProject = (update: React.SetStateAction<SiteProject | null>) => {
    const revision = sessionReads.current.revision;
    setInventorySnapshot(current => {
      const nextProject = typeof update === 'function' ? update(current.project) : update;
      return current.project === nextProject && current.revision === revision ? current : { project: nextProject, revision };
    });
  };
  const [locationProjectOwner, setLocationProjectOwner] = useState({projectId:null as string|null,mode:null as ProjectSession['mode']|null,generation:0});
  const locationProjectOwnerRef = useRef(locationProjectOwner);
  const locationProjectTransitions = useRef(0);
  const [deviceStaging, setDeviceStaging] = useState(() => emptyDeviceStaging(locationProjectOwner.generation));
  // Match the existing active-project context (mode + project.id), not device IDs.
  // New/open actions also rotate ownership when reopening the same saved project.
  const ownLocationProject = (projectId:string|null,mode:ProjectSession['mode']|null,replace=false) => {
    const current=locationProjectOwnerRef.current;
    if(replace||current.projectId!==projectId||current.mode!==mode){
      const next={projectId,mode,generation:current.generation+1};
      locationProjectOwnerRef.current=next;setLocationProjectOwner(next);
      setDeviceStaging(emptyDeviceStaging(next.generation));
    }
  };
  const [projectFilename, setProjectFilename] = useState('');
  const [creationFeedback,setCreationFeedback]=useState<{text:string;owner:typeof locationProjectOwner}|null>(null);
  const creationSubmission=useRef(0);
  const openExportMarker='cctv-project-open-unresolved-v1';
  const openUncertainMessage='Project Open outcome is uncertain. Save and Save As are unavailable because the active project could not be confirmed.';
  const [replacementLabel,setReplacementLabel]=useState(()=>{
    try{const marker=sessionStorage.getItem(openExportMarker);return marker?.startsWith('new:')?'New Project':marker?.startsWith('from-current:')?'Create Project from Current Results':'Project Open';}
    catch{return 'Project replacement';}
  });
  const activeReplacementMarker=useRef<string|null>(null);
  const [openExportState,setOpenExportState]=useState<'IDLE'|'PENDING'|'UNCERTAIN'>(()=>{
    try{return sessionStorage.getItem(openExportMarker)===null?'IDLE':'UNCERTAIN';}catch{return 'UNCERTAIN';}
  });
  const openExportRef=useRef(openExportState);
  const saveRestriction=openExportState==='IDLE'?undefined:openExportState==='PENDING'
    ?'Save and Save As are unavailable while a project replacement is in progress.'
    :'Save and Save As are unavailable because the active project could not be confirmed.';
  const exportBlocked=()=>openExportRef.current!=='IDLE';
  const setOpenExport=(next:'IDLE'|'PENDING'|'UNCERTAIN',operation:'open'|'new'|'from-current'='open')=>{
    if(next==='PENDING')setReplacementLabel(operation==='new'?'New Project':operation==='from-current'?'Create Project from Current Results':'Project Open');
    try{
      if(next==='IDLE'){
        if(sessionStorage.getItem(openExportMarker)!==activeReplacementMarker.current)throw new Error('Obsolete replacement marker');
        sessionStorage.removeItem(openExportMarker);activeReplacementMarker.current=null;
      }else if(next==='PENDING'){
        const marker=operation==='open'?'unresolved':`${operation}:${crypto.randomUUID()}`;
        sessionStorage.setItem(openExportMarker,marker);activeReplacementMarker.current=marker;
      }else if(sessionStorage.getItem(openExportMarker)===null){
        sessionStorage.setItem(openExportMarker,activeReplacementMarker.current??'unresolved');
      }
    }catch{openExportRef.current='UNCERTAIN';setOpenExportState('UNCERTAIN');return false;}
    openExportRef.current=next;setOpenExportState(next);return true;
  };
  const [projectSaveNotice, setProjectSaveNotice] = useState<{owner:typeof locationProjectOwner;text:string}|null>(null);
  const saveNoticeSubmission = useRef(0);
  const openProjectInput = useRef<HTMLInputElement>(null);
  const addExistingProjectInput = useRef<HTMLInputElement>(null);
  const [interfaces, setInterfaces] = useState<NICInfo[]>([]);
  const [adapterInspected,setAdapterInspected]=useState(false);
  const [networkAdapterOpen,setNetworkAdapterOpen]=useState(false);
  const currentPairRef = useRef<PairSessionState | null>(null);
  const acceptPair = (pair:PairSessionState|null) => { const changed=JSON.stringify(currentPairRef.current)!==JSON.stringify(pair);currentPairRef.current=pair;setPairSession(pair);if(changed)setInterfaces(value=>pairAdapterInterfaces(value,pair)); };
  const [progressConnection, setProgressConnection] = useState<ProgressConnectionState>('CONNECTING');
  const [scanStatusUnavailable, setScanStatusUnavailable] = useState(false);
  const scanEpoch = useRef(0);
  const quickStartPending = useRef(false);
  const scanRequest = useRef<AbortController | null>(null);
  useEffect(() => () => { scanRequest.current?.abort(); scanRequest.current = null; }, []);
  const [foregroundScan, setForegroundScan] = useState<ForegroundSnapshot | null>(null);
  const foregroundRef = useRef<ForegroundSnapshot | null>(null);
  const [scanStarting, setScanStarting] = useState(false);
  const [stopPending, setStopPending] = useState(false);
  const [scanActionError, setScanActionError] = useState('');
  const isScanning = scanStarting || foregroundActive(foregroundScan?.session ?? null);
  const [advancedScanOpen, setAdvancedScanOpen] = useState(false);
  const [projectReverifyOpen, setProjectReverifyOpen] = useState(false);
  const [projectHistoryOwner, setProjectHistoryOwner] = useState<typeof locationProjectOwner|null>(null);
  const projectHistoryOpen = projectHistoryOwner !== null && projectHistoryOwner === locationProjectOwner && projectHistoryOwner === locationProjectOwnerRef.current;
  const openProjectHistory = () => setProjectHistoryOwner(locationProjectOwnerRef.current);
  const [diagnosticRefresh, setDiagnosticRefresh] = useState<UiMonitoringStatus>({ enabled: false, running: false, intervalMs: 30000, status:'UNAVAILABLE' });
  const diagnosticRefreshRevision = useRef(0);
  const publishDiagnosticRefresh = (value: React.SetStateAction<UiMonitoringStatus>) => {
    diagnosticRefreshRevision.current++;
    setDiagnosticRefresh(value);
  };
  const monitoringStatus = diagnosticRefresh?.status;
  const diagnosticsLabel = monitoringStatus === 'ACTIVE' || monitoringStatus === 'WAITING' ? 'Active'
    : monitoringStatus === 'OFF' || monitoringStatus === 'DEFERRED' ? 'Paused' : 'Unavailable';
  const discoveryDeferred = diagnosticRefresh?.incrementalDiscovery?.pausedForForeground ||
    diagnosticRefresh?.incrementalDiscovery?.pausedForSupport;
  // Keep the existing verified pair/restore ordering. This is not a route selection.
  const detectedAdapter = Array.isArray(interfaces) && interfaces.find(nic => typeof nic?.name === 'string' && nic.name.trim() &&
    typeof nic.ipAddress === 'string' && normalizeIPv4(nic.ipAddress) && nic.ipAddress.trim() !== '0.0.0.0');
  const [pairSession, setPairSession] = useState<PairSessionState | null>(null);
  const [pairTaskOpen,setPairTaskOpen]=useState(false);
  const [pairDevice, setPairDevice] = useState<Device | null>(null);
  const [pairModalDismissed, setPairModalDismissed] = useState(false);

  // Search & Filters (Sections 7 & 8)
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [deviceTypeFilter, setDeviceTypeFilter] = useState('ALL');
  const [manufacturerFilter,setManufacturerFilter]=useState('');
  const [configuredFilter,setConfiguredFilter]=useState('ALL');
  const [reportFilter,setReportFilter]=useState('ALL');
  const [projectFilter,setProjectFilter]=useState('ALL');
  const manufacturerOf=(device:Device)=>device.anchor.vendor?.trim()||'Unknown';
  const manufacturers=Array.from(new Set((project?.devices||[]).map(manufacturerOf))).sort((a,b)=>a.localeCompare(b));
  const resetFilters=()=>{setStatusFilter('ALL');setDeviceTypeFilter('ALL');setManufacturerFilter('');setConfiguredFilter('ALL');setReportFilter('ALL');setProjectFilter('ALL');};

  // Selected devices for bulk operations (Section 39)
  const [selection,setSelection]=useState<{owner:typeof locationProjectOwner;ids:Map<string,string>}>(()=>({owner:locationProjectOwner,ids:new Map()}));
  const [staleSelectionNotice,setStaleSelectionNotice]=useState(0);
  const idCounts=new Map<string,number>();
  for(const device of project?.devices||[])if(typeof device.id==='string'&&device.id.trim())idCounts.set(device.id,(idCounts.get(device.id)||0)+1);
  const availableSelections=new Map((project?.devices||[]).flatMap(device=>
    idCounts.get(device.id)===1&&device.cameraReadStamp?[[device.id,device.cameraReadStamp] as const]:[]));
  const isCurrentSelection=([id,stamp]:[string,string])=>availableSelections.get(id)===stamp;
  const selectionOwned=selection.owner===locationProjectOwner&&selection.owner===locationProjectOwnerRef.current;
  const selectedDeviceIds=new Set(selectionOwned?[...selection.ids].filter(isCurrentSelection).map(([id])=>id):[]);
  const staleSelectionCount=selectionOwned?[...selection.ids].filter(entry=>!isCurrentSelection(entry)).length:selection.ids.size;
  const setSelectedDeviceIds=(update:Set<string>|((current:Set<string>)=>Set<string>))=>{
    const owner=locationProjectOwner;
    if(owner!==locationProjectOwnerRef.current)return;
    setSelection(current=>{
      if(owner!==locationProjectOwnerRef.current)return current;
      const base=current.owner===owner?new Set([...current.ids].filter(isCurrentSelection).map(([id])=>id)):new Set<string>();
      const next=typeof update==='function'?update(base):update;
      return {owner,ids:new Map([...next].flatMap(id=>{
        const stamp=availableSelections.get(id);
        return stamp?[[id,stamp] as const]:[];
      }))};
    });setStaleSelectionNotice(0);
  };
  useEffect(()=>{
    const owner=locationProjectOwner;
    setSelection(current=>{
      const next=current.owner===owner?new Map([...current.ids].filter(isCurrentSelection)):new Map<string,string>();
      if(current.owner===owner&&next.size===current.ids.size)return current;
      return {owner,ids:next};
    });
    if(staleSelectionCount)setStaleSelectionNotice(staleSelectionCount);
  },[project,locationProjectOwner]);


  // Modals & Drawers
  const [isDuplicateDrawerOpen, setIsDuplicateDrawerOpen] = useState(false);
  const [selectedCollisionId, setSelectedCollisionId] = useState<string | null>(null);
  const [isLegacyModalOpen, setIsLegacyModalOpen] = useState(false);
  const [isBulkReIpModalOpen, setIsBulkReIpModalOpen] = useState(false);
  const [isBulkDeviceConfigOpen, setIsBulkDeviceConfigOpen] = useState(false);
  const [isSiteSurveyModalOpen, setIsSiteSurveyModalOpen] = useState(false);

  const [networkDialog,setNetworkDialog] = useState<{
    deviceId:string; targetKey:string; owner:typeof locationProjectOwner; lifetime:number;
  }|null>(null);
  const networkDialogLifetime=useRef(0);
  const openNetworkConfiguration=(device:Device)=>{
    if(locationProjectOwner!==locationProjectOwnerRef.current)return;
    setNetworkDialog({deviceId:device.id,targetKey:cameraModalTargetKey('',[device]),
      owner:locationProjectOwner,lifetime:++networkDialogLifetime.current});
  };
  const networkDialogMatches=networkDialog&&networkDialog.owner===locationProjectOwner&&
    networkDialog.owner===locationProjectOwnerRef.current&&project?.id===networkDialog.owner.projectId
    ? project?.devices.filter(device=>device.id===networkDialog.deviceId)??[] : [];
  const networkDialogDevice=networkDialogMatches.length===1&&networkDialog&&
    cameraModalTargetKey('',networkDialogMatches)===networkDialog.targetKey ? networkDialogMatches[0] : null;
  useEffect(()=>{
    if(networkDialog&&!networkDialogDevice)setNetworkDialog(current=>current===networkDialog?null:current);
  },[networkDialog,networkDialogDevice]);
  const [selectedDeviceForBrowser, setSelectedDeviceForBrowser] = useState<Device | null>(null);
  const [selectedDeviceForInspector, setSelectedDeviceForInspector] = useState<Device | null>(null);
  const [diagnosticsFocus,setDiagnosticsFocus]=useState(0);
  const [diagnosticRequests,setDiagnosticRequests]=useState<Record<string,DiagnosticRequest>>({});
  const [taskSnapshot,setTaskSnapshot]=useState<TaskSnapshot&{unavailable?:boolean}>({tasks:[],active:0,attention:0});
  const [taskNavigation,setTaskNavigation]=useState({open:false,revision:0,taskId:undefined as string|undefined});
  const [attentionAction,setAttentionAction]=useState<'COLLISIONS'|'SAVE'|null>(null);
  const diagnosePending=useRef(new Set<string>());
  const [reportSet,setReportSet]=useState<ReportSetSnapshot>({members:[]});
  const [reportSetOpen,setReportSetOpen]=useState(false),[reportSetError,setReportSetError]=useState('');
  const [reportScope,setReportScope]=useState<'REPORT_SET'|'SELECTED'|undefined>();
  const reportReadRevision=useRef(0);
  const loadReportSet=async()=>{
    const revision=++reportReadRevision.current;
    try{const {response,body}=await requestJson('http://localhost:3001/api/report-set',{},fetch,5000);if(!response.ok||!Array.isArray((body as ReportSetSnapshot)?.members))throw Error();if(revision===reportReadRevision.current){setReportSet(body as ReportSetSnapshot);setReportSetError('');}return body as ReportSetSnapshot;}
    catch{if(revision===reportReadRevision.current)setReportSetError('Report Set is unavailable. Retained members have not been cleared.');}
  };
  useEffect(()=>{void loadReportSet();},[project,reportSetOpen]);
  const openReports=async()=>{
    const current=await loadReportSet();
    if(!current){window.alert('Report Set status is unavailable. Retry before choosing report membership.');return;}
    setReportScope(current.members.length?'REPORT_SET':undefined);setIsSiteSurveyModalOpen(true);
  };
  const updateReportSet=async(action:'add'|'remove'|'clear',body:unknown)=>{
    ++reportReadRevision.current;
    const result=await requestJson(`http://localhost:3001/api/report-set/${action}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)},fetch,10000);
    if(!result.response.ok||!Array.isArray((result.body as ReportSetSnapshot)?.members))throw Error('Report membership could not be updated. Select devices with unambiguous established identities and retry.');
    ++reportReadRevision.current;setReportSet(result.body as ReportSetSnapshot);setReportSetError('');
  };


  const [preferences, setPreferences] = useState<ApplicationPreferences>(() => readApplicationPreferences());
  const preferencesRef = useRef(preferences);
  const [openMenu, setOpenMenu] = useState<'PROJECT' | 'TOOLS' | 'SETTINGS' | 'SCAN' | null>(null);
  const [filtersVisible, setFiltersVisible] = useState(false);
  const filtersButton=useRef<HTMLButtonElement>(null),filtersPanel=useRef<HTMLDivElement>(null);
  const activeFilterCount=Number(statusFilter!=='ALL')+Number(deviceTypeFilter!=='ALL')+Number(manufacturerFilter!=='')+Number(configuredFilter!=='ALL')+Number(reportFilter!=='ALL')+Number(projectFilter!=='ALL');
  useEffect(()=>{if(filtersVisible)filtersPanel.current?.querySelector('select')?.focus();},[filtersVisible]);
  const [hasCompletedScan, setHasCompletedScan] = useState(false);
  const [preflight, setPreflight] = useState<UiPreflight|null>(null);
  const preflightRevision = useRef(0);
  const [addExisting, setAddExisting] = useState<{preview:AddExistingPreview;filename:string}|null>(null);
  const menuAreaRef = useRef<HTMLDivElement>(null);

  // New device notification (Section 16)
  const stagingOwner = locationProjectOwner.generation;
  const workspaceStaging = deviceStaging.owner === stagingOwner && locationProjectOwner === locationProjectOwnerRef.current;
  const newDeviceDetected = workspaceStaging ? deviceStaging.notice : null;
  const stagedEntries = workspaceStaging ? deviceStaging.entries : [];
  const stagingRevision = inventorySnapshot.revision;
  const setNewDeviceDetected = (notice: StagingNotice | null) => {
    const owner = locationProjectOwnerRef.current.generation;
    setDeviceStaging(current => {
      if (current.owner !== owner) return current;
      if (notice) return { ...current, notice, error: '' };
      return current.notice ? dismissStagingNotice(current, current.notice) : current;
    });
  };
  const addNotificationToStaging = (notice: StagingNotice) => {
    setDeviceStaging(current => {
      if (!sessionReads.current.active || locationProjectTransitions.current
        || locationProjectOwner !== locationProjectOwnerRef.current || current.owner !== stagingOwner) return current;
      return stageNotifiedDevice(current, notice, stagingOwner, projectSessionContext.current?.generation,
        stagingRevision === sessionReads.current.revision && project?.id === locationProjectOwner.projectId ? project?.devices ?? [] : []);
    });
  };

  // Fetch initial data
  type SessionRefresh = {state:'failed'|'stale'}|{state:'applied';owner:typeof locationProjectOwner;project:SiteProject;revision:number};
  async function fetchData():Promise<void>;
  async function fetchData(trackSession:true):Promise<SessionRefresh>;
  async function fetchData(trackSession?:true):Promise<void|SessionRefresh> {
    let reconciliation:SessionRefresh={state:'failed'};
    const readRevision = ++sessionReads.current.revision;
    const diagnosticRead = ++diagnosticRefreshRevision.current;
    const locationOwnerAtRead = locationProjectOwnerRef.current;
    const pairAtRequest = currentPairRef.current;
    try {
      const [sessionRead, refreshRead, pairRead] = await Promise.allSettled([
        requestJson('http://localhost:3001/api/project/session',{},fetch,15000),
        requestJson('http://localhost:3001/api/diagnostics/refresh',{},fetch,5000),
        requestJson('http://localhost:3001/api/pair/status',{},fetch,5000),
      ]);

      if (sessionRead.status==='fulfilled' && sessionRead.value.response.ok) {
        const session = sessionRead.value.body as ProjectSession;
        if(sessionReads.current.active && readRevision===sessionReads.current.revision && locationOwnerAtRead===locationProjectOwnerRef.current && pairAtRequest===currentPairRef.current){
          ownLocationProject(session.project.id,session.mode);
          if(projectSessionContext.current?.generation!==session.metadataWriteContext?.generation)ownLocationProject(session.project.id,session.mode,true);
          projectSessionContext.current=session.metadataWriteContext;setProjectSession(session);setProject(session.project);
          reconciliation={state:'applied',owner:locationProjectOwnerRef.current,project:session.project,revision:readRevision};
        }else reconciliation={state:'stale'};
      }
      if (sessionReads.current.active && diagnosticRead === diagnosticRefreshRevision.current && refreshRead.status==='fulfilled' && refreshRead.value.response.ok) publishDiagnosticRefresh(refreshRead.value.body as UiMonitoringStatus);
      if (pairRead.status==='fulfilled' && pairRead.value.response.ok && pairAtRequest===currentPairRef.current) acceptPair(pairRead.value.body as PairSessionState|null);
      const preflightRequest = ++preflightRevision.current;
      void requestJson('http://localhost:3001/api/system/preflight',{},fetch,90000).then(({response,body})=>response.ok?body:null,()=>null).then(readiness=>{
        const valid=isUiPreflight(readiness);
        if(sessionReads.current.active&&preflightRequest===preflightRevision.current)setPreflight(valid?readiness:{overall:'UNAVAILABLE',version:'1.6.0',runtime:'Unavailable',checks:[]});
      });
    } catch (err) {
      console.error('Failed to fetch backend data:', err);
    }
    return trackSession===true?reconciliation:undefined;
  }

  const refreshReverifiedInventory = async ():Promise<'applied'|'failed'|'stale'> => {
    const owner=locationProjectOwnerRef.current;
    const refresh=await fetchData(true);
    if(refresh.state!=='applied')return refresh.state;
    // Accepted by existing client ownership/revision guards, not an independent freshness proof.
    return refresh.owner===owner&&owner===locationProjectOwnerRef.current&&refresh.revision===sessionReads.current.revision?'applied':'stale';
  };

  useEffect(()=>{
    const controller=new AbortController(),pairAtRequest=currentPairRef.current;
    void requestJson('http://localhost:3001/api/pair/adapters',{signal:controller.signal},fetch,10000).then(({response,body})=>{
      if(!response.ok||!isAdapterCollection(body))return;
      if(!controller.signal.aborted&&pairAtRequest===currentPairRef.current)setInterfaces(current=>pairAdapterInterfaces(body.flatMap(adapter=>adapter.ipv4Addresses.map(address=>({name:adapter.interfaceAlias,interfaceIndex:adapter.interfaceIndex,ipAddress:address.address,netmask:prefixMask(address.prefixLength),broadcast:'',mac:'',isInternal:false}))),currentPairRef.current));
    }).catch(()=>{/* No invented adapter values; the badge reports unavailable. */}).finally(()=>{if(!controller.signal.aborted)setAdapterInspected(true)});
    return()=>controller.abort();
  },[progressConnection]);

  const retiredForegroundEpochs = useRef(new Set<string>());
  const acceptForeground = (value: unknown, source: 'HTTP' | 'WS' = 'HTTP') => {
    const next = reconcileForeground(foregroundRef.current, value, source, retiredForegroundEpochs.current);
    if (next === foregroundRef.current) return;
    if (foregroundRef.current && next?.epoch !== foregroundRef.current.epoch) retiredForegroundEpochs.current.add(foregroundRef.current.epoch);
    foregroundRef.current = next; setForegroundScan(next);
    setScanActionError('');
    setHasCompletedScan(next?.session?.state === 'COMPLETED');
    if (next?.session && !foregroundActive(next.session)) void fetchData();
  };

  useEffect(() => {
    sessionReads.current.active = true;
    fetchData();

    // WebSocket real-time updates
    const disconnect = connectProgress((event) => {
      try {
        const data = JSON.parse(event.data);
        if(data.data?.currentListSuppression){sessionReads.current.revision++;setProjectSession(current=>current?{...current,currentListSuppression:data.data.currentListSuppression}:current);}
        if (data.type === 'PHASE_COMPLETE' && data.phaseNumber === 1 && data.data?.interfaces) {
          setInterfaces(pairAdapterInterfaces(data.data.interfaces,currentPairRef.current?.state==='RESTORED'?null:currentPairRef.current));
        }
        if ((data.type === 'DEVICE_DISCOVERED' || data.type === 'DEVICE_ENRICHED') && data.data?.project) {
          sessionReads.current.revision++;
          ownLocationProject(data.data.project.id,locationProjectOwnerRef.current.mode);
          setProject(data.data.project);
        }
        if (data.type === 'DEVICE_DISCOVERED' && data.data?.isNew === true && data.data?.project?.devices?.some((d:Device)=>d.id===data.data.device?.id) && shouldNotifyForDiscovery(preferencesRef.current,true) && data.data?.device) {
          const notification = discoveryNotification(data.data.device);
          if (notification && sessionReads.current.active) {
            setNewDeviceDetected({
              ...notification,
              generation: typeof data.data.workspaceGeneration === 'string' ? data.data.workspaceGeneration : undefined,
              target: stagingReference(data.data.device),
            });
          }
        }
        if(data.type==='DIAGNOSTIC_EVIDENCE'&&data.data?.device){
          sessionReads.current.revision++;
          setProject(current=>current?{...current,devices:current.devices.map(d=>d.id===data.data.device.id&&d.network.ipAddress===data.data.device.network.ipAddress?{...d,diagnostics:data.data.device.diagnostics}:d)}:current);
        }
        if (data.type === 'DEVICE_DIAGNOSTICS_UPDATED' && data.data?.project) {
          sessionReads.current.revision++;
          ownLocationProject(data.data.project.id,locationProjectOwnerRef.current.mode);
          setProject(data.data.project);
          setSelectedDeviceForInspector(current => current?.id === data.data.device?.id ? data.data.device : current);
          if (data.data.refresh) publishDiagnosticRefresh(data.data.refresh);
        }
        if (data.type === 'PAIR_STATE_CHANGED') {
          acceptPair(data.data?.pair || null);
          if (data.data?.project) {sessionReads.current.revision++;ownLocationProject(data.data.project.id,locationProjectOwnerRef.current.mode);setProject(data.data.project);}
        }
        if (data.type === 'PROJECT_SAVED' && data.data?.session) {
          // Saved-event snapshots have no revision: read current state instead of installing them.
          const saved = data.data.session, context = saved.metadataWriteContext, current = projectSessionContext.current;
          const owner = locationProjectOwnerRef.current;
          if(sessionReads.current.active && !locationProjectTransitions.current && isMetadataWriteContext(context) && current
            && context.generation === current.generation && context.projectId === current.projectId && context.mode === current.mode
            && saved.project?.id === owner.projectId && saved.mode === owner.mode)void fetchData();
        }
        if (data.type === 'PROJECT_SESSION_CHANGED' && data.data?.session) {
          sessionReads.current.revision++;
          ownLocationProject(data.data.session.project.id,data.data.session.mode);
          if(projectSessionContext.current?.generation!==data.data.session.metadataWriteContext?.generation)ownLocationProject(data.data.session.project.id,data.data.session.mode,true);
          projectSessionContext.current=data.data.session.metadataWriteContext;setProjectSession(data.data.session);
          setProject(data.data.session.project);
        }
        if (data.type === 'MONITORING_STATE' && data.context?.origin === 'MONITORING' && data.data?.monitoring) publishDiagnosticRefresh(data.data.monitoring);
        if (data.type === 'FOREGROUND_SCAN_STATE' && isForegroundSnapshot(data.data?.foreground)
          && data.context?.sessionId === data.data.foreground.session?.sessionId
          && data.context?.origin === data.data.foreground.session?.origin) acceptForeground(data.data.foreground, 'WS');
        if (
          data.type === 'PHASE_COMPLETE' ||
          data.type === 'PIPELINE_COMPLETE' ||
          data.type === 'COLLISION_RESOLVED' ||
          data.type === 'COLLISION_RECHECKED' ||
          data.type === 'DEVICE_ONBOARDED' ||
          data.type === 'DEVICE_CONFIG_UPDATED'
        ) {
          fetchData();
        }
      } catch (err) {
        // Ignore malformed events; HTTP status remains available without per-message console spam.
      }
    }, state => { setProgressConnection(state); if (state === 'CONNECTED') void fetchData(); });
    return () => { sessionReads.current.active = false; sessionReads.current.revision++; preflightRevision.current++; diagnosticRefreshRevision.current++; disconnect(); };
  }, []);

  useEffect(() => {
    // Read-only reconciliation covers a lost terminal event and initial/reconnected sessions.
    const controller = new AbortController(); let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const epoch = scanEpoch.current;
      const monitoringRevisionAtPoll = diagnosticRefreshRevision.current;
      const markMonitoringUnavailable = () => {
        // A failed poll provides no newer monitoring sample.
        if (monitoringRevisionAtPoll === diagnosticRefreshRevision.current) {
          setDiagnosticRefresh(current => ({ ...current, status: 'UNAVAILABLE' }));
        }
      };
      try {
        const { response, body } = await requestJson('http://localhost:3001/api/discovery/status', { signal: controller.signal }, fetch, 5000);
        if (!response.ok || !body || typeof body !== 'object' || !('foreground' in body) || !isForegroundSnapshot(body.foreground)) throw Error('Invalid foreground status');
        if (active && epoch === scanEpoch.current && !quickStartPending.current) {
          setScanStatusUnavailable(false); acceptForeground(body.foreground);
          if ('monitoring' in body && body.monitoring && typeof body.monitoring === 'object' && 'enabled' in body.monitoring && typeof body.monitoring.enabled === 'boolean' && 'running' in body.monitoring && typeof body.monitoring.running === 'boolean' && 'intervalMs' in body.monitoring && typeof body.monitoring.intervalMs === 'number') publishDiagnosticRefresh(body.monitoring as UiMonitoringStatus);
          else markMonitoringUnavailable();
        }
      } catch { if (active) {setScanStatusUnavailable(true);markMonitoringUnavailable();} }
      finally { if (active) timer = setTimeout(poll, 3000); }
    };
    void poll();
    return () => { active = false; clearTimeout(timer); controller.abort(); };
  }, [isScanning, progressConnection]);

  useEffect(() => {
    preferencesRef.current=preferences;
    persistApplicationPreferences(preferences);
  },[preferences]);

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const update = () => applyTheme(preferences.appearance, document.documentElement.classList, media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [preferences.appearance]);

  useEffect(()=>{fetch('http://localhost:3001/api/monitoring/preferences',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({enabled:preferences.monitoringEnabled,cadenceMs:preferences.monitoringCadenceMs})}).then(async response=>{if(response.ok)publishDiagnosticRefresh(await response.json())}).catch(()=>{/* status polling remains authoritative */})},[preferences.monitoringEnabled,preferences.monitoringCadenceMs]);

  useEffect(()=>{if(!preferences.newDeviceNotifications)setNewDeviceDetected(null)},[preferences.newDeviceNotifications]);

  const changePreferences=(patch:Partial<Omit<ApplicationPreferences,'version'>>)=>setPreferences(current=>updateApplicationPreferences(current,patch));

  useEffect(() => {
    const close = (event: MouseEvent) => { if (!menuAreaRef.current?.contains(event.target as Node)) setOpenMenu(null); };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpenMenu(null); };
    document.addEventListener('mousedown', close); document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', escape); };
  }, []);

  const postProjectAction = async (path: string, body: Record<string, unknown> = {}) => {
    const opening=path==='/api/project/open';
    const creating=path==='/api/project/new'||path==='/api/project/from-current';
    const replacement=['/api/project/new','/api/project/open','/api/project/from-current','/api/project/quick-work'].includes(path);
    if(replacement&&exportBlocked())throw new Error(openUncertainMessage);
    if((opening||creating)&&!setOpenExport('PENDING',opening?'open':path==='/api/project/new'?'new':'from-current'))throw new Error(openUncertainMessage);
    const generationBeforeOpen=projectSessionContext.current?.generation;
    let knownRejected=false;
    // A requested project operation supersedes older reads before its response arrives.
    sessionReads.current.revision++;
    const replacesProject=['/api/project/new','/api/project/open','/api/project/from-current','/api/project/quick-work'].includes(path);
    if(replacesProject){
      locationProjectTransitions.current++;
      const owner=locationProjectOwnerRef.current;
      ownLocationProject(owner.projectId,owner.mode,true);
    }
    const submittingOwner=locationProjectOwnerRef.current;
    try {
      const response = await fetch(`http://localhost:3001${path}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const result = await response.json();
      if(creating&&submittingOwner!==locationProjectOwnerRef.current)throw new ProjectCreationError('obsolete');
      if (!response.ok) {
        if(creating){
          knownRejected=response.status===400&&typeof result?.error==='string';
          if(knownRejected&&!setOpenExport('IDLE'))throw new ProjectCreationError('uncertain');
          throw new ProjectCreationError(typeof result?.error==='string'&&[400,409].includes(response.status)
            ?response.status===400?'rejected':'blocked':'uncertain');
        }
        knownRejected=opening&&response.status===400&&typeof result?.error==='string';
        if(knownRejected&&!setOpenExport('IDLE'))throw new Error(openUncertainMessage);
        throw new Error(result.error || 'Project operation failed.');
      }
      if(opening){
        const refresh=await fetchData(true);
        if(!result||typeof result.id!=='string'||refresh.state!=='applied'||refresh.project.id!==result.id
          ||refresh.owner!==locationProjectOwnerRef.current||refresh.revision!==sessionReads.current.revision
          ||!isMetadataWriteContext(projectSessionContext.current)||projectSessionContext.current.generation===generationBeforeOpen
          ||locationProjectOwnerRef.current.mode!=='PROJECT'||!setOpenExport('IDLE'))throw new Error(openUncertainMessage);
      }else if(creating){
        if(!result||typeof result.id!=='string')throw new ProjectCreationError('uncertain');
        const refresh=await fetchData(true);
        if(refresh.state!=='applied'||refresh.project.id!==result.id||refresh.owner!==locationProjectOwnerRef.current
          ||refresh.revision!==sessionReads.current.revision||!isMetadataWriteContext(projectSessionContext.current)
          ||projectSessionContext.current.generation===generationBeforeOpen||locationProjectOwnerRef.current.mode!=='PROJECT'
          ||!setOpenExport('IDLE'))throw new ProjectCreationError('refresh');
      }else await fetchData();
      return result;
    } catch(error){
      if(opening&&!knownRejected){setOpenExport('UNCERTAIN');throw new Error(openUncertainMessage);}
      if(creating){
        if(!knownRejected)setOpenExport('UNCERTAIN');
        if(error instanceof ProjectCreationError)throw error;
        throw new ProjectCreationError(submittingOwner===locationProjectOwnerRef.current?'uncertain':'obsolete');
      }
      throw error;
    } finally { if(replacesProject)locationProjectTransitions.current--; }
  };

  const submitCreation=async(path:string,body:Record<string,unknown>,label:string)=>{
    if(exportBlocked())return;
    const submission=++creationSubmission.current;setCreationFeedback(null);
    const pending=postProjectAction(path,body),owner=locationProjectOwnerRef.current;
    try{
      await pending;
      if(submission!==creationSubmission.current)return;
      setProjectFilename('');setCreationFeedback({owner:locationProjectOwnerRef.current,text:`${label} completed. The displayed project was refreshed.`});
    }catch(error){
      if(submission!==creationSubmission.current||owner!==locationProjectOwnerRef.current
        ||error instanceof ProjectCreationError&&error.outcome==='obsolete')return;
      const outcome=error instanceof ProjectCreationError?error.outcome:'uncertain';
      const text=outcome==='rejected'?`${label} request was rejected before activation.`
        :outcome==='blocked'?`${label} request was not accepted. The current project state was not verified.`
        :outcome==='refresh'?`${label} completed, but the displayed project state could not be confirmed.`
        :`${label} outcome unavailable. The operation may have changed the active project. Check the current project state before trying again.`;
      setCreationFeedback({owner,text});
    }
  };

  const handleNewProject = async () => {
    if(exportBlocked())return;
    const name = window.prompt('Project/site name:');
    if (!name?.trim()) return;
    const location = window.prompt('Site location (optional):') || '';
    await submitCreation('/api/project/new', { name, location },'New Project');
  };

  const handleCreateFromCurrent = async () => {
    if(exportBlocked())return;
    const name = window.prompt('Project/site name for these results:');
    if (!name?.trim()) return;
    await submitCreation('/api/project/from-current', { name },'Create Project from Current Results');
  };

  const handleOpenProject = async (event: React.ChangeEvent<HTMLInputElement>) => {
    if(exportBlocked()){event.target.value='';return;}
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      await postProjectAction('/api/project/open', { jsonData: await file.text() });
      setProjectFilename(file.name);
    } catch (error) {
      window.alert(error instanceof Error ? error.message : String(error));
    } finally {
      event.target.value = '';
    }
  };

  const handleAddExistingFile=async(event:React.ChangeEvent<HTMLInputElement>)=>{const file=event.target.files?.[0];event.target.value='';if(!file)return;try{const response=await fetch('http://localhost:3001/api/project/add-existing/preview',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonData:await file.text(),deviceIds:[...selectedDeviceIds]})}),data=await response.json();if(!response.ok)throw new Error(data.error||'The selected Project could not be opened.');setAddExisting({preview:data,filename:file.name})}catch(error){window.alert(error instanceof Error?error.message:'The selected Project could not be opened.')}};
  const cancelAddExisting=()=>{if(addExisting)void fetch('http://localhost:3001/api/project/add-existing/cancel',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({planId:addExisting.preview.planId})});setAddExisting(null)};
  const confirmAddExisting=async()=>{if(!addExisting)return;const response=await fetch('http://localhost:3001/api/project/add-existing/confirm',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({planId:addExisting.preview.planId,confirmed:true})}),data=await response.json();if(!response.ok)throw new Error(data.error||'The updated Project could not be created.');if(typeof data?.content!=='string'||!data.content.trim())throw new Error('The updated Project could not be created.');const url=URL.createObjectURL(new Blob([data.content],{type:'application/json'}));try{const anchor=document.createElement('a');anchor.href=url;anchor.download=addExisting.filename;anchor.click();}finally{URL.revokeObjectURL(url);}setAddExisting(null);window.alert(`Updated Project downloaded as ${addExisting.filename}. Keep this file as the new Project copy.`)};

  const handleSaveProject = async (saveAs = false) => {
    if(exportBlocked())return;
    if (projectSession?.mode !== 'PROJECT') {
      await handleCreateFromCurrent();
      return;
    }
    const owner = locationProjectOwnerRef.current;
    const isCurrent = () => sessionReads.current.active && owner === locationProjectOwnerRef.current;
    const saveContext=projectSessionContext.current?{...projectSessionContext.current}:undefined;
    let submission = 0, rejected = false;
    const report = (text:string) => { if(isCurrent() && submission === saveNoticeSubmission.current)setProjectSaveNotice({owner,text}); };
    try {
      const filename = await saveProjectDownload({
        saveAs,
        currentFilename: projectFilename,
        suggestedFilename: `${project?.name || 'CCTV_Project'}.cctvproj`,
        chooseFilename: fallback => window.prompt('Save project as:', fallback),
        fetchContent: async () => {
          if(exportBlocked()||!isCurrent())throw new Error(openUncertainMessage);
          submission = ++saveNoticeSubmission.current;
          report('Preparing project download...');
          sessionReads.current.revision++;
          const response = await fetch('http://localhost:3001/api/project/save-content', {
            method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({metadataWriteContext:saveContext}),
          });
          if (!isCurrent()) return '';
          const result = await response.json();
          if (!isCurrent()) return '';
          if (!response.ok) { rejected = true; throw new Error('Project export rejected.'); }
          if (!result || typeof result.content !== 'string') throw new Error('Project export response unavailable.');
          await fetchData();
          return result.content;
        },
        download: (content, downloadFilename) => {
          if (!isCurrent()||exportBlocked()) return;
          const url = URL.createObjectURL(new Blob([content], { type: 'application/json' }));
          try { const anchor = document.createElement('a'); anchor.href = url; anchor.download = downloadFilename; anchor.click(); } finally { URL.revokeObjectURL(url); }
          report('Project download started. Verify the file was saved.');
        },
      });
      if (!exportBlocked() && isCurrent() && submission === saveNoticeSubmission.current && filename) setProjectFilename(filename);
    } catch {
      report(rejected ? 'Project export could not be completed. No project download was started.' : 'Project export/download outcome unavailable. Verify whether the file was saved before trying again.');
    }
  };

  // Section 14: Fast Scan Trigger
  const handleScanNetwork = async () => {
    if (quickStartPending.current || stopPending || scanRequest.current) return;
    const controller = new AbortController(); scanRequest.current = controller;
    setScanActionError('');
    if (isScanning) {
      const sessionId = foregroundRef.current?.session?.sessionId;
      if (!sessionId) { scanRequest.current = null; return; }
      setStopPending(true);
      try {
        const { response, body } = await requestJson('http://localhost:3001/api/discovery/stop', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({sessionId}), signal:controller.signal });
        if (controller.signal.aborted) return;
        if (!body || typeof body !== 'object' || !('foreground' in body) || !isForegroundSnapshot(body.foreground)) throw Error();
        acceptForeground(body.foreground);
        if (!response.ok) setScanActionError('That scan is no longer active. Current foreground status has been refreshed.');
      } catch { if (!controller.signal.aborted) setScanActionError('Stop could not be confirmed. Check foreground status before retrying.'); }
      finally { if (scanRequest.current === controller) scanRequest.current = null; if (!controller.signal.aborted) setStopPending(false); }
      return;
    }
    quickStartPending.current = true; scanEpoch.current++; setScanStarting(true); setHasCompletedScan(false);
    try {
      const { response, body } = await requestJson('http://localhost:3001/api/discovery/start', { method:'POST', signal:controller.signal });
      if (controller.signal.aborted) return;
      if (!response.ok || !body || typeof body !== 'object' || !('foreground' in body) || !isForegroundSnapshot(body.foreground)) throw Error();
      acceptForeground(body.foreground);
    } catch { if (!controller.signal.aborted) setScanActionError('Scan start could not be confirmed. Status checks will reconcile the foreground session; check status before retrying.'); }
    finally { if (scanRequest.current === controller) scanRequest.current = null; quickStartPending.current = false; if (!controller.signal.aborted) setScanStarting(false); }
  };

  // Local technician fields share the same acknowledged, stable-ID update path.
  const updateTechnicianField = async (id:string,field:'name'|'notes'|'location',value:string,locationOwner?:typeof locationProjectOwner) => {
    // Captured from this render's accepted session; never rebound for this edit.
    const writeContext=projectSession?.metadataWriteContext;
    const requireLocationOwner=()=>{
      if(locationOwner&&locationProjectTransitions.current)throw Error('The active project is changing. Retry Camera Location after it completes.');
      if(locationOwner&&(!sessionReads.current.active||!locationOwner.projectId||!locationOwner.mode||locationOwner!==locationProjectOwnerRef.current))throw Error('The active project changed. This Camera Location save belongs to the previous project.');
    };
    requireLocationOwner();
    if(!isMetadataWriteContext(writeContext)||locationProjectTransitions.current||!sessionReads.current.active
      ||writeContext.generation!==projectSessionContext.current?.generation
      ||writeContext.projectId!==project?.id)throw new MetadataWriteConflictError();
    if(!project?.devices.some(d=>d.id===id))throw Error('Device is no longer available.');
    const {response,body}=await requestJson(`http://localhost:3001/api/device/${encodeURIComponent(id)}/config`, {
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({technician:{[field]:value},metadataWriteContext:writeContext})
    },fetch,5000);
    if(response.status===409&&(body as any)?.code==='METADATA_PROJECT_CONFLICT')throw new MetadataWriteConflictError();
    if(!response.ok || (body as any)?.status!=='LOCAL_METADATA_UPDATED' || (body as any)?.device?.id!==id)throw Error('Metadata save was not confirmed.');
    // Reconcile the current session through its independent read-freshness checks.
    // This read grants no authority to complete an obsolete project's editor.
    if(locationOwner){
      const reconciliation=await fetchData(true);
      requireLocationOwner();
      if(reconciliation.state!=='applied')throw new CameraLocationRefreshError(reconciliation.state);
      if(reconciliation.owner!==locationOwner||reconciliation.revision!==sessionReads.current.revision)throw new CameraLocationRefreshError('stale');
      const refreshedDevice=reconciliation.project.devices.find(device=>device.id===id);
      if(!refreshedDevice||(refreshedDevice.technician?.location??'')!==value)throw new CameraLocationRefreshError('unverified');
    }else await fetchData();
  };
  const handleUpdateDeviceName = (id:string,name:string) => updateTechnicianField(id,'name',name);
  const handleUpdateDeviceNotes = (id:string,notes:string) => updateTechnicianField(id,'notes',notes);
  const handleUpdateDeviceLocation = (id:string,location:string) => updateTechnicianField(id,'location',location,locationProjectOwner);

  // Section 39: Bulk Selection Handlers
  const handleToggleSelect = (id: string) => {
    setSelectedDeviceIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleToggleSelectAll = () => {
    setSelectedDeviceIds(current => toggleVisibleSelection(current, new Set(filteredDevices.map(device => device.id))));
  };

  const handleOpenDuplicateAssistant = (device: Device, blockedIp?: string) => {
    const current=project?.devices.find(d=>d.id===device.id)||device;
    // A backend block can arrive before the corresponding collision broadcast.
    setSelectedCollisionId(blockedIp||collisionKeyForDevice(current,project?.collisions||[])||current.network.ipAddress);
    setSelectedDeviceForBrowser(null);
    setSelectedDeviceForInspector(null);
    setIsDuplicateDrawerOpen(true);
    void fetchData();
  };

  const handleOpenBrowser = (dev: Device, mode: 'EMBEDDED' | 'EDGE' | 'CHROME' | 'SYSTEM') => {
    const requested=resolveOpenPreference(mode,preferences.browserPreference);
    if (requested === 'EMBEDDED') {
      setSelectedDeviceForBrowser(dev);
    } else {
      fetch(`http://localhost:3001/api/connect/${encodeURIComponent(dev.id)}/open`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ preference: requested }) })
        .then(async response => { const data = await response.json(); if (!response.ok) { if(data.accessDecision?.code==='AMBIGUOUS_COLLISION'){handleOpenDuplicateAssistant(dev,data.accessDecision.ipAddress);return;} throw new Error(data.error); } if (data.browser?.fallback) window.alert('Preferred browser was unavailable; launch requested using the Windows default browser. Page and device response are not verified.'); })
        .catch(error => window.alert(error.message));
    }
  };

  const closeAttentionPanels=()=>{setIsDuplicateDrawerOpen(false);setSelectedDeviceForBrowser(null);setAttentionAction(null);setOpenMenu(null);};
  const foregroundDiagnostics=(device:Device,taskId?:string)=>{
    if(taskId)setDiagnosticRequests(current=>({...current,[device.id]:{taskId}}));
    closeAttentionPanels();setTaskNavigation(current=>({open:false,revision:current.revision+1,taskId:undefined}));
    setSelectedDeviceForInspector(device);setDiagnosticsFocus(value=>value+1);
  };
  const openTasks=(taskId?:string)=>{closeAttentionPanels();setSelectedDeviceForInspector(null);setTaskNavigation(current=>({open:true,revision:current.revision+1,taskId}));};
  const openCollision=(id:string)=>{
    if(!project?.collisions.some(c=>(c.id||c.ipAddress)===id&&isActiveCollision(c))){setAttentionAction(null);return;}
    setAttentionAction(null);setSelectedDeviceForInspector(null);setSelectedDeviceForBrowser(null);
    setSelectedCollisionId(id);setIsDuplicateDrawerOpen(true);
  };
  const handleDiagnose = async (devices: Device[]) => {
    const ids=[...new Set(devices.map(device=>device.id))];if(!ids.length)return;
    const requestKey=ids.slice().sort().join('|');if(diagnosePending.current.has(requestKey))return;
    diagnosePending.current.add(requestKey);
    if(ids.length===1)foregroundDiagnostics(devices[0]);else openTasks();
    setDiagnosticRequests(current=>({...current,...Object.fromEntries(ids.map(id=>[id,{pending:true}]))}));
    try{
      const {response,body}=await requestJson('http://localhost:3001/api/diagnostics/run',{
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({deviceIds:ids}),
      },fetch,15000);
      const result=body as {taskId?:string};if(!response.ok||!result.taskId)throw Error('Unable to start diagnostics.');
      setDiagnosticRequests(current=>({...current,...Object.fromEntries(ids.map(id=>[id,{taskId:result.taskId}]))}));
      if(ids.length>1)setTaskNavigation(current=>current.open?{...current,revision:current.revision+1,taskId:result.taskId}:current);
    }catch{
      setDiagnosticRequests(current=>({...current,...Object.fromEntries(ids.map(id=>[id,{failed:true}]))}));
      if(ids.length>1)window.alert('Diagnostics could not be started or acknowledged. Check Tasks for any accepted operation before retrying.');
    }finally{diagnosePending.current.delete(requestKey);}
  };

  const handleLegacyOnboard = async (payload: any) => {
    await fetch('http://localhost:3001/api/edge/legacy-onboard', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    await fetchData();
  };

  const [currentListFeedback,setCurrentListFeedback]=useState(''),[rediscoverBusy,setRediscoverBusy]=useState(false);
  const rediscoverRemoved=async()=>{
    if(rediscoverBusy||isScanning||scanStarting||stopPending)return;
    setRediscoverBusy(true);setOpenMenu(null);
    try{const {response}=await requestJson('http://localhost:3001/api/current-list/rediscover',{method:'POST'},fetch,5000);if(!response.ok)throw Error();setCurrentListFeedback('Manually removed cameras can return after fresh discovery.');await fetchData();await handleScanNetwork();}
    catch{setCurrentListFeedback('Rediscover could not be confirmed. Refresh the list before retrying.');}
    finally{setRediscoverBusy(false);}
  };
  const handleRemoveDevice = async (deviceId: string, scope: 'current' | 'project') => {
    const response = await fetch(`http://localhost:3001/api/devices/${encodeURIComponent(deviceId)}/remove-${scope}`, { method: 'POST' });
    const result=await response.json();if (!response.ok) throw new Error(result.error || 'Device could not be removed.');if(scope==='current')setCurrentListFeedback(result.removal?.message||'Removed from Current List.');
    setSelectedDeviceIds(current => { const next = new Set(current); next.delete(deviceId); return next; });
    await fetchData();
  };

  const [removingSelected,setRemovingSelected]=useState(false);
  const removingSelectedRef=useRef(false);
  const removeSelected=async()=>{
    if(removingSelectedRef.current)return;
    const ids=(project?.devices||[]).filter(d=>selectedDeviceIds.has(d.id)).map(d=>d.id);
    if(!ids.length||!window.confirm(`Remove ${ids.length} selected device(s) from Current List for this session? Project and Report Set membership stay unchanged. No physical camera or network settings are changed. Identified cameras stay hidden until Rediscover manually removed cameras or restart; weak-identity rows may return.`))return;
    removingSelectedRef.current=true;setRemovingSelected(true);let removed=0;
    try{for(const id of ids){await handleRemoveDevice(id,'current');removed++;}setCurrentListFeedback(`Removed ${removed} device(s) from Current List. Project and Report Set membership are unchanged. Identified cameras stay hidden for this session; weak-identity rows may return.`);}
    catch{setCurrentListFeedback(`Removed ${removed} of ${ids.length} selected device(s). Remaining removals were not confirmed. Refresh the list before retrying.`);}
    finally{removingSelectedRef.current=false;setRemovingSelected(false);}
  };

  // Filtered devices based on search query, status, and device type (Sections 7 & 8)
  const filteredDevices = (project?.devices || []).filter((dev) => {
    const q = searchQuery.toLowerCase();
    const matchesSearch =
      !q ||
      (dev.anchor.macAddress || '').toLowerCase().includes(q) ||
      (dev.anchor.onvifEndpointUuid || '').toLowerCase().includes(q) ||
      dev.network.ipAddress.toLowerCase().includes(q) ||
      dev.anchor.vendor.toLowerCase().includes(q) ||
      (dev.anchor.model && dev.anchor.model.toLowerCase().includes(q)) ||
      (dev.anchor.serialNumber && dev.anchor.serialNumber.toLowerCase().includes(q)) ||
      (dev.technician?.name && dev.technician.name.toLowerCase().includes(q)) ||
      (dev.technician?.location && dev.technician.location.toLowerCase().includes(q)) ||
      (dev.technician?.notes && dev.technician.notes.toLowerCase().includes(q));

    const matchesStatus =
      statusFilter === 'ALL' ||
      (statusFilter === 'ONLINE' && (dev.status === 'ONLINE' || dev.status === 'AUTHENTICATED' || dev.status === 'CONFIGURED')) ||
      (statusFilter === 'DUPLICATE' && dev.status === 'COLLISION') ||
      (statusFilter === 'WORKING' && dev.status === 'PROVISIONING') ||
      (statusFilter === 'UNREACHABLE' && (dev.status === 'UNRESPONSIVE' || dev.status === 'UNREACHABLE' || dev.status === 'OFFLINE' || dev.status === 'DIFFERENT_SUBNET'));

    const matchesType =
      deviceTypeFilter === 'ALL' ||
      (deviceTypeFilter === 'CAMERA' && !dev.anchor.vendor.toLowerCase().includes('lenel')) ||
      (deviceTypeFilter === 'ACCESS' && dev.anchor.vendor.toLowerCase().includes('lenel'));

    const configured=dev.configuredState?.manualOverride??dev.configuredState?.inferred??null;
    const inReport=reportSet.members.some(member=>member.currentDeviceId===dev.id);
    const inProject=projectSession?.mode==='PROJECT'&&(projectSession.projectMemberDeviceIds||[]).includes(dev.id);
    return matchesSearch && matchesStatus && matchesType
      && (!manufacturerFilter||manufacturerOf(dev)===manufacturerFilter)
      && (configuredFilter==='ALL'||(configuredFilter==='YES'?configured===true:configuredFilter==='NO'?configured===false:configured===null))
      && (reportFilter==='ALL'||(reportFilter==='IN'?inReport:!inReport))
      && (projectFilter==='ALL'||(projectFilter==='IN'?inProject:!inProject));
  });

  const selectedDevicesList = (project?.devices || []).filter((d) => selectedDeviceIds.has(d.id));
  const activeCollisions = project?.collisions.filter(isActiveCollision) ?? [];
  const activeCollisionsCount = activeCollisions.length;
  const inspectorDevice = project?.devices.find(d=>d.id===selectedDeviceForInspector?.id)||selectedDeviceForInspector;

  return (
    <div className="min-h-screen flex flex-col bg-[#f4f6f8] text-slate-800 dark:bg-slate-950 dark:text-slate-100 font-sans antialiased">
      {(progressConnection !== 'CONNECTED' || scanStatusUnavailable) && <div role="status" className="shrink-0 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-800">{scanStatusUnavailable ? 'Scan status is unavailable. The backend may still be scanning. Check the local server connection; status checks will retry automatically.' : 'Live updates are reconnecting. Scan status is checked over HTTP; device updates may be delayed.'}</div>}
      {(foregroundFailed(foregroundScan) || scanActionError) && <p role="alert" className="px-4 py-2 text-xs text-amber-700">{foregroundFailed(foregroundScan) ? 'Foreground scan failed. Check Diagnostics/Support before retrying.' : scanActionError}</p>}
      {/* ─────────────────────────────────────────────────────────────
          ZONE 1: CLEAN TOP HEADER CONTROL (Sections 3 & 4)
      ───────────────────────────────────────────────────────────── */}
      {openExportState!=='IDLE'&&<div role="alert" aria-label="Project Open export interlock" className="border-b border-amber-400 bg-amber-50 p-3 text-sm text-amber-950">{openExportState==='UNCERTAIN'?(replacementLabel==='Project Open'?openUncertainMessage:`${replacementLabel} outcome is uncertain. Save and Save As are unavailable because the active project could not be confirmed.`):replacementLabel==='Project Open'?'Opening project. Save and Save As are unavailable until the Open result is confirmed.':`${replacementLabel} is in progress. Save and Save As are unavailable until the replacement result is confirmed.`}</div>}
      {creationFeedback&&creationFeedback.owner===locationProjectOwner&&<div role="status" aria-label="Project replacement feedback" className="border-b border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">{creationFeedback.text}</div>}
      <header className="border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 sm:px-6 py-2 flex items-center justify-between gap-4">
        <div className="flex items-center gap-2 min-w-0"><ShieldCheck className="w-5 h-5 text-blue-600 shrink-0"/><div className="min-w-0"><h1 className="font-bold text-sm sm:text-base text-slate-900 dark:text-white truncate">CCTV Network Assistant</h1><p className="text-[11px] text-slate-500 truncate">{projectSession?.mode==='PROJECT'?(project?.name||'Project'):'Quick Work'}{projectSession?.dirty&&<span className="text-amber-600"> • Unsaved</span>}</p></div></div>
        <div ref={menuAreaRef} className="flex items-center gap-1.5 shrink-0">
          <div className="relative"><button aria-haspopup="menu" aria-expanded={openMenu==='PROJECT'} onClick={()=>setOpenMenu(openMenu==='PROJECT'?null:'PROJECT')} className="ui-header-button">Project <ChevronDown className="w-3.5 h-3.5"/></button>{openMenu==='PROJECT'&&<div role="menu" className="ui-menu">{saveRestriction&&<p id="project-menu-save-restriction" className="max-w-xs px-3 py-2 text-xs text-amber-800">{saveRestriction}</p>}<button onClick={()=>{void handleNewProject();setOpenMenu(null)}}>New Project</button>{projectSession?.mode==='QUICK_WORK'&&(project?.devices.length||0)>0&&<button onClick={()=>{void handleCreateFromCurrent();setOpenMenu(null)}}>Create Project from Results</button>}{projectSession?.mode==='QUICK_WORK'&&<button disabled={selectedDeviceIds.size===0} onClick={()=>{addExistingProjectInput.current?.click();setOpenMenu(null)}}>Add Selected to Existing Project</button>}<button onClick={()=>{openProjectInput.current?.click();setOpenMenu(null)}}>Open Project</button><button disabled={Boolean(saveRestriction)} aria-describedby={saveRestriction?'project-menu-save-restriction':undefined} className="disabled:cursor-not-allowed disabled:opacity-50" onClick={()=>{void handleSaveProject(false);setOpenMenu(null)}}>Save Project</button>{projectSession?.mode==='PROJECT'&&<><button disabled={Boolean(saveRestriction)} aria-describedby={saveRestriction?'project-menu-save-restriction':undefined} className="disabled:cursor-not-allowed disabled:opacity-50" onClick={()=>{void handleSaveProject(true);setOpenMenu(null)}}>Save As</button><button onClick={()=>{openProjectHistory();setOpenMenu(null)}}>History</button><button disabled={projectReverifyOpen} onClick={()=>{setProjectReverifyOpen(true);setOpenMenu(null)}}>Reverify</button></>}</div>}</div>
          <div className="relative"><button aria-haspopup="menu" aria-expanded={openMenu==='TOOLS'} onClick={()=>setOpenMenu(openMenu==='TOOLS'?null:'TOOLS')} className="ui-header-button">Tools <ChevronDown className="w-3.5 h-3.5"/></button>{openMenu==='TOOLS'&&<div role="menu" className="ui-menu"><button onClick={()=>{setNetworkAdapterOpen(true);setOpenMenu(null)}}>Network Adapter</button><button onClick={()=>{setIsLegacyModalOpen(true);setOpenMenu(null)}}>Add Device Manually</button><button onClick={()=>{setReportSetOpen(true);setOpenMenu(null)}}>Report Set ({reportSet.members.length})</button><button onClick={()=>{void openReports();setOpenMenu(null)}}>Reports</button></div>}</div>
          <div className="relative"><button aria-haspopup="menu" aria-expanded={openMenu==='SETTINGS'} onClick={()=>setOpenMenu(openMenu==='SETTINGS'?null:'SETTINGS')} className="ui-header-button"><Settings className="w-4 h-4"/>Settings <ChevronDown className="w-3.5 h-3.5"/></button>{openMenu==='SETTINGS'&&<SettingsMenu preferences={preferences} onPreferences={changePreferences} monitoring={diagnosticRefresh} preflight={preflight} onClose={()=>setOpenMenu(null)}/>}</div>
          <Tasks navigation={taskNavigation} onSnapshot={setTaskSnapshot} onOpen={()=>{closeAttentionPanels();setSelectedDeviceForInspector(null);}} onDiagnostic={(id,taskId)=>{const device=project?.devices.find(d=>d.id===id);if(device)foregroundDiagnostics(device,taskId);else window.alert('This device is no longer in the current inventory.');}} onResult={(result,correlationId)=>{
            if(result==='REPORTS')void openReports();
            else if(result==='PROJECT_HISTORY')openProjectHistory();
            else void requestJson('http://localhost:3001/api/pair/status',{},fetch,5000).then(({response,body})=>{
              const current=body as PairSessionState|null;
              if(!response.ok||!current||current.id!==correlationId||['CANCELLED','RESTORED'].includes(current.state))throw Error('This adapter task is no longer current. No network change was made.');
              acceptPair(current);setPairModalDismissed(false);if(current.purpose==='NETWORK_MATCH')setNetworkAdapterOpen(true);else setPairTaskOpen(true);
            }).catch(()=>window.alert('This adapter task is no longer current or its status is unavailable. No network change was made.'));
          }}/>
          <input ref={openProjectInput} type="file" accept=".cctvproj,application/json" onChange={handleOpenProject} className="hidden" />
          <input ref={addExistingProjectInput} type="file" accept=".cctvproj,application/json" onChange={handleAddExistingFile} className="hidden" />
        </div>
      </header>

      {/* ─────────────────────────────────────────────────────────────
          ZONE 2 & 3: MAIN WORKSPACE CANVAS
      ───────────────────────────────────────────────────────────── */}
      <main className="flex-1 p-3 sm:p-4 space-y-3 w-full max-w-[1900px] mx-auto">
        {projectSaveNotice && projectSaveNotice.owner === locationProjectOwner && projectSaveNotice.owner === locationProjectOwnerRef.current && (
          <div role="status" aria-label="Project download" className="flex items-center justify-between gap-3 rounded border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
            <p>{projectSaveNotice.text}</p>
            <button type="button" onClick={()=>setProjectSaveNotice(null)} className="shrink-0 rounded border px-2 py-1">Dismiss download notice</button>
          </div>
        )}
        {/* Section 16: New Device Notification (when triggered) */}
        {newDeviceDetected && (
          <NewDeviceNotification
            deviceIp={newDeviceDetected.ip}
            vendor={newDeviceDetected.vendor}
            evidence={newDeviceDetected.evidence}
            sourceAdapter={newDeviceDetected.sourceAdapter}
            onView={() => setSearchQuery(newDeviceDetected.ip)}
            onAdd={() => addNotificationToStaging(newDeviceDetected)}
            onIgnore={() => setDeviceStaging(current => dismissStagingNotice(current, newDeviceDetected))}
          />
        )}
        {newDeviceDetected && deviceStaging.error && <p role="alert" className="text-sm text-amber-700 dark:text-amber-300">{deviceStaging.error}</p>}
        <section aria-label="Staging" className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <h2 className="font-semibold">Staging</h2>
            <span className="text-xs text-slate-500 dark:text-slate-400">Session only</span>
          </div>
          {stagedEntries.length === 0 ? <p className="text-slate-500 dark:text-slate-400">No devices staged. Use Add to Staging on a new-device notification.</p> :
            <ul className="max-h-40 divide-y divide-slate-200 overflow-y-auto dark:divide-slate-700">
              {stagedEntries.map(entry => {
                const { name, identity, ipAddress } = describeStagedDevice(project?.devices ?? [], entry);
                return <li key={entry.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                  <div className="min-w-0 flex-1 break-words">
                    <span className="font-medium">{name}</span>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      <span className="font-mono">{identity}</span>{' · '}{ipAddress ? `IP ${ipAddress}` : 'Unavailable in current inventory'}
                    </p>
                  </div>
                  <button type="button" className="ui-header-button shrink-0" aria-label={`Remove ${name}, ${identity}, from Staging`}
                    onClick={() => setDeviceStaging(current => removeStagedDevice(current, stagingOwner, entry))}>Remove</button>
                </li>;
              })}
            </ul>}
        </section>

        {/* Section 13.3 Rogue DHCP Banner (if detected) */}
        {project && <RogueDhcpBanner rogueEvents={project.rogueDhcpEvents} />}
        {pairSession?.recoveryAvailable && ['PAIRED', 'ROLLBACK_REQUIRED'].includes(pairSession.state) && (
          <button onClick={() => { if(pairSession.purpose==='NETWORK_MATCH'){setNetworkAdapterOpen(true);return;} const device = project?.devices.find(item => item.id === pairSession.deviceId) || null; setPairDevice(device); setPairTaskOpen(true); setPairModalDismissed(false); }} className={`w-full p-3 rounded-xl border text-xs flex items-center justify-center gap-2 ${pairSession.recoveryDisposition==='HEALTHY_RETAINED'?'border-sky-600/40 bg-sky-950/20 text-sky-200':'border-amber-600/60 bg-amber-950/40 text-amber-200'}`}>
            <Network className="w-4 h-4" />{pairSession.recoveryDisposition==='HEALTHY_RETAINED' ? `Configuration retained on ${pairSession.adapter.interfaceAlias} • ${pairSession.adapter.ipv4Addresses.map(ip=>`${ip.address}/${ip.prefixLength}`).join(', ')}. Original configuration safely retained.` : `Network recovery requires review: ${pairSession.message}`}
          </button>
        )}

        {/* Workspace Toolbar: Search, Filters & Network Adapter Info (Sections 7, 8, 24) */}
        <div role="region" aria-label="Device toolbar" className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-2 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex shrink-0" onMouseDown={event=>event.stopPropagation()}>
            <button disabled={scanStarting || stopPending} onClick={handleScanNetwork} className={`h-9 flex items-center gap-2 rounded-l-md px-4 font-bold text-xs text-white ${isScanning?'bg-red-600 hover:bg-red-500':'bg-blue-600 hover:bg-blue-500'}`}>{isScanning?<><RefreshCw className="w-4 h-4 animate-spin"/>Stop</>:<><Play className="w-4 h-4 fill-current"/>Scan</>}</button>
            {!isScanning&&<button aria-label="Scan choices" aria-haspopup="menu" aria-expanded={openMenu==='SCAN'} onClick={()=>setOpenMenu(openMenu==='SCAN'?null:'SCAN')} className="h-9 rounded-r-md border-l border-blue-500 bg-blue-600 px-2 text-white hover:bg-blue-500"><ChevronDown className="w-4 h-4"/></button>}
            {openMenu==='SCAN'&&!isScanning&&<div role="menu" aria-label="Scan choices" className="ui-menu left-0 right-auto top-10 min-w-72"><button onClick={()=>{void handleScanNetwork();setOpenMenu(null)}}><span className="block font-semibold">Quick Scan <span className="font-normal text-blue-600">· Default</span></span><span className="block text-[10px] text-slate-500">Fast discovery on local network</span></button><button disabled={rediscoverBusy||scanStarting||stopPending||!(projectSession?.currentListSuppression?.count)} onClick={()=>void rediscoverRemoved()}>Rediscover manually removed cameras<span className="block text-[10px]">Manually removed: {projectSession?.currentListSuppression?.count||0}</span></button><button onClick={()=>{setAdvancedScanOpen(true);setOpenMenu(null)}}><span className="block font-semibold">Advanced Scan</span><span className="block text-[10px] text-slate-500">Customize adapters, ranges, ports, and discovery methods</span></button></div>}
          </div>
          {/* Search Box (Section 7) */}
          <div className="relative w-60 max-w-full shrink-0">
            <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              aria-label="Search devices"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search by Name, IP, MAC, Model, Serial, or Notes..."
              className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md pl-9 pr-3 h-9 text-xs text-slate-800 dark:text-slate-100 placeholder-slate-500 focus:border-blue-500 focus:outline-none"
            />
          </div>

            {/* Network Adapter Info (Section 24) */}
            <div className="flex items-center gap-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md px-2.5 py-1 text-slate-600 dark:text-slate-300 font-mono text-[11px]">
              <span className="truncate" title="First enumerated adapter shown. Quick Scan and monitoring use all eligible adapters; Advanced ONVIF/neighbor discovery uses your selection; targeted checks use Windows routing.">
                {detectedAdapter ? `${detectedAdapter.name.trim()} • ${detectedAdapter.ipAddress.trim()}` : adapterInspected ? 'Adapter: Unavailable' : 'Adapter: Detecting…'}
              </span>
            </div>

            {/* Continuous Discovery Monitor Indicator (Section 15) */}
            <div className="flex items-center gap-1.5 text-slate-400 font-mono text-[11px]" title="Lightweight diagnostic refresh; no configuration or full discovery">
              <Activity className={`w-3.5 h-3.5 ${diagnosticsLabel === 'Active' ? 'text-emerald-400' : 'text-slate-600'}`} />
              <span><span>Diagnostics: {diagnosticsLabel}</span>{monitoringStatus === 'ACTIVE' && diagnosticRefresh.running && ' · checking'}</span>
            </div>
          <button ref={filtersButton} type="button" aria-label="Filters" aria-controls="device-filters" aria-expanded={filtersVisible} aria-describedby={activeFilterCount?'active-filter-count':undefined} onClick={()=>setFiltersVisible(value=>!value)} className="h-9 inline-flex shrink-0 items-center gap-2 rounded-md border border-slate-200 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"><Filter className="w-4 h-4"/>Filters{activeFilterCount>0&&<span id="active-filter-count" className="rounded bg-blue-100 px-1.5 text-[10px] text-blue-900">{activeFilterCount} active</span>}</button>
          </div>

          {/* Filter Dropdowns (Section 8) */}
          {filtersVisible&&<div ref={filtersPanel} id="device-filters" role="group" aria-label="Device filters" onKeyDown={e=>{if(e.key==='Escape'){e.preventDefault();setFiltersVisible(false);filtersButton.current?.focus();}}} className="flex w-fit max-w-full flex-wrap items-center gap-2 rounded-md border border-slate-200 bg-slate-50 p-2 text-xs dark:border-slate-700 dark:bg-slate-950">
            <div className="flex items-center gap-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md px-2.5 py-1">
              <span className="text-slate-500">Status:</span>
              <select
                aria-label="Status"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="rounded bg-transparent text-slate-800 dark:text-slate-200 font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600 cursor-pointer"
              >
                <option value="ALL" className="bg-slate-900">All Statuses</option>
                <option value="ONLINE" className="bg-slate-900">Online</option>
                <option value="DUPLICATE" className="bg-slate-900">Duplicate IP</option>
                <option value="WORKING" className="bg-slate-900">Working</option>
                <option value="UNREACHABLE" className="bg-slate-900">Unreachable</option>
              </select>
            </div>

            <div className="flex items-center gap-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md px-2.5 py-1">
              <span className="text-slate-500">Type:</span>
              <select
                aria-label="Type"
                value={deviceTypeFilter}
                onChange={(e) => setDeviceTypeFilter(e.target.value)}
                className="rounded bg-transparent text-slate-800 dark:text-slate-200 font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600 cursor-pointer"
              >
                <option value="ALL" className="bg-slate-900">All Types</option>
                <option value="CAMERA" className="bg-slate-900">Cameras</option>
                <option value="ACCESS" className="bg-slate-900">Access Control</option>
              </select>
            </div>

            <label className="flex items-center gap-1.5">Manufacturer:
              <select aria-label="Manufacturer" value={manufacturerFilter} onChange={e=>setManufacturerFilter(e.target.value)} className="max-w-48 rounded border border-slate-200 bg-white p-1 text-slate-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600">
                <option value="">All Manufacturers</option>
                {manufacturerFilter&&!manufacturers.includes(manufacturerFilter)&&<option value={manufacturerFilter}>{manufacturerFilter} (no current devices)</option>}
                {manufacturers.map(vendor=><option key={vendor} value={vendor}>{vendor}</option>)}
              </select>
            </label>
            {[
              {label:'Configured State',value:configuredFilter,set:setConfiguredFilter,options:[['ALL','All'],['YES','Configured'],['NO','Not Configured'],['UNKNOWN','Unknown']]},
              {label:'Report Set',value:reportFilter,set:setReportFilter,options:[['ALL','All'],['IN','In Report Set'],['OUT','Not in Report Set']]},
              {label:'Project Membership',value:projectFilter,set:setProjectFilter,options:[['ALL','All'],['IN','In Project'],['OUT','Not in Project']]},
            ].map(control=><label key={control.label} className="flex items-center gap-1.5">{control.label}:
              <select aria-label={control.label} value={control.value} onChange={e=>control.set(e.target.value)} className="rounded border border-slate-200 bg-white p-1 text-slate-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600">
                {control.options.map(([value,label])=><option key={value} value={value}>{label}</option>)}
              </select>
            </label>)}
            <button type="button" onClick={resetFilters} className="rounded border border-slate-200 bg-white px-2 py-1 text-slate-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600">Clear filters</button>

          </div>}
        </div>

        {/* Section 5 & 39: Bulk Operation Bar (when items selected) */}
        {(selectedDeviceIds.size > 0 || staleSelectionNotice > 0 || staleSelectionCount > 0) && <SelectedDeviceActions count={selectedDeviceIds.size} visibleCount={filteredDevices.filter(d=>selectedDeviceIds.has(d.id)).length} hiddenCount={selectedDevicesList.filter(d=>!filteredDevices.some(v=>v.id===d.id)).length} staleCount={Math.max(staleSelectionCount,staleSelectionNotice)} removing={removingSelected}
          onDiagnose={()=>void handleDiagnose(selectedDevicesList).catch(error=>window.alert(error.message))}
          onNetwork={()=>setIsBulkReIpModalOpen(true)} onDevice={()=>setIsBulkDeviceConfigOpen(true)}
          onReport={()=>{setReportScope('SELECTED');setIsSiteSurveyModalOpen(true);}} onRemove={()=>void removeSelected()}
          onAddReport={()=>void updateReportSet('add',{deviceIds:[...selectedDeviceIds]}).catch(error=>window.alert(error.message))}
          onRemoveReport={()=>void updateReportSet('remove',{deviceIds:[...selectedDeviceIds]}).catch(error=>window.alert(error.message))}
          onAddProject={projectSession?.mode==='QUICK_WORK'?()=>addExistingProjectInput.current?.click():undefined}
          onDeselect={()=>setSelectedDeviceIds(new Set())}/>}

        {/* Section 5: Master Device Table */}
        <MasterDeviceTable
          devices={filteredDevices}
          hasCompletedScan={hasCompletedScan}
          selectedDeviceIds={selectedDeviceIds}
          onToggleSelect={handleToggleSelect}
          onToggleSelectAll={handleToggleSelectAll}
          onUpdateDeviceName={handleUpdateDeviceName}
          onUpdateDeviceNotes={handleUpdateDeviceNotes}
          onOpenDuplicateAssistant={handleOpenDuplicateAssistant}
          onConfigureDevice={openNetworkConfiguration}
          onInspectDevice={(dev) => setSelectedDeviceForInspector(dev)}
          onOpenBrowser={handleOpenBrowser}
          onDiagnose={(dev) => handleDiagnose([dev]).catch(error => window.alert(error.message))}
          onPair={(dev) => { setPairDevice(dev); setPairModalDismissed(false); }}
          projectMode={projectSession?.mode === 'PROJECT'}
          reportDeviceIds={reportSet.members.flatMap(m=>m.currentDeviceId?[m.currentDeviceId]:[])}
          onReportMembership={(device,add)=>void updateReportSet(add?'add':'remove',{deviceIds:[device.id]}).catch(error=>window.alert(error.message))}
          onRemoveCurrent={(deviceId) => handleRemoveDevice(deviceId, 'current')}
          onRemoveProject={(deviceId) => handleRemoveDevice(deviceId, 'project')}
          visibleColumns={preferences.visibleColumns}
        />
      </main>

      {/* ─────────────────────────────────────────────────────────────
          ZONE 5: STATUS FOOTER
      ───────────────────────────────────────────────────────────── */}
      <footer className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-2 text-xs text-slate-500 flex items-center justify-between">
        <div className="flex items-center gap-4 font-mono text-[11px]">
          <span>Devices: <strong className="text-slate-800 dark:text-white">{project?.devices.length || 0}</strong></span>
          <span>•</span>
          {activeCollisionsCount>0?<button className="rounded px-1 text-amber-800 underline decoration-dotted underline-offset-4 hover:bg-amber-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600" aria-haspopup="dialog" onClick={()=>{const choices=activeCollisionChoices(project?.collisions||[]);if(choices.length===1)openCollision(choices[0].id);else if(choices.length>1){closeAttentionPanels();setSelectedDeviceForInspector(null);setAttentionAction('COLLISIONS');}}}>Collisions: {activeCollisionsCount}</button>:<span>Collisions: 0</span>}
          {taskSnapshot.tasks.length>0&&<><span>•</span><button className="rounded px-1 text-blue-800 underline decoration-dotted underline-offset-4 hover:bg-blue-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600" aria-haspopup="dialog" onClick={()=>openTasks()}>Tasks: {taskSnapshot.unavailable?'status unavailable':`${taskSnapshot.active} active${taskSnapshot.attention?` • ${taskSnapshot.attention} need attention`:''}`}</button></>}
          <span>•</span><span>{isScanning?'Scanning…':'Ready'}</span>{hasUnsavedAttention(projectSession)&&<><span>•</span><button className="rounded px-1 text-amber-800 underline decoration-dotted underline-offset-4 hover:bg-amber-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600" aria-haspopup="dialog" onClick={()=>{closeAttentionPanels();setSelectedDeviceForInspector(null);setAttentionAction('SAVE');}}>Unsaved changes</button></>}
        </div>

        <span className="text-[11px]"><span>Monitor: {diagnosticsLabel}</span>{diagnosticsLabel !== 'Unavailable' && discoveryDeferred && ' · discovery deferred'}</span>
      </footer>

      {/* ─────────────────────────────────────────────────────────────
          MODALS, DRAWERS & ZONE 4 INSPECTOR
      ───────────────────────────────────────────────────────────── */}
      <AttentionActions kind={attentionAction==='SAVE'&&!hasUnsavedAttention(projectSession)?null:attentionAction} collisions={project?.collisions||[]} onCollision={openCollision} onSave={handleSaveProject} saveRestriction={saveRestriction} onClose={()=>setAttentionAction(null)}/>
      {/* Zone 4: Device Inspector Drawer (v1.5 Section 8) */}
      <DeviceInspectorDrawer
        key={`location-project-${locationProjectOwner.generation}`}
        isOpen={selectedDeviceForInspector !== null}
        onClose={() => setSelectedDeviceForInspector(null)}
        device={inspectorDevice}
        sharedIp={activeCollisions.find(c=>c.ipAddress===inspectorDevice?.network.ipAddress)?.ipAddress}
        onUpdateDeviceLocation={handleUpdateDeviceLocation}
        diagnosticsFocus={diagnosticsFocus}
        diagnostic={inspectorDevice?diagnosticPresentation(inspectorDevice,taskSnapshot,diagnosticRequests[inspectorDevice.id]):undefined}
        onOpenConfigureModal={(dev) => {
          setSelectedDeviceForInspector(null);
          openNetworkConfiguration(dev);
        }}
        onOpenBrowserModal={(dev) => {
          setSelectedDeviceForBrowser(dev);
        }}
        onDiagnose={(dev) => handleDiagnose([dev]).catch(error => window.alert(error.message))}
        projectMode={projectSession?.mode==='PROJECT'}
      />

      {addExisting&&<AddToExistingProjectModal preview={addExisting.preview} filename={addExisting.filename} onCancel={cancelAddExisting} onConfirm={confirmAddExisting}/>}
      <NetworkAdapterModal open={networkAdapterOpen||Boolean(pairSession?.purpose==='NETWORK_MATCH'&&pairSession.recoveryAvailable&&pairSession.recoveryDisposition!=='HEALTHY_RETAINED'&&!pairModalDismissed)} pair={pairSession} onClose={()=>{setNetworkAdapterOpen(false);setPairModalDismissed(true)}} onUpdated={pair=>{acceptPair(pair);void fetchData();}}/>
      <PairNetworkModal
        isOpen={pairTaskOpen || pairDevice !== null || Boolean(pairSession?.purpose!=='NETWORK_MATCH'&&pairSession?.recoveryDisposition!=='HEALTHY_RETAINED'&&!pairModalDismissed && pairSession?.recoveryAvailable && ['PAIRED', 'ROLLBACK_REQUIRED'].includes(pairSession.state))}
        device={pairDevice || project?.devices.find(device => device.id === pairSession?.deviceId) || null}
        pair={pairSession}
        onClose={() => { setPairTaskOpen(false);setPairDevice(null); setPairModalDismissed(true); }}
        onPairUpdated={(pair) => { acceptPair(pair); if (pair.state === 'RESTORED' || pair.state === 'CANCELLED') {setPairTaskOpen(false);setPairDevice(null);} fetchData(); }}
      />

      {/* Milestone 8: backend-authoritative bulk network configuration */}
      <BulkReIpModal projectKey={JSON.stringify(locationProjectOwner)}
        isOpen={isBulkReIpModalOpen}
        onClose={() => setIsBulkReIpModalOpen(false)}
        selectedDevices={selectedDevicesList}
        onProjectChanged={fetchData}
      />

      {reportSetOpen&&<ReportSetPanel snapshot={reportSet} error={reportSetError} onClose={()=>setReportSetOpen(false)} onRemove={id=>updateReportSet('remove',{memberIds:[id]})} onClear={()=>updateReportSet('clear',{confirmed:true})} onReport={()=>{setReportSetOpen(false);setReportScope('REPORT_SET');setIsSiteSurveyModalOpen(true);}}/>}
      {currentListFeedback&&<div role="status" className="fixed bottom-10 left-4 z-40 max-w-lg rounded border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900">{currentListFeedback}<button aria-label="Dismiss Current List message" className="ml-3 underline" onClick={()=>setCurrentListFeedback('')}>Dismiss</button></div>}
      {/* Milestone 12: contextual reporting and field documentation */}
      {project && (
        <><SiteSurveyReportModal
          isOpen={isSiteSurveyModalOpen}
          onClose={() => setIsSiteSurveyModalOpen(false)}
          project={project}
          reportSetCount={reportSet.members.length}
          initialScope={reportScope}
          selectedDeviceIds={[...selectedDeviceIds]}
          filteredDeviceIds={filteredDevices.map(device=>device.id)}
          projectMode={projectSession?.mode==='PROJECT'}
        />
        </>
      )}
      <AdvancedScanModal open={advancedScanOpen} onClose={()=>setAdvancedScanOpen(false)} onStarted={(_quick, foreground)=>{scanEpoch.current++; acceptForeground(foreground)}}/>
      <ProjectReverifyModal isOpen={projectReverifyOpen} projectOwner={locationProjectOwner} isOwnerCurrent={owner=>sessionReads.current.active&&owner===locationProjectOwnerRef.current} onClose={()=>setProjectReverifyOpen(false)} onChanged={refreshReverifiedInventory}/>
      {projectHistoryOpen && <ProjectHistoryModal open onClose={()=>setProjectHistoryOwner(null)}/>}

      {/* Section 12: Duplicate Assistant (Separate Window / Drawer) */}
      {project && (
        <DuplicateDrawer key={locationProjectOwner.generation} hiddenDeviceIds={projectSession?.currentListSuppression?.hiddenDeviceIds}
          isOpen={isDuplicateDrawerOpen}
          onClose={() => setIsDuplicateDrawerOpen(false)}
          collisions={project.collisions}
          devices={project.devices}
          onDetails={device=>{setIsDuplicateDrawerOpen(false);setSelectedDeviceForInspector(device);}}
          onDiagnose={device=>handleDiagnose([device])}
          onOpen={device=>{setIsDuplicateDrawerOpen(false);handleOpenBrowser(device,'SYSTEM');}}
          selectedCollisionId={selectedCollisionId}
          onChanged={fetchData}
        />
      )}

      {selectedDeviceForBrowser && <CameraBrowserWorkspace
        key={selectedDeviceForBrowser.id}
        onClose={()=>setSelectedDeviceForBrowser(null)}
        device={project?.devices.find(device=>device.id===selectedDeviceForBrowser.id)||selectedDeviceForBrowser}
        devices={project?.devices||[]} collisions={project?.collisions||[]}
        onDuplicate={handleOpenDuplicateAssistant}
        onInspect={device=>{setSelectedDeviceForBrowser(null);setSelectedDeviceForInspector(device);}}
        onConfigure={device=>{setSelectedDeviceForBrowser(null);setSelectedDeviceForInspector(null);openNetworkConfiguration(device);}}
      />}
      {/* Section 13.1: Legacy Hardware Manual Onboarding */}
      <LegacyOnboardModal
        isOpen={isLegacyModalOpen}
        onClose={() => setIsLegacyModalOpen(false)}
        onSubmit={handleLegacyOnboard}
      />

      {/* Device Configuration & ONVIF Studio */}
      {networkDialog&&networkDialogDevice&&<NetworkConfigModal
        key={networkDialog.lifetime}
        isOpen
        isOwnerCurrent={()=>networkDialog.owner===locationProjectOwnerRef.current}
        onClose={()=>setNetworkDialog(current=>current===networkDialog?null:current)}
        device={networkDialogDevice}
      />}
      {isBulkDeviceConfigOpen && <BulkDeviceConfigurationModal projectKey={JSON.stringify(locationProjectOwner)} isOpen onClose={() => setIsBulkDeviceConfigOpen(false)} devices={selectedDevicesList} onChanged={fetchData} />}
    </div>
  );
}
