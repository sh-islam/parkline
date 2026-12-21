import {readdir,writeFile,readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
const files=[];
async function walk(dir) {
  for (const entry of await readdir(dir,{withFileTypes:true})) {
    if (entry.name==='engine'||entry.name==='sw.js') continue;
    const path=dir+'/'+entry.name;
    if(entry.isDirectory()) await walk(path);
    else files.push('./'+path.slice(5));
  }
}
await walk('dist');
const hash=createHash('sha256');
for (const file of files.sort()) hash.update(file).update(await readFile('dist/'+file.slice(2)));
const version=hash.digest('hex').slice(0,16);
await writeFile('dist/sw.js',`
const prefix='parkline-shell:'+self.registration.scope+':';
const cacheName=prefix+'${version}';
const files=${JSON.stringify(files)};
const base=new URL(self.registration.scope);
self.addEventListener('install',e=>e.waitUntil((async()=>{
  const c=await caches.open(cacheName);
  await c.addAll(files.map(p=>new Request(new URL(p,base),{cache:'reload'})));
  await self.skipWaiting();
})()));
self.addEventListener('activate',e=>e.waitUntil((async()=>{
  for(const key of await caches.keys()) if(key.startsWith(prefix)&&key!==cacheName) await caches.delete(key);
  await self.clients.claim();
})()));
self.addEventListener('fetch',e=>{
 const url=new URL(e.request.url);
 if(e.request.method!=='GET'||url.origin!==base.origin||!url.pathname.startsWith(base.pathname))return;
 const path='./'+url.pathname.slice(base.pathname.length);
 const engine=path==='./engine/openrct2.js'||path==='./engine/openrct2.wasm';
 const file=path==='./'?'./index.html':path;
 if(!engine&&!files.includes(file))return;
 e.respondWith((async()=>{
   const c=await caches.open(engine?'parkline-engine-v33:'+base.pathname:cacheName);
   let result=await c.match(new URL(file,base));
   if(!result) result=await fetch(e.request);
   const headers=new Headers(result.headers);
   headers.set('Cross-Origin-Opener-Policy','same-origin');
   headers.set('Cross-Origin-Embedder-Policy','require-corp');
   return new Response(result.body,{status:result.status,headers});
 })());
});
`);

