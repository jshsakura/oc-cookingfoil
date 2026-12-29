/**
 * The window that puts songs and .foil apps on the ESP32 consoles, opened from the web page's ESP32 tabs and the
 * admin dashboard. Each file gets a line with its picture, name and artist; what is left empty is read from the file.
 * The files go to routes/esp32-site.js.
 *
 *   openEsp32Upload({ files, kind, lang, send, done })
 *     kind   "music" | "app" | null (both): what the file chooser offers
 *     send   (file, onBytes) => { status, id, d }: the page's own chunk uploader on /api/esp32/chunks
 *     done   () => {}: called once something was put up
 *   smallPicture(file)   the picture at most 1200 px on a side, or the file itself where the browser cannot read it
 */
const SONG_RE = /\.(mp3|flac|wav|m4a|aac|ogg|oga|opus|wma|aiff?|webm)$/i;
const FOIL_RE = /\.foil$/i;
const PICTURE_PX = 1200;

const WORDS = {
  ko: { title: "ESP32 업로드", drop: "파일을 여기에 놓거나 고릅니다", more: "파일 더 고르기", music: "MP3, FLAC, WAV, M4A 를 Opus 로 작게 변환합니다", app: ".foil 앱", both: "음악은 Opus 로 작게 변환하고, .foil 은 앱으로 등록합니다",
    cover: "표지 그림 고르기", icon: "아이콘 그림 고르기", name: "제목", appName: "이름", artist: "가수", author: "만든 사람", fromFile: "비우면 자동", all: "모든 계정에게 보이기", allHint: "끄면 내 계정과 내 기기에만 보입니다",
    cancel: "취소", close: "닫기", go: "업로드", drop1: "빼기", wait: "대기", sending: (p) => `보내는 중 ${p}%`, work: "처리하는 중", done: "등록했습니다", song: (a, b) => `변환했습니다 · ${a} → ${b}`, replaced: "새 판으로 바꿨습니다", everyone: "계정으로 로그인하지 않아 모두에게 보입니다",
    lost: "연결이 끊겨 보내지 못했습니다. 다시 업로드하면 이어서 보냅니다", kind: (n) => `${n} 은 받지 않는 파일입니다`, badPic: "그림 파일이 아닙니다" },
  en: { title: "Upload to ESP32", drop: "Drop files here or choose them", more: "Choose more files", music: "MP3, FLAC, WAV and M4A are converted to small Opus files", app: ".foil apps", both: "Music is converted to small Opus files, a .foil is listed as an app",
    cover: "Choose a cover picture", icon: "Choose an icon picture", name: "Title", appName: "Name", artist: "Artist", author: "Author", fromFile: "automatic when empty", all: "Show to every account", allHint: "When off, only my account and my devices see it",
    cancel: "Cancel", close: "Close", go: "Upload", drop1: "Take out", wait: "Waiting", sending: (p) => `Sending ${p}%`, work: "Working", done: "Registered", song: (a, b) => `Converted · ${a} → ${b}`, replaced: "Replaced with the new version", everyone: "Everyone can see it: you are not signed in with an account",
    lost: "The connection was lost. Upload again and it goes on from there", kind: (n) => `${n} is not taken here`, badPic: "This is not a picture" },
  ja: { title: "ESP32 にアップロード", drop: "ファイルをここに置くか選びます", more: "ファイルを追加", music: "MP3、FLAC、WAV、M4A を小さな Opus に変換します", app: ".foil アプリ", both: "音楽は小さな Opus に変換し、.foil はアプリとして登録します",
    cover: "ジャケット画像を選ぶ", icon: "アイコン画像を選ぶ", name: "タイトル", appName: "名前", artist: "アーティスト", author: "作者", fromFile: "空なら自動", all: "すべてのアカウントに表示", allHint: "オフにすると自分のアカウントと本体にだけ表示されます",
    cancel: "キャンセル", close: "閉じる", go: "アップロード", drop1: "外す", wait: "待機中", sending: (p) => `送信中 ${p}%`, work: "処理中", done: "登録しました", song: (a, b) => `変換しました · ${a} → ${b}`, replaced: "新しい版に置き換えました", everyone: "アカウントでサインインしていないため全員に表示されます",
    lost: "接続が切れました。もう一度アップロードすると続きから送ります", kind: (n) => `${n} は受け付けないファイルです`, badPic: "画像ファイルではありません" },
  zh: { title: "上传到 ESP32", drop: "将文件拖到这里或选择文件", more: "选择更多文件", music: "MP3、FLAC、WAV、M4A 会转换为较小的 Opus", app: ".foil 应用", both: "音乐会转换为较小的 Opus，.foil 登记为应用",
    cover: "选择封面图片", icon: "选择图标图片", name: "标题", appName: "名称", artist: "歌手", author: "作者", fromFile: "留空则自动", all: "对所有账户显示", allHint: "关闭时，只有我的账户和设备能看到",
    cancel: "取消", close: "关闭", go: "上传", drop1: "移除", wait: "等待中", sending: (p) => `正在发送 ${p}%`, work: "正在处理", done: "已登记", song: (a, b) => `已转换 · ${a} → ${b}`, replaced: "已换成新版本", everyone: "未使用账户登录，因此所有人可见",
    lost: "连接中断。再次上传会从中断处继续", kind: (n) => `不接受 ${n}`, badPic: "这不是图片文件" },
};

