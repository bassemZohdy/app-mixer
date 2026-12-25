// The app and the server of the storage-loss scenario (device-test/storage-loss-scenario.mjs). The app keeps its publication and its queue in the browser,
// also works without a connection, and must notice when the browser or the platform has taken them away or brought back older ones.
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

// /app.html?do=start|work|open|accept|again. Any other step only looks at what is stored. The page renames itself, because a browser may open its last pages
// again when it starts, and must not repeat the step.
const app = `<!doctype html><meta charset="utf-8"><title>Offline app</title><p id="out">loading</p>
<script type="module">
const step=new URLSearchParams(location.search).get('do'),report={step};
history.replaceState(null,'','/done');
let online=true;
const post=(path,body)=>fetch(path,{method:'POST',body:JSON.stringify(body)});
try{
 const {EncryptedPublicationCache}=await import('/offline-publications.js'),{BrowserOfflineWorker,EncryptedBrowserQueue}=await import('/offline.js'),
  {createDeviceRollbackAnchor}=await import('/offline-floor.js');
 const floor=store=>createDeviceRollbackAnchor({name:store,
  read:async()=>online?(await(await fetch('/floor?store='+store)).json()).counter:undefined,
  advance:counter=>post('/floor',{store,counter})});
 const key=await crypto.subtle.importKey('raw',new Uint8Array(32).fill(9),{name:'AES-GCM'},false,['encrypt','decrypt']);
 const scope={tenantId:'tenant',applicationId:'demo',principalId:'field-worker'},storage={enabled:true,databaseName:'offline',key};
 const openQueue=()=>EncryptedBrowserQueue.open({...storage,scope,rollbackAnchor:floor('queue')});
 const openCache=()=>EncryptedPublicationCache.open({...storage,scope:{...scope,authorizationKey:'demo',schemaVersion:1},maxAgeMs:30*86400000,authorize:()=>true,compatible:()=>true,rollbackAnchor:floor('publication')});
 const publish=async version=>{
  const publication={version,definition:{id:'demo',schemaVersion:1,pages:[]}},cache=await openCache();
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(publication)));
  await cache.store(publication,'"'+Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('')+'"');cache.close();
 };
 const look=async()=>{
  const seen={};
  try{const cache=await openCache();try{seen.publication=(await cache.read())?.publication.version??'none';}finally{cache.close();}}catch(error){seen.publication=error.message;}
  try{const queue=await openQueue();try{seen.queue=(await queue.list()).map(item=>item.payload.site+' '+item.status).sort();}finally{queue.close();}}catch(error){seen.queue=error.message;}
  return seen;
 };
 /** Lets the offline worker send up to \`count\` operations, one at a time, and tells why it stopped before that. */
 const send=async(queue,count)=>{
  let sent=0,problem,finish;
  const finished=new Promise(resolve=>finish=resolve);
  const worker=new BrowserOfflineWorker(queue,{intervalMs:100,maxPerPass:1,maxAttempts:3,isOnline:()=>sent<count,resolveActor:()=>scope,classify:()=>'retry',
   dispatch:async(operation,{idempotencyKey,payload})=>{await post('/deliver',{operation,key:idempotencyKey,site:payload.site});sent++;},
   onError:error=>{problem=error.message;finish();}});
  worker.start();
  const timer=setInterval(async()=>{if(sent>=count||!(await queue.list().catch(()=>[])).some(item=>item.status==='pending'))finish();},200);
  await finished;clearInterval(timer);await worker.stop();
  return problem??sent;
 };
 const start=async()=>{
  await publish(5);
  const queue=await openQueue();
  for(const site of ['site-1','site-2'])await queue.enqueue('inspection.save',site,{site});
  queue.close();
 };
 /** From now on this is a new device for the server, which keeps the floors of the old one. */
 const forget=async()=>{await post('/device');for(const store of ['queue','publication'])await floor(store).reset();};
 report.ownFloor=localStorage.getItem('app-mixer-rollback-floors:queue')!==null;
 if(step==='start')await start();
 // The app goes on after the backup: it sends one inspection, queues another one and takes a newer publication.
 if(step==='work'){const queue=await openQueue();report.sent=await send(queue,1);await queue.enqueue('inspection.save','site-3',{site:'site-3'});queue.close();await publish(6);}
 // A start without a connection. The app works on, and changes more than was lost. Then the connection comes back while the app is open.
 if(step==='open'){
  online=false;report.offline=await look();
  const queue=await openQueue().catch(()=>undefined);
  if(queue)for(const site of ['new-1','new-2','new-3','new-4','new-5'])await queue.enqueue('inspection.save',site,{site});
  for(let time=0;time<3;time++)await publish(5).catch(()=>{});
  online=true;report.connected=await look();
  if(queue){report.sent=await send(queue,10);queue.close();}
 }
 // Someone decides to go on with what this device has.
 if(step==='accept'){await forget();const queue=await openQueue();report.sent=await send(queue,10);queue.close();}
 // The device is set up again.
 if(step==='again'){
  await forget();
  await new Promise((resolve,reject)=>{const request=indexedDB.deleteDatabase('offline');request.onsuccess=resolve;request.onerror=()=>reject(request.error);request.onblocked=()=>reject(Error('The database is still open'));});
  await start();
 }
 if(step!=='open')Object.assign(report,await look());
}catch(error){report.fatal=error.name+': '+error.message;}
document.getElementById('out').textContent=JSON.stringify(report);await post('/result',report);
</script><img src="/wait" alt="">`;

