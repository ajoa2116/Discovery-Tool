// Fixture-only real App interactions. No backend, camera or native transport.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http'),assert=require('node:assert/strict');
const {chromium}=require('playwright-core');
const ts=require('typescript');
const syntheticStartupOnly=process.argv[2]==='--synthetic-startup-only';
const nameOwnerOnly=process.argv[2]==='--open-name-owner-only';
const reverifyRefreshOnly=process.argv[2]==='--reverify-refresh-only';
const reverifyOwnerOnly=process.argv[2]==='--reverify-owner-only';
const replacementOwnerOnly=process.argv[2]==='--replacement-owner-only';
const cancelAckOnly=process.argv[2]==='--cancel-ack-only';
const acceptedAfterCloseOnly=process.argv[2]==='--accepted-after-close-only';
const saveOwnerOnly=process.argv[2]==='--save-owner-only';
const creationInterlockOnly=process.argv[2]==='--creation-interlock-only';
const creationOnly=process.argv[2]==='--creation-feedback-only';
const openInterlockOnly=process.argv[2]==='--open-interlock-only';
const savedEventOnly=process.argv[2]==='--stale-saved-event-only';
assert.deepEqual(process.argv.slice(2),syntheticStartupOnly?['--synthetic-startup-only']:creationInterlockOnly?['--creation-interlock-only']:creationOnly?['--creation-feedback-only']:openInterlockOnly?['--open-interlock-only']:savedEventOnly?['--stale-saved-event-only']:saveOwnerOnly?['--save-owner-only']:nameOwnerOnly?['--open-name-owner-only']:reverifyRefreshOnly?['--reverify-refresh-only']:reverifyOwnerOnly?['--reverify-owner-only']:replacementOwnerOnly?['--replacement-owner-only']:cancelAckOnly?['--cancel-ack-only']:acceptedAfterCloseOnly?['--accepted-after-close-only']:[],'Unsupported fixture selector');
const repo=path.resolve(__dirname,'../../..'),entry='/src/test/browser/app_location_transport.html';


const results=[],boundary=[],contexts=[],sourcePaths=new Set(['/src/ui/index.css']);let vite,server,browser,root,origin,port,closed=false,removedFiles=0;
function checked(p){assert.equal(fs.realpathSync(p),p);for(let q=p;;q=path.dirname(q)){assert.equal(fs.lstatSync(q).isSymbolicLink(),false);if(path.dirname(q)===q)break;}}
function sourceGraph(file){
 const relative=path.relative(repo,file).replaceAll('\\','/');assert.match(relative,/^src\/(test\/browser\/app_location_(transport\.tsx|progress\.ts)|ui\/|shared\/|types\/)/);
 const url='/'+relative;if(sourcePaths.has(url))return;sourcePaths.add(url);checked(file);
 const tree=ts.createSourceFile(file,fs.readFileSync(file,'utf8'),ts.ScriptTarget.Latest,true);
 assert.equal(tree.parseDiagnostics.length,0);
 for(const node of tree.statements){if(!(ts.isImportDeclaration(node)||ts.isExportDeclaration(node))||!node.moduleSpecifier)continue;
  const spec=node.moduleSpecifier.text;if(!spec.startsWith('.')){assert.ok(['react','react-dom','react-dom/client','react/jsx-runtime','lucide-react'].includes(spec),'Unreviewed bare frontend import: '+spec);continue;}
  sourceGraph(path.resolve(path.dirname(file),spec));
 }
}
function allowed(raw,method='GET'){
 const u=new URL(raw,origin);if(u.origin!==origin||method!=='GET')return false;
 const p=decodeURIComponent(u.pathname);
 if(p.includes('..')||p.includes('\\'))return false;
 return p===entry||sourcePaths.has(p)||p.startsWith('/@fs/'+root.replaceAll('\\','/')+'/vite-cache/');
}
async function setup(){
 assert.equal(process.platform,'win32');assert.equal(require('playwright-core/package.json').version,'1.56.1');
 const parent=fs.realpathSync(os.tmpdir());checked(parent);root=fs.mkdtempSync(path.join(parent,'discovery-app-location-'));checked(root);
 sourceGraph(path.join(repo,'src/test/browser/app_location_transport.tsx'));
 sourceGraph(path.join(repo,'src/test/browser/app_location_progress.ts'));
 sourcePaths.delete('/src/ui/progress_connection.ts');
 const {createServer}=await import('vite');
 vite=await createServer({configFile:false,envFile:false,plugins:[{name:'exact-inert-app-progress',enforce:'pre',resolveId(spec,importer){if(spec==='./progress_connection.ts'&&importer?.replaceAll('\\','/')===path.join(repo,'src/ui/App.tsx').replaceAll('\\','/'))return path.join(repo,'src/test/browser/app_location_progress.ts');}}],root:repo,cacheDir:path.join(root,'vite-cache'),logLevel:'error',
   optimizeDeps:{noDiscovery:true,include:['react','react-dom','react-dom/client','react/jsx-runtime','react/jsx-dev-runtime','lucide-react']},
   server:{middlewareMode:true,hmr:false,ws:false,proxy:undefined,fs:{strict:true,allow:[repo,path.join(root,'vite-cache')]},watch:{ignored:['**/native/**','**/.git/**']}}});
 server=http.createServer((req,res)=>{
   if(!allowed('http://'+req.headers.host+req.url,req.method)){boundary.push('listener-denied:'+req.method+':'+req.url);res.writeHead(403);res.end();return;}
   if(new URL(req.url,origin).pathname===entry){res.setHeader('Content-Type','text/html');res.end(fs.readFileSync(path.join(repo,entry)));}
   else vite.middlewares(req,res,()=>{boundary.push('unhandled-static:'+req.url);res.writeHead(404);res.end();});
 });
 server.on('upgrade',(_req,socket)=>{boundary.push('listener-websocket-denied');socket.destroy();});
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 const address=server.address();assert.equal(address.address,'127.0.0.1');port=address.port;origin='http://127.0.0.1:'+port;
 const edge='C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';assert.ok(fs.existsSync(edge));
 // Playwright's Node-side profile/artifact allocation must also use this owned root.
 const previousTemp=process.env.TEMP,previousTmp=process.env.TMP;
 try{process.env.TEMP=root;process.env.TMP=root;
   browser=await chromium.launch({executablePath:edge,headless:true,downloadsPath:path.join(root,'downloads'),
     env:{...process.env,TEMP:root,TMP:root},args:['--disable-background-networking','--disable-component-update','--no-first-run']});
 }finally{if(previousTemp===undefined)delete process.env.TEMP;else process.env.TEMP=previousTemp;if(previousTmp===undefined)delete process.env.TMP;else process.env.TMP=previousTmp;}
 console.log(JSON.stringify({fixtureRoot:root,listener:origin,driver:'playwright-core@1.56.1',browser:browser.version(),hmr:false,proxy:false}));
}

async function cleanup(){
 const failures=[];const attempt=async run=>{try{await run();}catch(e){failures.push(e);}};
 if(browser){for(const c of browser.contexts())await attempt(()=>c.close());await attempt(async()=>{await browser.close();assert.equal(browser.isConnected(),false);});}
 if(vite)await attempt(()=>vite.close());
 if(server)await attempt(async()=>{server.closeAllConnections();if(server.listening)await new Promise((resolve,reject)=>server.close(e=>e?reject(e):resolve()));assert.equal(server.listening,false);assert.equal(server.address(),null);});
 if(failures.length)throw new AggregateError(failures,'Owned cleanup inconclusive');
 if(root){checked(root);assert.equal(path.dirname(root),fs.realpathSync(os.tmpdir()));
   const count=p=>{for(const e of fs.readdirSync(p,{withFileTypes:true})){const full=path.join(p,e.name);checked(full);if(e.isDirectory())count(full);else removedFiles++;}};count(root);
   fs.rmSync(root,{recursive:true});assert.equal(fs.existsSync(root),false);}
 closed=true;
}

const installFixture=require('./app_location_transport_fixture.cjs');
const summaries=[];
const pause=p=>p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
const button=(p,name)=>p.getByRole('button',{name,exact:true});
const region=p=>p.getByRole('region',{name:'Local Camera Location'});
const confirmed=async p=>(await region(p).locator('p').first().textContent()).trim();
async function inspect(p,name='Camera A'){
 const row=p.locator('tbody tr').filter({has:p.getByRole('button',{name:'Edit name for '+name,exact:true})});
 await row.locator('td').nth(2).click();await button(p,'Edit Camera Location').waitFor();
}
async function edit(p,value){await button(p,'Edit Camera Location').click();await p.getByLabel('Camera Location',{exact:true}).fill(value);}
async function begin(p,value='A saved',id='camera/A'){
 await p.evaluate(({value,id})=>{window.__appTransport.holdSessions=true;window.__appTransport.expectedWrites.push({id,value});},{value,id});
 await button(p,'Save Location').click();
 await p.waitForFunction(()=>window.__appTransport.requests.some(r=>r.method==='POST'&&r.path.includes('/api/device/')&&r.state==='pending'));
 return p.evaluate(()=>window.__appTransport.requests.find(r=>r.method==='POST'&&r.path.includes('/api/device/')&&r.state==='pending').id);
}
async function ack(p,id,kind='valid'){
 await p.evaluate(({id,kind})=>{const r=window.__appTransport.requests.find(r=>r.id===id);
   if(kind==='transport'){r.reject();return;}
   r.resolve({status:kind==='status'?'UNCONFIRMED':'LOCAL_METADATA_UPDATED',device:{id:kind==='identity'?'camera/B':'camera/A'}},kind==='http'?503:200);
 },{id,kind});await pause(p);
}
async function heldSessions(p,n=1){
 await p.waitForFunction(n=>window.__appTransport.requests.filter(r=>r.path==='/api/project/session'&&r.state==='pending').length===n,n,{timeout:4000});
 return p.evaluate(()=>window.__appTransport.requests.filter(r=>r.path==='/api/project/session'&&r.state==='pending').map(r=>r.id));
}
async function release(p,id,session){await p.evaluate(({id,session})=>window.__appTransport.requests.find(r=>r.id===id).resolve(session),{id,session});await pause(p);}
async function refresh(p,session){const [id]=await heldSessions(p);await release(p,id,session||await p.evaluate(()=>window.__appTransport.snapshot()));}
async function eventProject(p,sameId=false){
 await p.evaluate(same=>{const s=window.__appTransport;s.session=s.nextProject(same);s.emit('PROJECT_SESSION_CHANGED',{session:s.snapshot()});},sameId);await pause(p);
}
async function close(p){await p.getByRole('dialog',{name:'Device Inspector',exact:true}).getByRole('button',{name:'Close',exact:true}).click();}
async function evidence(p){return p.evaluate(()=>({
   requests:window.__appTransport.requests.map(({id,path,method,body,state,response})=>({id,path,method,body,state,response})),
   violations:[...window.__appTransport.violations],
   confirmed:document.querySelector('[aria-label="Local Camera Location"] p')?.textContent,
   input:document.querySelector('input[aria-label="Camera Location"]')?.value,
   saving:[...document.querySelectorAll('button')].some(b=>b.textContent==='Saving…'),
   table:document.querySelector('tbody')?.textContent,
   subscriptions:window.__appTransport.subscriptions.map(({id,active,unsubscribed})=>({id,active,unsubscribed}))
 }));}