// The two pages name their colours differently.
const CSS = `
.eu{--eu-bg:var(--surface,var(--panel));--eu-ink:var(--ink,var(--text));--eu-soft:var(--secondary,var(--muted));--eu-key:var(--butter,var(--accent));--eu-key-ink:var(--butter-ink,var(--accent-ink,#1a1a1a));
  width:min(600px,calc(100vw - 24px));max-height:calc(100dvh - 24px);margin:auto;padding:0;border:1px solid var(--line);border-radius:20px;background:var(--eu-bg);color:var(--eu-ink);overflow:hidden;font-family:inherit}
.eu::backdrop{background:rgba(0,0,0,.55)}
.eu form{display:flex;flex-direction:column;max-height:calc(100dvh - 26px);margin:0}
.eu h3{margin:0;padding:20px 22px 12px;font-size:19px}
.eu-body{flex:1;min-height:0;overflow:auto;padding:0 22px 6px;display:grid;gap:12px;align-content:start}
.eu .eu-drop{display:grid;gap:4px;justify-items:center;width:100%;padding:26px 16px;border:2px dashed var(--line2,var(--line));border-radius:16px;background:var(--sunk);color:inherit;font:inherit;text-align:center;cursor:pointer}
.eu .eu-drop small{color:var(--eu-soft);font-size:13px;line-height:1.5}
.eu .eu-drop.has{padding:10px 16px}.eu .eu-drop.has small{display:none}
.eu .eu-drop.over{border-color:var(--eu-key)}
.eu-item{display:grid;grid-template-columns:84px minmax(0,1fr) auto;gap:12px;align-items:center;padding:12px;border-radius:16px;background:var(--sunk)}
.eu .eu-pic{position:relative;width:84px;height:84px;min-height:0;padding:0;border:0;border-radius:18px;background:var(--eu-bg);color:var(--eu-soft);cursor:pointer;overflow:hidden;display:grid;place-items:center}
.eu .eu-pic.song{border-radius:50%;background:repeating-radial-gradient(circle,#18181b 0 1.5px,#0d0d0f 1.5px 3px)}
.eu-pic i{display:grid;place-items:center;width:100%;height:100%;overflow:hidden}
.eu-pic.song i{width:56%;height:56%;border-radius:50%;background:#ffc23d;color:#1a1a1a}
.eu-pic img{width:100%;height:100%;object-fit:cover;display:block}
.eu-pic svg{width:24px;height:24px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.eu-f{display:grid;gap:6px;min-width:0}
.eu-f b{font-size:13px;font-weight:600;color:var(--eu-soft);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.eu .eu-f input{width:100%;min-width:0;box-sizing:border-box;margin:0;padding:8px 11px;border:1px solid var(--line);border-radius:10px;background:var(--eu-bg);color:inherit;font:inherit;font-size:16px}
.eu-say{margin:0;font-size:13px;color:var(--eu-soft);overflow-wrap:anywhere}.eu-say:empty{display:none}
.eu-item.ok .eu-say{color:var(--good)}.eu-item.bad .eu-say{color:var(--bad)}
.eu .eu-x{align-self:start;width:32px;height:32px;min-height:0;padding:0;border:0;border-radius:50%;background:none;color:var(--eu-soft);font-size:17px;cursor:pointer}
.eu-all{display:grid;grid-template-columns:auto 1fr;gap:2px 10px;align-items:center;padding:4px 2px;font-weight:600;cursor:pointer}
.eu-all input{width:18px;height:18px;margin:0;accent-color:var(--eu-key)}
.eu-all small{grid-column:2;font-weight:400;font-size:13px;color:var(--eu-soft)}
.eu-foot{display:flex;justify-content:flex-end;gap:10px;padding:14px 22px 18px}
.eu .eu-foot button{min-height:44px;padding:0 22px;border:0;border-radius:14px;background:var(--sunk);color:inherit;font:inherit;font-weight:700;cursor:pointer}
.eu .eu-foot .eu-go{background:var(--eu-key);color:var(--eu-key-ink)}
.eu button:disabled,.eu input:disabled{opacity:.6;cursor:default}
.eu button:focus-visible,.eu input:focus-visible{outline:3px solid var(--eu-key);outline-offset:2px}
@media (max-width:480px){.eu-item{grid-template-columns:68px minmax(0,1fr) auto;gap:10px;padding:10px}.eu .eu-pic{width:68px;height:68px}.eu-foot button{flex:1}}`;

