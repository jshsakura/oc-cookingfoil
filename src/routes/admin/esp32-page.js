/**
 * The ESP32 row of the library (admin-pages.js): the apps, the songs and the firmware of CookingFoil OS devices, each
 * on a page of its own. All three draw one list out of GET /admin/api/homebrew/apps; the first two take files as well.
 */
import { top } from "./top-i18n.js";

const drop = (kind) => /* html */ `<div class="up-drop" id="es-drop" tabindex="0" role="button">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V4M7 9l5-5 5 5M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/></svg>
    <b>${top(kind === "music" ? "es.dropSongs" : "es.dropApps")}</b>
    <input type="file" id="es-file" multiple hidden accept="${kind === "music" ? "audio/*,.mp3,.flac,.wav,.m4a,.aac,.ogg,.opus" : ".foil"}">
  </div>
  ${kind === "music" ? `<label class="es-share"><input type="checkbox" id="es-only"> <span>${top("es.convertOnly")}</span></label>` : ""}
  <label class="es-share"><input type="checkbox" id="es-share"> <span>${top("es.shareNew")}</span></label>
  <p class="muted es-hint">${top("es.shareHint")}</p>
  <div class="up-log" id="es-log" role="list" aria-live="polite"></div>`;

const page = (kind, title) => /* html */ `<section id="tab-esp32-${kind}">
  <div class="hd"><h2 class="first">${top(title)}</h2></div>
  <p class="muted">${top(`es.${kind}Lead`)}</p>
  ${kind === "firmware" ? "" : drop(kind)}
  <p class="muted es-count" id="es-count"></p>
  <div id="es-list" class="es-rows" data-skel></div>
  <dialog id="es-edit" class="es-dialog" aria-labelledby="es-edit-t"><form method="dialog" id="es-form">
    <h3 id="es-edit-t"></h3>
    <label>${top(kind === "music" ? "es.title" : "es.name")}<input id="es-name" maxlength="80" required autocomplete="off"></label>
    <label>${top(kind === "music" ? "es.artist" : "es.author")}<input id="es-author" maxlength="80" autocomplete="off"></label>
    ${kind === "homebrew" ? `<label>${top("es.version")}<input id="es-version" maxlength="32" autocomplete="off"></label>` : ""}
    ${kind === "music" ? "" : `<label>${top("es.desc")}<textarea id="es-desc" maxlength="2000" rows="4"></textarea></label>`}
    <label>${top(kind === "music" ? "es.picture" : "es.icon")}<input type="file" id="es-pic" accept="image/*"></label>
    <label class="es-share"><input type="checkbox" id="es-shared"> <span>${top("es.visible")}</span></label>
    <div class="dialog-actions"><button type="button" id="es-no">${top("es.cancel")}</button><button type="submit" class="primary" id="es-ok">${top("es.save")}</button></div>
  </form></dialog>
</section>`;

export const ESP32_HTML = { homebrew: page("homebrew", "g.homebrew"), music: page("music", "mn.songs"), firmware: page("firmware", "mn.firmware") };

export const ESP32_CSS = /* css */ `
.es-share{display:flex;align-items:center;gap:8px;min-height:32px;font-weight:var(--fw-bold);cursor:pointer}
.es-share input{width:18px;height:18px;margin:0;flex:none}
.es-hint{margin:0 0 4px;font-size:var(--fs-sm)}
.es-count{margin:22px 0 8px}
.es-rows{display:grid;gap:8px}
.es-row{display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:14px;padding:12px 14px;border:1px solid var(--line);border-radius:var(--r-lg);background:var(--panel)}
.es-row.es-hidden .es-pic,.es-row.es-hidden .es-main{opacity:.55}
.es-pic{width:56px;height:56px;border-radius:var(--r-md);object-fit:cover;background:var(--bg);display:grid;place-items:center;color:var(--muted)}
.es-pic svg{width:24px;height:24px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.es-name{font-weight:var(--fw-bold);overflow-wrap:anywhere}
.es-meta{font-size:var(--fs-sm);color:var(--muted);margin-top:2px;overflow-wrap:anywhere}
.es-acts{display:flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:flex-end}
.es-dialog{width:min(460px,calc(100vw - 32px))}
.es-dialog h3{margin:0 0 14px;overflow-wrap:anywhere}
.es-dialog label:not(.es-share){display:grid;gap:4px;margin-bottom:12px;font-size:var(--fs-sm);color:var(--muted)}
.es-dialog input:not([type=checkbox]),.es-dialog textarea{width:100%;box-sizing:border-box}
@media (max-width:640px){.es-row{grid-template-columns:auto minmax(0,1fr)}.es-acts{grid-column:1/-1;justify-content:flex-start}}`;