async function pageFixture(){
 const context=await browser.newContext({viewport:{width:1500,height:1000},serviceWorkers:'block',acceptDownloads:false});contexts.push(context);
 const f={context,page:null,errors:[],teardown:false};
 await context.route('**/*',async route=>{const request=route.request();if(!allowed(request.url(),request.method())){boundary.push('browser-denied:'+request.url());await route.abort('blockedbyclient');return;}await route.continue();});
 await context.routeWebSocket('**',socket=>{boundary.push('browser-websocket-denied:'+socket.url());socket.close();});
 if(syntheticStartupOnly) await context.addInitScript(installFixture,origin);
 else await context.addInitScript(installFixture);
 const p=f.page=await context.newPage();
 p.on('pageerror',e=>f.errors.push({kind:'page',text:String(e),teardown:f.teardown}));
 p.on('console',m=>{if(m.type()==='error')f.errors.push({kind:'console',text:m.text(),teardown:f.teardown});});
 const navigationStart=Date.now(),resources=new Map(),milestones=[];
 const elapsed=()=>Date.now()-navigationStart;
 const requested=request=>{if(resources.size<120)resources.set(request,{path:new URL(request.url()).pathname,type:request.resourceType(),startedMs:elapsed()});};
 const responded=response=>{const row=resources.get(response.request());if(row){row.status=response.status();row.headersMs=elapsed();}};
 const finished=request=>{const row=resources.get(request);if(row)row.finishedMs=elapsed();};
 const failed=request=>{const row=resources.get(request);if(row){row.failure=request.failure()?.errorText;row.finishedMs=elapsed();}};
 p.on('request',requested);p.on('response',responded);p.on('requestfinished',finished);p.on('requestfailed',failed);
 p.once('domcontentloaded',()=>milestones.push({event:'domcontentloaded',ms:elapsed()}));p.once('load',()=>milestones.push({event:'load',ms:elapsed()}));
 try{await p.goto(origin+entry);}
 catch(error){console.error(JSON.stringify({fixtureNavigation:'failed',elapsedMs:elapsed(),listenerReady:server.listening,milestones,
   resources:[...resources.values()],errors:f.errors}));throw error;}
 finally{p.off('request',requested);p.off('response',responded);p.off('requestfinished',finished);p.off('requestfailed',failed);}
 if(contexts.length===1)console.log(JSON.stringify({fixtureNavigation:'loaded',elapsedMs:elapsed(),milestones,resources:[...resources.values()].filter(row=>!row.finishedMs||row.finishedMs-row.startedMs>1000)}));
 await p.getByRole('button',{name:'Edit name for Camera A',exact:true}).waitFor();
 await p.waitForFunction(()=>window.__appTransport.subscriptions.filter(s=>s.active).length===1);
 await pause(p);return f;
}
async function check(family,name,run,expectedConsole=false){
 if(creationInterlockOnly&&family!==17)return;
 if(family===17&&!creationInterlockOnly)return;
 if(creationOnly&&family!==16)return;
 if(family===16&&!creationOnly)return;
 if(openInterlockOnly&&family!==15)return;
 if(family===15&&!openInterlockOnly)return;
 if(savedEventOnly&&(family!==14||name!=='saved event cannot replace newer metadata; applied'))return;
 if(saveOwnerOnly&&![13,14].includes(family))return;
 if([13,14].includes(family)&&!saveOwnerOnly&&!savedEventOnly&&process.argv.length>2)return;
 if(acceptedAfterCloseOnly&&(family!==11||name!=='closed pending decision success after closed cannot affect UI'))return;
 if(nameOwnerOnly&&family>=9)return;
 if(reverifyRefreshOnly&&![7,9].includes(family))return;
 if(reverifyOwnerOnly&&![9,10].includes(family))return;
 if(replacementOwnerOnly&&![9,11].includes(family))return;
 if(cancelAckOnly&&![9,12].includes(family))return;
 let f,status='passed',error,observations;
 try{
   f=await pageFixture();await run(f.page);observations=await evidence(f.page);
   assert.deepEqual(observations.violations,[]);assert.deepEqual(boundary,[]);
   const unexpected=f.errors.filter(e=>!(expectedConsole&&e.kind==='console'&&e.text.startsWith('Failed to fetch backend data:')&&e.text.includes('Injected refetch failure')));
   assert.deepEqual(unexpected,[],'Unexpected browser/React errors');
   if(expectedConsole)assert.equal(f.errors.length,1,'One declared refresh error must be observed');
 }catch(e){status='failed';error=String(e.stack);if(f?.page)observations=await evidence(f.page).catch(()=>null);}
 finally{
   if(f){f.teardown=true;
     await f.page.evaluate(()=>{const s=window.__appTransport;s.unmount();for(const r of s.requests)if(r.state==='pending')r.reject('Fixture teardown');s.restore();});
     await pause(f.page);
     const end=await evidence(f.page);
     assert.deepEqual(end.violations,[],'Safety violation (even if App swallowed it)');
     assert.ok(end.requests.every(r=>r.state!=='pending'),'Outstanding fixture request');
     assert.ok(end.subscriptions.length>=2&&end.subscriptions.every(s=>!s.active&&s.unsubscribed===1),'StrictMode subscription ownership');
     assert.equal(await f.page.evaluate(()=>document.body.style.overflow),'');
     summaries.push({family,name,requests:end.requests.length,subscriptions:end.subscriptions,errors:f.errors,pending:0,preferencesRestored:true});
     await f.context.close();assert.equal(browser.contexts().includes(f.context),false);
   }
 }
 results.push({family,name,status,error,observations:status==='failed'||family===7?observations:undefined});
 console.log((status==='passed'?'PASS ':'FAIL ')+family+' '+name+(error?'\n'+error:''));
 if(boundary.length||f?.errors.some(e=>e.kind==='page'))throw Error('Transport or React safety failure');
 // Independent application assertions may fail; remaining cases use fresh isolated contexts.
}
async function syntheticStartup(p){
 assert.equal(await p.title(),'Synthetic Startup | CCTV Network Assistant');
 const rows=p.getByRole('table').locator('tbody tr');
 const cameraRow=name=>rows.filter({has:button(p,'Edit name for '+name)});
 const checkbox=name=>cameraRow(name).getByRole('checkbox');
 const rowNames=()=>rows.getByRole('button',{name:/^Edit name for Camera [AB]$/}).evaluateAll(buttons=>
   buttons.map(button=>button.getAttribute('aria-label')));
 assert.deepEqual(await rowNames(),['Edit name for Camera A','Edit name for Camera B']);
 await checkbox('Camera A').check();

 const sort=p.getByRole('table').getByRole('columnheader',{name:'Name',exact:true});
 const sortButton=sort.getByRole('button',{name:'Name',exact:true});
 await sortButton.click();
 assert.equal(await sort.getAttribute('aria-sort'),'ascending');
 await sortButton.click();
 assert.equal(await sort.getAttribute('aria-sort'),'descending');
 assert.deepEqual(await rowNames(),['Edit name for Camera B','Edit name for Camera A']);
 assert.equal(await checkbox('Camera A').isChecked(),true);
 assert.equal(await checkbox('Camera B').isChecked(),false);

 const search=p.getByRole('textbox',{name:'Search devices',exact:true});
 await search.fill('Camera B');
 await cameraRow('Camera A').waitFor({state:'hidden'});
 assert.deepEqual(await rowNames(),['Edit name for Camera B']);
 assert.equal(await checkbox('Camera B').isChecked(),false);
 await search.clear();
 await cameraRow('Camera A').waitFor();
 assert.equal(await checkbox('Camera A').isChecked(),true);

 await p.evaluate(()=>{
   const fixture=window.__appTransport;
   const session=fixture.snapshot();
   session.project.devices[0].technician.location='Synthetic lobby refresh';
   fixture.session=session;
   fixture.emit('PROJECT_SESSION_CHANGED',{session:fixture.snapshot()});
 });
 await inspect(p);
 const inspector=p.getByRole('dialog',{name:'Device Inspector',exact:true});
 await inspector.getByText('Synthetic lobby refresh',{exact:true}).waitFor();
 await inspector.getByRole('button',{name:'Close Device Inspector',exact:true}).click();
 await inspector.waitFor({state:'hidden'});
 assert.equal(await checkbox('Camera A').isChecked(),true);
}
async function suite(){
 if(syntheticStartupOnly){
   await check(18,'synthetic inventory startup, sorting, filtering, selection and inspector',syntheticStartup);
   return;
 }
 for(const operation of ['new','from-current'])for(const outcome of ['success','400','409','transport','json','500','refresh-failed','obsolete'])
 await check(16,operation+' feedback '+outcome,async p=>{
   const label=operation==='new'?'New Project':'Create Project from Current Results',path='/api/project/'+operation;
   const before=await p.evaluate(operation=>{const s=window.__appTransport;
     s.session.dirty=true;if(operation==='from-current'){s.session.mode='QUICK_WORK';s.session.metadataWriteContext.mode='QUICK_WORK';}
     s.emit('PROJECT_SESSION_CHANGED',{session:s.snapshot()});
     s.creationPrompts=[{message:operation==='new'?'Project/site name:':'Project/site name for these results:',value:'Created fixture'}];
     const body={name:'Created fixture'};
     if(operation==='new'){s.creationPrompts.push({message:'Site location (optional):',value:'Exact created site'});body.location='Exact created site';}
     s.expectedCreation={path:'/api/project/'+operation,body};return s.snapshot();
   },operation);await pause(p);
   await button(p,'Project').click();await button(p,operation==='new'?'New Project':'Create Project from Results').click();
   await p.waitForFunction(path=>window.__appTransport.requests.some(r=>r.path===path&&r.state==='pending'),path);
   assert.equal(await p.getByText('Created fixture',{exact:true}).count(),0);
   if(outcome==='obsolete')await eventProject(p,true);
   await p.evaluate(({path,outcome})=>{const s=window.__appTransport,r=s.requests.find(r=>r.path===path&&r.state==='pending');
     if(['transport','obsolete'].includes(outcome))r.reject('Synthetic transport failure');
     else if(outcome==='json')r.resolveText('{');
     else if(['400','409','500'].includes(outcome))r.resolve({error:'PRIVATE_SERVER_DETAIL'},Number(outcome));
     else{
       if(outcome==='success'){s.session=s.nextProject(true);s.session.project.name='Created fixture';s.session.dirty=true;}
       else s.holdSessions=true;
       r.resolve({id:outcome==='success'?s.session.project.id:'Confirmed-created-id',name:'Created fixture'});
     }
   },{path,outcome});
   if(outcome==='refresh-failed'){
     const [read]=await heldSessions(p);await p.evaluate(id=>window.__appTransport.requests.find(r=>r.id===id).resolve({error:'Session unavailable'},503),read);
   }
   const feedback=p.getByRole('status',{name:'Project replacement feedback'});
   if(outcome==='obsolete'){await pause(p);assert.equal(await feedback.count(),0);}
   else{
     const message=outcome==='success'?`${label} completed. The displayed project was refreshed.`
       :outcome==='400'?`${label} request was rejected before activation.`
       :outcome==='409'?`${label} request was not accepted. The current project state was not verified.`
       :outcome==='refresh-failed'?`${label} completed, but the displayed project state could not be confirmed.`
       :`${label} outcome unavailable. The operation may have changed the active project. Check the current project state before trying again.`;
     await feedback.getByText(message,{exact:true}).waitFor();
     await button(p,'Project').click();await button(p,'Project').click();await pause(p);
     assert.equal(await feedback.textContent(),message);assert.equal(await p.getByText('PRIVATE_SERVER_DETAIL',{exact:true}).count(),0);
     if(outcome!=='success'){
       assert.deepEqual(await p.evaluate(()=>window.__appTransport.snapshot()),before);
       assert.equal(await p.getByRole('button',{name:'Edit name for Camera A',exact:true}).count(),1);
       assert.ok(!(await p.locator('header').textContent()).includes('Created fixture'));
     }else{assert.ok((await p.locator('header').textContent()).includes('Created fixture'));assert.equal((await p.evaluate(()=>window.__appTransport.snapshot())).dirty,true);}
   }
   const posts=await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.method==='POST'&&r.path.startsWith('/api/project/')).map(r=>r.path));
   assert.deepEqual(posts,[path]);
 });
 const interlock=p=>p.getByRole('alert',{name:'Project Open export interlock'});
 const uncertainOpen='Project Open outcome is uncertain. Save and Save As are unavailable because the active project could not be confirmed.';
 const startHeldOpen=async p=>{
   await p.evaluate(()=>{const s=window.__appTransport;s.allowOpenAlerts=true;s.session.dirty=true;s.emit('PROJECT_SESSION_CHANGED',{session:s.snapshot()});s.expectedOpen={jsonData:'{"syntheticOpen":true}',session:s.snapshot(),held:true};});
   await p.locator('input[type=file]').first().setInputFiles({name:'Opened.cctvproj',mimeType:'application/json',buffer:Buffer.from('{"syntheticOpen":true}')});
   await p.waitForFunction(()=>window.__appTransport.requests.some(r=>r.path==='/api/project/open'&&r.state==='pending'));
   return p.evaluate(()=>window.__appTransport.requests.find(r=>r.path==='/api/project/open'&&r.state==='pending').id);
 };
 const blockedSaves=async p=>{
   const before=await p.evaluate(()=>({exports:window.__appTransport.requests.filter(r=>r.path==='/api/project/save-content').length,session:window.__appTransport.snapshot()}));
   const uncertain=(await interlock(p).textContent()).includes('outcome is uncertain');
   const explanation=uncertain?'Save and Save As are unavailable because the active project could not be confirmed.'
     :'Save and Save As are unavailable while a project replacement is in progress.';
   for(const name of ['Save Project','Save As']){
     await button(p,'Project').click();
     assert.equal(await p.locator('#project-menu-save-restriction').textContent(),explanation);
     const control=button(p,name);
     if(await control.count()){
       assert.equal(await control.isDisabled(),true);assert.equal(await control.getAttribute('aria-describedby'),'project-menu-save-restriction');
       await control.evaluate(element=>element.click()); // Native disabled control must not dispatch.
       // Test-only React DOM callback access bypasses native disabled handling to
       // prove the real menu callback still reaches the central Save guard.
       await control.evaluate(element=>{const key=Object.keys(element).find(k=>k.startsWith('__reactProps$'));
         const props=key&&element[key];if(typeof props?.onClick!=='function')throw Error('Missing React menu callback');props.onClick();});
       await pause(p);
     }else await button(p,'Project').click();
   }
   if(await button(p,'Unsaved changes').count()){
     await button(p,'Unsaved changes').click();const dialog=p.getByRole('dialog',{name:'Unsaved project changes'});
     assert.equal(await dialog.locator('#attention-save-restriction').textContent(),explanation);
     for(const name of ['Save Project','Save As']){
       const control=dialog.getByRole('button',{name,exact:true});assert.equal(await control.isDisabled(),true);
       assert.equal(await control.getAttribute('aria-describedby'),'attention-save-restriction');
       await control.evaluate(element=>element.click());
     }
     assert.equal(await dialog.isVisible(),true);await dialog.getByRole('button',{name:'Close',exact:true}).click();
     assert.equal(await interlock(p).isVisible(),true);
   }
   await pause(p);
   assert.equal(await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.path==='/api/project/save-content').length),before.exports);
   assert.deepEqual(await p.evaluate(()=>window.__appTransport.snapshot()),before.session);
 };
 for(const operation of ['new','from-current'])for(const outcome of ['success','400','409','transport','json','500','refresh-failed','storage','download','foreign-marker'])
 await check(17,operation+' export interlock '+outcome,async p=>{
   const downloads=[];p.on('download',d=>downloads.push(d.suggestedFilename()));
   if(outcome==='download'){
     await p.evaluate(()=>window.__appTransport.expectedExports=1);await button(p,'Project').click();await button(p,'Save Project').click();
     await p.waitForFunction(()=>window.__appTransport.requests.some(r=>r.path==='/api/project/save-content'&&r.state==='pending'));
   }
   const before=await p.evaluate(({operation,outcome})=>{
     const s=window.__appTransport;s.session.dirty=true;
     if(operation==='from-current'){s.session.mode='QUICK_WORK';s.session.metadataWriteContext.mode='QUICK_WORK';}
     s.emit('PROJECT_SESSION_CHANGED',{session:s.snapshot()});
     s.creationPrompts=[{message:operation==='new'?'Project/site name:':'Project/site name for these results:',value:'Newly created'}];
     const body={name:'Newly created'};
     if(operation==='new'){body.location='Exact site';s.creationPrompts.push({message:'Site location (optional):',value:'Exact site'});}
     s.expectedCreation={path:'/api/project/'+operation,body};
     if(outcome==='storage'){
       const original=Storage.prototype.setItem;s.restoreStorage=()=>{Storage.prototype.setItem=original;};
       Storage.prototype.setItem=function(key,value){if(key==='cctv-project-open-unresolved-v1')throw Error('Synthetic storage failure');return original.call(this,key,value);};
     }
     return s.snapshot();
   },{operation,outcome});await pause(p);
   try{
     await button(p,'Project').click();await button(p,operation==='new'?'New Project':'Create Project from Results').click();
     await interlock(p).waitFor();await blockedSaves(p);
     const path='/api/project/'+operation;
     if(outcome==='storage'){
       assert.equal(await p.evaluate(path=>window.__appTransport.requests.filter(r=>r.path===path).length,path),0);
       return;
     }
     let marker=await p.evaluate(()=>sessionStorage.getItem('cctv-project-open-unresolved-v1'));assert.ok(marker.startsWith(operation+':'));
     if(outcome==='foreign-marker'){
       marker=operation+':foreign-submission';
       await p.evaluate(marker=>sessionStorage.setItem('cctv-project-open-unresolved-v1',marker),marker);
     }
     await p.waitForFunction(path=>window.__appTransport.requests.some(r=>r.path===path&&r.state==='pending'),path);
     await p.evaluate(({path,outcome})=>{
       const s=window.__appTransport,r=s.requests.find(r=>r.path===path&&r.state==='pending');
       if(outcome==='transport')r.reject();else if(outcome==='json')r.resolveText('{');
       else if(['success','foreign-marker'].includes(outcome)){s.session=s.nextProject(true);s.session.project.name='Newly created';s.session.dirty=true;r.resolve(s.session.project);}
       else if(outcome==='refresh-failed'){s.holdSessions=true;r.resolve({id:'confirmed-created-project'});}
       else r.resolve({error:'Synthetic replacement response'},outcome==='400'?400:outcome==='409'?409:500);
     },{path,outcome});
     if(outcome==='refresh-failed'){
       const [read]=await heldSessions(p);await p.evaluate(id=>{const s=window.__appTransport;s.requests.find(r=>r.id===id).resolve({error:'Unavailable'},503);s.holdSessions=false;},read);
     }
     if(['success','400'].includes(outcome)){
       await interlock(p).waitFor({state:'hidden'});assert.equal(await p.evaluate(()=>sessionStorage.getItem('cctv-project-open-unresolved-v1')),null);
       await button(p,'Project').click();assert.equal(await button(p,'Save Project').isEnabled(),true);
       if(await button(p,'Save As').count())assert.equal(await button(p,'Save As').isEnabled(),true);
       assert.equal(await p.locator('#project-menu-save-restriction').count(),0);await button(p,'Project').click();
       if(outcome==='400')assert.deepEqual(await p.evaluate(()=>window.__appTransport.snapshot()),before);
       else assert.ok((await p.locator('header').textContent()).includes('Newly created'));
     }else{
       const label=operation==='new'?'New Project':'Create Project from Current Results';
       await interlock(p).getByText(`${label} outcome is uncertain. Save and Save As are unavailable because the active project could not be confirmed.`,{exact:true}).waitFor();
       if(outcome==='download'){await p.evaluate(()=>window.__appTransport.requests.find(r=>r.path==='/api/project/save-content').resolve({content:'{"synthetic":true}'}));await pause(p);assert.equal(downloads.length,0);}
       if(outcome!=='foreign-marker')assert.deepEqual(await p.evaluate(()=>window.__appTransport.snapshot()),before);
       await blockedSaves(p);
       await button(p,'Project').click();await button(p,'New Project').click();
       if(operation==='from-current'){await button(p,'Project').click();if(await button(p,'Create Project from Results').count())await button(p,'Create Project from Results').click();else await button(p,'Project').click();}
       await p.locator('input[type=file]').first().setInputFiles({name:'Cannot retry.cctvproj',mimeType:'application/json',buffer:Buffer.from('{}')});
       await p.evaluate(()=>{const s=window.__appTransport;s.reconcile();s.emit('PROJECT_SESSION_CHANGED',{session:s.snapshot()});});await pause(p);
       assert.equal(await p.evaluate(()=>sessionStorage.getItem('cctv-project-open-unresolved-v1')),marker);
       await p.reload();await button(p,'Edit name for Camera A').waitFor();
       await interlock(p).getByText(`${label} outcome is uncertain. Save and Save As are unavailable because the active project could not be confirmed.`,{exact:true}).waitFor();await blockedSaves(p);
       assert.equal(await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.method==='POST'&&r.path.startsWith('/api/project/')).length),0);
     }
   }finally{if(outcome==='storage')await p.evaluate(()=>window.__appTransport.restoreStorage());}
 });
 for(const mode of ['transport','json','500','409','failed-refresh','stale-refresh','unchanged-refresh'])
 await check(15,'Open interlock '+mode+' persists through inspection and reload',async p=>{
   const downloads=[];p.on('download',d=>downloads.push(d.suggestedFilename()));
   const id=await startHeldOpen(p);await interlock(p).waitFor();await blockedSaves(p);
   assert.equal(await p.evaluate(()=>sessionStorage.getItem('cctv-project-open-unresolved-v1')),'unresolved');
   await p.evaluate(({id,mode})=>{const s=window.__appTransport,r=s.requests.find(r=>r.id===id);
     if(mode==='transport')r.reject();else if(mode==='json')r.resolveText('{');
     else if(['500','409'].includes(mode))r.resolve({error:'Synthetic Open response'},Number(mode));
     else{s.holdSessions=true;r.resolve(s.session.project);}
   },{id,mode});
   if(mode.endsWith('refresh')){
     const [read]=await heldSessions(p);
     if(mode==='stale-refresh')await eventProject(p,true);
     await p.evaluate(({read,mode})=>{const s=window.__appTransport;s.requests.find(r=>r.id===read).resolve(mode==='failed-refresh'?{error:'Unavailable'}:s.snapshot(),mode==='failed-refresh'?503:200);s.holdSessions=false;},{read,mode});
   }
   await interlock(p).getByText(uncertainOpen,{exact:true}).waitFor();
   await p.evaluate(()=>{const s=window.__appTransport;s.holdSessions=false;s.reconcile();s.emit('PROJECT_SESSION_CHANGED',{session:s.snapshot()});});await pause(p);
   await blockedSaves(p);
   await button(p,'Project').click();await button(p,'New Project').click();
   await p.locator('input[type=file]').first().setInputFiles({name:'Retry.cctvproj',mimeType:'application/json',buffer:Buffer.from('{}')});
   await p.evaluate(()=>{const s=window.__appTransport;s.session.mode='QUICK_WORK';s.session.metadataWriteContext.mode='QUICK_WORK';s.emit('PROJECT_SESSION_CHANGED',{session:s.snapshot()});});await pause(p);
   await button(p,'Project').click();await button(p,'Create Project from Results').click();await blockedSaves(p);
   assert.equal(await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.method==='POST'&&r.path.startsWith('/api/project/')).length),1);
   assert.equal(downloads.length,0);
   await p.reload();await button(p,'Edit name for Camera A').waitFor();await interlock(p).getByText(uncertainOpen,{exact:true}).waitFor();await blockedSaves(p);
   assert.equal(await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.method==='POST'&&r.path.startsWith('/api/project/')).length),0);
 });
 for(const outcome of ['rejection','admission'])await check(15,'known Open '+outcome+' permits normal Save',async p=>{
   const id=await startHeldOpen(p);
   await p.evaluate(({id,outcome})=>{const s=window.__appTransport;if(outcome==='admission')s.session.metadataWriteContext.generation='22222222-2222-4222-8222-222222222222';s.requests.find(r=>r.id===id).resolve(outcome==='rejection'?{error:'The project file is not valid JSON.'}:s.session.project,outcome==='rejection'?400:200);},{id,outcome});
   await interlock(p).waitFor({state:'hidden'});assert.equal(await p.evaluate(()=>sessionStorage.getItem('cctv-project-open-unresolved-v1')),null);
   const previous=await p.evaluate(()=>{window.__appTransport.expectedExports=1;return window.__appTransport.requests.length;});
   await button(p,'Project').click();await button(p,'Save Project').click();
   await p.waitForFunction(previous=>window.__appTransport.requests.some(r=>r.id>previous&&r.path==='/api/project/save-content'),previous);
   await p.evaluate(()=>window.__appTransport.requests.find(r=>r.path==='/api/project/save-content').resolve({error:'Synthetic rejection'},400));await pause(p);
 });
 await check(15,'storage failure prevents Open submission',async p=>{
   await p.evaluate(()=>{const s=window.__appTransport;s.allowOpenAlerts=true;const original=Storage.prototype.setItem;
     s.restoreStorage=()=>{Storage.prototype.setItem=original;};Storage.prototype.setItem=function(key,value){if(key==='cctv-project-open-unresolved-v1')throw Error('Synthetic storage failure');return original.call(this,key,value);};});
   try{
     await p.locator('input[type=file]').first().setInputFiles({name:'Blocked.cctvproj',mimeType:'application/json',buffer:Buffer.from('{}')});
     await interlock(p).getByText(uncertainOpen,{exact:true}).waitFor();await blockedSaves(p);
     assert.equal(await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.path==='/api/project/open').length),0);
   }finally{await p.evaluate(()=>window.__appTransport.restoreStorage());}
 });
 await check(15,'earlier Save download continuation cannot pass an Open latch',async p=>{
   const downloads=[];p.on('download',d=>downloads.push(d.suggestedFilename()));
   await p.evaluate(()=>window.__appTransport.expectedExports=1);await button(p,'Project').click();await button(p,'Save Project').click();
   await p.waitForFunction(()=>window.__appTransport.requests.some(r=>r.path==='/api/project/save-content'&&r.state==='pending'));
   const id=await startHeldOpen(p);await p.evaluate(id=>window.__appTransport.requests.find(r=>r.id===id).reject(),id);
   await interlock(p).getByText(uncertainOpen,{exact:true}).waitFor();
   await p.evaluate(()=>window.__appTransport.requests.find(r=>r.path==='/api/project/save-content').resolve({content:'{"synthetic":true}'}));await pause(p);
   assert.equal(downloads.length,0);await blockedSaves(p);
 });
 const submitSave=async(p,saveAs=false,filename='Chosen copy.cctvproj')=>{
   const previous=await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.path==='/api/project/save-content').map(r=>r.id));
   await p.evaluate(({saveAs,filename})=>{const s=window.__appTransport;s.expectedExports=(s.expectedExports||0)+1;if(saveAs)s.savePrompts=[filename];},{saveAs,filename});
   await button(p,'Project').click();await button(p,saveAs?'Save As':'Save Project').click();
   await p.waitForFunction(previous=>window.__appTransport.requests.some(r=>r.path==='/api/project/save-content'&&r.state==='pending'&&!previous.includes(r.id)),previous);
   return p.evaluate(()=>window.__appTransport.requests.filter(r=>r.path==='/api/project/save-content'&&r.state==='pending').at(-1).id);
 };
 const exportResponse=async(p,id)=>{await p.evaluate(id=>window.__appTransport.requests.find(r=>r.id===id).resolve({content:'{"synthetic":true}'}),id);await pause(p);};
 const waitDownloads=async(p,downloads,n)=>{await p.waitForEvent('download').catch(()=>{throw Error('Expected browser download event');});assert.equal(downloads.length,n);};
 const saveFeedback=p=>p.getByRole('status',{name:'Project download',exact:true});
 const preparingDownload='Preparing project download...';
 const startedDownload='Project download started. Verify the file was saved.';
 const rejectedDownload='Project export could not be completed. No project download was started.';
 const uncertainDownload='Project export/download outcome unavailable. Verify whether the file was saved before trying again.';
 for(const reconciliation of ['applied','failed','superseded'])
 await check(14,'saved event cannot replace newer metadata; '+reconciliation,async p=>{
   const downloads=[];p.on('download',d=>downloads.push(d.suggestedFilename()));
   const snapshot=await p.evaluate(()=>window.__appTransport.snapshot()),reads=await readCount(p);
   const save=await submitSave(p);
   await inspect(p);await edit(p,'Newer Location');const location=await begin(p,'Newer Location');
   await p.evaluate(()=>{const s=window.__appTransport;s.session.project.devices[0].technician.location='Newer Location';s.session.dirty=true;});
   await ack(p,location);await refresh(p);assert.equal(await confirmed(p),'Newer Location');await close(p);
   for(const [field,value] of [['name','Newer Name'],['notes','Newer Notes']]){
     const name=field==='name'?'Camera A':'Newer Name',label=field==='name'?'Camera Name':'Camera Notes';
     await p.getByRole('button',{name:'Edit '+field+' for '+name,exact:true}).click();await p.getByLabel(label,{exact:true}).fill(value);
     await p.evaluate(({field,value})=>{window.__appTransport.expectedWrites.push({id:'camera/A',field,value});},{field,value});
     await p.getByLabel(label,{exact:true}).press(field==='name'?'Enter':'Tab');
     await p.waitForFunction(()=>window.__appTransport.requests.some(r=>r.path.includes('/api/device/')&&r.state==='pending'));
     const write=await p.evaluate(({field,value})=>{const s=window.__appTransport;s.session.project.devices[0].technician[field]=value;s.session.dirty=true;return s.requests.find(r=>r.path.includes('/api/device/')&&r.state==='pending').id;},{field,value});
     await ack(p,write);await refresh(p);
   }
   let current=await p.evaluate(()=>window.__appTransport.snapshot());await button(p,'Unsaved changes').waitFor();
   await p.evaluate(snapshot=>window.__appTransport.emit('PROJECT_SAVED',{session:snapshot}),snapshot);await pause(p);
   assert.equal(await p.getByRole('button',{name:'Edit name for Newer Name',exact:true}).count(),1,'Saved event must not replace a newer accepted Name');
   await button(p,'Unsaved changes').waitFor();assert.ok((await p.locator('tbody').textContent()).includes('Newer Notes'));
   const eventRead=(await heldSessions(p))[0];
   if(reconciliation==='superseded'){
     current=await p.evaluate(()=>{const s=window.__appTransport;s.session.project.devices[0].technician.notes='Even newer Notes';s.emit('PROJECT_SESSION_CHANGED',{session:s.snapshot()});return s.snapshot();});
     await release(p,eventRead,snapshot);
   }else if(reconciliation==='failed'){
     await p.evaluate(id=>window.__appTransport.requests.find(r=>r.id===id).resolve({error:'Synthetic unavailable session'},503),eventRead);await pause(p);
   }else await release(p,eventRead,current);
   assert.ok((await p.locator('tbody').textContent()).includes(reconciliation==='superseded'?'Even newer Notes':'Newer Notes'));
   await inspect(p,'Newer Name');assert.equal(await confirmed(p),'Newer Location');await close(p);await button(p,'Unsaved changes').waitFor();
   await saveFeedback(p).getByText(preparingDownload,{exact:true}).waitFor();assert.equal(downloads.length,0);
   const download=waitDownloads(p,downloads,1);
   await p.evaluate(({save,snapshot})=>window.__appTransport.requests.find(r=>r.id===save).resolve({content:JSON.stringify(snapshot.project)}),{save,snapshot});
   await refresh(p,current);await download;await pause(p);
   await saveFeedback(p).getByText(startedDownload,{exact:true}).waitFor();await button(p,'Unsaved changes').waitFor();
   assert.equal(downloads[0],'Project One.cctvproj');
   const exported=await p.evaluate(id=>JSON.parse(window.__appTransport.requests.find(r=>r.id===id).response.content),save);
   assert.deepEqual(exported.devices[0].technician,snapshot.project.devices[0].technician,'Export bytes remain the pre-edit synthetic snapshot');
   assert.deepEqual(await p.evaluate(()=>window.__appTransport.snapshot()),current);
   assert.equal(await readCount(p),reads+5);
   const posts=await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.method==='POST').map(r=>r.path));
   assert.equal(posts.filter(path=>path==='/api/project/save-content').length,1);assert.equal(posts.filter(path=>path.includes('/api/device/')).length,3);
   assert.ok(posts.every(path=>['/api/monitoring/preferences','/api/project/save-content','/api/device/camera%2FA/config'].includes(path)));
 });
 await check(14,'ordinary saved event reconciles without initiating a download',async p=>{
   await p.evaluate(()=>{const s=window.__appTransport;s.session.dirty=true;s.emit('PROJECT_SESSION_CHANGED',{session:s.snapshot()});s.holdSessions=true;});await pause(p);
   await button(p,'Unsaved changes').waitFor();const reads=await readCount(p),downloads=[];p.on('download',d=>downloads.push(d.suggestedFilename()));
   const clean=await p.evaluate(()=>{const s=window.__appTransport;s.session.dirty=false;s.emit('PROJECT_SAVED',{session:s.snapshot()});return s.snapshot();});
   await button(p,'Unsaved changes').waitFor();const read=(await heldSessions(p))[0];await release(p,read,clean);
   assert.equal(await button(p,'Unsaved changes').count(),0);assert.equal(await saveFeedback(p).count(),0);assert.equal(downloads.length,0);
   assert.equal(await readCount(p),reads+1);assert.deepEqual(await p.evaluate(()=>window.__appTransport.snapshot()),clean);
   assert.ok((await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.method==='POST').map(r=>r.path))).every(path=>path==='/api/monitoring/preferences'));
 });
 for(const transition of ['B','same-project-reopen'])for(const outcome of ['success','failed'])
 await check(14,'saved-event read '+outcome+' invalidated by '+transition,async p=>{
   const old=await p.evaluate(()=>{const s=window.__appTransport;s.holdSessions=true;const old=s.snapshot();s.emit('PROJECT_SAVED',{session:old});return old;});
   const read=(await heldSessions(p))[0];
   if(transition==='B')await eventProject(p,true);
   else{await p.evaluate(()=>{const s=window.__appTransport;s.session.metadataWriteContext.generation='33333333-3333-4333-8333-333333333333';s.session.project.devices[0].technician.location='Reopened location';s.emit('PROJECT_SESSION_CHANGED',{session:s.snapshot()});});await pause(p);}
   const current=await p.evaluate(()=>window.__appTransport.snapshot()),reads=await readCount(p);
   await p.evaluate(old=>window.__appTransport.emit('PROJECT_SAVED',{session:old}),old);await pause(p);
   assert.equal(await readCount(p),reads,'Obsolete saved-event owner must not initiate a current-project read');
   await p.evaluate(({read,old,outcome})=>window.__appTransport.requests.find(r=>r.id===read).resolve(outcome==='failed'?{error:'Synthetic unavailable session'}:old,outcome==='failed'?503:200),{read,old,outcome});await pause(p);
   await inspect(p);assert.equal(await confirmed(p),transition==='B'?'New project location':'Reopened location');await close(p);
   assert.equal(await saveFeedback(p).count(),0);assert.equal(await readCount(p),reads);
   assert.deepEqual(await p.evaluate(()=>window.__appTransport.snapshot()),current);
   assert.ok((await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.method==='POST').map(r=>r.path))).every(path=>path==='/api/monitoring/preferences'));
 });
 for(const [newer,older] of [['success','success'],['success','rejection'],['success','transport'],['success','json'],['rejection','success'],['transport','success'],['json','success']])
 await check(13,'overlapping Save As newer '+newer+' before older '+older,async p=>{
   const downloads=[];p.on('download',d=>downloads.push(d.suggestedFilename()));
   const before=await p.evaluate(()=>window.__appTransport.snapshot()),reads=await readCount(p);
   const first=await submitSave(p,true,'First.cctvproj'),second=await submitSave(p,true,'Second.cctvproj');assert.notEqual(first,second);
   assert.equal(await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.path==='/api/project/save-content'&&r.state==='pending').length),2);
   const settle=async(id,outcome)=>{
     const download=outcome==='success'?waitDownloads(p,downloads,downloads.length+1):null;
     await p.evaluate(({id,outcome})=>{
       const r=window.__appTransport.requests.find(r=>r.id===id);
       if(outcome==='transport')r.reject('Synthetic old request failure');
       else if(outcome==='json')r.resolveText('{');
       else r.resolve(outcome==='rejection'?{error:'Synthetic rejection'}:{content:'{"synthetic":true}'},outcome==='rejection'?409:200);
     },{id,outcome});
     if(download)await download;await pause(p);
   };
   await settle(second,newer);
   const latestNotice=newer==='success'?startedDownload:newer==='rejection'?rejectedDownload:uncertainDownload;
   await saveFeedback(p).getByText(latestNotice,{exact:true}).waitFor();
   await settle(first,older);
   await saveFeedback(p).getByText(latestNotice,{exact:true}).waitFor();
   assert.deepEqual(downloads,[...(newer==='success'?['Second.cctvproj']:[]),...(older==='success'?['First.cctvproj']:[])],'Each successful explicit export retains its requested download');
   const requests=await p.evaluate(()=>window.__appTransport.requests.length);
   await p.evaluate(()=>{window.__appTransport.savePrompts=[null];});await button(p,'Project').click();await button(p,'Save As').click();await pause(p);
   assert.equal(await p.evaluate(()=>window.__appTransport.requests.length),requests);
   await saveFeedback(p).getByText(latestNotice,{exact:true}).waitFor();
   const next=await submitSave(p),download=waitDownloads(p,downloads,downloads.length+1);await exportResponse(p,next);await download;
   assert.equal(downloads.at(-1),newer==='success'?'Second.cctvproj':'Project One.cctvproj','Only the latest successful submission may set the active filename');
   assert.deepEqual(await p.evaluate(()=>window.__appTransport.snapshot()),before);
   assert.equal(await readCount(p),reads+Number(newer==='success')+Number(older==='success')+1);
   const posts=await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.method==='POST').map(r=>r.path));
   assert.equal(posts.filter(path=>path==='/api/project/save-content').length,3);
   assert.ok(posts.every(path=>['/api/monitoring/preferences','/api/project/save-content'].includes(path)));
 });
 for(const saveAs of [false,true])for(const outcome of ['success','rejection','transport','json','unusable'])
 await check(13,(saveAs?'Save As':'Save')+' feedback survives PROJECT_SAVED before '+outcome,async p=>{
   const downloads=[];p.on('download',d=>downloads.push(d.suggestedFilename()));
   await p.evaluate(()=>{const s=window.__appTransport;s.session.dirty=true;s.emit('PROJECT_SESSION_CHANGED',{session:s.snapshot()});});await pause(p);
   await button(p,'Unsaved changes').click();
   const dialog=p.getByRole('dialog',{name:'Unsaved project changes',exact:true});await dialog.waitFor();
   await p.evaluate(saveAs=>{const s=window.__appTransport;s.expectedExports=1;if(saveAs)s.savePrompts=['Feedback copy.cctvproj'];},saveAs);
   const reads=await readCount(p);
   await dialog.getByRole('button',{name:saveAs?'Save As':'Save Project',exact:true}).click();
   await saveFeedback(p).getByText(preparingDownload,{exact:true}).waitFor();
   const id=await p.evaluate(()=>window.__appTransport.requests.find(r=>r.path==='/api/project/save-content'&&r.state==='pending').id);
   await p.evaluate(()=>{const s=window.__appTransport;s.session.dirty=false;s.emit('PROJECT_SAVED',{session:s.snapshot()});});await pause(p);
   const exported=await p.evaluate(()=>window.__appTransport.snapshot());
   await dialog.waitFor({state:'hidden'});assert.equal(await button(p,'Unsaved changes').count(),0);
   await saveFeedback(p).getByText(preparingDownload,{exact:true}).waitFor();assert.equal(downloads.length,0);
   assert.equal(await p.getByText(startedDownload,{exact:true}).count(),0,'PROJECT_SAVED alone does not establish download initiation');
   const download=outcome==='success'?waitDownloads(p,downloads,1):null;
   await p.evaluate(({id,outcome})=>{
     const r=window.__appTransport.requests.find(r=>r.id===id);
     if(outcome==='transport')r.reject('Synthetic secret must not be displayed');
     else if(outcome==='json')r.resolveText('{');
     else if(outcome==='rejection')r.resolve({error:'Synthetic sensitive rejection'},409);
     else r.resolve(outcome==='unusable'?{}:{content:'{"synthetic":true}'});
   },{id,outcome});
   if(download)await download;await pause(p);
   await saveFeedback(p).getByText(outcome==='success'?startedDownload:outcome==='rejection'?rejectedDownload:uncertainDownload,{exact:true}).waitFor();
   assert.equal(downloads.length,outcome==='success'?1:0);
   if(outcome==='success')assert.equal(downloads[0],saveAs?'Feedback copy.cctvproj':'Project One.cctvproj');
   assert.equal(await p.getByText(/Synthetic secret|Synthetic sensitive rejection/).count(),0);
   assert.equal(await readCount(p),reads+1+(outcome==='success'?1:0),'One saved-event read plus the established successful-export refresh');
   assert.deepEqual(await p.evaluate(()=>window.__appTransport.snapshot()),exported);
   assert.equal(await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.path==='/api/project/save-content').length),1);
   const posts=await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.method==='POST').map(r=>r.path));
   assert.ok(posts.every(path=>['/api/monitoring/preferences','/api/project/save-content'].includes(path)));
   await button(p,'Dismiss download notice').click();assert.equal(await saveFeedback(p).count(),0);
   const requests=await p.evaluate(()=>window.__appTransport.requests.length);
   await p.evaluate(()=>{window.__appTransport.savePrompts=[null];});await button(p,'Project').click();await button(p,'Save As').click();await pause(p);
   assert.equal(await p.evaluate(()=>window.__appTransport.requests.length),requests);assert.equal(await saveFeedback(p).count(),0);
 });
 await check(13,'same-owner Save, Save As, subsequent Save and prompt cancellation',async p=>{
   const downloads=[];p.on('download',d=>downloads.push(d.suggestedFilename()));const before=await p.evaluate(()=>window.__appTransport.snapshot());
   for(const [saveAs,name] of [[false,'Project One.cctvproj'],[true,'Chosen copy.cctvproj'],[false,'Chosen copy.cctvproj']]){
     const id=await submitSave(p,saveAs),next=downloads.length+1,download=waitDownloads(p,downloads,next);await exportResponse(p,id);await download;assert.equal(downloads.at(-1),name);
   }
   const requests=await p.evaluate(()=>window.__appTransport.requests.length);
   await p.evaluate(()=>{window.__appTransport.savePrompts=[null];});await button(p,'Project').click();await button(p,'Save As').click();await pause(p);
   assert.equal(await p.evaluate(()=>window.__appTransport.requests.length),requests);assert.equal(downloads.length,3);
   assert.deepEqual(await p.evaluate(()=>window.__appTransport.snapshot()),before);
 });
 for(const transition of ['B','same-project-reopen'])for(const phase of ['export-success','export-transport','export-json','refresh'])
 await check(13,'Save owner '+transition+' invalidates '+phase,async p=>{
   const downloads=[];p.on('download',d=>downloads.push(d.suggestedFilename()));
   const original=await p.evaluate(()=>window.__appTransport.snapshot());
   if(phase==='refresh')await p.evaluate(()=>{window.__appTransport.holdSessions=true;});
   const id=await submitSave(p,phase!=='refresh','Obsolete A.cctvproj');let oldRead;
   await saveFeedback(p).getByText(preparingDownload,{exact:true}).waitFor();
   if(phase==='refresh'){await exportResponse(p,id);oldRead=(await heldSessions(p))[0];}
   const target=await p.evaluate(transition=>{
     const s=window.__appTransport,target=transition==='B'?s.nextProject(true):s.snapshot();
     if(transition!=='B'){target.metadataWriteContext.generation='33333333-3333-4333-8333-333333333333';target.project.devices[0].technician.location='Reopened location';}
     s.expectedOpen={jsonData:'{"syntheticOpen":true}',session:target};return target;
   },transition);
   const filename=transition==='B'?'B chosen.cctvproj':'Reopened chosen.cctvproj';
   await p.locator('input[type=file]').first().setInputFiles({name:filename,mimeType:'application/json',buffer:Buffer.from('{"syntheticOpen":true}')});
   if(phase==='refresh'){
     await p.waitForFunction(old=>window.__appTransport.requests.some(r=>r.path==='/api/project/session'&&r.state==='pending'&&r.id!==old),oldRead);
     const next=await p.evaluate(old=>window.__appTransport.requests.find(r=>r.path==='/api/project/session'&&r.state==='pending'&&r.id!==old).id,oldRead);await release(p,next,target);
   }
   await p.waitForFunction(()=>document.querySelector('input[type=file]').value==='');await pause(p);
   assert.equal(await saveFeedback(p).count(),0,'New owner must not show obsolete save feedback');
   const reads=await readCount(p),before=await p.evaluate(()=>window.__appTransport.snapshot());
   if(phase==='refresh'){await release(p,oldRead,original);await p.evaluate(()=>{window.__appTransport.holdSessions=false;});}
   else{await p.evaluate(({id,phase})=>{const r=window.__appTransport.requests.find(r=>r.id===id);if(phase==='export-transport')r.reject();else if(phase==='export-json')r.resolveText('{');else r.resolve({content:'{"old":true}'});},{id,phase});await pause(p);}
   assert.equal(downloads.length,0,'Obsolete save must not initiate a browser download');assert.equal(await readCount(p),reads,'Obsolete save must not start a current-owner refresh');
   assert.equal(await saveFeedback(p).count(),0,'Late obsolete response must not restore feedback');
   await inspect(p);assert.equal(await confirmed(p),transition==='B'?'New project location':'Reopened location');await close(p);
   const nextSave=await submitSave(p),download=waitDownloads(p,downloads,1);await exportResponse(p,nextSave);await download;assert.equal(downloads[0],filename,'Obsolete filename must not overwrite the newly opened filename');
   assert.deepEqual(await p.evaluate(()=>window.__appTransport.snapshot()),before);
   const posts=await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.method==='POST').map(r=>r.path));
   assert.equal(posts.filter(path=>path==='/api/project/save-content').length,2);assert.equal(posts.filter(path=>path==='/api/project/open').length,1);
   assert.ok(posts.every(path=>['/api/monitoring/preferences','/api/project/save-content','/api/project/open'].includes(path)));
 });
 const startReverify=async p=>{
   await p.evaluate(()=>{const s=window.__appTransport;s.expectedReverify=true;s.holdSessions=true;});
   await button(p,'Project').click();await button(p,'Reverify').click();
   await p.waitForFunction(()=>window.__appTransport.requests.some(r=>r.path==='/api/project/reverify'&&r.state==='pending'));
   return p.evaluate(()=>window.__appTransport.requests.filter(r=>r.path==='/api/project/reverify'&&r.state==='pending').at(-1).id);
 };
 const switchReverifyOwner=async(p,transition)=>{
   if(transition==='B')await eventProject(p,true);
   else{await p.evaluate(()=>{const s=window.__appTransport;s.session.metadataWriteContext.generation='33333333-3333-4333-8333-333333333333';
     s.session.project.devices[0].technician.location='Reopened location';s.emit('PROJECT_SESSION_CHANGED',{session:s.snapshot()});});await pause(p);}
   await p.getByRole('dialog',{name:'Project Reverify',exact:true}).waitFor({state:'hidden'});
 };
 const oldResult={totalKnown:2,recognizedCount:2,changedIpCount:0,newDevicesCount:0,possibleReplacements:[]};
 const cancelWaiting='Cancellation requested; waiting for acknowledgment.';
 const cancelAccepted='Cancellation request accepted. Waiting for the Reverify operation’s terminal result.';
 const cancelRejected='Cancellation request was not accepted. The Reverify operation may still be running.';
 const cancelUnavailable='Cancellation acknowledgment unavailable. The Reverify operation may still be running. Check Tasks before retrying.';
 const requestCancel=async p=>{
   const previous=await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.path==='/api/project/reverify/cancel').map(r=>r.id));
   await p.evaluate(()=>{window.__appTransport.expectedCancel=true;});await button(p,'Cancel Reverify').click();
   await p.waitForFunction(previous=>window.__appTransport.requests.some(r=>r.path==='/api/project/reverify/cancel'&&r.state==='pending'&&!previous.includes(r.id)),previous);
   await p.getByText(cancelWaiting,{exact:true}).waitFor();
   return p.evaluate(previous=>window.__appTransport.requests.find(r=>r.path==='/api/project/reverify/cancel'&&r.state==='pending'&&!previous.includes(r.id)).id,previous);
 };
 const acknowledgeCancel=async(p,id,mode)=>{
   await p.evaluate(({id,mode})=>{const r=window.__appTransport.requests.find(r=>r.id===id);
     if(mode==='transport')r.reject('Injected cancellation secret=not-for-display');
     else if(mode==='json')r.resolveText('incomplete JSON');
     else if(mode==='unusable')r.resolve({});
     else if(mode==='http')r.resolve({error:'Raw rejected acknowledgment'},409);
     else r.resolve({cancelled:mode==='accepted'},202);
   },{id,mode});await pause(p);
 };
 const stillRunning=async p=>{
   const modal=p.getByRole('dialog',{name:'Project Reverify',exact:true});
   assert.equal(await modal.getByText('Discovering and reconciling Project identities…',{exact:true}).count(),1);
   assert.equal(await modal.locator('strong').count(),0);assert.equal(await button(p,'Done').count(),0);assert.equal(await button(p,'Retry').count(),0);
   assert.equal(await modal.getByText('Project reverification was cancelled.',{exact:true}).count(),0);
 };
 const finishOriginal=async(p,id,terminal)=>{
   const session=await p.evaluate(()=>window.__appTransport.snapshot());
   await p.evaluate(({id,terminal,oldResult})=>window.__appTransport.requests.find(r=>r.id===id).resolve(
     terminal==='cancelled'?{error:'Project reverification was cancelled.',code:'CANCELLED'}:{result:oldResult},terminal==='cancelled'?400:200),{id,terminal,oldResult});
   if(terminal==='completed'){const [read]=await heldSessions(p);await release(p,read,session);}
   await button(p,'Done').waitFor();const modal=p.getByRole('dialog',{name:'Project Reverify',exact:true});
   if(terminal==='cancelled')assert.equal(await modal.getByText('Project reverification was cancelled.',{exact:true}).count(),1);
   else assert.equal(await modal.locator('strong').first().textContent(),'2');
   for(const text of [cancelWaiting,cancelAccepted,cancelRejected,cancelUnavailable])assert.equal(await modal.getByText(text,{exact:true}).count(),0);
 };
 const oneCancel=async(p,count=1)=>{
   const posts=await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.method==='POST').map(r=>r.path));
   assert.equal(posts.filter(path=>path==='/api/project/reverify').length,1);assert.equal(posts.filter(path=>path==='/api/project/reverify/cancel').length,count);
   assert.ok(posts.every(path=>['/api/monitoring/preferences','/api/project/reverify','/api/project/reverify/cancel'].includes(path)));
 };
 for(const [newer,older] of [['accepted','http'],['negative','accepted'],['transport','accepted'],['negative','transport'],['negative','json'],['transport','transport'],['transport','json']])
 await check(12,'latest cancellation '+newer+' survives older '+older+' acknowledgment',async p=>{
   const original=await startReverify(p),session=await p.evaluate(()=>window.__appTransport.snapshot());
   const reads=await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.path==='/api/project/session').length);
   const first=await requestCancel(p),second=await requestCancel(p);assert.notEqual(first,second);
   const expected=newer==='accepted'?cancelAccepted:newer==='negative'?cancelRejected:cancelUnavailable;
   await acknowledgeCancel(p,second,newer);await p.getByText(expected,{exact:true}).waitFor();await stillRunning(p);
   await acknowledgeCancel(p,first,older);assert.equal(await p.getByText(expected,{exact:true}).count(),1);await stillRunning(p);
   for(const text of [cancelWaiting,cancelAccepted,cancelRejected,cancelUnavailable].filter(text=>text!==expected))assert.equal(await p.getByText(text,{exact:true}).count(),0);
   await oneCancel(p,2);assert.deepEqual(await p.evaluate(()=>window.__appTransport.snapshot()),session);
   assert.equal(await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.path==='/api/project/session').length),reads);
   await finishOriginal(p,original,newer==='accepted'?'cancelled':'completed');await oneCancel(p,2);
   assert.deepEqual(await p.evaluate(()=>window.__appTransport.snapshot()),session);
 });
 for(const terminal of ['cancelled','completed'])await check(12,'accepted cancellation acknowledgment then original '+terminal,async p=>{
   const original=await startReverify(p),session=await p.evaluate(()=>window.__appTransport.snapshot()),ack=await requestCancel(p);
   await stillRunning(p);await acknowledgeCancel(p,ack,'accepted');await p.getByText(cancelAccepted,{exact:true}).waitFor();await stillRunning(p);
   await finishOriginal(p,original,terminal);await oneCancel(p);assert.deepEqual(await p.evaluate(()=>window.__appTransport.snapshot()),session);
 });
 for(const mode of ['http','negative','transport','json','unusable'])await check(12,'cancellation '+mode+' acknowledgment leaves original operation active',async p=>{
   const original=await startReverify(p),session=await p.evaluate(()=>window.__appTransport.snapshot()),ack=await requestCancel(p);
   const reads=await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.path==='/api/project/session').length);
   await acknowledgeCancel(p,ack,mode);await p.getByText(['http','negative'].includes(mode)?cancelRejected:cancelUnavailable,{exact:true}).waitFor();await stillRunning(p);
   assert.equal(await p.getByText('Raw rejected acknowledgment',{exact:true}).count(),0);assert.ok(!(await p.locator('body').textContent()).includes('secret=not-for-display'));
   assert.equal(await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.path==='/api/project/session').length),reads);
   await oneCancel(p);assert.deepEqual(await p.evaluate(()=>window.__appTransport.snapshot()),session);await finishOriginal(p,original,'completed');
 });
 for(const mode of ['accepted','transport'])await check(12,'original completes before late '+mode+' cancellation acknowledgment',async p=>{
   const original=await startReverify(p),ack=await requestCancel(p);await finishOriginal(p,original,'completed');
   await acknowledgeCancel(p,ack,mode);await oneCancel(p);
   assert.equal(await p.getByRole('dialog',{name:'Project Reverify'}).locator('strong').first().textContent(),'2');
   for(const text of [cancelWaiting,cancelAccepted,cancelRejected,cancelUnavailable])assert.equal(await p.getByText(text,{exact:true}).count(),0);
 });
 for(const transition of ['B','same-project-reopen'])for(const mode of ['accepted','http','transport','json'])
 await check(12,'obsolete '+mode+' cancellation acknowledgment after '+transition,async p=>{
   const original=await startReverify(p),ack=await requestCancel(p);await switchReverifyOwner(p,transition);
   const session=await p.evaluate(()=>window.__appTransport.snapshot()),reads=await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.path==='/api/project/session').length);
   await acknowledgeCancel(p,ack,mode);
   await p.evaluate(({original,oldResult})=>window.__appTransport.requests.find(r=>r.id===original).resolve({result:oldResult}),{original,oldResult});await pause(p);
   assert.equal(await p.getByRole('dialog',{name:'Project Reverify'}).count(),0);
   for(const text of [cancelWaiting,cancelAccepted,cancelRejected,cancelUnavailable])assert.equal(await p.getByText(text,{exact:true}).count(),0);
   assert.equal(await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.path==='/api/project/session').length),reads);await oneCancel(p);
   assert.deepEqual(await p.evaluate(()=>window.__appTransport.snapshot()),session);await inspect(p);
   assert.equal(await confirmed(p),transition==='B'?'New project location':'Reopened location');await close(p);
 });
 const modalFor=p=>p.getByRole('dialog',{name:'Project Reverify',exact:true});
 const decisionButtons={CONFIRMED:'Confirm Replacement',REJECTED:'Keep Original / Do Not Replace',DEFERRED:'Decide Later'};
 const decisionMessages={CONFIRMED:'Replacement confirmed; Project has unsaved changes.',REJECTED:'Original retained.',DEFERRED:'Decision deferred.'};
 const uncertainDecision='Replacement decision outcome unavailable. The decision may have been applied. Select Done, then Project → History to inspect recorded changes. Project history or displayed device details may not establish whether the decision was applied; device details may be cached. Do not resubmit while the outcome is uncertain.';
 const closePendingDecision='Closing this panel does not cancel the decision request. It may still be applied. Check the current project state before trying again.';
 const candidateCard=(p,name='Camera A')=>modalFor(p).locator('div.rounded.border-rose-200').filter({has:p.getByText(name,{exact:true})});
 const candidateReady=async(p,two=false)=>{
   if(two>=3){
     await p.evaluate(count=>{const s=window.__appTransport;
       for(const [id,mac,ip] of (count===4?[['C','54','192.0.2.51'],['D','56','192.0.2.52']]:[['C','54','192.0.2.51']])){
         const device=structuredClone(s.session.project.devices[1]);device.id='camera/'+id;device.anchor.macAddress='00:11:22:33:44:'+mac;device.anchor.model='Camera '+id;device.technician.name='Camera '+id;
         device.network.ipAddress=ip;device.network.ipAddressHistory=[ip];s.session.project.devices.push(device);
       }s.session.project.totalDevices=count;s.emit('PROJECT_SESSION_CHANGED',{session:s.snapshot()});},two);
     await p.getByRole('button',{name:'Edit name for Camera C',exact:true}).waitFor();
   }
   const request=await startReverify(p),session=await p.evaluate(()=>window.__appTransport.snapshot());
   const candidate={candidateId:'fixture-candidate',originalDeviceId:'camera/A',expectedName:'Camera A',expectedMac:'00:11:22:33:44:50',
     expectedIp:'192.0.2.50',foundIp:'192.0.2.50',foundMac:'00:11:22:33:44:99',foundVendor:'Synthetic',model:'Replacement fixture',decision:'PENDING'};
   await p.evaluate(({request,candidate,two})=>{
     const candidates=[candidate];
     if(two)candidates.push({...candidate,candidateId:'fixture-candidate-two',originalDeviceId:'camera/B',expectedName:'Camera B',expectedMac:'00:11:22:33:44:52',foundMac:'00:11:22:33:44:98'});
     if(two>=3)candidates.push({...candidate,candidateId:'fixture-candidate-three',originalDeviceId:'camera/C',expectedName:'Camera C',expectedIp:'192.0.2.51',expectedMac:'00:11:22:33:44:54',foundMac:'00:11:22:33:44:97',foundIp:'192.0.2.51'});
     if(two===4)candidates.push({...candidate,candidateId:'fixture-candidate-four',originalDeviceId:'camera/D',expectedName:'Camera D',expectedIp:'192.0.2.52',expectedMac:'00:11:22:33:44:56',foundMac:'00:11:22:33:44:96',foundIp:'192.0.2.52'});
     window.__appTransport.requests.find(r=>r.id===request).resolve({result:{totalKnown:two>=3?two:2,recognizedCount:0,changedIpCount:0,newDevicesCount:1,notVerifiedCount:two>=3?two:2,possibleReplacements:candidates}});
   },{request,candidate,two});
   const [read]=await heldSessions(p);await release(p,read,session);await button(p,'Done').waitFor();
   await candidateCard(p).getByRole('button',{name:'Confirm Replacement',exact:true}).waitFor();return session;
 };
 const submitDecision=async(p,decision,name='Camera A',candidate='fixture-candidate')=>{
   const previous=await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.path.includes('/replacements/')).map(r=>r.id));
   await p.evaluate(({decision,candidate})=>{window.__appTransport.expectedDecision=decision;window.__appTransport.expectedCandidate=candidate;},{decision,candidate});
   const card=candidateCard(p,name);
   // Same-turn native DOM clicks exercise the real controls before awaiting a response.
   await card.evaluate((element,label)=>{
     const buttons=[...element.querySelectorAll('button')],chosen=buttons.find(b=>b.textContent===label);
     chosen.click();chosen.click();for(const button of buttons)button.click();
   },decisionButtons[decision]);
   const target='/api/project/reverify/replacements/'+candidate;
   await p.waitForFunction(({target,previous})=>window.__appTransport.requests.some(r=>r.path===target&&r.state==='pending'&&!previous.includes(r.id)),{target,previous});
   await card.getByText('Awaiting acknowledgment...',{exact:true}).waitFor();
   await modalFor(p).getByText(closePendingDecision,{exact:true}).waitFor();
   assert.equal(await modalFor(p).getByRole('button',{name:'Close',exact:true}).isEnabled(),true);
   assert.equal(await modalFor(p).getByRole('button',{name:'Done',exact:true}).isEnabled(),true);
   for(const label of Object.values(decisionButtons))assert.equal(await card.getByRole('button',{name:label,exact:true}).isDisabled(),true);
   for(const text of Object.values(decisionMessages))assert.equal(await card.getByText(text,{exact:true}).count(),0);
   return p.evaluate(({target,previous})=>window.__appTransport.requests.find(r=>r.path===target&&r.state==='pending'&&!previous.includes(r.id)).id,{target,previous});
 };
 const respondDecision=async(p,id,mode,decision)=>{
   await p.evaluate(({id,mode,decision})=>{const r=window.__appTransport.requests.find(r=>r.id===id);
     if(mode==='transport')r.reject('Injected decision transport failure');
     else if(mode==='json')r.resolveText('incomplete JSON');
     else if(mode==='unusable')r.resolve({});
     else if(mode==='rejection')r.resolve({error:'This replacement candidate is no longer available. Run Reverify again.'},400);
     else if(mode==='sensitive-rejection')r.resolve({error:'Unexpected internal detail authorization=fixture-redaction-marker C:\\fixture-private\\stack'},400);
     else if(mode==='empty-rejection')r.resolve({},400);
     else r.resolve({decision});
   },{id,mode,decision});await pause(p);
 };
 function readCount(p){return p.evaluate(()=>window.__appTransport.requests.filter(r=>r.path==='/api/project/session').length);}
 const oneDecision=async(p,reverifyCount=1)=>{
   const posts=await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.method==='POST').map(r=>r.path));
   assert.equal(posts.filter(path=>path==='/api/project/reverify/replacements/fixture-candidate').length,1);
   assert.equal(posts.filter(path=>path==='/api/project/reverify').length,reverifyCount);
   assert.ok(posts.every(path=>['/api/monitoring/preferences','/api/project/reverify','/api/project/reverify/replacements/fixture-candidate'].includes(path)));
 };
 for(const transition of ['B','same-project-reopen'])for(const outcome of ['recorded','empty','failed'])
 await check(11,'History owner '+transition+' invalidates late '+outcome+' read',async p=>{
   const inventoryReads=await readCount(p);
   const openHistory=async()=>{
     const previous=await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.path==='/api/project/history').map(r=>r.id));
     await p.evaluate(()=>{window.__appTransport.expectedHistoryReads=2;});await button(p,'Project').click();await button(p,'History').click();
     const history=p.getByRole('dialog',{name:'Project History',exact:true});await history.waitFor();
     await p.waitForFunction(previous=>window.__appTransport.expectedHistoryReads===0&&window.__appTransport.requests.some(r=>r.path==='/api/project/history'&&r.state==='pending'&&!previous.includes(r.id)),previous);
     await history.getByText('Loading project history...',{exact:true}).waitFor();
     return p.evaluate(previous=>window.__appTransport.requests.find(r=>r.path==='/api/project/history'&&r.state==='pending'&&!previous.includes(r.id)).id,previous);
   };
   const old=await openHistory();
   // Only this authorized read ignores transport abort, so we can deliver a genuinely late response.
   await p.evaluate(id=>{window.__appTransport.requests.find(r=>r.id===id).ignoreHistoryAbort=true;},old);
   if(transition==='B')await eventProject(p,true);
   else{await p.evaluate(()=>{const s=window.__appTransport;s.session.metadataWriteContext.generation='33333333-3333-4333-8333-333333333333';s.session.project.devices[0].technician.location='Reopened location';s.emit('PROJECT_SESSION_CHANGED',{session:s.snapshot()});});await pause(p);}
   const history=p.getByRole('dialog',{name:'Project History',exact:true});await history.waitFor({state:'hidden'});await pause(p);
   assert.equal(await p.evaluate(id=>window.__appTransport.requests.find(r=>r.id===id).abortObserved,old),true,'Old History unmount must abort its read');
   assert.equal(await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.path==='/api/project/history').length),2,'No automatic new-owner History read');
   const session=await p.evaluate(()=>window.__appTransport.snapshot()),current=await openHistory();assert.notEqual(old,current);
   const oldRecord={id:'old-owner-event',timestamp:'2026-10-31T12:00:00Z',title:'Obsolete Project A record',summary:'Old owner only',deviceId:'camera/A'};
   await p.evaluate(({old,outcome,oldRecord})=>window.__appTransport.requests.find(r=>r.id===old).resolve(outcome==='failed'?{error:'Old owner failure'}:{events:outcome==='recorded'?[oldRecord]:[]},outcome==='failed'?503:200),{old,outcome,oldRecord});await pause(p);
   await history.getByText('Loading project history...',{exact:true}).waitFor();assert.equal(await history.locator('li').count(),0);
   for(const text of ['Obsolete Project A record','Old owner failure','No Project history matches this view.','Project history could not be loaded.'])assert.equal(await history.getByText(text,{exact:true}).count(),0);
   await p.evaluate(id=>window.__appTransport.requests.find(r=>r.id===id).resolve({events:[{id:'current-owner-event',timestamp:'2026-10-31T13:00:00Z',title:'Current owner history record',summary:'Explicitly opened current project',deviceId:'camera/A'}]}),current);await pause(p);
   await history.getByText('Current owner history record',{exact:true}).waitFor();assert.equal(await history.locator('li').count(),1);
   assert.equal(await history.getByText('Obsolete Project A record',{exact:true}).count(),0);assert.equal(await history.getByText('Loading project history...',{exact:true}).count(),0);
   await history.getByRole('button',{name:'Close Project History',exact:true}).click();await history.waitFor({state:'hidden'});
   await inspect(p);assert.equal(await confirmed(p),transition==='B'?'New project location':'Reopened location');await close(p);
   const requests=await p.evaluate(()=>window.__appTransport.requests.map(({path,method,state,abortObserved})=>({path,method,state,abortObserved})));
   const reads=requests.filter(r=>r.path==='/api/project/history');assert.equal(reads.length,4);assert.deepEqual(reads.map(r=>r.state),['aborted','resolved','aborted','resolved']);
   assert.ok(reads.every(r=>r.method==='GET'));assert.equal(reads[1].abortObserved,true);
   assert.ok(requests.filter(r=>r.method==='POST').every(r=>r.path==='/api/monitoring/preferences'),'No Reverify, decision or cancellation submission');
   assert.equal(await readCount(p),inventoryReads);assert.deepEqual(await p.evaluate(()=>window.__appTransport.snapshot()),session);
 });
 for(const outcome of ['empty','failed','recorded'])await check(11,'uncertain decision History inspection with '+outcome+' read does not establish outcome',async p=>{
   const session=await candidateReady(p,4),initialReads=await readCount(p);
   const a=await submitDecision(p,'CONFIRMED');await respondDecision(p,a,'success','CONFIRMED');let read=(await heldSessions(p))[0];await release(p,read,session);
   const b=await submitDecision(p,'CONFIRMED','Camera B','fixture-candidate-two');await respondDecision(p,b,'rejection','CONFIRMED');
   const c=await submitDecision(p,'CONFIRMED','Camera C','fixture-candidate-three'),d=await submitDecision(p,'CONFIRMED','Camera D','fixture-candidate-four');
   await respondDecision(p,d,outcome==='empty'?'transport':'json','CONFIRMED');
   const guidance=candidateCard(p,'Camera D').getByText(uncertainDecision,{exact:true});await guidance.waitFor();
   assert.ok((await guidance.textContent()).includes('Select Done, then Project → History'));
   assert.ok((await guidance.textContent()).includes('may not establish whether the decision was applied; device details may be cached'));
   assert.ok((await guidance.textContent()).includes('Do not resubmit while the outcome is uncertain.'));
   assert.equal(await candidateCard(p).getByText(decisionMessages.CONFIRMED,{exact:true}).count(),1);
   await candidateCard(p,'Camera B').getByText('This replacement candidate is no longer available. Run Reverify again.',{exact:true}).waitFor();
   await candidateCard(p,'Camera C').getByText('Awaiting acknowledgment...',{exact:true}).waitFor();
   for(const label of Object.values(decisionButtons)){
     assert.equal(await candidateCard(p,'Camera B').getByRole('button',{name:label,exact:true}).isEnabled(),true);
     assert.equal(await candidateCard(p,'Camera C').getByRole('button',{name:label,exact:true}).isDisabled(),true);
     assert.equal(await candidateCard(p,'Camera D').getByRole('button',{name:label,exact:true}).count(),0);
   }
   assert.equal(await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.path==='/api/project/history').length),0);
   await modalFor(p).getByRole('button',{name:'Done',exact:true}).click();await modalFor(p).waitFor({state:'hidden'});
   await p.evaluate(()=>{window.__appTransport.expectedHistoryReads=2;});
   await button(p,'Project').click();await button(p,'History').click();
   const history=p.getByRole('dialog',{name:'Project History',exact:true});await history.waitFor();
   await p.waitForFunction(()=>window.__appTransport.requests.filter(r=>r.path==='/api/project/history'&&r.state==='pending').length===1&&window.__appTransport.expectedHistoryReads===0);
   await history.getByText('Loading project history...',{exact:true}).waitFor();
   assert.equal(await history.getByText('No Project history matches this view.',{exact:true}).count(),0);
   assert.equal(await history.getByText('Project history could not be loaded.',{exact:true}).count(),0);
   assert.equal(await history.locator('li').count(),0);
   const recorded={id:'fixture-location-event',type:'LOCATION_CHANGED',timestamp:'2026-10-31T12:34:56Z',category:'PROVISIONING',level:'INFO',source:'SYNTHETIC_HISTORY_FIXTURE',deviceId:'camera/A',result:'SUCCESS',title:'Synthetic location record',summary:'Recorded synthetic location edit; unrelated to the replacement decision.',message:'Recorded synthetic location edit; unrelated to the replacement decision.'};
   await p.evaluate(({outcome,recorded})=>{const request=window.__appTransport.requests.find(r=>r.path==='/api/project/history'&&r.state==='pending');request.resolve(outcome==='failed'?{error:'Replacement confirmed; Project has unsaved changes.'}:{events:outcome==='recorded'?[recorded]:[]},outcome==='failed'?503:200);},{outcome,recorded});
   await pause(p);
   if(outcome==='recorded'){
     await history.getByText(recorded.title,{exact:true}).waitFor();assert.equal(await history.locator('li').count(),1);
     assert.equal(await history.getByText(recorded.summary,{exact:true}).count(),1);assert.equal(await history.getByText('SUCCESS',{exact:true}).count(),1);
     const rowText=await history.locator('li').textContent();assert.ok(rowText.includes('Device camera/A'));assert.ok(rowText.includes(await p.evaluate(timestamp=>new Date(timestamp).toLocaleString(),recorded.timestamp)));
     assert.equal(await history.getByText('Loading project history...',{exact:true}).count(),0);
     assert.equal(await history.getByText('No Project history matches this view.',{exact:true}).count(),0);
     // Replacing a held filter read must leave the newer read loading after the old abort settles.
     await p.evaluate(()=>{window.__appTransport.expectedHistoryReads=1;});await history.getByRole('button',{name:'Verification',exact:true}).click();
     await p.waitForFunction(()=>window.__appTransport.requests.some(r=>r.path==='/api/project/history'&&r.url.endsWith('?filter=VERIFICATION')&&r.state==='pending'));
     await history.getByText('Loading project history...',{exact:true}).waitFor();assert.equal(await history.getByText(recorded.title,{exact:true}).count(),0);
     await p.evaluate(()=>{window.__appTransport.expectedHistoryReads=1;});await history.getByRole('button',{name:'All',exact:true}).click();
     await p.waitForFunction(()=>window.__appTransport.requests.some(r=>r.path==='/api/project/history'&&r.url.endsWith('?filter=VERIFICATION')&&r.state==='aborted')&&window.__appTransport.expectedHistoryReads===0);
     await pause(p);await history.getByText('Loading project history...',{exact:true}).waitFor();
     assert.equal(await history.getByText('No Project history matches this view.',{exact:true}).count(),0);
     await p.evaluate(()=>window.__appTransport.requests.find(r=>r.path==='/api/project/history'&&r.state==='pending').resolve({events:[]}));await pause(p);
   }
   await history.getByText(outcome==='failed'?'Project history could not be loaded.':'No Project history matches this view.',{exact:true}).waitFor();
   assert.equal(await history.getByText('Loading project history...',{exact:true}).count(),0);
   assert.equal(await history.getByText(outcome==='failed'?'No Project history matches this view.':'Project history could not be loaded.',{exact:true}).count(),0);
   assert.equal(await history.locator('li').count(),0);
   for(const text of Object.values(decisionMessages))assert.equal(await history.getByText(text,{exact:true}).count(),0);
   assert.equal(await modalFor(p).count(),0);
   // A late response from the closed UI run must not refresh inventory or reopen results.
   await respondDecision(p,c,'success','CONFIRMED');assert.equal(await modalFor(p).count(),0);
   await history.getByRole('button',{name:'Close Project History',exact:true}).click();await history.waitFor({state:'hidden'});
   await inspect(p,'Camera D');assert.equal(await p.getByRole('dialog',{name:'Device Inspector'}).getByText('Current status',{exact:true}).locator('..').locator('p').textContent(),'Unknown');await close(p);
   const requests=await p.evaluate(()=>window.__appTransport.requests.map(({path,url,method,body,state})=>({path,url,method,body,state})));
   const historyReads=requests.filter(r=>r.path==='/api/project/history');
   assert.equal(historyReads.length,outcome==='recorded'?4:2);assert.deepEqual(historyReads.map(r=>r.state),outcome==='recorded'?['aborted','resolved','aborted','resolved']:['aborted','resolved']);
   assert.ok(historyReads.every(r=>r.method==='GET'&&r.body===null));
   assert.deepEqual(historyReads.map(r=>new URL(r.url).search),outcome==='recorded'?['?filter=ALL','?filter=ALL','?filter=VERIFICATION','?filter=ALL']:['?filter=ALL','?filter=ALL']);
   const posts=requests.filter(r=>r.method==='POST'),decisions=posts.filter(r=>r.path.includes('/replacements/'));
   assert.deepEqual(decisions.map(r=>[r.path.split('/').at(-1),r.body.decision]),[['fixture-candidate','CONFIRMED'],['fixture-candidate-two','CONFIRMED'],['fixture-candidate-three','CONFIRMED'],['fixture-candidate-four','CONFIRMED']]);
   assert.equal(posts.filter(r=>r.path==='/api/project/reverify').length,1);assert.ok(posts.every(r=>r.path==='/api/monitoring/preferences'||r.path==='/api/project/reverify'||decisions.includes(r)));
   assert.equal(await readCount(p),initialReads+1);assert.deepEqual(await p.evaluate(()=>window.__appTransport.snapshot()),session);
 });
 await check(11,'readable rejection remains with its candidate across mixed peer activity',async p=>{
   const rejected='This replacement candidate is no longer available. Run Reverify again.',generic='Replacement review could not be completed.';
   const session=await candidateReady(p,4),initialReads=await readCount(p);
   const a=await submitDecision(p,'CONFIRMED');await respondDecision(p,a,'success','CONFIRMED');let read=(await heldSessions(p))[0];await release(p,read,session);
   const b=await submitDecision(p,'CONFIRMED','Camera B','fixture-candidate-two'),c=await submitDecision(p,'CONFIRMED','Camera C','fixture-candidate-three');
   const d=await submitDecision(p,'CONFIRMED','Camera D','fixture-candidate-four');await respondDecision(p,d,'transport','CONFIRMED');
   await respondDecision(p,b,'rejection','CONFIRMED');await candidateCard(p,'Camera B').getByText(rejected,{exact:true}).waitFor();
   assert.equal(await modalFor(p).getByText(rejected,{exact:true}).count(),1);
   for(const name of ['Camera A','Camera C','Camera D'])assert.equal(await candidateCard(p,name).getByText(rejected,{exact:true}).count(),0);
   assert.equal(await candidateCard(p).getByText(decisionMessages.CONFIRMED,{exact:true}).count(),1);
   await candidateCard(p,'Camera C').getByText('Awaiting acknowledgment...',{exact:true}).waitFor();
   await candidateCard(p,'Camera D').getByText(uncertainDecision,{exact:true}).waitFor();
   for(const label of Object.values(decisionButtons)){
     assert.equal(await candidateCard(p,'Camera B').getByRole('button',{name:label,exact:true}).isEnabled(),true);
     const control=candidateCard(p,'Camera C').getByRole('button',{name:label,exact:true});assert.equal(await control.isDisabled(),true);await control.evaluate(element=>element.click());
     assert.equal(await candidateCard(p,'Camera D').getByRole('button',{name:label,exact:true}).count(),0);
   }
   assert.equal(await readCount(p),initialReads+1);
   await respondDecision(p,c,'empty-rejection','CONFIRMED');await candidateCard(p,'Camera C').getByText(generic,{exact:true}).waitFor();
   assert.equal(await candidateCard(p,'Camera B').getByText(rejected,{exact:true}).count(),1);
   const laterC=await submitDecision(p,'DEFERRED','Camera C','fixture-candidate-three');
   assert.equal(await candidateCard(p,'Camera C').getByText(generic,{exact:true}).count(),0);
   assert.equal(await candidateCard(p,'Camera B').getByText(rejected,{exact:true}).count(),1);
   await respondDecision(p,laterC,'success','DEFERRED');read=(await heldSessions(p))[0];await release(p,read,session);
   assert.equal(await candidateCard(p,'Camera B').getByText(rejected,{exact:true}).count(),1);
   const laterB=await submitDecision(p,'REJECTED','Camera B','fixture-candidate-two');
   assert.equal(await candidateCard(p,'Camera B').getByText(rejected,{exact:true}).count(),0);
   assert.equal(await candidateCard(p).getByText(decisionMessages.CONFIRMED,{exact:true}).count(),1);
   assert.equal(await candidateCard(p,'Camera C').getByText(decisionMessages.DEFERRED,{exact:true}).count(),1);
   assert.equal(await candidateCard(p,'Camera D').getByText(uncertainDecision,{exact:true}).count(),1);
   await respondDecision(p,laterB,'success','REJECTED');read=(await heldSessions(p))[0];await release(p,read,session);
   await candidateCard(p,'Camera B').getByText(decisionMessages.REJECTED,{exact:true}).waitFor();
   const posts=await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.method==='POST').map(r=>({path:r.path,body:r.body})));
   const decisions=posts.filter(r=>r.path.includes('/replacements/'));
   assert.deepEqual(decisions.map(r=>[r.path.split('/').at(-1),r.body.decision]),[['fixture-candidate','CONFIRMED'],['fixture-candidate-two','CONFIRMED'],['fixture-candidate-three','CONFIRMED'],['fixture-candidate-four','CONFIRMED'],['fixture-candidate-three','DEFERRED'],['fixture-candidate-two','REJECTED']]);
   assert.equal(posts.filter(r=>r.path==='/api/project/reverify').length,1);assert.ok(posts.every(r=>r.path==='/api/monitoring/preferences'||r.path==='/api/project/reverify'||decisions.includes(r)));
   assert.equal(await readCount(p),initialReads+3);assert.deepEqual(await p.evaluate(()=>window.__appTransport.snapshot()),session);
 });
 for(const mode of ['transport','json'])await check(11,'candidate uncertainty '+mode+' preserves accepted and pending peers',async p=>{
   const session=await candidateReady(p,3),initialReads=await readCount(p);
   const accepted=await submitDecision(p,'CONFIRMED');await respondDecision(p,accepted,'success','CONFIRMED');
   let read=(await heldSessions(p))[0];await release(p,read,session);
   await candidateCard(p).getByText(decisionMessages.CONFIRMED,{exact:true}).waitFor();
   const uncertain=await submitDecision(p,'CONFIRMED','Camera B','fixture-candidate-two');
   const pending=await submitDecision(p,'CONFIRMED','Camera C','fixture-candidate-three'),reads=await readCount(p);
   await respondDecision(p,uncertain,mode,'CONFIRMED');
   await candidateCard(p,'Camera B').getByText(uncertainDecision,{exact:true}).waitFor();
   assert.equal(await modalFor(p).getByText(uncertainDecision,{exact:true}).count(),1);
   assert.equal(await candidateCard(p).getByText(decisionMessages.CONFIRMED,{exact:true}).count(),1);
   assert.equal(await candidateCard(p).getByText(uncertainDecision,{exact:true}).count(),0);
   assert.equal(await candidateCard(p,'Camera C').getByText(uncertainDecision,{exact:true}).count(),0);
   await candidateCard(p,'Camera C').getByText('Awaiting acknowledgment...',{exact:true}).waitFor();
   for(const label of Object.values(decisionButtons)){
     assert.equal(await candidateCard(p,'Camera B').getByRole('button',{name:label,exact:true}).count(),0);
     const control=candidateCard(p,'Camera C').getByRole('button',{name:label,exact:true});assert.equal(await control.isDisabled(),true);await control.evaluate(element=>element.click());
   }
   for(const text of Object.values(decisionMessages))assert.equal(await candidateCard(p,'Camera B').getByText(text,{exact:true}).count(),0);
   assert.equal(await readCount(p),reads);assert.deepEqual(await p.evaluate(()=>window.__appTransport.snapshot()),session);
   assert.equal(await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.path.includes('/replacements/')).length),3);
   await respondDecision(p,pending,'rejection','CONFIRMED');
   await modalFor(p).getByText('This replacement candidate is no longer available. Run Reverify again.',{exact:true}).waitFor();
   for(const label of Object.values(decisionButtons))assert.equal(await candidateCard(p,'Camera C').getByRole('button',{name:label,exact:true}).isEnabled(),true);
   assert.equal(await candidateCard(p,'Camera B').getByText(uncertainDecision,{exact:true}).count(),1);
   assert.equal(await candidateCard(p).getByText(decisionMessages.CONFIRMED,{exact:true}).count(),1);assert.equal(await readCount(p),reads);
   const later=await submitDecision(p,'DEFERRED','Camera C','fixture-candidate-three');
   assert.equal(await candidateCard(p,'Camera B').getByText(uncertainDecision,{exact:true}).count(),1);
   await respondDecision(p,later,'success','DEFERRED');read=(await heldSessions(p))[0];await release(p,read,session);
   await candidateCard(p,'Camera C').getByText(decisionMessages.DEFERRED,{exact:true}).waitFor();
   assert.equal(await candidateCard(p).getByText(decisionMessages.CONFIRMED,{exact:true}).count(),1);
   assert.equal(await candidateCard(p,'Camera B').getByText(uncertainDecision,{exact:true}).count(),1);
   assert.equal(await modalFor(p).getByText(closePendingDecision,{exact:true}).count(),0);
   const posts=await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.method==='POST').map(r=>({path:r.path,body:r.body})));
   const decisions=posts.filter(r=>r.path.includes('/replacements/'));
   assert.deepEqual(decisions.map(r=>[r.path.split('/').at(-1),r.body.decision]),[['fixture-candidate','CONFIRMED'],['fixture-candidate-two','CONFIRMED'],['fixture-candidate-three','CONFIRMED'],['fixture-candidate-three','DEFERRED']]);
   assert.equal(posts.filter(r=>r.path==='/api/project/reverify').length,1);
   assert.ok(posts.every(r=>r.path==='/api/monitoring/preferences'||r.path==='/api/project/reverify'||decisions.includes(r)));
   assert.equal(await readCount(p),initialReads+2);assert.deepEqual(await p.evaluate(()=>window.__appTransport.snapshot()),session);
 });
 for(const timing of ['closed','reopened'])for(const mode of ['success','rejection','json'])
 await check(11,'closed pending decision '+mode+' after '+timing+' cannot affect UI',async p=>{
   const session=await candidateReady(p);
   assert.equal(await modalFor(p).getByText(closePendingDecision,{exact:true}).count(),0);
   const old=await submitDecision(p,'CONFIRMED');
   await modalFor(p).getByRole('button',{name:timing==='closed'?'Close':'Done',exact:true}).click();
   await modalFor(p).waitFor({state:'hidden'});await pause(p);
   assert.equal(await p.getByText(closePendingDecision,{exact:true}).count(),0);
   const reads=await readCount(p);await oneDecision(p);
   assert.equal(await p.evaluate(id=>window.__appTransport.requests.find(r=>r.id===id).state,old),'pending');
   let reopened;
   if(timing==='reopened')reopened=await startReverify(p);
   await respondDecision(p,old,mode,'CONFIRMED');
   assert.equal(await readCount(p),reads);await oneDecision(p,timing==='reopened'?2:1);
   for(const text of [closePendingDecision,uncertainDecision,'This replacement candidate is no longer available. Run Reverify again.',...Object.values(decisionMessages)])assert.equal(await p.getByText(text,{exact:true}).count(),0);
   assert.deepEqual(await p.evaluate(()=>window.__appTransport.snapshot()),session);
   if(timing==='closed'){assert.equal(await modalFor(p).count(),0);reopened=await startReverify(p);}
   assert.equal(await modalFor(p).locator('strong').count(),0);
   await modalFor(p).getByText('Discovering and reconciling Project identities…',{exact:true}).waitFor();
   assert.equal(await p.evaluate(id=>window.__appTransport.requests.find(r=>r.id===id).state,reopened),'pending');
   await oneDecision(p,2);await finishOriginal(p,reopened,'completed');
   assert.equal(await modalFor(p).getByText(closePendingDecision,{exact:true}).count(),0);
   await oneDecision(p,2);assert.equal(await readCount(p),reads+1);
   assert.deepEqual(await p.evaluate(()=>window.__appTransport.snapshot()),session);
 });
 await check(11,'pending replacement candidates remain independently actionable',async p=>{
   const session=await candidateReady(p,true),reads=await readCount(p),first=await submitDecision(p,'CONFIRMED');
   for(const label of Object.values(decisionButtons))assert.equal(await candidateCard(p,'Camera B').getByRole('button',{name:label,exact:true}).isEnabled(),true);
   const second=await submitDecision(p,'DEFERRED','Camera B','fixture-candidate-two');
   assert.equal(await modalFor(p).getByText('Awaiting acknowledgment...',{exact:true}).count(),2);
   assert.equal(await readCount(p),reads);assert.deepEqual(await p.evaluate(()=>window.__appTransport.snapshot()),session);
   await respondDecision(p,second,'success','DEFERRED');let read=(await heldSessions(p))[0];await release(p,read,session);
   await candidateCard(p,'Camera B').getByText(decisionMessages.DEFERRED,{exact:true}).waitFor();
   await candidateCard(p).getByText('Awaiting acknowledgment...',{exact:true}).waitFor();
   assert.equal(await modalFor(p).getByText(closePendingDecision,{exact:true}).count(),1);
   await respondDecision(p,first,'success','CONFIRMED');read=(await heldSessions(p))[0];await release(p,read,session);
   await candidateCard(p).getByText(decisionMessages.CONFIRMED,{exact:true}).waitFor();
   assert.equal(await modalFor(p).getByText('Awaiting acknowledgment...',{exact:true}).count(),0);
   assert.equal(await modalFor(p).getByText(closePendingDecision,{exact:true}).count(),0);
   const posts=await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.method==='POST').map(r=>r.path));
   assert.equal(posts.filter(path=>path.includes('/replacements/')).length,2);assert.equal(posts.filter(path=>path==='/api/project/reverify').length,1);
   assert.ok(posts.every(path=>['/api/monitoring/preferences','/api/project/reverify','/api/project/reverify/replacements/fixture-candidate','/api/project/reverify/replacements/fixture-candidate-two'].includes(path)));
   assert.equal(await readCount(p),reads+2);assert.deepEqual(await p.evaluate(()=>window.__appTransport.snapshot()),session);
 });
 for(const transition of ['B','same-project-reopen'])await check(11,'obsolete decision cannot clear new pending candidate after '+transition,async p=>{
   await candidateReady(p);const old=await submitDecision(p,'CONFIRMED');await switchReverifyOwner(p,transition);
   const session=await candidateReady(p),newRequest=await submitDecision(p,'REJECTED'),reads=await readCount(p);
   await respondDecision(p,old,'rejection','CONFIRMED');
   await candidateCard(p).getByText('Awaiting acknowledgment...',{exact:true}).waitFor();
   for(const label of Object.values(decisionButtons))assert.equal(await candidateCard(p).getByRole('button',{name:label,exact:true}).isDisabled(),true);
   assert.equal(await modalFor(p).getByText('This replacement candidate is no longer available. Run Reverify again.',{exact:true}).count(),0);
   assert.equal(await readCount(p),reads);assert.deepEqual(await p.evaluate(()=>window.__appTransport.snapshot()),session);
   await respondDecision(p,newRequest,'success','REJECTED');const [read]=await heldSessions(p);await release(p,read,session);
   await candidateCard(p).getByText(decisionMessages.REJECTED,{exact:true}).waitFor();
   assert.equal(await modalFor(p).getByText('Awaiting acknowledgment...',{exact:true}).count(),0);
   assert.equal(await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.path.includes('/replacements/')).length),2);
   assert.deepEqual(await p.evaluate(()=>window.__appTransport.snapshot()),session);
 });
 for(const transition of ['B','same-project-reopen'])for(const mode of ['success','transport','json','rejection'])
 await check(11,'obsolete replacement '+mode+' after '+transition+' is consumed',async p=>{
   await candidateReady(p);const id=await submitDecision(p,'CONFIRMED');await switchReverifyOwner(p,transition);
   const session=await p.evaluate(()=>window.__appTransport.snapshot()),reads=await readCount(p);
   await respondDecision(p,id,mode,'CONFIRMED');assert.equal(await modalFor(p).count(),0);
   for(const text of [uncertainDecision,'This replacement candidate is no longer available. Run Reverify again.',...Object.values(decisionMessages)])assert.equal(await p.getByText(text,{exact:true}).count(),0);
   assert.equal(await readCount(p),reads);assert.deepEqual(await p.evaluate(()=>window.__appTransport.snapshot()),session);await oneDecision(p);
   await inspect(p);assert.equal(await confirmed(p),transition==='B'?'New project location':'Reopened location');
   assert.equal(await p.getByRole('dialog',{name:'Device Inspector'}).getByText('Current status',{exact:true}).locator('..').locator('p').textContent(),'Unknown');await close(p);
 });
 for(const mode of ['transport','json','unusable','rejection','sensitive-rejection','empty-rejection','CONFIRMED','REJECTED','DEFERRED'])
 await check(11,'current-owner replacement '+mode+' remains truthful',async p=>{
   const session=await candidateReady(p),decision=mode in decisionButtons?mode:'CONFIRMED';
   const id=await submitDecision(p,decision),reads=await readCount(p);await respondDecision(p,id,mode,decision);
   const modal=modalFor(p);
   if(['transport','json','unusable'].includes(mode)){
     await candidateCard(p).getByText(uncertainDecision,{exact:true}).waitFor();assert.equal(await modal.locator('strong').first().textContent(),'0');
     assert.equal(await modal.getByRole('button',{name:'Retry',exact:true}).count(),0);
     for(const label of Object.values(decisionButtons))assert.equal(await modal.getByRole('button',{name:label,exact:true}).count(),0);
     for(const text of Object.values(decisionMessages))assert.equal(await modal.getByText(text,{exact:true}).count(),0);
     assert.equal(await readCount(p),reads);
   }else if(['rejection','sensitive-rejection','empty-rejection'].includes(mode)){
     await candidateCard(p).getByText(mode==='rejection'?'This replacement candidate is no longer available. Run Reverify again.':'Replacement review could not be completed.',{exact:true}).waitFor();
     assert.ok(!(await modal.textContent()).includes('fixture-redaction-marker'));assert.ok(!(await modal.textContent()).includes('fixture-private'));
     assert.equal(await modal.getByText(uncertainDecision,{exact:true}).count(),0);
     assert.equal(await modal.getByRole('button',{name:'Confirm Replacement',exact:true}).count(),1);assert.equal(await readCount(p),reads);
     for(const label of Object.values(decisionButtons))assert.equal(await candidateCard(p).getByRole('button',{name:label,exact:true}).isEnabled(),true);
   }else{
     await modal.getByText(decisionMessages[decision],{exact:true}).waitFor();
     const [read]=await heldSessions(p);await release(p,read,session);
     assert.equal(await modal.getByText(uncertainDecision,{exact:true}).count(),0);assert.equal(await readCount(p),reads+1);
   }
   assert.equal(await modal.getByText('Awaiting acknowledgment...',{exact:true}).count(),0);
   assert.equal(await modal.getByText(closePendingDecision,{exact:true}).count(),0);
   await oneDecision(p);assert.deepEqual(await p.evaluate(()=>window.__appTransport.snapshot()),session);
   await button(p,'Done').click();await modal.waitFor({state:'hidden'});await inspect(p);assert.equal(await confirmed(p),'Lobby');
   assert.equal(await p.getByRole('dialog',{name:'Device Inspector'}).getByText('Current status',{exact:true}).locator('..').locator('p').textContent(),'Unknown');await close(p);
 });
 for(const transition of ['B','same-project-reopen'])for(const outcome of ['success','rejection','transport','cancelled'])
 await check(10,'late A '+outcome+' after '+transition+' cannot affect current owner',async p=>{
   const request=await startReverify(p);await switchReverifyOwner(p,transition);
   const current=await p.evaluate(()=>window.__appTransport.snapshot());
   const reads=await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.path==='/api/project/session').length);
   await p.evaluate(({request,outcome,oldResult})=>{const r=window.__appTransport.requests.find(r=>r.id===request);
     if(outcome==='transport')r.reject('Old A transport rejection');
     else r.resolve(outcome==='success'?{result:oldResult}:{error:outcome==='cancelled'?'Project reverification was cancelled.':'Old A request rejected',code:outcome==='cancelled'?'CANCELLED':'OPERATION_FAILED'},outcome==='success'?200:400);
   },{request,outcome,oldResult});await pause(p);
   assert.equal(await p.getByRole('dialog',{name:'Project Reverify',exact:true}).count(),0);
   assert.equal(await button(p,'Reverify').count(),0); // No menu or replacement-owner run was opened automatically.
   assert.equal(await p.getByText('Old A request rejected',{exact:true}).count(),0);
   assert.equal(await p.getByText('Project reverification was cancelled.',{exact:true}).count(),0);
   assert.equal(await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.path==='/api/project/session').length),reads);
   assert.deepEqual(await p.evaluate(()=>window.__appTransport.snapshot()),current);
   const posts=await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.method==='POST').map(r=>r.path));
   assert.equal(posts.filter(path=>path==='/api/project/reverify').length,1);
   assert.ok(posts.every(path=>['/api/monitoring/preferences','/api/project/reverify'].includes(path)));
   await inspect(p);assert.equal(await confirmed(p),transition==='B'?'New project location':'Reopened location');
   const inspector=p.getByRole('dialog',{name:'Device Inspector',exact:true});
   assert.equal(await inspector.getByText('Current status',{exact:true}).locator('..').locator('p').textContent(),'Unknown');
   assert.equal(await inspector.locator('h3 + p').textContent(),'Camera A');await close(p);
 });
 await check(10,'obsolete A refresh and finally cannot overwrite an explicitly started B operation',async p=>{
   const a=await startReverify(p),oldSession=await p.evaluate(()=>window.__appTransport.snapshot());
   await p.evaluate(({a,oldResult})=>window.__appTransport.requests.find(r=>r.id===a).resolve({result:oldResult}),{a,oldResult});
   const [oldRead]=await heldSessions(p);await switchReverifyOwner(p,'B');
   const current=await p.evaluate(()=>window.__appTransport.snapshot()),b=await startReverify(p);
   const modal=p.getByRole('dialog',{name:'Project Reverify',exact:true});await modal.waitFor();
   await release(p,oldRead,oldSession);
   assert.equal(await modal.getByText('Discovering and reconciling Project identities…',{exact:true}).count(),1);
   assert.equal(await modal.locator('strong').count(),0);assert.equal(await button(p,'Done').count(),0);
   assert.equal(await modal.getByRole('status').count(),0);assert.deepEqual(await p.evaluate(()=>window.__appTransport.snapshot()),current);
   await p.evaluate(b=>window.__appTransport.requests.find(r=>r.id===b).resolve({result:{totalKnown:1,recognizedCount:0,changedIpCount:0,newDevicesCount:0,possibleReplacements:[]}}),b);
   const [newRead]=await heldSessions(p);await release(p,newRead,current);await button(p,'Done').waitFor();
   assert.equal(await modal.locator('strong').first().textContent(),'0');await button(p,'Done').click();
   await inspect(p);assert.equal(await confirmed(p),'New project location');await close(p);
   assert.equal(await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.path==='/api/project/reverify').length),2);
 });
 for(const outcome of ['applied','failed','stale'])await check(9,'confirmed Reverify with '+outcome+' inventory refresh',async p=>{
   await p.evaluate(()=>{const s=window.__appTransport;s.session.project.devices[0].sessionVerification='NOT_VERIFIED';
     s.session.project.devices[0].savedStatusSnapshot='ONLINE';s.emit('PROJECT_SESSION_CHANGED',{session:s.snapshot()});});
   await pause(p);const baseline=await p.evaluate(()=>window.__appTransport.snapshot());
   const inspector=p.getByRole('dialog',{name:'Device Inspector',exact:true});
   const currentStatus=()=>inspector.getByText('Current status',{exact:true}).locator('..').locator('p').textContent();
   await inspect(p);assert.equal(await currentStatus(),'Unknown');assert.equal(await confirmed(p),'Lobby');await close(p);
   await p.evaluate(()=>{const s=window.__appTransport;s.holdSessions=true;s.expectedReverify=true;});
   await button(p,'Project').click();await button(p,'Reverify').click();
   await p.waitForFunction(()=>window.__appTransport.requests.some(r=>r.path==='/api/project/reverify'&&r.state==='pending'));
   const refreshed=structuredClone(baseline),device=refreshed.project.devices[0];
   device.status='ONLINE';device.sessionVerification='VERIFIED';
   device.reachability={lastSuccessfulResponseAt:'2026-10-29T12:00:00.000Z'};
   const result={totalKnown:2,recognizedCount:1,changedIpCount:0,newDevicesCount:0,notVerifiedCount:1,collisionCount:0,
     verifiedDevices:[device],notVerifiedDevices:[refreshed.project.devices[1]],newDevices:[],possibleReplacements:[]};
   await p.evaluate(({result,refreshed})=>{const s=window.__appTransport;s.session=refreshed;
     s.requests.find(r=>r.path==='/api/project/reverify'&&r.state==='pending').resolve({result,project:refreshed.project});},{result,refreshed});
   const modal=p.getByRole('dialog',{name:'Project Reverify',exact:true});
   await modal.getByRole('heading',{name:'Verified',exact:true}).waitFor();assert.equal(await modal.locator('strong').first().textContent(),'1');
   const [read]=await heldSessions(p);
   if(outcome==='applied')await release(p,read,refreshed);
   else if(outcome==='failed')await p.evaluate(id=>window.__appTransport.requests.find(r=>r.id===id).resolve({error:'Inventory unavailable'},503),read);
   else{
     await p.evaluate(()=>window.__appTransport.reconcile());const pending=await heldSessions(p,2);
     await release(p,pending.find(id=>id!==read),baseline);await release(p,read,refreshed);
   }
   await button(p,'Done').waitFor();
   const warning=modal.getByText('Reverify completed, but the displayed device inventory could not be confirmed as refreshed.',{exact:true});
   assert.equal(await warning.count(),outcome==='applied'?0:1);assert.equal(await modal.locator('strong').first().textContent(),'1');
   assert.equal(await modal.getByRole('button',{name:'Retry',exact:true}).count(),0);
   assert.equal(await modal.getByText('Reverify outcome unavailable. The operation may still be running. Check Tasks before retrying.',{exact:true}).count(),0);
   await button(p,'Done').click();await modal.waitFor({state:'hidden'});await inspect(p);
   assert.equal(await currentStatus(),outcome==='applied'?'Online':'Unknown');assert.equal(await confirmed(p),'Lobby');
   assert.equal(await inspector.locator('h3 + p').textContent(),'Camera A');
   assert.equal(await inspector.getByText('Current IP: 192.0.2.50 · Subnet: Unknown',{exact:true}).count(),1);
   assert.equal(await inspector.getByText('Last successful contact',{exact:true}).locator('..').locator('p').textContent(),outcome==='applied'?'2026-10-29T12:00:00.000Z':'Unknown');
   assert.equal(await inspector.getByText('No diagnostic checks are available for the current IP address.',{exact:true}).count(),1);
   const requests=await p.evaluate(()=>window.__appTransport.requests.map(({path,method})=>({path,method})));
   assert.equal(requests.filter(r=>r.path==='/api/project/reverify').length,1);
   assert.ok(requests.filter(r=>r.method==='POST').every(r=>['/api/monitoring/preferences','/api/project/reverify'].includes(r.path)));
   assert.deepEqual(baseline.project.devices[0].technician,device.technician); // Fixture state, not a DOM Notes assertion.
   await close(p);
 });
 await check(1,'open Name draft cannot rebind to a replacement project with the same device ID',async p=>{
   await p.getByRole('button',{name:'Edit name for Camera A',exact:true}).click();
   await p.getByLabel('Camera Name',{exact:true}).fill('Old draft');
   await eventProject(p,true);
   await p.getByLabel('Camera Name',{exact:true}).press('Enter');
   await p.getByRole('alert').waitFor();assert.match(await p.getByRole('alert').textContent(),/Refresh.*review/);
   assert.equal(await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.path.includes('/api/device/')).length),0);
 });
 if(nameOwnerOnly)return;
 await check(1,'server conflict is actionable without automatic retry or refresh',async p=>{
   await inspect(p);await edit(p,'Review this edit');const id=await begin(p,'Review this edit');
   const original=await p.evaluate(id=>window.__appTransport.requests.find(r=>r.id===id).body,id);
   await p.evaluate(id=>window.__appTransport.requests.find(r=>r.id===id).resolve({status:'CONFLICT',code:'METADATA_PROJECT_CONFLICT'},409),id);await pause(p);
   await p.getByRole('alert').waitFor();assert.match(await p.getByRole('alert').textContent(),/Refresh.*review/);
   assert.equal(await confirmed(p),'Lobby');
   assert.equal(await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.path.includes('/api/device/')).length),1);
   assert.equal(await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.path==='/api/project/session'&&r.state==='pending').length),0);
   assert.equal(original.metadataWriteContext.projectId,'Project One');
 });
 await check(1,'missing accepted context fails closed before transport',async p=>{
   await p.evaluate(()=>{const s=window.__appTransport;delete s.session.metadataWriteContext;s.emit('PROJECT_SESSION_CHANGED',{session:s.snapshot()});});await pause(p);
   await inspect(p);await edit(p,'No context');await button(p,'Save Location').click();
   await p.getByRole('alert').waitFor();assert.match(await p.getByRole('alert').textContent(),/Refresh.*review/);
   assert.equal(await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.path.includes('/api/device/')).length),0);
 });
 for(const field of ['name','notes'])await check(1,field+' carries accepted context and preserves pending request ownership',async p=>{
   const label=field==='name'?'Camera Name':'Camera Notes';
   await p.getByRole('button',{name:'Edit '+field+' for Camera A',exact:true}).click();
   await p.getByLabel(label,{exact:true}).fill('Owned '+field);
   await p.evaluate(field=>{const s=window.__appTransport;s.holdSessions=true;s.expectedWrites.push({id:'camera/A',field,value:'Owned '+field,context:s.snapshot().metadataWriteContext});},field);
   await p.getByLabel(label,{exact:true}).press(field==='notes'?'Tab':'Enter');
   await p.waitForFunction(()=>window.__appTransport.requests.some(r=>r.path.includes('/api/device/')&&r.state==='pending'));
   const write=await p.evaluate(()=>window.__appTransport.requests.find(r=>r.path.includes('/api/device/')&&r.state==='pending').id);
   await eventProject(p,true);
   const body=await p.evaluate(id=>window.__appTransport.requests.find(r=>r.id===id).body,write);
   assert.equal(body.metadataWriteContext.projectId,'Project One');
   await p.evaluate(id=>window.__appTransport.requests.find(r=>r.id===id).resolve({status:'CONFLICT',code:'METADATA_PROJECT_CONFLICT'},409),write);await pause(p);
   await p.getByRole('alert').waitFor();assert.match(await p.getByRole('alert').textContent(),/Refresh.*review/);
   assert.equal(await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.path.includes('/api/device/')).length),1);
 });
 await check(1,'stable-ID exact body, pending UI and refetch completion',async p=>{
   await inspect(p);await edit(p,'  North Door  ');const id=await begin(p,'  North Door  ');
   assert.equal(await confirmed(p),'Lobby');assert.equal(await button(p,'Saving…').isDisabled(),true);
   await p.keyboard.press('Enter');
   assert.equal(await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.path.includes('/api/device/')).length),1);
   await ack(p,id);await heldSessions(p);assert.equal(await button(p,'Saving…').isDisabled(),true);assert.equal(await confirmed(p),'Lobby');
   await p.evaluate(()=>window.__appTransport.session.project.devices[0].technician.location='  North Door  ');await refresh(p);
   await button(p,'Edit Camera Location').waitFor();assert.equal(await confirmed(p),'North Door');
 });
 for(const kind of ['http','status','identity','transport'])await check(2,'invalid acknowledgment '+kind+' and independent retry',async p=>{
   await inspect(p);await edit(p,'Retry location');const first=await begin(p,'Retry location');await ack(p,first,kind);
   await p.getByRole('alert').waitFor();assert.equal(await confirmed(p),'Lobby');assert.ok((await p.getByRole('alert').textContent()).includes('Try again'));
   assert.equal((await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.path==='/api/project/session'&&r.state==='pending'))).length,0);
   const retry=await begin(p,'Retry location');assert.notEqual(retry,first);await ack(p,retry);
   await p.evaluate(()=>window.__appTransport.session.project.devices[0].technician.location='Retry location');await refresh(p);
   await button(p,'Edit Camera Location').waitFor();assert.equal(await confirmed(p),'Retry location');
 });
 await check(3,'A completion while B selected does not write or change B',async p=>{
   await inspect(p);await edit(p,'A changed');const id=await begin(p,'A changed');await inspect(p,'Camera B');
   await p.evaluate(()=>window.__appTransport.session.project.devices[0].technician.location='A changed');await ack(p,id);await refresh(p);
   assert.equal(await confirmed(p),'Garage');await inspect(p);assert.equal(await confirmed(p),'A changed');await inspect(p,'Camera B');assert.equal(await confirmed(p),'Garage');
   assert.equal(await p.evaluate(()=>window.__appTransport.requests.filter(r=>r.path.includes('/api/device/')).length),1);
 });
 await check(4,'A-B-A keeps newer editor generation and confirmed value',async p=>{
   await inspect(p);await edit(p,'Old save');const id=await begin(p,'Old save');await inspect(p,'Camera B');await inspect(p);
   await edit(p,'New draft');await p.evaluate(()=>{const s=window.__appTransport;s.session.project.devices[0].technician.location='New confirmed';s.emit('PROJECT_SESSION_CHANGED',{session:s.snapshot()});});await pause(p);
   await ack(p,id);await refresh(p);assert.equal(await confirmed(p),'New confirmed');assert.equal(await p.getByLabel('Camera Location',{exact:true}).inputValue(),'New draft');
 });
 await check(5,'closed completion cannot acknowledge reopened editor',async p=>{
   await inspect(p);await edit(p,'Closed save');const id=await begin(p,'Closed save');await close(p);await inspect(p);await edit(p,'Reopened draft');
   await ack(p,id);await refresh(p);assert.equal(await confirmed(p),'Lobby');assert.equal(await p.getByLabel('Camera Location',{exact:true}).inputValue(),'Reopened draft');
 });
 await check(6,'older session read must not regress newer rendered state',async p=>{
   await inspect(p);await p.evaluate(()=>{const s=window.__appTransport;s.holdSessions=true;s.reconcile();});await heldSessions(p);
   await p.evaluate(()=>window.__appTransport.reconcile());const [older,newer]=await heldSessions(p,2);
   const old=await p.evaluate(()=>window.__appTransport.snapshot()),current=structuredClone(old);
   current.project.devices[0].technician.location='Newest refetch';current.project.name='Newer read';
   await release(p,newer,current);assert.equal(await confirmed(p),'Newest refetch');await release(p,older,old);
   assert.equal(await confirmed(p),'Newest refetch','An older session read regressed the current device');
 });
 await check(7,'acknowledged save with failed refresh retains confirmed value and permits retry',async p=>{
   await inspect(p);await edit(p,'Acknowledged only');const id=await begin(p,'Acknowledged only');assert.equal(await confirmed(p),'Lobby');await ack(p,id);
   const [read]=await heldSessions(p);assert.equal(await confirmed(p),'Lobby');
   await p.evaluate(id=>window.__appTransport.requests.find(r=>r.id===id).reject('Injected refetch failure'),read);await pause(p);
   await p.getByRole('alert').waitFor();assert.equal(await confirmed(p),'Lobby');
   const message=await p.getByRole('alert').textContent();
   assert.ok(message.includes('server acknowledged'));assert.ok(message.includes('refresh failed'));
   assert.ok(message.includes('persistence has not been reverified'));assert.ok(message.includes('Try again'));
   assert.ok(!message.includes('was not saved'));
   assert.equal(await p.getByLabel('Camera Location',{exact:true}).inputValue(),'Acknowledged only');
   assert.equal(await button(p,'Save Location').isDisabled(),false);
   await close(p);await inspect(p);assert.equal(await confirmed(p),'Lobby');
   await edit(p,'Acknowledged only');const retry=await begin(p,'Acknowledged only');assert.notEqual(retry,id);await ack(p,retry);
   await p.evaluate(()=>window.__appTransport.session.project.devices[0].technician.location='Acknowledged only');await refresh(p);
   await button(p,'Edit Camera Location').waitFor();assert.equal(await confirmed(p),'Acknowledged only');assert.equal(await p.getByRole('alert').count(),0);
   await close(p);await inspect(p);assert.equal(await confirmed(p),'Acknowledged only');
 },true);
 await check(7,'acknowledged save with non-2xx session refresh is not confirmed',async p=>{
   await inspect(p);await edit(p,'HTTP acknowledged');const write=await begin(p,'HTTP acknowledged');await ack(p,write);
   const [read]=await heldSessions(p);
   await p.evaluate(id=>window.__appTransport.requests.find(r=>r.id===id).resolve({error:'Injected session read unavailable'},503),read);await pause(p);
   await p.getByRole('alert').waitFor();assert.equal(await confirmed(p),'Lobby');
   assert.ok((await p.getByRole('alert').textContent()).includes('server acknowledged'));
   assert.ok((await p.getByRole('alert').textContent()).includes('refresh failed'));
   assert.equal(await p.getByLabel('Camera Location',{exact:true}).inputValue(),'HTTP acknowledged');
 });
 await check(7,'superseded post-ack refresh cannot confirm submitted value',async p=>{
   await inspect(p);await edit(p,'Superseded value');const write=await begin(p,'Superseded value');await ack(p,write);
   await heldSessions(p);await p.evaluate(()=>window.__appTransport.reconcile());const [older,newer]=await heldSessions(p,2);
   const current=await p.evaluate(()=>window.__appTransport.snapshot());await release(p,newer,current);
   const old=structuredClone(current);old.project.devices[0].technician.location='Superseded value';await release(p,older,old);
   await p.getByRole('alert').waitFor();assert.equal(await confirmed(p),'Lobby');
   assert.ok((await p.getByRole('alert').textContent()).includes('refresh was superseded'));
   assert.equal(await p.getByLabel('Camera Location',{exact:true}).inputValue(),'Superseded value');
 });
 await check(7,'applied current snapshot must confirm the exact acknowledged location',async p=>{
   await inspect(p);await edit(p,'Unverified value');const write=await begin(p,'Unverified value');await ack(p,write);await refresh(p);
   await p.getByRole('alert').waitFor();assert.equal(await confirmed(p),'Lobby');
   assert.ok((await p.getByRole('alert').textContent()).includes('did not confirm the submitted value'));
   assert.ok((await p.getByRole('alert').textContent()).includes('persistence has not been reverified'));
   assert.equal(await p.getByLabel('Camera Location',{exact:true}).inputValue(),'Unverified value');
 });
 for(const phase of ['save','refetch'])for(const same of [false,true])await check(8,'project replacement during '+phase+'; '+(same?'same ID':'different ID'),async p=>{
   const oldSession=await p.evaluate(()=>window.__appTransport.snapshot());oldSession.project.devices[0].technician.location='Old project save';
   await inspect(p);await edit(p,'Old project save');const id=await begin(p,'Old project save');let held;
   if(phase==='refetch'){await ack(p,id);held=(await heldSessions(p))[0];}
   await eventProject(p,same);
   if(!same)await inspect(p,'Camera C');
   assert.equal(await confirmed(p),'New project location');
   if(phase==='save'){await ack(p,id);await refresh(p);}else await release(p,held,oldSession);
   assert.equal(await confirmed(p),'New project location','Old work overwrote or acknowledged the new project context');
   assert.equal(await p.getByText('Project Two',{exact:true}).count(),1,'Old refetch replaced the active project');
 });
}
(async()=>{let fatal;
 try{await setup();await suite();}catch(e){fatal=String(e.stack);console.error(fatal);}
 finally{try{await cleanup();}catch(e){fatal=String(e.stack);console.error('CLEANUP UNCERTAIN; preserve '+root+': '+fatal);}}
 const families=Object.fromEntries((syntheticStartupOnly?[18]:Array.from({length:17},(_,i)=>i+1)).map(family=>{const rows=results.filter(r=>r.family===family);return[family,{passed:rows.filter(r=>r.status==='passed').length,failed:rows.filter(r=>r.status==='failed').length,status:!rows.length?(creationInterlockOnly||creationOnly||openInterlockOnly||savedEventOnly||saveOwnerOnly||nameOwnerOnly||reverifyRefreshOnly||reverifyOwnerOnly||replacementOwnerOnly||cancelAckOnly||acceptedAfterCloseOnly?'not-executed-filter':'blocked'):rows.some(r=>r.status==='failed')?'failed':'passed'}];}));
 console.log(JSON.stringify({families,results,summaries,boundary,contextsCreated:contexts.length,cleanupConfirmed:closed,listenerClosed:server?!server.listening:null,browserDisconnected:browser?!browser.isConnected():null,fixtureRoot:root,remainingFixtureRoot:root?fs.existsSync(root):false,removedOwnedFiles:removedFiles,fatal},null,2));
 if(fatal||results.length!==(syntheticStartupOnly?1:creationInterlockOnly?20:creationOnly?16:openInterlockOnly?11:savedEventOnly?1:saveOwnerOnly?34:nameOwnerOnly?1:reverifyRefreshOnly?7:reverifyOwnerOnly?12:replacementOwnerOnly?41:cancelAckOnly?27:acceptedAfterCloseOnly?1:130)||results.some(r=>r.status==='failed'))process.exitCode=1;
})();
