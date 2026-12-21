import {unzipSync} from 'fflate';
import {getCopy,saveCopy,getPart} from './store.js';

const status = document.getElementById('local-status');
const canvas = document.getElementById('canvas');
const button = document.getElementById('keep');
const branch = await getCopy(location.hash.slice(1));
let ready = false;
let last = 0;
let writing;
let startupTime;
const localDir = '/user/save';
function newest() {
  let candidates=[];
  for (const dir of [localDir,localDir+'/autosave','/park']) {
    if (!FS.analyzePath(dir).exists) continue;
    for (const name of FS.readdir(dir)) {
      if (name.endsWith('.park')) {
        const path=dir+'/'+name;
        candidates.push([path,FS.stat(path).mtime.getTime()]);
      }
    }
  }
  return candidates.sort((a,b)=>b[1]-a[1])[0];
}
async function persist() {
  if (!ready) return;
  if (writing) return writing;
  const latest=newest();
  if (!latest || latest[1]<=last) return;
  const [path,stamp]=latest;
  const next={...branch, data:new Blob([FS.readFile(path)]),updated:Date.now()};
  writing=saveCopy(next).then(()=>{last=stamp;Object.assign(branch,next);}).finally(()=>{writing=null;});
  return writing;
}
button.onclick = async () => {
  try {
    await persist();
    if (ready && !confirm('Return with the last in-game save? Use the game’s Save menu first to keep your latest moves.')) return;
    location.replace('./');
  } catch(error) { status.hidden=false;status.textContent=error.message; }
};
async function start() {
  if (!branch || localStorage.getItem('parkline.devicePlayer')!==branch.owner) throw new Error('Open your saved copy from the lobby on this device.');
  if (!crossOriginIsolated) throw new Error('Reopen this installed app after its first online visit to enable the offline engine.');
  document.getElementById('offline-name').textContent=branch.park+' · Offline';
  const initial=new Uint8Array(await branch.data.arrayBuffer());
  const width=Math.max(640,Math.min(1280,innerWidth));
  const height=Math.max(400,Math.min(800,innerHeight-46));
  canvas.width=width;canvas.height=height;
  canvas.oncontextmenu=e=>e.preventDefault();
  window.Module = {
    canvas, arguments:['/park/copy.park','--openrct2-data-path=/engine','--rct2-data-path=/game','--user-data-path=/user'],
    // A browser has no terminal. Without this the engine's console asks for input through prompt() boxes.
    stdin: () => null,
    preRun: [() => {
      addRunDependency('parkline-files');
      (async () => {
        FS.mkdirTree(localDir);
        FS.mkdirTree('/park');
        FS.writeFile('/park/copy.park',initial);
        last=FS.stat('/park/copy.park').mtime.getTime();
        FS.writeFile('/user/config.ini','[general]\ngame_path = "/game"\nlanguage = "en-US"\nplay_intro = false\nautosave = 0\nlast_run_version = "0.4.11"\nwindow_width = '+width+'\nwindow_height = '+height+'\n');
        for (const part of branch.parts) {
          const blob = await getPart(part.sha256);
          if (!blob) throw new Error('The graphics pack is incomplete. Prepare it again while online.');
          const entries=unzipSync(new Uint8Array(await blob.arrayBuffer()));
          for (const [name,data] of Object.entries(entries)) {
            if (!/^(engine|game)\//.test(name) || name.split('/').includes('..')) throw new Error('Invalid graphics path.');
            FS.mkdirTree('/'+name.slice(0,name.lastIndexOf('/')));
            FS.writeFile('/'+name,data,{canOwn:true});
          }
        }
        removeRunDependency('parkline-files');
      })().catch(showError);
    }],
    onRuntimeInitialized() {
      FS.ignorePermissions=true;
      ready=true; startupTime=Date.now();status.hidden=true;canvas.focus();
      setInterval(()=>persist().catch(showError),2000);
    },
    onAbort:reason=>showError(new Error('The offline engine stopped. '+reason))
  };
  const script=document.createElement('script');
  script.src='./engine/openrct2.js';
  script.onerror=()=>showError(new Error('The offline engine is missing. Prepare the device again while online.'));
  document.body.append(script);
}
function showError(error) { status.hidden=false;status.textContent=error.message; }
document.addEventListener('visibilitychange',()=>{if(document.hidden)persist().catch(showError);});
start().catch(showError);