// Another site, which stores \`mb\` megabytes and is used after the app: /other.html?mb=60. Without \`mb\` it only looks at its data.
const other = `<!doctype html><meta charset="utf-8"><title>Another site</title><p id="out">loading</p>
<script type="module">
const report={step:'other'},megabytes=Number(new URLSearchParams(location.search).get('mb')??0);
history.replaceState(null,'','/done');
try{
 const db=await new Promise((resolve,reject)=>{const request=indexedDB.open('other',1);request.onupgradeneeded=()=>request.result.createObjectStore('files');request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
 const transact=(mode,run)=>new Promise((resolve,reject)=>{const transaction=db.transaction('files',mode),request=run(transaction.objectStore('files'));transaction.oncomplete=()=>resolve(request.result);transaction.onabort=()=>reject(transaction.error);});
 for(let file=0;file<megabytes;file++){
  const bytes=new Uint8Array(1048576);for(let at=0;at<bytes.length;at+=65536)crypto.getRandomValues(bytes.subarray(at,at+65536));
  await transact('readwrite',store=>store.put(bytes.buffer,file));
 }
 report.files=await transact('readonly',store=>store.count());
}catch(error){report.fatal=error.name+': '+error.message;}
document.getElementById('out').textContent=JSON.stringify(report);await fetch('/result',{method:'POST',body:JSON.stringify(report)});
</script><img src="/wait" alt="">`;

/** The name under which the server knows the device that asks. It is in a cookie from the server, which browsers keep when they evict a site's data. */
const device = request => /(?:^|; )device=([^;]+)/.exec(request.headers.cookie ?? '')?.[1],
  newDevice = () => ({ 'set-cookie': `device=${randomUUID()}; Max-Age=31536000; HttpOnly; SameSite=Lax` });

/**
 * Serves both pages and the built modules on 127.0.0.1. `fixture.reports` is what the pages have posted, by step, `fixture.device` whether the app's page was
 * asked for by a `known` or a `new` device, `fixture.floors` the counters that the server remembers for every device, and `fixture.deliveries` everything that
 * was sent to it, repeated or not. Images at /wait answer once a page has reported, so that a headless browser that prints the page waits for it.
 */
export async function startStorageLossServer({ dist, port = 0 }) {
  const fixture = { reports: {}, device: undefined, floors: {}, deliveries: [], waiting: [], port: 0, server: undefined };
  const body = async request => {
    let text = '';
    for await (const chunk of request) text += chunk;
    return JSON.parse(text);
  };
  const answer = (response, value) => {
    response.writeHead(value === undefined ? 204 : 200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    response.end(value === undefined ? undefined : JSON.stringify(value));
  };
  fixture.server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://local'),
      page = { '/app.html': app, '/other.html': other }[url.pathname],
      file = url.pathname.slice(1);
    if (page) {
      if (page === app) fixture.device = device(request) ? 'known' : 'new';
      response.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store', ...(page === app && fixture.device === 'new' && newDevice()) });
      return response.end(page);
    }
    if (url.pathname === '/wait') return Object.keys(fixture.reports).length ? answer(response) : fixture.waiting.push(() => answer(response));
    if (url.pathname === '/result') {
      const report = await body(request);
      fixture.reports[report.step] = report;
      answer(response);
      for (const done of fixture.waiting.splice(0)) done();
      return;
    }
    if (url.pathname === '/floor') {
      const floor = store => `${device(request)} ${store}`;
      if (request.method === 'GET') return answer(response, { counter: fixture.floors[floor(url.searchParams.get('store'))] ?? 0 });
      const { store, counter } = await body(request);
      fixture.floors[floor(store)] = Math.max(counter, fixture.floors[floor(store)] ?? 0);
      return answer(response);
    }
    if (url.pathname === '/device') {
      response.writeHead(204, newDevice());
      return response.end();
    }
    if (url.pathname === '/deliver') {
      fixture.deliveries.push(await body(request));
      return answer(response);
    }
    if (/^[a-z-]+\.js$/.test(file) && existsSync(join(dist, file))) {
      response.writeHead(200, { 'content-type': 'text/javascript' });
      return response.end(await readFile(join(dist, file)));
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise(resolve => fixture.server.listen(port, '127.0.0.1', resolve));
  fixture.port = fixture.server.address().port;
  return fixture;
}
