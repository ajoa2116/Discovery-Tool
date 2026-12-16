// Runs before App imports; no native fetch is retained or invoked.
module.exports=function installAppFixture(startupOrigin){
 const startupOnly=startupOrigin!==undefined;
 if(startupOnly){
   if(location.href==='about:blank')return;
   const origin=new URL(startupOrigin);
   if(origin.protocol!=='http:'||origin.hostname!=='127.0.0.1'||!origin.port||
      startupOrigin!==origin.origin||
      location.href!==startupOrigin+'/src/test/browser/app_location_transport.html'||
      window.__appTransport!==undefined){
     throw Error('Synthetic startup fixture initialization refused');
   }
   // A failed setup must leave no native fetch fallback or mount-ready state.
   window.fetch=()=>{throw Error('Synthetic startup fixture is not initialized');};
 }
 const clone=value=>JSON.parse(JSON.stringify(value));
 const check=(condition,message)=>{if(!condition){state.violations.push(message);throw Error(message);}};
 const camera=(id,name,location)=>({id,anchor:{macAddress:id==='camera/A'?'00:11:22:33:44:50':'00:11:22:33:44:52',vendor:'Fixture',model:name},
   network:{ipAddress:startupOnly&&id==='camera/B'?'192.0.2.52':'192.0.2.50',subnetMask:'255.255.255.0',port:80,protocol:'ONVIF',
     ipAddressHistory:[startupOnly&&id==='camera/B'?'192.0.2.52':'192.0.2.50']},
   technician:{name,location,notes:'Fixture only'},status:'UNKNOWN',sessionVerification:'NOT_FOUND',discoveredPhase:3,firstSeenAt:'fixture',lastSeenAt:'fixture',
   ...(startupOnly?{cameraReadStamp:'synthetic-read-'+id}:{})});
 const project=(name,devices)=>({id:name,name,siteLocation:'Fixture site',technicianName:'Fixture technician',createdAt:'2026-10-19T12:00:00Z',updatedAt:'2026-10-19T12:00:00Z',devices,collisions:[],rogueDhcpEvents:[],auditLogs:[],totalDevices:devices.length});
 const context=(id,generation='11111111-1111-4111-8111-111111111111')=>({version:1,projectId:id,mode:'PROJECT',generation});
 const initial={metadataWriteContext:context('Project One'),mode:'PROJECT',dirty:false,project:project('Project One',[camera('camera/A','Camera A','Lobby'),camera('camera/B','Camera B','Garage')])};
 const monitoring={enabled:false,running:false,intervalMs:30000,status:'OFF'};
 const originalStorage=Object.fromEntries(Object.keys(localStorage).map(key=>[key,localStorage.getItem(key)]));
 localStorage.clear();localStorage.setItem('cctv-network-assistant-preferences',JSON.stringify({version:1,appearance:'LIGHT',monitoringEnabled:false,monitoringCadenceMs:30000,newDeviceNotifications:false,browserPreference:'SYSTEM',visibleColumns:['NAME','STATUS','IP','NOTES']}));
 const state={requests:[],violations:[],subscriptions:[],subscriptionId:0,holdSessions:false,session:clone(initial),expectedWrites:[],unmount:null};
 if(!startupOnly)window.__appTransport=state;
 const startupReads=new Set(['/api/project/session','/api/diagnostics/refresh','/api/pair/status',
   '/api/system/preflight','/api/report-set','/api/pair/adapters','/api/discovery/status','/api/tasks']);
 const fixtureApiOrigin='http://localhost:3001';
 const validStartupSession=session=>{
   const devices=session?.project?.devices;
   return session?.mode==='PROJECT'&&session.metadataWriteContext?.projectId===session.project?.id&&
     typeof session.project?.id==='string'&&Array.isArray(devices)&&devices.length===2&&
     devices[0]?.id==='camera/A'&&devices[1]?.id==='camera/B'&&
     devices.every(device=>typeof device?.technician?.name==='string'&&typeof device?.network?.ipAddress==='string'&&
       typeof device.cameraReadStamp==='string'&&device.cameraReadStamp.length>0)&&
     devices[0].cameraReadStamp!==devices[1].cameraReadStamp;
 };
 window.addEventListener('unhandledrejection',()=>state.violations.push('unhandled-rejection'));
 state.snapshot=()=>clone(state.session);
 state.nextProject=(sameId)=>({metadataWriteContext:context('Project Two','22222222-2222-4222-8222-222222222222'),mode:'PROJECT',dirty:false,project:project('Project Two',[camera(sameId?'camera/A':'camera/C',sameId?'Camera A':'Camera C','New project location')])});
 state.emit=(type,data)=>{const active=state.subscriptions.filter(s=>s.active);check(active.length===1,'inert-subscription-cardinality');active[0].onMessage({data:JSON.stringify({type,data})});};
 state.reconcile=()=>{const active=state.subscriptions.filter(s=>s.active);check(active.length===1,'inert-subscription-cardinality');active[0].onState('CONNECTED');};
 state.restore=()=>{localStorage.clear();for(const [key,value] of Object.entries(originalStorage))localStorage.setItem(key,value);
   check(JSON.stringify(Object.fromEntries(Object.keys(localStorage).map(key=>[key,localStorage.getItem(key)])))===JSON.stringify(originalStorage),'preference-restore');};
 window.WebSocket=class{constructor(){check(false,'WebSocket-construction');}};
 window.EventSource=class{constructor(){check(false,'EventSource-construction');}};
 window.open=()=>{check(false,'window-open');};
 window.alert=message=>{check(state.allowOpenAlerts===true,'unexpected-alert');(state.alerts||=[]).push(message);};window.prompt=(message)=>{if(state.creationPrompts?.length){const next=state.creationPrompts.shift();check(message===next.message,'wrong-creation-prompt');return next.value;}check(message==='Save project as:'&&state.savePrompts?.length>0,'unexpected-prompt');return state.savePrompts.shift();};
 window.fetch=(url,options={})=>{
   if(startupOnly){
     // Match the raw URL as well as the method so query, fragment and path normalization
     // cannot turn an unreviewed request into an allowed request.
     check(typeof url==='string'&&url.startsWith(fixtureApiOrigin+'/api/'),'startup-request-origin');
     const route=url.slice(fixtureApiOrigin.length);
     check(options&&typeof options==='object','startup-request-options');
     const method=options.method===undefined?'GET':options.method;
     const read=method==='GET'&&startupReads.has(route);
     const preferences=method==='POST'&&route==='/api/monitoring/preferences';
     check(read||preferences,'startup-request-route');
     check(Object.keys(options).every(key=>['method','signal',...(preferences?['body','headers']:[])].includes(key))&&
       (preferences||options.body===undefined&&options.headers===undefined),'startup-request-options');
     if(preferences){
       check(options.body==='{"enabled":false,"cadenceMs":30000}'&&
         options.headers&&Object.keys(options.headers).length===1&&
         options.headers['Content-Type']==='application/json','startup-preferences-payload');
     }
     if(route==='/api/project/session') check(validStartupSession(state.session),'startup-project-missing');
   }
   const href=typeof url==='string'?url:url instanceof URL?url.href:url.url;
   const u=new URL(href,location.href),method=options.method||'GET';
   let body=null;try{if(options.body!==undefined)body=JSON.parse(options.body);}catch{check(false,'non-json-body');}
   const record={id:state.requests.length+1,url:u.href,path:u.pathname,method,body,state:'pending',response:null,resolve:null,reject:null};
   state.requests.push(record);check(state.requests.length<=250,'request-budget');
   const historyRead=method==='GET'&&['/api/project/history?filter=ALL','/api/project/history?filter=VERIFICATION'].includes(href)&&u.origin===location.origin;
   check((historyRead||(u.origin==='http://localhost:3001'&&!u.search))&&!u.hash,'unexpected-origin-or-query:'+u.href);
   let response,held=false;
   if(method==='GET'){
     check(body===null,'get-body');
     switch(u.pathname){
       case '/api/project/history':check(historyRead&&state.expectedHistoryReads>0,'unissued-history-read');state.expectedHistoryReads--;held=true;break;
       case '/api/project/session':held=state.holdSessions;response=clone(state.session);break;
       case '/api/diagnostics/refresh':response=clone(monitoring);break;
       case '/api/pair/status':response=null;break;
       case '/api/system/preflight':response={overall:'UNAVAILABLE',version:'1.6.0',runtime:'Inert fixture',checks:[]};break;
       case '/api/report-set':response={members:[]};break;
       case '/api/pair/adapters':response=[];break;
       case '/api/discovery/status':response={foreground:{epoch:'fixture',revision:0,session:null},monitoring:clone(monitoring)};break;
       case '/api/tasks':response={tasks:[],active:0,attention:0};break;
       default:check(false,'unexpected-get:'+u.pathname);
     }
   }else if(method==='POST'&&u.pathname==='/api/monitoring/preferences'){
     check(JSON.stringify(body)===JSON.stringify({enabled:false,cadenceMs:30000}),'monitoring-body');response=clone(monitoring);
   }else if(method==='POST'&&u.pathname==='/api/project/save-content'){
     check(state.expectedExports>0&&body&&Object.keys(body).join(',')==='metadataWriteContext'&&JSON.stringify(body.metadataWriteContext)===JSON.stringify(state.session.metadataWriteContext),'unissued-project-export');state.expectedExports--;held=true;
   }else if(method==='POST'&&u.pathname==='/api/project/open'){
     check(state.expectedOpen&&JSON.stringify(body)===JSON.stringify({jsonData:state.expectedOpen.jsonData}),'unissued-project-open');held=state.expectedOpen.held===true;if(!held)state.session=clone(state.expectedOpen.session);state.expectedOpen=null;response=clone(state.session.project);
   }else if(method==='POST'&&['/api/project/new','/api/project/from-current'].includes(u.pathname)){
     check(state.expectedCreation?.path===u.pathname&&JSON.stringify(body)===JSON.stringify(state.expectedCreation.body),'unissued-project-creation');state.expectedCreation=null;held=true;
   }else if(method==='POST'&&u.pathname==='/api/project/reverify'){
     check(state.expectedReverify===true&&JSON.stringify(body)==='{}','unissued-reverify');state.expectedReverify=false;held=true;
   }else if(method==='POST'&&u.pathname==='/api/project/reverify/cancel'){
     check(state.expectedCancel===true&&body===null,'unissued-reverify-cancel');state.expectedCancel=false;held=true;
   }else if(method==='POST'&&['/api/project/reverify/replacements/fixture-candidate','/api/project/reverify/replacements/fixture-candidate-two','/api/project/reverify/replacements/fixture-candidate-three','/api/project/reverify/replacements/fixture-candidate-four'].includes(u.pathname)){
     check(u.pathname==='/api/project/reverify/replacements/'+(state.expectedCandidate||'fixture-candidate')&&state.expectedDecision!==undefined&&JSON.stringify(body)===JSON.stringify({decision:state.expectedDecision}),'unissued-replacement-decision');state.expectedDecision=undefined;state.expectedCandidate=undefined;held=true;
   }else if(method==='POST'&&/^\/api\/device\/[^/]+\/config$/.test(u.pathname)){
     const expected=state.expectedWrites.shift();check(!!expected,'unissued-write');
     check(u.pathname==='/api/device/'+encodeURIComponent(expected.id)+'/config','wrong-write-id');
     check(JSON.stringify(body)===JSON.stringify({technician:{[expected.field||'location']:expected.value},metadataWriteContext:expected.context||state.session.metadataWriteContext}),'wrong-write-body');held=true;
   }else check(false,'unexpected-method-or-route:'+method+':'+u.pathname);
   if(method==='POST'&&u.pathname!=='/api/project/reverify/cancel')check(new Headers(options.headers).get('Content-Type')==='application/json','post-content-type');
   return new Promise((resolve,reject)=>{
     const signal=options.signal;
     const detach=()=>signal?.removeEventListener('abort',abort);
     record.resolve=(data,status=200)=>{check(record.state==='pending','duplicate-response:'+record.id);detach();record.state='resolved';record.response=clone(data);resolve(new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}}));};
     record.resolveText=(text,status=200)=>{check(record.state==='pending'&&['/api/project/new','/api/project/from-current','/api/project/open','/api/project/save-content','/api/project/reverify/replacements/fixture-candidate','/api/project/reverify/replacements/fixture-candidate-two','/api/project/reverify/replacements/fixture-candidate-four','/api/project/reverify/cancel'].includes(record.path),'unissued-text-response');detach();record.state='resolved';record.response=text;resolve(new Response(text,{status,headers:{'Content-Type':'application/json'}}));};
     record.reject=(message='Injected transport failure')=>{check(record.state==='pending','duplicate-rejection:'+record.id);detach();record.state='rejected';reject(Error(message));};
     const abort=()=>{if(record.state==='pending'){detach();if(historyRead&&record.ignoreHistoryAbort===true){record.abortObserved=true;return;}record.state='aborted';reject(new DOMException('Fixture request aborted','AbortError'));}};
     if(signal?.aborted){abort();return;}signal?.addEventListener('abort',abort,{once:true});
     if(!held)record.resolve(response);
   });
 };
 if(startupOnly){
   check(validStartupSession(state.session),'startup-project-missing');
   document.addEventListener('DOMContentLoaded',()=>{document.title='Synthetic Startup | CCTV Network Assistant';},{once:true});
   window.__appTransport=state;
 }
};
