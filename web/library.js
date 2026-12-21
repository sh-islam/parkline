import {copies,getPart,putPart,saveCopy} from './store.js';
const $=id=>document.getElementById(id);
const ownerKey='parkline.devicePlayer';
const CACHE='parkline-engine-v33:'+new URL('./',location.href).pathname;
export function library({base,request,who,config}) {
  const owner=()=>who() ? base.origin+'|'+who().name : localStorage.getItem(ownerKey);
  const note=message=>{$('local-note').textContent=message;$('library').hidden=false;};
  async function render() {
    if (who()) localStorage.setItem(ownerKey,owner());
    const list=(await copies()).filter(x=>x.owner===owner()).sort((a,b)=>b.updated-a.updated);
    $('library').hidden=!list.length;
    $('copies').replaceChildren(...list.map(copy=>{
      const line=document.createElement('article');
      const title=document.createElement('strong');
      title.textContent=copy.park;
      const time=document.createElement('small');
      time.textContent=new Date(copy.updated).toLocaleString();
      const launch=document.createElement('a');
      launch.href='./offline.html#'+copy.id;launch.textContent='Play offline';
      const sync=document.createElement('button');
      sync.className='link';sync.textContent='Sync to park';
      sync.onclick=async()=>{
        sync.disabled=true;
        try {
          if (!who()) throw new Error('Sign in with the same player account to sync.');
          await request('branches/'+copy.id+'/publish',{},{
            method:'POST',body:copy.data,headers:{'Content-Type':'application/octet-stream'}
          });
          note('Published to the shared park. This device still has its own copy.');
        } catch(error){note(error.message);} finally {sync.disabled=false;}
      };
      const download=document.createElement('button');
      download.className='link'; download.textContent='Export save';
      download.onclick=()=>{
        const a=document.createElement('a');a.href=URL.createObjectURL(copy.data);
        a.download=copy.park+'-'+copy.id.slice(0,6)+'.park';a.click();
        setTimeout(()=>URL.revokeObjectURL(a.href),1000);
      };
      line.append(title,time,launch,sync,download);
      return line;
    }));
  }
  $('checkout').onclick=async()=>{
    const button=$('checkout');button.disabled=true;
    try {
      if (!('serviceWorker' in navigator) || !('caches' in window)) throw new Error('Open the HTTPS lobby to prepare offline play.');
      const parts=await request('graphics/index.json');
      const mb=Math.ceil(parts.reduce((n,p)=>n+p.size,0)/1048576)+24;
      if (!confirm('Store the game engine and graphics on this device (up to '+mb+' MiB)? Future copies reuse this download.'))return;
      if (navigator.storage?.persist) await navigator.storage.persist().catch(()=>{});
      const cache=await caches.open(CACHE);
      for (const file of ['openrct2.js','openrct2.wasm']) {
        const url=new URL('./engine/'+file,location.href);
        if (!await cache.match(url)) {
          note('Preparing offline engine…');
          const res=await fetch(url);
          if (!res.ok) throw new Error('The offline engine is unavailable.');
          await cache.put(url,res);
        }
      }
      let bytes=0;
      for (const part of parts) {
        if (!await getPart(part.sha256)) {
          const blob=await request('graphics/'+part.file);
          const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await blob.arrayBuffer())),b=>b.toString(16).padStart(2,'0')).join('');
          if (hash!==part.sha256) throw new Error('A graphics download was interrupted. Try again to resume.');
          await putPart(part.sha256,blob);
        }
        bytes+=part.size;note('Preparing graphics · '+Math.ceil(bytes/1048576)+' MiB');
      }
      await navigator.serviceWorker.ready;
      const result=await request('checkout',{}, {raw:true});
      const id=result.headers.get('X-Park-Branch');
      if (!id) throw new Error('The server did not return a checkout identifier.');
      await saveCopy({id,owner:owner(),park:who().park,data:await result.blob(),parts,updated:Date.now()});
      await render();
      note('Ready to play offline. Use the game’s Save menu to keep your changes.');
    } catch(error){note(error.message);} finally{button.disabled=false;}
  };
  return render;
}