const PICTURE = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="1.6"/><path d="m4 18 5-5 3.5 3.5L16 13l4 4"/></svg>';
const sizeOf = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.ceil((n || 0) / 1024)} KB`);
const el = (tag, cls, text) => Object.assign(document.createElement(tag), cls ? { className: cls } : {}, text == null ? {} : { textContent: text });

/** Whether a file has a place here: "music", "app" or null. Pure. */
export const kindOf = (name) => (SONG_RE.test(name) ? "music" : FOIL_RE.test(name) ? "app" : null);

export async function smallPicture(file) {
  let bmp;
  try {
    bmp = await createImageBitmap(file);
  } catch {
    return file; // the server may still know it
  }
  try {
    const k = Math.min(1, PICTURE_PX / Math.max(bmp.width, bmp.height));
    if (k === 1 && file.size < 1048576 && /^image\/(png|jpeg|webp)$/.test(file.type)) return file;
    const c = Object.assign(document.createElement("canvas"), { width: Math.max(1, Math.round(bmp.width * k)), height: Math.max(1, Math.round(bmp.height * k)) });
    const ctx = c.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise((resolve) => c.toBlob(resolve, "image/webp", 0.92));
    return blob ? new File([blob], "picture", { type: blob.type }) : file;
  } finally {
    bmp.close();
  }
}

let style = null;
let open = null;

export function openEsp32Upload({ files = [], kind = null, lang = "en", send, done = () => {} }) {
  if (open) return void open(files); // one window: more files join it
  const w = WORDS[lang] ?? (lang.startsWith("zh") ? WORDS.zh : WORDS.en);
  if (!style) document.head.append((style = el("style", "", CSS)));
  const items = [];
  const urls = [];
  let busy = false, placed = false;

  const box = el("dialog", "eu"), form = el("form"), body = el("div", "eu-body"), head = el("h3", "", w.title);
  head.id = "eu-title";
  box.setAttribute("aria-labelledby", head.id);
  const input = Object.assign(el("input"), { type: "file", multiple: true, hidden: true, accept: [kind === "app" ? "" : "audio/*,.mp3,.flac,.wav,.m4a,.aac,.ogg,.opus", kind === "music" ? "" : ".foil"].filter(Boolean).join(",") });
  const drop = Object.assign(el("button", "eu-drop"), { type: "button" });
  const dropWord = el("b", "", w.drop);
  drop.append(dropWord, el("small", "", kind === "music" ? w.music : kind === "app" ? w.app : w.both));
  const list = el("div"); list.style.cssText = "display:grid;gap:10px";
  const note = el("p", "eu-say"); note.setAttribute("role", "status");
  const all = el("label", "eu-all"), share = Object.assign(el("input"), { type: "checkbox" });
  all.append(share, el("span", "", w.all), el("small", "", w.allHint));
  body.append(drop, input, list, note, all);
  const foot = el("div", "eu-foot"), no = Object.assign(el("button", "", w.cancel), { type: "button" }), go = Object.assign(el("button", "eu-go", w.go), { type: "submit" });
  foot.append(no, go);
  form.append(head, body, foot);
  box.append(form);

  const waiting = () => items.filter((i) => !i.ok);
  function sync() {
    go.disabled = busy || !waiting().length;
    go.hidden = items.length > 0 && !waiting().length;
    no.disabled = busy; no.textContent = placed ? w.close : w.cancel;
    drop.disabled = busy; share.disabled = busy;
    drop.classList.toggle("has", items.length > 0); dropWord.textContent = items.length ? w.more : w.drop;
    for (const i of items) for (const c of i.controls) c.disabled = busy || Boolean(i.ok);
  }
  function add(more) {
    note.textContent = "";
    for (const file of more) {
      const what = kindOf(file.name);
      if (!what) { note.textContent = w.kind(file.name); continue; }
      list.append(line(file, what));
    }
    sync();
  }
  function line(file, what) {
    const song = what === "music";
    const row = el("div", "eu-item"), pic = Object.assign(el("button", `eu-pic${song ? " song" : ""}`), { type: "button" }), face = el("i");
    face.innerHTML = PICTURE;
    pic.append(face);
    pic.title = song ? w.cover : w.icon; pic.setAttribute("aria-label", `${pic.title}: ${file.name}`);
    const f = el("div", "eu-f");
    const field = (label) => { const i = Object.assign(el("input"), { type: "text", maxLength: 80, autocomplete: "off", placeholder: `${label} · ${w.fromFile}` }); i.setAttribute("aria-label", `${label}: ${file.name}`); return i; };
    const name = field(song ? w.name : w.appName), author = field(song ? w.artist : w.author), say = el("p", "eu-say");
    say.setAttribute("aria-live", "polite");
    f.append(el("b", "", `${file.name} · ${sizeOf(file.size)}`), name, author, say);
    const x = Object.assign(el("button", "eu-x", "✕"), { type: "button" }); x.setAttribute("aria-label", `${w.drop1}: ${file.name}`);
    const item = { file, song, row, say, name, author, picture: null, ok: false, controls: [pic, name, author, x] };
    const paint = async (picked) => {
      if (!picked) return;
      if (picked.type && !picked.type.startsWith("image/")) { say.textContent = w.badPic; return; }
      item.picture = await smallPicture(picked);
      const url = URL.createObjectURL(item.picture); urls.push(url);
      const img = Object.assign(el("img"), { alt: "", src: url });
      img.addEventListener("error", () => { face.innerHTML = PICTURE; item.picture = null; say.textContent = w.badPic; });
      face.replaceChildren(img); say.textContent = "";
    };
    pic.addEventListener("click", () => { const i = Object.assign(el("input"), { type: "file", accept: "image/*" }); i.addEventListener("change", () => paint(i.files[0])); i.click(); });
    // A picture dropped on the line is this song's; anything else is a new file.
    row.addEventListener("dragover", (e) => e.preventDefault());
    row.addEventListener("drop", (e) => { const p = [...e.dataTransfer.files].find((n) => n.type.startsWith("image/")); if (!p || busy || item.ok) return; e.preventDefault(); e.stopPropagation(); paint(p); });
    x.addEventListener("click", () => { items.splice(items.indexOf(item), 1); row.remove(); sync(); });
    row.append(pic, f, x);
    items.push(item);
    return row;
  }

  async function put(item) {
    const { file, row, say } = item;
    row.classList.remove("bad");
    say.textContent = w.sending(0);
    const fail = (text) => { row.classList.add("bad"); say.textContent = text; };
    const sent = await send(file, (n) => { say.textContent = n < file.size ? w.sending(Math.floor((n / file.size) * 100)) : w.work; });
    if (sent.status !== 200) return fail(sent.status === 0 ? w.lost : sent.d?.error || `HTTP ${sent.status}`);
    let picture;
    if (item.picture) {
      const p = await send(item.picture);
      if (p.status !== 200) return fail(p.status === 0 ? w.lost : p.d?.error || `HTTP ${p.status}`);
      picture = p.id;
    }
    say.textContent = w.work;
    let r, d;
    try {
      r = await fetch("/api/esp32/upload", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json", "Accept-Language": lang },
        body: JSON.stringify({ id: sent.id, picture, name: item.name.value, author: item.author.value, shared: share.checked }) });
      d = await r.json().catch(() => ({}));
    } catch { return fail(w.lost); }
    if (r.status !== 201) return fail(d.error || `HTTP ${r.status}`);
    const [p] = d.placed;
    item.ok = placed = true;
    row.classList.add("ok");
    say.textContent = [p.replaced ? w.replaced : p.kind === "music" ? w.song(sizeOf(p.before), sizeOf(p.size)) : w.done, d.shared && !share.checked && !p.replaced ? w.everyone : null].filter(Boolean).join(" · ");
  }
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (busy) return;
    const todo = waiting();
    busy = true; sync();
    for (const i of todo) i.say.textContent = w.wait;
    for (const i of todo) {
      i.row.scrollIntoView({ block: "nearest" });
      await put(i);
    }
    busy = false; sync();
    if (todo.some((i) => i.ok)) done();
  });

  drop.addEventListener("click", () => input.click());
  input.addEventListener("change", () => { const f = [...input.files]; input.value = ""; add(f); });
  box.addEventListener("dragover", (e) => { e.preventDefault(); e.stopPropagation(); drop.classList.add("over"); });
  box.addEventListener("dragleave", (e) => { if (!box.contains(e.relatedTarget)) drop.classList.remove("over"); });
  box.addEventListener("drop", (e) => { e.preventDefault(); e.stopPropagation(); drop.classList.remove("over"); if (!busy) add([...e.dataTransfer.files]); });
  no.addEventListener("click", () => box.close());
  // Closing while a file is on its way would leave nobody to see how it went.
  box.addEventListener("cancel", (e) => { if (busy) e.preventDefault(); });
  const leaving = (e) => { if (busy) e.preventDefault(); };
  addEventListener("beforeunload", leaving);
  box.addEventListener("close", () => { removeEventListener("beforeunload", leaving); for (const u of urls) URL.revokeObjectURL(u); box.remove(); open = null; });
  open = (more) => { if (!busy) add(more); };
  document.body.append(box);
  add(files);
  box.showModal();
}
