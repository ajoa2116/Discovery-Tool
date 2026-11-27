export type BulkBatchState = 'PLANNING'|'VALIDATING'|'READY'|'CONFIRMED'|'EXECUTING'|'VERIFYING'|'COMPLETED'|'PARTIAL_FAILURE'|'FAILED'|'CANCELLED';
export type BulkDeviceState = 'PENDING'|'APPLYING'|'WAITING_FOR_DEVICE'|'VERIFYING'|'VERIFIED'|'FAILED'|'NEEDS_ATTENTION'|'SKIPPED';
export interface BulkNetworkPlanRequest { deviceIds:string[];targetStamps?:string[];startIp:string;prefixLength:number;gateway?:string;dhcp?:boolean;manualTargets?:Record<string,string> }
export interface BulkNetworkPlanItem { targetSnapshot?:Readonly<{id:string;replacementRevision?:number;mac:string;uuid:string|null;serial:string|null;address:string}>; deviceId:string;name:string;currentIp:string;currentPrefix?:number;currentGateway?:string;targetIp:string;targetPrefix:number;targetGateway?:string;dhcp:boolean;credentialId?:string;credentialLabel?:string;eligibility:'ELIGIBLE'|'BLOCKED';validation:'READY'|'BLOCKED';errors:string[];order:number;state:BulkDeviceState;resultMessage?:string;verified?:boolean }
export interface BulkNetworkPlan { batchId:string;state:BulkBatchState;items:BulkNetworkPlanItem[];totalSelected:number;eligibleCount:number;blockedCount:number;readyCount:number;estimatedOperationCount:number;confirmedAt?:string;startedAt?:string;completedAt?:string;cancellationRequested?:boolean }
export type BulkReIpPlanItem = BulkNetworkPlanItem;

/** APP-012: no current provider has admitted authenticated MAC provenance. */
export interface CameraWriteDenialEvidence { writeAuthorization:'DENIED'; reason:'FRESH_AUTHENTICATED_MAC_UNAVAILABLE' }