export const ESP32_SCRIPT = /* js */ `
let esKind='homebrew',esApps=[],esSending=false,esEditing=null,esStamp=0;
const esSize=(n)=>n>=1048576?(n/1048576).toFixed(1)+' MB':Math.ceil((n||0)/1024)+' KB';
const esMine=(a)=>a.platform==='esp32'&&(esKind==='music'?a.kind==='music':esKind==='firmware'?a.kind==='firmware':a.kind==='foil'||a.kind==='wasm');
const ES_BLANK={music:'<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',firmware:'<rect width="16" height="16" x="4" y="4" rx="2"/><rect width="6" height="6" x="9" y="9" rx="1"/>',homebrew:'<rect width="16" height="16" x="4" y="4" rx="4"/>'};
async function loadEsp32(kind){
  if(kind)esKind=kind;
  let d;try{d=await api('/admin/api/homebrew/apps');}catch(err){toast(errText(err));return;}
  esApps=(d.apps||[]).filter(esMine).sort((a,b)=>a.name.localeCompare(b.name,document.documentElement.lang||'ko'));
  esDraw();}
function esDraw(){
  const box=$('es-list');esStop();
  $('es-count').textContent=esApps.length?topFill('es.count',{n:esApps.length,size:esSize(esApps.reduce((n,a)=>n+a.size,0))}):'';
  if(!esApps.length){box.replaceChildren(el('p',topText('es.none'),'muted'));return;}
  box.replaceChildren(...esApps.map(esRow));}
function esBlank(){const p=el('div',null,'es-pic');p.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true">'+ES_BLANK[esKind]+'</svg>';return p;}
function esRow(a){
  const row=el('div',null,'es-row'+(a.enabled?'':' es-hidden'));row.dataset.id=a.id;
  let pic=esBlank();
  if(a.icon_url){pic=el('img',null,'es-pic');pic.alt='';pic.loading='lazy';pic.src=a.icon_url+(esStamp?(a.icon_url.includes('?')?'&':'?')+'t='+esStamp:'');pic.addEventListener('error',()=>pic.replaceWith(esBlank()),{once:true});}
  const main=el('div',null,'es-main');
  main.append(el('div',a.name,'es-name'),el('div',[a.author,a.version,a.board||a.chip,esSize(a.size),topText(a.shared?'es.shared':'es.private'),a.enabled?null:topText('es.off')].filter(Boolean).join(' · '),'es-meta'));
  if(a.description)main.append(el('div',a.description,'es-meta'));
  const acts=el('div',null,'es-acts');
  if(a.kind==='music'){const b=el('button',topText('es.play'));b.type='button';b.addEventListener('click',()=>esPlay(a,b));acts.append(b);}
  if(a.kind==='foil')acts.append(tbtn('upload','es.newFile',()=>esNewFile(a)));
  if(a.kind!=='firmware')acts.append(tbtn('download','es.download',()=>esSave('/admin/api/homebrew/esp32/file?id='+a.id)));
  acts.append(tbtn('edit','es.edit',()=>esEdit(a)),tbtn('delete','es.remove',()=>esRemove(a)));
  const w=el('label',null,'ss-switch'),on=el('input');on.type='checkbox';on.checked=a.enabled;on.setAttribute('aria-label',topFill('es.showAria',{name:a.name}));
  on.addEventListener('change',async()=>{try{await api('/admin/api/homebrew/enabled',{method:'POST',body:{id:a.id,enabled:on.checked}});}catch(err){toast(errText(err));}loadEsp32();});
  w.append(on,el('span'));acts.append(w);
  row.append(pic,main,acts);return row;}
// Saves what an address answers; name is for a blob, which has none of its own.
function esSave(url,name=''){const l=el('a');l.href=url;l.download=name;document.body.append(l);l.click();l.remove();}
// One song at a time, in the page itself.
let esAudio=null,esPlayBtn=null;
function esStop(){if(esAudio){esAudio.pause();esAudio=null;}if(esPlayBtn){esPlayBtn.textContent=topText('es.play');esPlayBtn=null;}}
function esPlay(a,b){const same=esPlayBtn===b;esStop();if(same)return;
  const audio=esAudio=new Audio('/admin/api/homebrew/esp32/file?id='+a.id);esPlayBtn=b;b.textContent=topText('es.stop');
  audio.addEventListener('ended',()=>{if(esAudio===audio)esStop();});
  audio.play().catch(()=>{if(esAudio!==audio)return;esStop();toast(topText('es.noPlay'));});}
async function esRemove(a){if(!await ask(topFill('t.askHbApp',{name:a.name}),{danger:true}))return;
  try{await api('/admin/api/homebrew/manual/remove',{method:'POST',body:{id:a.id}});toast(topText('t.movedToast'));}catch(err){toast(errText(err));}
  loadEsp32();}
function esEdit(a){esEditing=a;$('es-edit-t').textContent=a.name;$('es-name').value=a.name;$('es-author').value=a.author||'';
  if($('es-version'))$('es-version').value=a.version||'';if($('es-desc'))$('es-desc').value=a.description||'';
  $('es-pic').value='';$('es-shared').checked=a.shared;$('es-edit').showModal();$('es-name').focus();}
$('es-no').addEventListener('click',()=>$('es-edit').close());
$('es-form').addEventListener('submit',async(e)=>{e.preventDefault();const a=esEditing,ok=$('es-ok');if(!a||ok.disabled)return;
  // Only what was changed is sent: a song's file is written again when its title or artist changes.
  const body={id:a.id};const put=(key,id,was)=>{const i=$(id);if(i&&i.value.trim()!==(was||''))body[key]=i.value.trim();};
  put('name','es-name',a.name);put('author','es-author',a.author);put('version','es-version',a.version);put('description','es-desc',a.description);
  if($('es-shared').checked!==a.shared)body.shared=$('es-shared').checked;
  ok.disabled=true;
  try{
    if(Object.keys(body).length>1)await api('/admin/api/homebrew/esp32/info',{method:'POST',body});
    const pic=$('es-pic').files[0];
    if(pic){const r=await fetch('/admin/api/homebrew/esp32/icon?id='+a.id,{method:'POST',headers:{'Content-Type':pic.type||'image/png',Accept:'application/json','Accept-Language':chunkLang()},body:pic});
      if(!r.ok)throw new Error((await r.json().catch(()=>({}))).error||('HTTP '+r.status));}
    esStamp=Date.now();$('es-edit').close();toast(topText('es.saved'));
  }catch(err){toast(errText(err));}
  ok.disabled=false;loadEsp32();});
// Files go up one after another; each has a line that says how it went.
const esQueue=[];
function esAdd(files,replace){
  for(const file of files){const only=!replace&&!!$('es-only')?.checked;const row=el('div',null,'note'),said=el('div',topText('es.waiting'),'d');row.setAttribute('role','listitem');row.append(el('div',file.name,'t'),said);
    $('es-log').append(row);esQueue.push({file,replace,only,row,said});}
  esSend();}
async function esSend(){
  if(esSending)return;esSending=true;
  for(let j;(j=esQueue.shift());){
    if(j.only){await esConvert(j);continue;}
    const fields={};if($('es-share').checked)fields.shared='true';if(j.replace)fields.replace=j.replace;
    const r=await chunkedKind('homebrew',[j.file],{fields,onProgress:(x)=>{j.said.textContent=x<1?topFill('es.sending',{p:Math.floor(x*100)}):topText('es.working');}});
    const p=(r.d&&r.d.placed&&r.d.placed[0])||null;
    if(r.status===201&&p)j.said.textContent=p.replaced?topText('es.replaced'):p.kind==='music'?topFill('es.doneSong',{before:esSize(p.before),after:esSize(p.size)}):topText('es.done');
    if(r.status===201&&p&&r.d.shared&&!p.replaced&&!fields.shared)j.said.textContent+=' · '+topText('es.noAccount');
    if(!(r.status===201&&p)){j.row.className='note warn';j.said.textContent=r.status===0?topText('u.rNet'):(r.d&&r.d.error)||('HTTP '+r.status);}
    await loadEsp32();}
  esSending=false;}
// Converted for this person alone: the answer is the file, and nothing stays on the server.
async function esConvert(j){
  const {file,said,row}=j;
  try{const r=await chunkedFetch('/admin/api/homebrew/esp32/convert',file,{headers:{Accept:'application/json','Accept-Language':chunkLang()},
      onBytes:(n)=>{said.textContent=n<file.size?topFill('es.sending',{p:Math.floor(n/file.size*100)}):topText('es.working');}});
    if(!r.ok)throw new Error((await r.json().catch(()=>({}))).error||('HTTP '+r.status));
    const blob=await r.blob(),url=URL.createObjectURL(blob);
    esSave(url,decodeURIComponent(r.headers.get('X-File-Name')||'song.opus'));setTimeout(()=>URL.revokeObjectURL(url),60000);
    said.textContent=topFill('es.doneFile',{before:esSize(file.size),after:esSize(blob.size)});
  }catch(err){row.className='note warn';said.textContent=errText(err);}}
function esNewFile(a){const i=el('input');i.type='file';i.accept='.foil';i.addEventListener('change',()=>{if(i.files[0])esAdd([i.files[0]],a.id);});i.click();}
if($('es-drop')){
  // A file nobody lists has nobody to be shown to.
  $('es-only')?.addEventListener('change',()=>{$('es-share').disabled=$('es-only').checked;});
  $('es-drop').addEventListener('click',(e)=>{if(e.target!==$('es-file'))$('es-file').click();});
  $('es-drop').addEventListener('keydown',(e)=>{if(e.target===$('es-drop')&&(e.key==='Enter'||e.key===' ')){e.preventDefault();$('es-file').click();}});
  $('es-file').addEventListener('change',()=>{const f=[...$('es-file').files];$('es-file').value='';esAdd(f);});
  const files=(e)=>e.dataTransfer&&[...e.dataTransfer.types].includes('Files');
  document.addEventListener('dragover',(e)=>{if(files(e)){e.preventDefault();$('es-drop').classList.add('over');}});
  document.addEventListener('dragleave',(e)=>{if(!e.relatedTarget)$('es-drop').classList.remove('over');});
  document.addEventListener('drop',(e)=>{if(!files(e))return;e.preventDefault();$('es-drop').classList.remove('over');esAdd([...e.dataTransfer.files]);});}
addEventListener('beforeunload',(e)=>{if(esSending)e.preventDefault();});
`;
