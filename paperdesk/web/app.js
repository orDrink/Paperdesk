import { visualBlocks, maskedLatex, canEdit, displayText, inlinePieces, latexText, lineRange } from "./latex.js";
import { insertWriting, splitParagraph } from "./writing.js";
import { createWritingTools } from "./writing-ui.js";
import { parseEquationEdit, parseKeywordsEdit, parseTableEdit } from "./structure-edit.js";
import { createStructureEditor } from "./structure-ui.js";
import { createPreferencesUI } from "./preferences-ui.js";
import { createTemplateUI } from "./templates-ui.js";

const byId = id => document.getElementById(id);
const safe = value => String(value ?? "").replace(/[&<>"']/g, char => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[char]);
const leaf = path => path.split("/").at(-1);
const texFile = path => /\.(?:tex|ltx)$/i.test(path || "");
const token = document.querySelector('meta[name="paperdesk-token"]').content;
const desktopBridge = typeof window.chrome?.webview?.postMessage === "function" ? window.chrome.webview : null;

const glyphs = {
  file:"M13 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z M13 2v7h7 M8 13h8 M8 17h6",
  folder:"M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  book:"M12 6c-3-2-6-2-9-1v14c3-1 6-1 9 1 3-2 6-2 9-1V5c-3-1-6-1-9 1z M12 6v14",
  package:"M3 7l9-5 9 5v10l-9 5-9-5z M3 7l9 5 9-5 M12 12v10 M7.5 4.5l9 5",
  git:"M6 6v12 M18 9a7 7 0 0 1-7 7H6 M6 2a2 2 0 1 0 0 4 2 2 0 1 0 0-4 M6 18a2 2 0 1 0 0 4 2 2 0 1 0 0-4 M18 5a2 2 0 1 0 0 4 2 2 0 1 0 0-4",
  reply:"m9 10-5 4 5 4 M4 14h10a5 5 0 1 0 0-10",
  settings:"M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z M10 2h4l.6 3 2 .9 2.6-1.5 2.4 2.4-1.4 2.7.8 2 3 .5v3.6l-3 .5-.8 2 1.4 2.6-2.4 2.4-2.7-1.4-2 .8-.5 3h-4l-.5-3-2-.8-2.7 1.4-2.4-2.4 1.4-2.6-.8-2-3-.5V12l3-.5.8-2-1.4-2.7 2.4-2.4 2.6 1.5 2-.9z",
  plus:"M12 5v14 M5 12h14", upload:"M12 16V3 M7 8l5-5 5 5 M4 16v4h16v-4",
  download:"M12 3v13 M7 11l5 5 5-5 M4 17v4h16v-4", list:"M8 6h12 M8 12h12 M8 18h12 M4 6h.01 M4 12h.01 M4 18h.01",
  chevrons:"m8 9 4-4 4 4 M8 15l4 4 4-4", down:"m6 9 6 6 6-6", close:"m6 6 12 12 M6 18 18 6",
  type:"M4 19 10 5l6 14 M6 14h8 M18 10h3m-1.5 0v9", code:"m8 6-6 6 6 6 M16 6l6 6-6 6 M14 4l-4 16",
  eye:"M2 12s4-6 10-6 10 6 10 6-4 6-10 6S2 12 2 12z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
  play:"m7 4 13 8-13 8z", save:"M4 3h13l3 3v15H4z M8 3v6h8V3 M8 21v-7h8v7",
  spark:"M12 2c1.1 6 2 7 8 8-6 1-6.9 2-8 8-1-6-2-7-8-8 6-1 7-2 8-8z M20 14v6 m-3-3h6",
  chat:"M21 11.5a8.5 8.5 0 0 1-8.5 8.5H4l1.7-3.5A8.5 8.5 0 1 1 21 11.5z",
  history:"M4 12a8 8 0 1 1 2 5.5 M4 8v4h4 M12 7v5l3 2",
  image:"M3 4h18v16H3z M4 17l5-5 4 4 3-3 5 5 M15 8h.01",
  tag:"M3 4h9l9 9-8 8-10-9z M7 8h.01", check:"m5 12 5 5 9-10", link:"m10 13 4-4 M8 16l-1 1a3 3 0 0 1-4-4l4-4a3 3 0 0 1 4 0 M13 8l1-1a3 3 0 0 1 4 4l-4 4a3 3 0 0 1-4 0",
  pen:"m4 16-1 5 5-1L21 7l-4-4z M14 6l4 4", flag:"M5 22V3 M5 3c5-4 9 4 15 0v11c-6 4-10-4-15 0",
  sync:"M20 10a8 8 0 0 0-14-4L3 9 M3 4v5h5 M4 14a8 8 0 0 0 14 4l3-3 M16 15h5v5",
  search:"M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14z M15 15l6 6",
  paragraph:"M17 4v16 M13 4v16 M20 4H9a5 5 0 0 0 0 10h4",
  heading:"M5 5v14 M15 5v14 M5 12h10 M18 15h3 M18 19h3",
  equation:"M18 4H6l7 8-7 8h12 M7 20h11 M17 7l1-3",
  table:"M3 5h18v14H3z M3 10h18 M3 14h18 M10 5v14",
  quote:"M4 7h6v6H4z M14 7h6v6h-6z M10 13c0 3-2 4-4 4 M20 13c0 3-2 4-4 4",
  more:"M5 12h.01 M12 12h.01 M19 12h.01",
  bold:"M7 4h6a4 4 0 0 1 0 8H7z M7 12h7a4 4 0 0 1 0 8H7z",
  italic:"M12 4h8 M4 20h8 M15 4l-6 16",
};

function icon(name, extra = "") {
  return '<span aria-hidden="true" class="icon '+extra+'"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="'+(glyphs[name] || glyphs.file)+'"/></svg></span>';
}
for (const node of document.querySelectorAll("i[data-icon]")) node.innerHTML = icon(node.dataset.icon);

const tasks = {
  rewrite:["pen","英文润色"], translate:["type","学术翻译"], draft:["file","起草段落"],
  review:["search","审阅文稿"], cover_letter:["file","Cover Letter"], highlights:["list","Highlights"],
  reply:["reply","逐条回复"], custom:["spark","自定义"],
};
const letterPaths = {cover:"submission/cover-letter.tex",reply:"revision/reply.tex"};
const materials = [
  [letterPaths.cover,"Cover Letter"], ["submission/highlights.md","Highlights"],
  ["submission/checklist.md","投稿检查清单"], ["revision/reviewer-comments.md","审稿意见原文"], [letterPaths.reply,"逐条回复"],
];
const packageOptions = [
  ["source","LaTeX 源码"],["figures","独立图件"],["tables","独立表格"],["supplement","补充材料"],
  ["cover","Cover Letter"],["highlights","Highlights"],["reply","逐条回复"],
  ["clean_pdf","干净版 PDF"],["marked_pdf","标记版 PDF"],["revision_diff","源码差异"],
];

const state = {
  projects:[], project:null, files:[], docs:new Map(), path:null, tabs:[], collapsed:new Set(["submission","revision"]),
  stage:"write", mode:"visual", side:"agent", git:null, comments:[], revisions:[], blocks:[], saveTimers:new Map(),
  config:null, model:null, preferences:null, engines:{engines:[]}, task:"rewrite", prompt:"", scope:"none", selection:null,
  suggestion:null, requestPending:false, agentError:"", compiled:{}, pendingCompile:false, diff:null,
  pdfVariant:"clean", pdfTarget:null, manuscriptLinks:null,
  packageSubmit:new Set(["source","figures","tables","cover","highlights"]), packageRevise:new Set(["source","reply","revision_diff"]),
  extraSubmit:new Set(), extraRevise:new Set(),
};

let toastTimer;
function toast(message, error = false) {
  const box = byId("toast");
  box.textContent = message;
  box.className = error ? "visible error" : "visible";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.className = "", error ? 7000 : 3600);
}
async function api(route, method = "GET", data) {
  const response = await fetch("/api/" + route, {
    method, headers: method === "GET" ? {} : {"Content-Type":"application/json","X-Paperdesk-Token":token},
    body: method === "GET" ? undefined : JSON.stringify(data || {}),
  });
  const json = response.headers.get("Content-Type")?.startsWith("application/json");
  if (!response.ok) throw new Error(json ? (await response.json()).error : "请求失败（" + response.status + "）");
  return json ? response.json() : response;
}
const itemRoute = (path = "") => "projects/" + encodeURIComponent(state.project.id) + (path ? "/" + path : "");
const param = value => encodeURIComponent(value);
const current = () => state.docs.get(state.path);
const getFile = path => state.files.find(file => file.path === path);
const mainEntry = () => state.project?.entry || "main.tex";
const standalone = text => /\\begin\s*\{\s*document\s*\}/.test(maskedLatex(text || ""));
const compileTarget = () => texFile(state.path) && standalone(current()?.text) ? state.path : mainEntry();
const buildKey = (variant,target) => variant+":"+target;
const buildResult = (variant,target = mainEntry()) => state.compiled[buildKey(variant,target)];
const rawURL = (path, download = false) => "/api/" + itemRoute("raw") + "?path=" + param(path) + (download ? "&download=1" : "");
const date = value => value ? new Intl.DateTimeFormat("zh-CN", {month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"}).format(new Date(value)) : "";
const shortStatus = entry => (entry?.status || "").trim().replace("??","U");

function renderTree() {
  byId("projectName").textContent = state.project?.name || "选择项目";
  byId("projectMeta").textContent = state.project ? (state.git?.remote ? "Git 远程协作" : "LaTeX 项目 · 本地") : "本地工作区";
  byId("newFile").disabled = byId("uploadFile").disabled = !state.project;
  const tree = new Map();
  for (const file of state.files) {
    const parts = file.path.split("/");
    let branch = tree;
    for (const [index, name] of parts.entries()) {
      const full = parts.slice(0,index+1).join("/");
      if (!branch.has(name)) branch.set(name, {name, full, children:new Map(), file:index === parts.length-1 ? file : null});
      branch = branch.get(name).children;
    }
  }
  const order = node => node.full === state.project?.entry ? 0 : node.children.size ? 2 : 1;
  function rows(branch, level) {
    return Array.from(branch.values()).sort((a,b) => order(a)-order(b) || a.name.localeCompare(b.name)).map(node => {
      const directory = node.children.size > 0;
      const folded = state.collapsed.has(node.full);
      const change = state.git?.changes?.find(entry => entry.path === node.full);
      const glyph = directory ? "folder" : node.file?.type === "asset" ? "image" : /\.bib$/.test(node.full) ? "book" : "file";
      const tone = directory ? "" : node.file?.type === "asset" ? "asset" : /\.bib$/.test(node.full) ? "bib" : "tex";
      return '<button class="tree-row level-'+Math.min(level,4)+(state.path === node.full ? " active" : "")+'" data-'+(directory?"folder":"file")+'="'+safe(node.full)+'" title="'+safe(node.full)+'"'+(directory?' aria-expanded="'+!folded+'"':"")+'>' +
        (directory ? icon("down","tree-toggle") : "") + icon(glyph,tone) + '<span class="tree-name">'+safe(node.name)+'</span>'+
        (change ? '<span class="filemark">'+safe(shortStatus(change))+'</span>' : "")+'</button>'+
        (directory && !folded ? rows(node.children,level+1) : "");
    }).join("");
  }
  byId("tree").innerHTML = rows(tree,0) || '<div class="muted"> 暂无文件</div>';
  renderOutline();
}

function renderOutline() {
  const text = current()?.text;
  const blocks = text && texFile(state.path) ? visualBlocks(text) : [];
  byId("outline").innerHTML = blocks.filter(block => ["section","subsection","subsubsection","abstract"].includes(block.type)).map(block =>
    '<button data-go="'+block.line+'"><span class="outline-symbol">'+(block.type==="section"?"§":block.type==="abstract"?"¶":"·")+'</span><span>'+safe(block.type==="abstract"?"Abstract":displayText(block.content))+'</span></button>'
  ).join("") || '<span class="muted"> 打开 LaTeX 查看大纲</span>';
}
function renderStatus() {
  const branch = state.git?.branch || (state.git?.available === false ? "Git 未安装" : "本地工作区");
  const doc = current();
  document.documentElement.dataset.unsaved = String(Array.from(state.docs.values()).some(item=>item.dirty || item.saving));
  byId("branchLabel").textContent = byId("statusBranch").textContent = branch;
  byId("changeCount").textContent = state.git?.changes?.length || "";
  byId("saveStatus").textContent = doc?.saving ? "保存中…" : doc?.error ? "保存遇到问题" : doc?.dirty ? "有未保存更改" : doc ? "已保存到本地" : "本地工作区";
  byId("cursorStatus").textContent = doc ? doc.text.split("\n").length + " 行" : "";
  byId("engineStatus").textContent = state.project?.engine && state.project.engine !== "auto" ? state.project.engine : "LaTeX";
  byId("commentCount").textContent = state.comments.filter(c => !c.resolved).length || "";
  byId("saveFile").disabled = !doc;
}
function renderTabs() {
  const editor = byId("editorTabs");
  const bar = byId("editorToolbar");
  const writing = state.stage === "write";
  bar.parentElement.dataset.view = writing ? "editor" : "workflow";
  editor.hidden = bar.hidden = !writing;
  for (const button of byId("stages").querySelectorAll("button")) {
    const active = button.dataset.stage === state.stage;
    button.classList.toggle("active",active);
    if (active) button.setAttribute("aria-current","page"); else button.removeAttribute("aria-current");
  }
  byId("writingToolbar").hidden = !writing || !texFile(state.path) || !current() || state.mode === "pdf";
  byId("replyToolbar").hidden = state.path !== letterPaths.reply;
  renderWritingPosition();
  if (!writing) return;
  editor.innerHTML = state.tabs.map(path =>
    '<div class="tab '+(state.path===path?"active":"")+'"><button class="tab-file" data-file="'+safe(path)+'" title="'+safe(path)+'">'+
    icon(getFile(path)?.type==="asset"?"image":"file")+'<span>'+safe(leaf(path))+'</span></button>'+
    (state.docs.get(path)?.dirty ? '<span class="unsaved-dot" title="有未保存更改"></span>' : '')+
    '<button class="close-tab" data-close="'+safe(path)+'" aria-label="关闭 '+safe(leaf(path))+'">'+icon("close")+'</button></div>'
  ).join("");
  for (const button of byId("modes").querySelectorAll("button")) {
    const active = button.dataset.mode === state.mode;
    button.classList.toggle("active",active);
    button.setAttribute("aria-pressed",String(active));
    button.disabled = button.dataset.mode === "visual" ? !texFile(state.path) : button.dataset.mode === "source" && !current();
  }
  byId("compileFile").disabled = !state.project || state.pendingCompile;
  byId("compileFile").querySelector(":scope > span").textContent = state.pendingCompile ? "编译中…" : "编译 PDF";
  byId("compileFile").title = state.project ? "编译 "+compileTarget() : "";
}

function showEmpty(glyph, heading, description, controls = "") {
  byId("center").innerHTML = '<section class="empty-view">'+icon(glyph)+'<h1>'+safe(heading)+'</h1><p>'+safe(description)+'</p>'+controls+'</section>';
}
function renderCenter() {
  const center = byId("center");
  if (!state.project) return showEmpty("folder","打开论文工作区","新建稿件，导入期刊模板，或从 GitHub 等 Git 远程仓库获取项目。",'<button class="button primary" data-action="projects">打开项目</button>');
  if (state.stage !== "write") return renderWorkflow();
  if (state.mode === "pdf") return renderPDF();
  if (!state.path) return showEmpty("file","打开论文文件","从左侧选择 LaTeX 文稿、投稿材料或图片。");
  if (!current()) {
    if (/\.(png|jpe?g|gif|webp)$/i.test(state.path)) {
      center.innerHTML = '<img class="asset-image" src="'+rawURL(state.path)+'" alt="'+safe(leaf(state.path))+'">';
    } else if (/\.pdf$/i.test(state.path)) {
      center.innerHTML = '<iframe class="asset-preview" title="'+safe(leaf(state.path))+'" src="'+rawURL(state.path)+'"></iframe>';
    } else {
      showEmpty("image",leaf(state.path),"可下载此素材，或用 LaTeX 命令引用。",'<a class="button secondary" href="'+rawURL(state.path,true)+'">下载文件</a>');
    }
    return;
  }
  if (state.mode === "visual" && texFile(state.path)) renderVisual();
  else renderSource();
}

function renderVisual() {
  const doc = current();
  state.blocks = visualBlocks(doc.text);
  if (state.path === letterPaths.reply) appendLiveBlocks(doc.text);
  if (!state.blocks.length) {
    showEmpty("type","这个文件需要使用源码编辑","可视编辑支持 LaTeX 的标题、摘要、章节和常规段落。",'<button class="button secondary" data-mode="source">打开源码</button>');
    return;
  }
  const blockHtml = state.blocks.map((block,index) => {
    if (block.type === "live-link") return renderLiveBlock(block,index);
    if (block.type === "keywords") return renderKeywords(block,index);
    const prefix = /^\\noindent\b\s*/.exec(block.content)?.[0].length || 0;
    const text = inlinePieces(block.content.slice(prefix)).map(piece => {
      if (!piece.raw) return safe(piece.text);
      if (piece.kind === "math" && parseEquationEdit(piece.raw)) {
        return '<button type="button" class="tex-inline math inline-equation-edit" contenteditable="false" data-tex="'+safe(piece.raw)+
          '" data-inline-equation="'+index+'" data-offset="'+(prefix+piece.start)+'" title="编辑行内公式" aria-label="编辑行内公式 '+safe(piece.text)+'">'+safe(piece.text)+'</button>';
      }
      const tag = {bold:"strong",italic:"em",code:"code"}[piece.kind] || "span";
      return '<'+tag+' class="tex-inline '+piece.kind+'" contenteditable="false" data-tex="'+safe(piece.raw)+'" title="'+safe(piece.raw)+'">'+safe(piece.text)+'</'+tag+'>';
    }).join("");
    const isEditable = canEdit(block);
    const flagged = state.comments.some(c => c.path === state.path && !c.resolved && block.line <= (c.endLine || c.line) && block.line + block.content.split("\n").length - 1 >= c.line);
    const attributes = ' id="block-'+index+'" data-block="'+index+'" data-line="'+block.line+'"'+(isEditable?' contenteditable="plaintext-only" spellcheck="false" role="textbox" aria-label="编辑'+(block.type==="title"?"标题":"正文文本")+'"':'')+' class="'+(isEditable?"edit-block ":"")+(flagged?"has-annotation ":"");
    if (block.type === "figure") {
      const base = state.path.includes("/") ? state.path.slice(0,state.path.lastIndexOf("/")+1) : "";
      const item = [block.image,base+block.image,...[".png",".jpg",".jpeg",".webp",".pdf"].map(ext => block.image+ext)].find(path => path && getFile(path));
      if (item && /\.(png|jpe?g|gif|webp)$/i.test(item)) {
        return '<figure id="block-'+index+'" class="doc-figure"><img src="'+rawURL(item)+'" alt="'+safe(displayText(block.caption || leaf(item)))+'"><figcaption>'+safe(displayText(block.caption || ""))+'</figcaption></figure>';
      }
      return '<pre id="block-'+index+'" class="doc-complex">'+safe(block.content)+'</pre>';
    }
    if (block.type === "complex") return renderComplexBlock(block,index);
    if (block.type === "abstract") return '<section class="doc-abstract"><h2>Abstract</h2><p'+attributes+'">'+text+'</p></section>';
    const kinds = {title:["h1","doc-title"],author:["div","doc-author"],section:["h2",""],subsection:["h3",""],subsubsection:["h4",""],paragraph:["p",""]};
    const [tag, css] = kinds[block.type];
    return '<'+tag+attributes+css+'">'+text+'</'+tag+'>';
  });
  byId("center").innerHTML = '<article class="document" aria-label="'+safe(leaf(state.path))+'"><div class="paper-body">'+blockHtml.join("")+'</div></article>';
}

function blockTarget(block) {
  const start = block.outerStart ?? block.start;
  const end = block.outerEnd ?? block.end;
  return {start,end,raw:current().text.slice(start,end)};
}
function appendLiveBlocks(source) {
  for (const match of source.matchAll(/^[ \t]*%[ \t]+paperdesk:(quote|figure|bibliography)(?:[ \t]+([^\s]+))?[ \t]*$/gm)) {
    const start = match.index;
    const end = start+match[0].length;
    state.blocks.push({
      type:"live-link",kind:match[1],ref:match[2],start,end,outerStart:start,outerEnd:end,
      line:source.slice(0,start).split("\n").length,content:match[0],
    });
  }
  state.blocks.sort((left,right)=>left.outerStart-right.outerStart);
}
function renderLiveBlock(block,index) {
  const libraries = state.manuscriptLinks;
  const sourceButton = sourceBlockButton(index);
  const remove = block.kind !== "bibliography" ? '<button type="button" class="button plain small-button" data-remove-live="'+index+'">移除引用</button>' : "";
  let label = "同步参考文献", payload = '<p class="form-note">编译回复信时读取正文使用的参考文献。</p>';
  if (block.kind !== "bibliography") {
    const excerpt = block.kind === "quote";
    const found = (excerpt ? libraries?.excerpts : libraries?.figures)?.find(item=>item.id===block.ref);
    label = excerpt ? "正文节选" : "正文图件";
    if (found) {
      const location = '<button type="button" class="button plain small-button" data-live-path="'+safe(found.path)+'" data-live-line="'+safe(found.line)+'">'+
        icon("link")+safe(leaf(found.path))+' · '+safe(found.line)+' 行</button>';
      const image = found.image && getFile(found.image) && /\.(png|jpe?g|webp|gif)$/i.test(found.image) ? '<img src="'+rawURL(found.image)+'" alt="'+safe(found.caption || "")+'">' : "";
      payload = (excerpt ? '<blockquote class="letter-quote">'+safe(displayText(found.text))+'</blockquote>' :
        '<figure class="doc-figure">'+image+'<figcaption>'+safe(displayText(found.caption || found.label))+'</figcaption></figure>')+location;
    } else {
      payload = '<p class="form-note">'+(libraries ? "正文中暂时找不到该引用。检查原文锚点或图标签后再编译。" : "引用内容在编译时从正文读取。")+'</p>';
    }
  }
  return '<section class="doc-complex doc-structured live-reference" id="block-'+index+'"><div class="doc-block-header"><span>'+
    icon("link")+label+'</span><div class="doc-block-actions">'+sourceButton+remove+'</div></div><div class="live-reference-body">'+payload+'</div></section>';
}
function editBlockButton(kind,index,label) {
  return '<button class="button secondary small-button" data-edit-kind="'+kind+'" data-edit-block="'+index+'">'+icon("pen")+label+'</button>';
}
function sourceBlockButton(index) {
  return '<button class="button plain small-button" data-source-block="'+index+'">'+icon("code")+'定位源码</button>';
}
function renderKeywords(block,index) {
  const parsed = parseKeywordsEdit(blockTarget(block).raw);
  const text = parsed?.simple ? parsed.items.join(" · ") : displayText(block.content).replace(/\\(?:sep|and)\b\s*/g," · ");
  return '<section id="block-'+index+'" class="doc-keywords"><div class="doc-keywords-copy"><strong>'+safe(block.keywordLabel || "Keywords")+
    '</strong><p>'+safe(text)+'</p></div>'+(parsed ? editBlockButton("keywords",index,"编辑关键词") : sourceBlockButton(index))+'</section>';
}

function renderComplexBlock(block,index) {
  const source = block.content;
  const environment = block.environment || /^\\begin\s*\{([^}]+)\}/.exec(source)?.[1];
  if (["quote","quotation"].includes(environment)) {
    const raw = source.replace(/^\\begin\s*\{[^}]+\}|\\end\s*\{[^}]+\}$/g,"").trim();
    return '<blockquote id="block-'+index+'" class="letter-quote">'+safe(displayText(raw))+'</blockquote>';
  }
  const heading = /^(displaymath|equation|align|alignat|flalign|gather|multline|eqnarray)\*?$/.test(environment || "") ? "公式" :
    /^(table|tabular|tabularx|longtable)\*?$/.test(environment || "") ? "表格" :
    /^(itemize|enumerate)$/.test(environment || "") ? "列表" : null;
  if (!heading) return '<pre id="block-'+index+'" class="doc-complex">'+safe(source)+'</pre>';
  const parsedTable = heading === "表格" ? parseTableEdit(source) : null;
  const parsedEquation = heading === "公式" ? parseEquationEdit(source) : null;
  const toolbar = '<div class="doc-block-header"><span>'+heading+'</span><div class="doc-block-actions">'+
    (parsedTable ? editBlockButton("table",index,"编辑表格") : parsedEquation ? editBlockButton("equation",index,"编辑公式") : "")+
    sourceBlockButton(index)+'</div></div>';
  let content;
  if (heading === "列表") {
    const tag = environment === "enumerate" ? "ol" : "ul";
    const entries = source.replace(/\\end\s*\{[^}]+\}\s*$/,"").split(/\\item\b/).slice(1);
    content = "<"+tag+">"+entries.map(item => "<li>"+safe(displayText(item.trim()))+"</li>").join("")+"</"+tag+">";
  } else if (heading === "表格") {
    content = parsedTable?.rows.length ? '<div class="doc-table-scroll"><table>'+(parsedTable.caption?'<caption>'+safe(displayText(parsedTable.caption))+'</caption>':"")+
      parsedTable.rows.map((row,num) => '<tr>'+row.map(value => {
        const tag = num===0 ? "th" : "td";
        return "<"+tag+">"+inlinePieces(value).map(piece=>safe(piece.text)).join("")+"</"+tag+">";
      }).join("")+"</tr>").join("")+'</table></div>' : '<pre>'+safe(source)+'</pre>';
  } else {
    const math = parsedEquation?.math ?? source;
    content = '<pre class="doc-equation">'+safe(math)+'</pre>';
  }
  return '<section id="block-'+index+'" class="doc-complex doc-structured">'+toolbar+content+'</section>';
}
function renderSource() {
  const doc = current();
  byId("center").innerHTML = '<div class="source-shell">'+
    '<div class="source-body"><pre class="gutter" aria-hidden="true"></pre><textarea id="source" wrap="off" spellcheck="false" aria-label="文稿源码"></textarea></div></div>';
  const input = byId("source");
  input.value = doc.text;
  updateGutter();
  input.addEventListener("scroll", () => input.previousElementSibling.scrollTop = input.scrollTop);
}
function updateGutter() {
  const input = byId("source");
  if (!input) return;
  const gutter = input.previousElementSibling;
  gutter.textContent = Array.from({ length:input.value.split("\n").length }, (_, index) => index+1).join("\n");
  gutter.scrollTop = input.scrollTop;
}

function renderPDF() {
  const variant = state.pdfVariant;
  const target = state.pdfTarget || compileTarget();
  const result = buildResult(variant,target);
  const path = "/api/"+itemRoute("pdf")+"?variant="+variant+"&amp;target="+param(target);
  if (result?.ok) {
    byId("center").innerHTML = '<div class="compiled-preview"><div class="pdf-document-bar"><span>'+icon("file")+safe(leaf(target))+'</span>'+
      '<a class="button secondary small-button" href="'+path+'&amp;download=1">'+icon("download")+'下载 PDF</a></div>'+
      '<iframe class="asset-preview" title="'+(variant==="clean"?"干净版 PDF":"标记版 PDF")+'" src="'+path+'&amp;updated='+(result.at || 0)+'"></iframe></div>';
    return;
  }
  const control = '<button class="button primary" data-compile-target="'+safe(target)+'" data-compile-variant="'+variant+'">'+icon("play")+(variant==="clean"?"编译 PDF":"生成标记版 PDF")+'</button>';
  if (result && !result.ok) {
    showEmpty("eye", leaf(target)+" · PDF 尚未就绪", result.message || result.reason || "请检查 LaTeX 源码和本机编译环境。", control +
      (result.log ? '<pre class="compile-log">'+safe(result.log)+'</pre>' : ""));
    return;
  }
  showEmpty("eye","查看排版 PDF",leaf(target),control);
}

function refreshAll() {
  renderTree();
  renderTabs();
  renderCenter();
  renderSide();
  renderStatus();
}
function renderSide() {
  for (const button of byId("sideTabs").querySelectorAll("button")) button.classList.toggle("active",button.dataset.side === state.side);
  const panel = byId("sideBody");
  if (state.side === "agent") {
    const config = state.model || {provider:"demo"};
    const provider = {demo:"本地演示",api:config.model || "兼容模型 API",codex:"Codex CLI"}[config.provider];
    const scopeContext = state.scope === "file" ? (current()?.text || "") : state.scope === "selection" ? state.selection?.text || "" : "";
    const fields = Object.entries(tasks).map(([key,[glyph,label]]) =>
      '<button class="'+(state.task===key?"active":"")+'" data-task="'+key+'" aria-pressed="'+(state.task===key)+'">'+icon(glyph)+label+'</button>'
    ).join("");
    panel.innerHTML =
      '<div class="agent-header"><span class="agent-logo">'+icon("spark")+'</span><div><strong>写作助手</strong><small>'+safe(provider)+'</small></div><button class="button plain small-button" data-action="agent-settings" title="Agent 配置">'+icon("settings")+'配置</button></div>'+
      '<span class="form-label">写作任务</span><div class="agent-tools">'+fields+'</div>'+
      '<label class="form-label" for="scope">发送上下文</label><select id="scope" class="field"><option value="none">仅发送提示词</option><option value="selection">选中的文字</option><option value="file">当前文件全文</option></select>'+
      '<div class="agent-context"><span class="chip">'+icon(scopeContext?"file":"link")+'<span id="contextHint">'+(scopeContext?safe(leaf(state.path||"当前文稿")+" · "+scopeContext.length+" 字符"):"当前未附带文稿")+'</span></span></div>'+
      '<label class="form-label" for="agentPrompt">给 Agent 的指令</label><textarea class="field" id="agentPrompt" placeholder="例如：润色摘要，让结论与实验结果对应。"></textarea>'+
      '<button class="button primary agent-send" data-action="generate"'+(state.requestPending?" disabled":"")+'>'+icon("spark")+(state.requestPending?"生成中…":"生成草稿")+'</button>'+
      (state.agentError?'<p class="inline-error">'+safe(state.agentError)+'</p>':"") +
      (state.suggestion ? '<section class="agent-result"><div class="side-heading"><h2>草稿</h2><span class="pill">'+safe(state.suggestion.model || provider)+'</span></div>'+
        '<textarea id="agentOutput" class="field agent-output" aria-label="可编辑的 AI 草稿"></textarea><div class="actions-row">'+
        '<button class="button secondary small-button" data-action="copy-output">'+icon("file")+'复制</button>'+
        '<button class="button secondary small-button" data-action="insert-output"'+(!current()?" disabled":"")+'>插入文稿</button>'+
        '<button class="button plain small-button" data-action="save-suggestion"'+(!current()?" disabled":"")+'>作为修订建议</button></div></section>' : "");
    byId("scope").value = state.scope;
    byId("agentPrompt").value = state.prompt;
    if (state.suggestion) byId("agentOutput").value = state.suggestion.text;
  } else if (state.side === "comments") {
    const comments = state.comments.toSorted((a,b) => Number(a.resolved) - Number(b.resolved));
    panel.innerHTML = '<div class="side-heading"><h2>文稿批注</h2><button class="button secondary small-button" data-action="new-comment"'+(!current()?" disabled":"")+'>'+icon("plus")+'批注</button></div>'+
      '<p class="form-note">批注、标记和处理状态随项目提交与推送。</p>'+
      (comments.length ? comments.map(c => '<article class="comment '+(c.resolved?"resolved":"")+'"><strong>'+safe(c.author || "合作者")+'</strong> '+
        '<span class="pill">'+(c.kind==="mark"?"标记":"批注")+'</span>'+(c.updatedAt?' <span class="pill">已编辑</span>':"")+'<p class="muted">'+safe(leaf(c.path))+' · 第 '+safe(c.line)+' 行</p>'+
        (c.quote ? '<blockquote>'+safe(c.quote)+'</blockquote>' : '')+'<p>'+safe(c.body)+'</p><div class="actions-row">'+
        '<button class="button plain small-button" data-comment-go="'+safe(c.id)+'">定位</button><button class="button plain small-button" data-comment-edit="'+safe(c.id)+'">编辑</button>'+
        '<button class="button secondary small-button" data-comment-toggle="'+safe(c.id)+'">'+(c.resolved?"重新打开":"解决")+'</button></div></article>'
      ).join("") : '<p class="muted">选中正文或源码即可添加批注和标记。</p>');
  } else {
    panel.innerHTML = '<div class="side-heading"><h2>提交历史</h2><button class="button secondary small-button" data-stage="review">'+icon("git")+'版本管理</button></div>'+
      (state.git?.commits?.map(c => '<article class="commit"><strong>'+safe(c.subject)+'</strong><p class="muted">'+safe(c.short)+' · '+safe(c.author)+' · '+safe(date(c.date))+'</p>'+
        '<div class="actions-row"><button class="button secondary small-button" data-commit-show="'+safe(c.id)+'">查看提交</button>'+
        '<button class="button plain small-button" data-commit-diff="'+safe(c.id)+'">与当前稿对比</button></div></article>').join("") || '<p class="muted">暂无提交记录。</p>')+
      (state.git?.hasMore?'<button class="button secondary" data-action="older-commits">加载更早的提交</button>':"");
  }
}

function templateEntry(path) {
  const existing = getFile(path);
  const caption = materials.find(item => item[0] === path)[1];
  return '<div class="file-option"><span>'+icon("file")+' '+safe(caption)+'</span><div class="material-actions"><button class="button secondary small-button" data-material="'+safe(path)+'">'+(existing?"编辑":"生成")+'</button>'+
    (existing && texFile(path)?'<button class="button plain small-button" data-material-compile="'+safe(path)+'">'+icon("play")+'编译</button>':"")+'</div></div>';
}
function supplementPanel() {
  const entries = state.files.filter(file=>/^(?:supplement|supplementary|supporting-information)\//i.test(file.path));
  return '<section class="workflow-card"><div class="side-heading"><h2>补充材料</h2><button class="button secondary small-button" data-action="new-latex">'+icon("plus")+'新建 LaTeX</button></div>'+
    '<p class="form-note">可新建独立的补充文档或 LaTeX 小节。将随稿图表和数据放在 supplement/。</p>'+
    entries.map(file=>'<div class="file-option"><span>'+icon("file")+safe(file.path)+'</span><button class="button plain small-button" data-file="'+safe(file.path)+'">打开</button></div>').join("")+'</section>';
}
function packPanel(revision) {
  const picks = revision ? state.packageRevise : state.packageSubmit;
  const extra = revision ? state.extraRevise : state.extraSubmit;
  const standaloneOptions = state.files.filter(file=>texFile(file.path) && file.path!==mainEntry() &&
    !Object.values(letterPaths).includes(file.path) && !/^(?:supplement|supplementary|supporting-information)\//i.test(file.path));
  return '<section class="workflow-card"><h2>打包下载</h2><div class="check-grid">'+packageOptions.map(([key,label]) =>
    '<label><input type="checkbox" data-package="'+key+'"'+(picks.has(key)?" checked":"")+'>'+safe(label)+'</label>'
  ).join("")+'</div>'+(standaloneOptions.length?'<details class="extra-materials"><summary>另选项目中的 LaTeX 文件</summary><div class="check-grid">'+
    standaloneOptions.map(file=>'<label><input type="checkbox" data-extra-material="'+safe(file.path)+'"'+(extra.has(file.path)?" checked":"")+'>'+safe(file.path)+'</label>').join("")+'</div></details>':"")+
    '<p class="form-note">ZIP 附带文件清单，记录选定材料、缺项和文件校验值。</p><button class="button primary" data-action="package">'+icon("download")+'下载 ZIP</button></section>';
}
function syncStatusMarkup() {
  if (!state.git?.initialized) return '<span class="pill">尚未初始化 Git</span>';
  if (!state.git.remote) return '<span class="pill">本地仓库</span>';
  if (state.git.ahead == null || state.git.behind == null) return '<span class="pill">尚无已获取的远程分支状态</span>';
  const {ahead,behind} = state.git;
  return '<span class="pill">'+(ahead || behind ?
    (ahead ? ahead+" 个提交待推送" : "")+(ahead && behind ? " · " : "")+(behind ? behind+" 个已知远程提交待拉取" : "") :
    "与上次获取的远程版本一致")+'</span>';
}

function gitChangeLabel(path) {
  return {".paperdesk/review.json":"批注、修订建议和返修基线",".paperdesk/project.json":"论文项目设置"}[path] || path;
}

function renderWorkflow() {
  const center = byId("center");
  let inside;
  if (state.stage === "review") {
    const options = state.git?.commits?.map(c => '<option value="'+safe(c.id)+'">'+safe(c.short+" · "+c.subject)+'</option>').join("") || "";
    const files = state.files.filter(f => f.type === "text");
    const changes = state.git?.changes || [];
    const suggestions = state.revisions;
    inside = '<h1>版本与修订</h1><p class="muted">同一分支交接时，先拉取合作者的提交，编辑后提交并推送。</p><div class="workflow-grid">'+
      '<section class="workflow-card"><h2>工作区修改 <span class="pill">'+changes.length+'</span></h2>'+
      (changes.length ? changes.map(c => '<div class="file-option"><span title="'+safe(c.path)+'">'+safe(gitChangeLabel(c.path))+'</span><span class="pill">'+safe(shortStatus(c))+'</span></div>').join("") : '<p class="muted">没有待提交的修改。</p>')+
      '<p class="form-note">本轮批注、标记、修订建议及其处理结果可随正文一起提交。</p>'+
      (state.git?.initialized ? '<button class="button primary" data-action="git-commit">'+icon("check")+'提交修改</button>' :
        '<button class="button primary" data-action="git-init"'+(state.git?.available?"":" disabled")+'>'+icon("git")+'初始化 Git</button>')+'</section>'+
      '<section class="workflow-card"><div class="side-heading"><h2>远程同步</h2><button class="button plain small-button" data-action="github-settings">'+icon("settings")+'GitHub 账户</button></div><p class="muted">'+safe(state.git?.remote || "尚未设置 origin，可使用 GitHub 私有仓库地址。")+'</p><div class="actions-row">'+
      '<button class="button secondary" data-action="git-remote">'+icon("link")+'远程仓库</button>'+
      '<button class="button secondary" data-action="git-pull"'+(state.git?.remote?"":" disabled")+'>拉取</button><button class="button secondary" data-action="git-push"'+(state.git?.remote?"":" disabled")+'>推送</button></div>'+
      '<div class="handoff-status">'+syncStatusMarkup()+'</div><p class="form-note">推送发送已提交的版本。合作者拉取后，在右侧「版本」和「批注」查看更新。</p></section>'+
      '<section class="workflow-card wide"><h2>修订模式</h2><div class="field-row"><select id="diffPath" class="field" aria-label="比较文件">'+files.map(f =>
        '<option value="'+safe(f.path)+'">'+safe(f.path)+'</option>'
      ).join("")+'</select><select id="diffBase" class="field" aria-label="比较基线"><option value="HEAD">最近提交（HEAD）</option>'+
      (state.project.baseline?'<option value="baseline">返修基线</option>':"")+options+'</select><button class="button secondary" data-action="diff">'+icon("eye")+'比较</button></div>'+
      (state.diff ? '<pre class="file-diff">'+renderDiff(state.diff.diff)+'</pre>' : '')+'</section>'+
      '<section class="workflow-card wide"><div class="side-heading"><h2>修订建议</h2><button class="button secondary small-button" data-action="new-revision"'+(!current()?" disabled":"")+'>'+icon("plus")+'新增建议</button></div>'+
      (suggestions.length ? suggestions.map(renderRevision).join("") : '<p class="muted">在源码或可视正文中选中文字，为合作者留下可接受或拒绝的替换建议。</p>')+'</section></div>';
  } else if (state.stage === "submit") {
    inside = '<h1>投稿材料</h1><p class="muted">根据目标期刊的作者指南整理稿件、源文件和随稿材料。</p><div class="workflow-grid">'+
      '<section class="workflow-card"><h2>随稿材料</h2>'+materials.slice(0,3).map(([path]) => templateEntry(path)).join("")+
      '<div class="actions-row"><button class="button secondary small-button" data-action="agent-cover_letter">'+icon("spark")+'起草投稿信</button><button class="button secondary small-button" data-action="agent-highlights">'+icon("spark")+'起草 Highlights</button></div></section>'+
      packPanel(false)+supplementPanel()+'</div>';
  } else {
    inside = '<h1>返修与回信</h1><p class="muted">用原投稿提交作为对照，逐条回复审稿意见，导出带标记的返修稿。</p><div class="workflow-grid">'+
      '<section class="workflow-card"><h2>审稿意见与回复</h2>'+materials.slice(3).map(([path]) => templateEntry(path)).join("")+
      '<p class="form-note">默认按项目批注生成逐条意见，回复信内可联动引用正文、图件和参考文献。</p>'+
      '<div class="actions-row"><button class="button secondary small-button" data-action="agent-reply">'+icon("spark")+'起草逐条回复</button></div></section>'+
      '<section class="workflow-card"><h2>返修基线与标记</h2><p class="muted">'+(state.project.baseline ? '当前基线 · '+safe(state.project.baseline.slice(0,12)) : "请选择原投稿对应的提交。")+'</p><div class="actions-row">'+
      '<button class="button secondary" data-action="baseline">'+icon("git")+'选择基线</button><button class="button secondary" data-action="compile-marked"'+(state.pendingCompile?" disabled":"")+'>'+icon("play")+'生成标记稿</button></div>'+
      (buildResult("marked") ? '<p class="muted">'+safe(buildResult("marked").method==="appendix"?"已生成含源码差异附录的 PDF":buildResult("marked").ok?"标记版 PDF 已生成":buildResult("marked").status)+'</p>' : '')+'</section>'+
      packPanel(true)+supplementPanel()+'</div>';
  }
  center.innerHTML = '<div class="workflow">'+inside+'</div>';
  if (byId("diffPath")) {
    byId("diffPath").value = state.diff?.path || state.path || state.project.entry;
    if (!byId("diffPath").value && byId("diffPath").options.length) byId("diffPath").selectedIndex = 0;
    byId("diffBase").value = state.diff?.requestedBase || "HEAD";
  }
}

function renderRevision(revision) {
  const status = {pending:"待审",open:"待审",accepted:"已接受",rejected:"已拒绝"}[revision.status] || "待审";
  const pending = !["accepted","rejected"].includes(revision.status);
  return '<article class="comment"><strong>'+safe(revision.author || "合作者")+'</strong> <span class="pill">'+status+'</span><p class="muted">'+safe(revision.path)+' · 第 '+safe(revision.line)+' 行</p>'+
    '<pre class="file-diff"><span class="diff-line diff-remove">'+safe(revision.original)+'</span><span class="diff-line diff-add">'+safe(revision.replacement)+'</span></pre>'+
    (revision.body ? '<p>'+safe(revision.body)+'</p>' : '')+
    (pending ? '<div class="actions-row"><button class="button secondary small-button" data-revision="'+safe(revision.id)+'" data-decision="accept">接受替换</button><button class="button plain small-button" data-revision="'+safe(revision.id)+'" data-decision="reject">拒绝</button></div>' : '')+'</article>';
}
function renderDiff(diff) {
  return diff ? String(diff).split("\n").map(line => {
    const css = line.startsWith("@") || /^[-+]{3}/.test(line) ? " diff-info" : line.startsWith("+") ? " diff-add" : line.startsWith("-") ? " diff-remove" : "";
    return '<span class="diff-line'+css+'">'+safe(line || " ")+'</span>';
  }).join("") : "该文件没有差异。";
}

async function loadProject(id) {
  await flushSaves();
  const project = await api("projects/"+param(id));
  Object.assign(state,{project:project.project,files:project.files,docs:new Map(),path:null,tabs:[],selection:null,git:null,comments:[],revisions:[],stage:"write",mode:"visual",diff:null,compiled:{},pdfVariant:"clean",pdfTarget:null,manuscriptLinks:null,extraSubmit:new Set(),extraRevise:new Set(),suggestion:null});
  localStorage.setItem("paperdesk.project",id);
  await refreshProject();
  if (state.project.entry && getFile(state.project.entry)) await openFile(state.project.entry);
  else if (state.files.length) await openFile(state.files[0].path);
  else refreshAll();
}
async function refreshProject() {
  if (!state.project) return;
  const id = state.project.id;
  const [project,git,annotations,revisions] = await Promise.all([
    api(itemRoute()),api(itemRoute("git")),api(itemRoute("comments")),api(itemRoute("revisions")),
  ]);
  if (state.project?.id !== id) return;
  state.project = project.project;
  state.files = project.files;
  state.git = git;
  state.comments = annotations.comments;
  state.revisions = revisions.revisions;
}
async function openFile(path, options = {}) {
  const file = getFile(path);
  if (!file) return;
  if (state.path !== path) state.selection = null;
  state.path = path;
  state.stage = "write";
  if (!state.tabs.includes(path)) state.tabs.push(path);
  if (file.type === "text" && !state.docs.has(path)) {
    const response = await api(itemRoute("file")+"?path="+param(path));
    state.docs.set(path,{...response,dirty:false});
  }
  state.mode = options.mode || state.docs.get(path)?.view || (texFile(path) ? state.preferences?.editor.defaultView || "visual" : "source");
  if (file.type === "asset") state.mode = "asset";
  if (path === letterPaths.reply) {
    try { await loadManuscriptLinks(); } catch { state.manuscriptLinks = null; }
  }
  refreshAll();
}
async function refreshAfterSave() {
  const scroll = byId("center").scrollTop;
  await refreshProject();
  renderTree();
  renderTabs();
  renderStatus();
  if (state.stage !== "write") renderCenter();
  else byId("center").scrollTop = scroll;
}
function editDoc(text, path = state.path) {
  const doc = state.docs.get(path);
  if (!doc || text === doc.text) return;
  doc.text = text;
  doc.dirty = true;
  doc.error = null;
  clearTimeout(state.saveTimers.get(path));
  if (state.preferences?.editor.autoSave !== false) scheduleSave(path);
  renderStatus();
  renderTabs();
}
function scheduleSave(path) {
  clearTimeout(state.saveTimers.get(path));
  state.saveTimers.set(path,setTimeout(() => safely(() => saveOne(path)),850));
}
async function saveOne(path) {
  const doc = state.docs.get(path);
  if (!doc) return;
  clearTimeout(state.saveTimers.get(path));
  if (doc.inFlight) await doc.inFlight;
  if (!doc.dirty) return;
  const text = doc.text;
  doc.saving = true;
  renderStatus();
  const work = async () => {
    try {
      const result = await api(itemRoute("file"),"PUT",{path,text,version:doc.version});
      doc.version = result.version;
      doc.dirty = doc.text !== text;
      doc.error = null;
    } catch (error) {
      doc.error = error;
      throw error;
    } finally {
      doc.saving = false;
      renderStatus();
    }
  };
  doc.inFlight = work();
  try { await doc.inFlight; } finally { doc.inFlight = null; }
  if (doc.dirty) return saveOne(path);
  await refreshAfterSave();
}
async function flushSaves() {
  for (const [path,doc] of state.docs) if (doc.dirty || doc.inFlight) await saveOne(path);
}
function setStage(stage) {
  state.stage = stage;
  if (stage === "review") state.side = "history";
  if (stage === "submit" || stage === "revise") state.side = "agent";
  refreshAll();
}
function setMode(mode) {
  if (!state.project || (mode === "visual" && !texFile(state.path)) || (mode === "source" && !current())) return;
  state.stage = "write";
  state.mode = mode;
  if (mode==="pdf") {
    state.pdfVariant = "clean";
    state.pdfTarget = compileTarget();
    safely(()=>loadPdfStatus("clean",state.pdfTarget));
  }
  if (current() && ["visual","source"].includes(mode)) current().view = mode;
  renderTabs();
  renderCenter();
}
function gotoLine(line) {
  if (!current()) return;
  const block = state.blocks.findIndex(v => v.line === line);
  if (state.mode === "visual" && block >= 0) {
    byId("block-"+block)?.scrollIntoView({block:"center",behavior:"smooth"});
    return;
  }
  jumpToSource(line);
}

function jumpToSource(line, selection) {
  setMode("source");
  const input = byId("source");
  if (!input) return;
  const range = lineRange(input.value,line);
  input.focus();
  input.setSelectionRange(selection?.start ?? range.start,selection?.end ?? range.end);
  input.scrollTop = Math.max(0,(line-4)*(parseFloat(getComputedStyle(input).lineHeight)||23));
  rememberSelection();
}

function selectSourceBlock(start,end) {
  const line = current().text.slice(0,start).split("\n").length;
  jumpToSource(line,{start,end});
}

function openInlineEquation(button) {
  const block = state.blocks[Number(button.dataset.inlineEquation)];
  if (!block) return;
  const parent = byId("block-"+button.dataset.inlineEquation);
  let offset = Number(button.dataset.offset);
  if (parent?.isContentEditable) {
    const prefix = document.createRange();
    prefix.selectNodeContents(parent);
    prefix.setEndBefore(button);
    offset = visualSource(prefix.cloneContents()).length;
  }
  const raw = button.dataset.tex;
  const start = block.start+offset;
  structureEditor.open("equation",{start,end:start+raw.length,raw});
}

function rememberSelection() {
  const doc = current();
  if (!doc || state.stage !== "write") return;
  let start, end;
  const input = byId("source");
  if (input && document.activeElement === input) {
    start = input.selectionStart;
    end = input.selectionEnd;
  } else {
    const selection = window.getSelection();
    const node = selection?.anchorNode?.parentElement?.closest("[data-block]");
    const focus = selection?.focusNode?.parentElement?.closest("[data-block]");
    if (!node || node !== focus || !selection.rangeCount || !node.isContentEditable) return;
    const block = state.blocks[Number(node.dataset.block)];
    if (!block) return;
    const range = selection.getRangeAt(0);
    const prefix = range.cloneRange();
    prefix.selectNodeContents(node);
    prefix.setEnd(range.startContainer,range.startOffset);
    start = block.start + visualSource(prefix.cloneContents()).length;
    end = start + visualSource(range.cloneContents()).length;
  }
  state.selection = {
    path:state.path,start,end,text:doc.text.slice(start,end),
    line:doc.text.slice(0,start).split("\n").length,
    endLine:doc.text.slice(0,Math.max(start,end-1)).split("\n").length,
  };
  if (state.scope === "selection" && byId("contextHint")) {
    byId("contextHint").textContent = state.selection.text ? leaf(state.path)+" · "+state.selection.text.length+" 字符" : "当前未附带文稿";
  }
  renderWritingPosition();
}

function visualSource(node) {
  if (node.nodeType === Node.TEXT_NODE) return latexText(node.nodeValue);
  if (node.dataset?.tex) return node.dataset.tex;
  if (node.nodeName === "BR") return "\n";
  return Array.from(node.childNodes,child => (child.nodeName === "DIV" && child.previousSibling ? "\n" : "")+visualSource(child)).join("");
}

function renderWritingPosition() {
  const node = byId("insertAnchor");
  const selection = state.selection?.path === state.path ? state.selection : null;
  const label = selection ? (selection.line === selection.endLine ? "第 "+selection.line+" 行" : "第 "+selection.line+"–"+selection.endLine+" 行") : "文稿末尾";
  node.textContent = label;
  node.title = selection ? "插入位置以当前正文选区或光标为准" : "光标未定位时，插入到文稿正文末尾";
}

function captureWritingAnchor() {
  rememberSelection();
  const doc = current();
  if (state.stage !== "write" || !doc || !texFile(state.path) || state.mode === "pdf") throw new Error("请先打开一个 LaTeX 正文或小节文件。");
  return {
    projectId:state.project.id,path:state.path,source:doc.text,mode:state.mode,
    selection:state.selection?.path === state.path ? {...state.selection} : null,
  };
}

function assertWritingAnchor(anchor) {
  if (state.project?.id !== anchor.projectId || state.path !== anchor.path || current()?.text !== anchor.source) {
    throw new Error("文稿或选区已更新。请关闭此窗口并重新打开写作工具。");
  }
}

async function readWritingFile(path, allowNew = false) {
  const doc = state.docs.get(path);
  if (doc) return {path,text:doc.text,version:doc.version};
  if (allowNew && !getFile(path)) return {path,text:""};
  return api(itemRoute("file")+"?path="+param(path));
}

async function readWritingFiles(extension) {
  const files = state.files.filter(file => file.type === "text" && extension.test(file.path));
  return Promise.all(files.map(file => readWritingFile(file.path)));
}

async function uploadWritingAsset(anchor, path, file) {
  assertWritingAnchor(anchor);
  if (file.size > 50*1024*1024) throw new Error("单个图片文件最大为 50 MB。");
  const content = await fileBase64(file);
  assertWritingAnchor(anchor);
  await api(itemRoute("asset"),"POST",{path,content});
}

async function applyWritingChange(anchor, result, related = [], options = {}) {
  assertWritingAnchor(anchor);
  await flushSaves();
  assertWritingAnchor(anchor);
  for (const {previous,text} of related) {
    if (previous.text === text) continue;
    const doc = state.docs.get(previous.path);
    if (doc && doc.text !== previous.text) throw new Error(previous.path+" 已更新，请重新打开写作工具。");
    const saved = await api(itemRoute("file"),"PUT",{path:previous.path,text,version:doc?.version ?? previous.version});
    if (doc) Object.assign(doc,saved,{dirty:false,error:null});
  }
  assertWritingAnchor(anchor);
  if (options.focus === false) {
    await refreshAfterSave();
    return;
  }
  state.selection = null;
  editDoc(result.text);
  await saveOne(anchor.path);
  const land = () => {
    if (state.project?.id === anchor.projectId && state.path === anchor.path && current()?.text === result.text) landWritingChange(anchor,result);
  };
  if (byId("dialog").open) setTimeout(land,0); else land();
  toast("已保存到 "+leaf(anchor.path));
}

function landWritingChange(anchor,result) {
  const line = result.text.slice(0,result.start).split("\n").length;
  if (anchor.mode === "source" || result.openSource) return jumpToSource(line,result);
  state.mode = "visual";
  renderTabs();
  renderCenter();
  const exact = state.blocks.findIndex(block=>result.start === block.outerStart);
  const within = state.blocks.findIndex(block=>result.start >= block.start && result.start <= block.end);
  const hit = exact >= 0 ? exact : within >= 0 ? within : state.blocks.findIndex(block =>
    result.start >= (block.outerStart ?? block.start) && result.start <= (block.outerEnd ?? block.end));
  const block = state.blocks[hit];
  const node = byId("block-"+hit);
  if (!node) return;
  node.scrollIntoView({block:"center"});
  node.classList.add("inserted-highlight");
  setTimeout(() => node.classList.remove("inserted-highlight"),1400);
  if (node.isContentEditable && result.start >= block.start && result.end <= block.end) {
    focusVisualRange(node,result.start-block.start,result.end-block.start);
  }
}

function focusVisualRange(node,start,end) {
  const positions = [[node,0]];
  let offset = 0;
  function visit(element) {
    for (const [index,child] of Array.from(element.childNodes).entries()) {
      if (child.nodeType === Node.TEXT_NODE) {
        for (let j = 0; j < child.length; j++) {
          offset += latexText(child.nodeValue.slice(j,j+1)).length;
          positions[offset] = [child,j+1];
        }
      } else if (child.dataset?.tex || child.nodeName === "BR") {
        offset += child.dataset?.tex?.length ?? 1;
        positions[offset] = [element,index+1];
      } else visit(child);
    }
  }
  visit(node);
  function point(value) {
    let valid = Math.min(value,positions.length-1);
    while (!positions[valid] && valid > 0) valid--;
    return positions[valid];
  }
  const range = document.createRange();
  range.setStart(...point(start));
  range.setEnd(...point(end));
  node.focus({preventScroll:true});
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
  rememberSelection();
}
function showDialog(title, contents) {
  const dialog = byId("dialog");
  dialog.classList.remove("writing-dialog","structure-dialog","preferences-dialog","template-dialog");
  byId("dialogContent").innerHTML = '<header class="dialog-head"><h2 id="dialogTitle">'+safe(title)+'</h2><button class="square" data-dialog-close aria-label="关闭">'+icon("close")+'</button></header>'+contents;
  if (!dialog.open) dialog.showModal();
}
function formDialog(title, markup, submit, handler) {
  showDialog(title,'<form class="dialog-form">'+markup+'<p class="inline-error" hidden></p><div class="actions-row">'+
    '<button class="button plain" data-dialog-close type="button">取消</button><button class="button primary" type="submit">'+safe(submit)+'</button></div></form>');
  const form = byId("dialogContent").querySelector("form");
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const button = form.querySelector('[type="submit"]');
    const error = form.querySelector(".inline-error");
    button.disabled = true;
    error.hidden = true;
    try {
      await handler(Object.fromEntries(new FormData(form)));
      if (form.isConnected) byId("dialog").close();
    } catch (problem) {
      error.textContent = problem.message || "操作失败。";
      error.hidden = false;
    } finally {
      button.disabled = false;
    }
  });
  form.addEventListener("keydown", event => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      if (!form.querySelector('[type="submit"]').disabled) form.requestSubmit();
    }
  });
  return form;
}
function input(name, label, options = {}) {
  return '<label class="form-label" for="field-'+name+'">'+safe(label)+'</label><input class="field" id="field-'+name+'" name="'+name+'" type="'+(options.type || "text")+'" value="'+safe(options.value)+'"'+(options.required?' required':'')+
    (options.placeholder?' placeholder="'+safe(options.placeholder)+'"':'')+(options.accept?' accept="'+safe(options.accept)+'"':'')+' autocomplete="off">';
}
function textarea(name, label, value = "", required = false) {
  return '<label class="form-label" for="field-'+name+'">'+safe(label)+'</label><textarea class="field" id="field-'+name+'" name="'+name+'"'+(required?" required":"")+'>'+safe(value)+'</textarea>';
}
function selectField(name,label,options,selected) {
  return '<label class="form-label" for="field-'+name+'">'+safe(label)+'</label><select class="field" id="field-'+name+'" name="'+name+'">'+options.map(([value,text]) =>
    '<option value="'+safe(value)+'"'+(selected===value?" selected":"")+'>'+safe(text)+'</option>'
  ).join("")+'</select>';
}
function fileBase64(file) {
  return new Promise((resolve,reject) => {
    const reader = new FileReader();
    reader.addEventListener("load",() => resolve(String(reader.result).split(",")[1]));
    reader.addEventListener("error",() => reject(new Error("读取选中的文件失败。")));
    reader.readAsDataURL(file);
  });
}
async function showProjects() {
  state.projects = (await api("projects")).projects;
  const projectRows = state.projects.map(project => '<button class="'+(state.project?.id===project.id?"active":"")+'" data-project="'+safe(project.id)+'">'+icon("folder")+safe(project.name)+'</button>').join("");
  const nativeActions = desktopBridge ? '<div class="native-workspace-actions actions-row">' +
    '<button class="button plain" data-action="switch-workspace">'+icon("folder")+'切换论文工作区</button>'+
    '<button class="button plain" data-action="open-workspace">'+icon("link")+'打开工作区目录</button></div>' : "";
  showDialog("论文项目",'<div class="project-list">'+projectRows+'</div><div class="actions-row">'+
    '<button class="button primary" data-project-kind="blank">'+icon("plus")+'新建项目</button><button class="button secondary" data-action="templates">'+icon("book")+'从模板新建</button>'+
    '<button class="button secondary" data-project-kind="clone">'+icon("git")+'克隆 Git 仓库</button>'+
    (state.project?'<button class="button plain" data-action="project-config">'+icon("settings")+'当前项目设置</button>':'')+'</div>'+nativeActions);
}
function createProject(kind) {
  const label = {blank:"新建 LaTeX 稿件",template:"导入期刊或自定义模板",clone:"克隆 Git 仓库"}[kind];
  formDialog(label,input("name","项目名称",{required:true})+
    (kind==="template"?input("archive","LaTeX 模板 ZIP",{type:"file",required:true,accept:".zip"}):"")+
    (kind==="clone"?input("remote","仓库地址",{required:true,value:state.preferences?.github.remote,placeholder:"https://github.com/组织/仓库.git"}):"")+
    (kind!=="blank"?input("entry","LaTeX 入口文件（可自动识别）",{placeholder:"main.tex"}):""),
    kind==="clone"?"克隆":"创建",async values => {
      const data = {kind,name:values.name,entry:values.entry || undefined,remote:values.remote || undefined};
      if (kind === "template") data.archive = await fileBase64(values.archive);
      const result = await api("projects","POST",data);
      await loadProject(result.project.id);
      toast("项目已打开。");
    });
}
function engineChoices() {
  return [["auto","自动选择"],["pdflatex","pdfLaTeX"],["xelatex","XeLaTeX"],["lualatex","LuaLaTeX"],["tectonic","Tectonic"]]
    .filter(([name]) => name === "auto" || state.engines.engines.some(engine => (engine.name || engine.id || engine) === name) || state.project?.engine === name);
}
function allEngineChoices() {
  const available = new Set((state.engines.engines || []).map(engine=>engine.name || engine.id || engine));
  return [["auto","自动选择"],["pdflatex","pdfLaTeX"],["xelatex","XeLaTeX"],["lualatex","LuaLaTeX"],["tectonic","Tectonic"]]
    .map(([key,label])=>[key,key==="auto" || available.has(key) ? label : label+" · 未检测到"]);
}
function projectConfig() {
  formDialog("当前项目设置",input("name","项目名称",{value:state.project.name,required:true})+
    input("entry","LaTeX 入口文件",{value:state.project.entry,required:true})+
    selectField("engine","编译引擎",engineChoices(),state.project.engine || "auto"),"保存",async values => {
      await api(itemRoute(),"PATCH",values);
      state.compiled = {};
      await refreshProject();
      refreshAll();
      toast("项目设置已保存。");
    });
}
function applyPreferences(profile) {
  state.preferences = profile;
  const {agent,editor} = profile;
  const provider = agent.provider==="auto" ? state.config.default_provider : agent.provider;
  state.model = {
    provider, model:provider==="codex" ? agent.codexModel : agent.model || state.config.model, endpoint:agent.endpoint || state.config.endpoint,
  };
  state.scope = agent.context==="document" ? "file" : agent.context;
  const size = editor.fontSize<=13 ? 13 : editor.fontSize>=18 ? 18 : 15;
  document.documentElement.dataset.fontSize = String(size);
  document.documentElement.dataset.uiSize = {13:"compact",15:"comfortable",18:"large"}[size];
  document.documentElement.dataset.readingFont = editor.fontFamily==="sans" ? "sans" : "serif";
  for (const [path,doc] of state.docs) {
    clearTimeout(state.saveTimers.get(path));
    if (doc.dirty && editor.autoSave) scheduleSave(path);
  }
  renderSide();
  renderStatus();
}
async function migratePreferences(profile) {
  if (profile.configured) return profile;
  let old = {};
  try { old = JSON.parse(localStorage.getItem("paperdesk.model") || "{}") || {}; } catch {}
  const values = {};
  const displayName = localStorage.getItem("paperdesk.author") || "";
  const name = localStorage.getItem("paperdesk.gitName") || "";
  const email = localStorage.getItem("paperdesk.gitEmail") || "";
  if (displayName || name || email) values.author = {displayName,name,email};
  if (["demo","api","codex"].includes(old.provider)) {
    values.agent = {provider:old.provider};
    if (typeof old.endpoint==="string") values.agent.endpoint = old.endpoint;
    if (typeof old.model==="string" && old.provider==="api") values.agent.model = old.model;
  }
  if (!Object.keys(values).length) return profile;
  try { return await api("preferences","PATCH",values); } catch { return profile; }
}
function newFile(upload = false) {
  const contents = upload ?
    input("file","本地素材",{type:"file",required:true})+input("path","项目内保存路径",{placeholder:"figures/plot.png，留空使用上传文件名"}) :
    input("path","项目内路径",{required:true,placeholder:"sections/results.tex"})+textarea("text","初始内容");
  formDialog(upload?"上传素材":"新建文件",contents,upload?"上传":"创建",async values => {
    const path = values.path.trim() || values.file.name;
    if (getFile(path)) throw new Error("项目内已有同名文件，请选择新路径。");
    if (upload) await api(itemRoute("asset"),"POST",{path,content:await fileBase64(values.file)});
    else await api(itemRoute("file"),"PUT",{path,text:values.text});
    await refreshProject();
    await openFile(path);
    toast(upload?"素材已上传。":"文件已创建。");
  });
}
async function openMaterial(path) {
  const letter = Object.keys(letterPaths).find(kind=>letterPaths[kind]===path);
  if (letter && !getFile(path)) {
    const legacy = path.replace(/\.tex$/,".md");
    if (getFile(legacy)) {
      formDialog(letter==="cover"?"生成投稿信":"生成逐条回复",
        selectField("initial","起稿方式",[
          ["template",letter==="reply"?"从项目批注生成模板":"新建默认模板"],
          ["migrate","包含旧 Markdown 草稿"],
        ],"template")+'<p class="form-note">生成可编辑和编译的 LaTeX 信件。旧 Markdown 草稿可在文件树继续查看。</p>',
        "生成并打开",values=>createLetter(letter,values.initial==="migrate"));
      return;
    }
    return createLetter(letter,false);
  }
  if (!getFile(path)) {
    const { templates } = await api(itemRoute("materials"));
    await api(itemRoute("file"),"PUT",{path,text:templates[path] || ""});
    await refreshProject();
  }
  await openFile(path);
}
async function createLetter(kind,migrate) {
  await api(itemRoute("letter"),"POST",{kind,migrate});
  await refreshProject();
  await openFile(letterPaths[kind]);
  toast(kind==="reply"?"回复信已生成。":"投稿信已生成。");
}

function newLatexDocument() {
  formDialog("新增 LaTeX 文档",
    selectField("kind","文档类型",[["standalone","独立文档 · 可单独编译 PDF"],["fragment","小节文件 · 通过主文稿引用"]],"standalone")+
    input("path","项目内路径",{required:true,value:"supplement/supplementary.tex"})+
    input("title","标题",{required:true,placeholder:"Supplementary Information"})+
    textarea("text","正文","")+'<p class="form-note">可自定义项目内路径。投稿打包的补充材料默认取自 supplement/。</p>',
    "创建文档",async values=>{
      const path = values.path.trim();
      if (!texFile(path)) throw new Error("请使用项目内的 .tex 或 .ltx 路径。");
      if (getFile(path)) throw new Error("项目中已有同名文件。");
      const title = latexText(values.title.trim());
      const body = latexText(values.text.trim() || "Describe the supporting methods, data, and results here.");
      const text = values.kind==="fragment" ? "\\section{"+title+"}\n\n"+body+"\n" :
        "\\documentclass[11pt,a4paper]{article}\n\\usepackage{amsmath,graphicx}\n\\usepackage{iftex}\n\\ifXeTeX\n\\IfFileExists{ctex.sty}{\\usepackage[UTF8,scheme=plain]{ctex}}{}\n\\fi\n"+
        "\\title{"+title+"}\n\\date{}\n\n\\begin{document}\n\\maketitle\n\n"+body+"\n\n\\end{document}\n";
      await api(itemRoute("file"),"PUT",{path,text});
      await refreshProject();
      await openFile(path);
      toast(values.kind==="fragment"?"小节已创建，可在主稿中用 \\input 引用。":"独立 LaTeX 文档已创建。");
    });
}

async function loadManuscriptLinks() {
  const id = state.project?.id;
  if (!id) return null;
  const result = await api(itemRoute("manuscript-links"));
  if (state.project?.id === id) state.manuscriptLinks = result;
  return result;
}

function updateStoredDocument(file) {
  if (!file) return;
  const current = state.docs.get(file.path);
  if (current) Object.assign(current,file,{dirty:false, error:null});
}
async function syncReply() {
  if (state.path !== letterPaths.reply || !current()) return;
  await flushSaves();
  const {file,changed} = await api(itemRoute("letter"),"POST",{action:"sync",kind:"reply",version:current().version});
  updateStoredDocument(file);
  await refreshProject();
  refreshAll();
  toast(changed?"已同步批注，原有回复和署名已保留。":"回复信中的批注已是最新。");
}
async function replyReferenceDialog() {
  const anchor = captureWritingAnchor();
  if (anchor.path !== letterPaths.reply) return;
  await flushSaves();
  const links = await loadManuscriptLinks();
  assertWritingAnchor(anchor);
  const form = formDialog("引用正文内容",
    selectField("kind","引用类型",[["excerpt","正文节选 · 引用当前段落"],["figure","正文图件 · 按图的标签引用"]],"excerpt")+
    input("query","搜索标题、原文或图标签",{placeholder:"输入关键词"})+
    '<div id="replyReferenceResults" class="library-results" aria-live="polite"></div>'+
    '<p class="form-note">在回复当前位置插入引用。以后改动原段落或图，回复信会使用最新内容重新编译。</p>',
    "插入同步引用",async values=>{
      if (!values.id) throw new Error("请选择一条正文内容。");
      assertWritingAnchor(anchor);
      const marker = "PaperdeskLink"+crypto.randomUUID().replaceAll("-","");
      const candidate = insertWriting(anchor.source,"paragraph",{text:marker},anchor.selection);
      const result = await api(itemRoute("reply-link"),"POST",{kind:values.kind,id:values.id,marker,text:candidate.text,version:current().version});
      updateStoredDocument(result.manuscript);
      updateStoredDocument(result.file);
      state.selection = null;
      await loadManuscriptLinks();
      await refreshProject();
      renderTree();
      renderStatus();
      const start = candidate.insertedStart ?? candidate.start;
      setTimeout(()=>{
        if (state.project?.id===anchor.projectId && state.path===anchor.path) landWritingChange(anchor,{text:result.file.text,start,end:start});
      },0);
      toast("已插入与正文同步的引用。");
    });
  byId("dialog").classList.add("writing-dialog");
  function results() {
    const query = form.elements.query.value.trim().toLowerCase();
    const excerpt = form.elements.kind.value==="excerpt";
    const items = (excerpt ? links.excerpts : links.figures).filter(item=>
      [item.text,item.section,item.path,item.caption,item.label].some(value=>String(value || "").toLowerCase().includes(query)));
    byId("replyReferenceResults").innerHTML = items.slice(0,70).map(item=>'<label class="library-entry"><input type="radio" name="id" value="'+safe(item.id)+'">'+
      '<span><strong>'+safe(excerpt ? item.section || leaf(item.path) : item.label)+'</strong>'+
      '<small>'+safe(displayText(excerpt ? item.text : item.caption || "").slice(0,235))+'</small><code>'+safe(item.path)+':'+safe(item.line)+'</code></span></label>'
    ).join("") || '<p class="form-note">'+(excerpt?"找不到匹配的正文段落。":"找不到匹配的图。正文中的图需有 \\label。")+'</p>';
  }
  form.elements.kind.addEventListener("change",results);
  form.elements.query.addEventListener("input",results);
  results();
  form.elements.query.focus();
}
function authorInput() {
  return input("author","批注人",{value:state.preferences?.author.displayName || state.preferences?.author.name || ""});
}
function newComment() {
  if (!current()) return toast("请先打开文稿文件。",true);
  const selected = state.selection?.path === state.path ? state.selection : {line:1,endLine:1,text:""};
  formDialog("添加批注或标记",selectField("kind","类型",[["comment","批注"],["mark","标记"]],"comment")+
    '<p class="form-note">'+safe(leaf(state.path))+' · 第 '+selected.line+' 行'+(selected.text?' · 已选中文字':'')+'</p>'+
    authorInput()+textarea("body","内容","",true),"保存",async values => {
      await flushSaves();
      const data = {...values,path:state.path,line:selected.line,endLine:selected.endLine,quote:selected.text.slice(0,1200)};
      const result = await api(itemRoute("comments"),"POST",data);
      state.comments = result.comments;
      await refreshProject();
      state.side = "comments";
      refreshAll();
      toast("批注已保存。");
    });
}
function editComment(id) {
  const record = state.comments.find(comment=>comment.id===id);
  if (!record) return;
  formDialog("编辑批注",'<p class="form-note">'+safe(record.author || "合作者")+" · "+safe(record.path)+" · 第 "+safe(record.line)+' 行</p>'+
    selectField("kind","类型",[["comment","批注"],["mark","标记"]],record.kind)+
    textarea("body","内容",record.body,true),"保存批注",async data => {
      await api(itemRoute("comments"),"PATCH",{id,...data});
      await refreshProject();
      renderSide();
      renderStatus();
      toast("批注已保存，可随下一次提交同步。");
    });
}
function suggestionDialog(proposed = "") {
  const doc = current();
  if (!doc) return toast("请先打开文稿文件。",true);
  const selection = state.selection?.path === state.path ? state.selection : null;
  const first = selection?.line || 1;
  const last = selection?.endLine || first;
  const target = lineRange(doc.text,first,last);
  const original = doc.text.slice(target.start,target.end);
  const replacement = proposed && selection?.text ?
    doc.text.slice(target.start,selection.start)+proposed+doc.text.slice(selection.end,target.end) : (proposed || original);
  formDialog("提出修订建议",'<p class="form-note">'+safe(leaf(state.path))+' · 第 '+first+'–'+last+' 行</p>'+
    '<pre class="file-diff">'+safe(original)+'</pre>'+textarea("replacement","建议替换为",replacement)+textarea("body","说明")+authorInput(),"保存建议",async values => {
      await flushSaves();
      if (original === values.replacement) throw new Error("请先修改替换内容。");
      const result = await api(itemRoute("revisions"),"POST",{...values,path:state.path,line:first,endLine:last,original});
      state.revisions = result.revisions;
      await refreshProject();
      setStage("review");
      toast("修订建议已保存。");
    });
}
function gitDialog(kind) {
  if (kind === "commit") {
    formDialog("提交工作区修改",input("message","提交说明",{required:true,placeholder:"例如：补充样本信息并更新图 2"})+
      input("authorName","Git 作者姓名（可用本机 Git 设置）",{value:state.preferences?.author.name || ""})+
      input("authorEmail","Git 作者邮箱",{type:"email",value:state.preferences?.author.email || ""}),"提交",values => gitAction("commit",values));
  } else {
    formDialog("配置远程仓库",input("remote","origin 地址",{required:true,value:state.git?.remote || state.preferences?.github.remote || "",placeholder:"git@github.com:组织/仓库.git"})+
      '<p class="form-note">仓库地址和账户凭据分别配置。可在「设置 → GitHub」检查账户。</p>',"保存",values => gitAction("remote",values));
  }
}
async function gitAction(action, fields = {}) {
  await flushSaves();
  const active = state.path;
  state.git = await api(itemRoute("git"),"POST",{...fields,action});
  if (action === "pull") {
    state.docs.clear();
    state.path = null;
    state.selection = null;
    state.diff = null;
    state.compiled = {};
  }
  await refreshProject();
  if (action === "pull") {
    state.tabs = state.tabs.filter(path=>getFile(path));
    const restored = getFile(active) ? active : state.project.entry;
    if (getFile(restored)) await openFile(restored);
    setStage("review");
  } else refreshAll();
  toast({commit:"已创建本地提交。配置远程后可推送给合作者。",remote:"已更新远程仓库。",pull:"拉取完成，文稿、版本与批注已刷新。",push:"已推送当前分支的已提交版本。",baseline:"已设置返修基线。"}[action] || "Git 操作完成。");
}
async function loadOlderCommits() {
  const previous = state.git;
  const id = state.project.id;
  if (!previous.hasMore) return;
  const offset = previous.historyOffset + previous.historyLimit;
  const next = await api(itemRoute("git")+"?offset="+param(offset));
  if (state.project?.id !== id || state.git !== previous) return;
  const unique = new Map([...previous.commits,...next.commits].map(commit=>[commit.id,commit]));
  state.git = {...next,commits:[...unique.values()]};
  renderSide();
  if (state.stage === "review") renderCenter();
}
async function showCommit(ref) {
  const id = state.project.id;
  const {commit,diff,truncated} = await api(itemRoute("commit")+"?ref="+param(ref));
  if (state.project?.id !== id) return;
  showDialog(commit.subject,'<p class="form-note">'+safe(commit.short)+" · "+safe(commit.author)+" · "+safe(date(commit.date))+'</p>'+
    '<pre class="file-diff">'+renderDiff(diff)+'</pre>'+(truncated?'<p class="form-note">提交较大，这里显示前一部分。</p>':""));
  byId("dialog").classList.add("structure-dialog");
}
function confirmPush() {
  const pending = state.git?.changes?.length || Array.from(state.docs.values()).some(doc=>doc.dirty);
  formDialog("推送当前分支",'<p class="muted">已提交的本地版本将推送到 '+safe(state.git?.remote || "配置的 origin 仓库")+'。</p>'+
    (pending?'<p class="form-note">工作区还有待提交修改。本轮未提交的正文和批注仍保存在本地。</p>':""),
    "确认推送",()=>gitAction("push"));
}
function baseDialog() {
  const commits = state.git?.commits || [];
  if (!commits.length) return toast("请先提交原投稿版本。",true);
  formDialog("设置原投稿基线",selectField("base","选择对应的 Git 提交",commits.map(c => [c.id,c.short+" · "+c.subject]),state.project.baseline),"保存基线",values => gitAction("baseline",values));
}
async function getDiff(path, base) {
  if (!path) return;
  await flushSaves();
  const response = await api(itemRoute("diff")+"?path="+param(path)+"&base="+param(base));
  state.diff = {...response,requestedBase:base};
  setStage("review");
}
async function loadPdfStatus(variant,target) {
  const id = state.project?.id;
  const result = await api(itemRoute("pdf-status")+"?variant="+param(variant)+"&target="+param(target));
  if (state.project?.id !== id) return;
  state.compiled[buildKey(variant,target)] = result;
  if (state.mode==="pdf" && state.pdfVariant===variant && state.pdfTarget===target) renderCenter();
}
async function runCompile(variant, target = variant==="marked" ? mainEntry() : compileTarget()) {
  if (state.pendingCompile || !state.project) return;
  const id = state.project.id;
  const request = async () => {
    await flushSaves();
    state.pendingCompile = true;
    renderTabs();
    if (state.stage !== "write") renderCenter();
    try {
      const result = await api(itemRoute("compile"),"POST",{target,variant,trusted:true});
      if (state.project?.id !== id) return;
      state.compiled[buildKey(variant,target)] = {...result,at:Date.now()};
      state.pdfVariant = variant;
      state.pdfTarget = target;
      state.stage = "write";
      state.mode = "pdf";
      if (result.ok) toast(result.method==="appendix"?"已生成含源码差异附录的 PDF。":"PDF 已生成。");
      else toast(result.message || result.reason || "编译未完成，请查看日志。",true);
    } finally {
      state.pendingCompile = false;
      refreshAll();
    }
  };
  if (state.trustedProject === state.project.id) return request();
  formDialog("允许本机编译 LaTeX",'<p class="muted">TeX 会读取模板及其引用文件。确认项目源码与模板可信后，允许本次工作台会话使用本机 TeX 编译此项目。</p>',"允许并编译",async () => {
    state.trustedProject = state.project.id;
    await request();
  });
}
async function downloadPackage() {
  const chosen = state.stage === "revise" ? state.packageRevise : state.packageSubmit;
  const extra = state.stage === "revise" ? state.extraRevise : state.extraSubmit;
  const extraFiles = [...extra].filter(path=>getFile(path));
  if (!chosen.size && !extraFiles.length) return toast("请选择至少一项材料。",true);
  await flushSaves();
  const response = await api(itemRoute("package"),"POST",{include:[...chosen],extra_files:extraFiles});
  const file = await response.blob();
  const name = response.headers.get("Content-Disposition")?.split("UTF-8''")[1];
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = name ? decodeURIComponent(name) : "paperdesk-submission.zip";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url),20000);
  toast("ZIP 已生成。请查看其中的材料清单。");
}
async function generate() {
  const context = state.scope === "file" ? (current()?.text || "") :
    state.scope === "selection" && state.selection?.path === state.path ? (state.selection?.text || "") : "";
  if (state.scope !== "none" && !context) {
    state.agentError = "所选范围没有文字。请先选择文字或调整发送上下文。";
    return renderSide();
  }
  state.requestPending = true;
  state.agentError = "";
  renderSide();
  try {
    const request = {task:state.task,prompt:state.prompt,context,file:context ? leaf(state.path || "") : ""};
    state.suggestion = await api("assistant","POST",request);
  } catch (problem) {
    state.agentError = problem.message || "生成失败。";
  } finally {
    state.requestPending = false;
    renderSide();
  }
}
function prepareTask(task) {
  state.task = task;
  state.side = "agent";
  renderSide();
  byId("agentPrompt")?.focus();
}
function insertDraft(text) {
  const doc = current();
  if (!doc || !text.trim()) return;
  const selected = state.selection?.path === state.path ? state.selection : null;
  if (selected && doc.text.slice(selected.start,selected.end) !== selected.text) throw new Error("选中的文字已修改，请重新选择后插入。");
  const start = selected?.start ?? doc.text.length;
  const end = selected?.end ?? start;
  const newText = texFile(state.path) && state.mode === "visual" ? latexText(text) : text;
  const separator = !selected && doc.text.length ? "\n\n" : "";
  let insertion = start;
  if (!selected && texFile(state.path)) {
    const marker = doc.text.lastIndexOf("\\end{document}");
    if (marker >= 0) insertion = marker;
  }
  editDoc(doc.text.slice(0,insertion)+separator+newText+(insertion!==start?"\n\n":"")+doc.text.slice(selected ? end : insertion));
  state.selection = null;
  state.stage = "write";
  refreshAll();
  toast("草稿已插入 "+leaf(state.path)+"。");
}
const writingTools = createWritingTools({
  byId,safe,icon,showDialog,formDialog,input,textarea,selectField,
  capture:captureWritingAnchor, assertAnchor:assertWritingAnchor, project:() => state.project,
  files:() => state.files, readFile:readWritingFile, readFiles:readWritingFiles,
  apply:applyWritingChange, upload:uploadWritingAsset,
  go:async (path,line,selection) => {
    byId("dialog").close();
    await openFile(path,{mode:"source"});
    jumpToSource(line,selection);
  },
  notify:toast,
});
const structureEditor = createStructureEditor({
  safe,icon,formDialog,input,textarea,
  capture:captureWritingAnchor, apply:applyWritingChange, openSource:selectSourceBlock,
  styleDialog:() => byId("dialog").classList.add("structure-dialog"),
});
const settingsUI = createPreferencesUI({
  byId,safe,icon,input,selectField,formDialog,api,notify:toast,
  profile:()=>state.preferences, runtime:()=>state.config, engines:allEngineChoices, apply:applyPreferences,
});
const templateUI = createTemplateUI({
  byId,safe,icon,api,showDialog,formDialog,input,textarea,selectField,fileBase64,notify:toast,
  project:()=>state.project,engines:allEngineChoices,openProject:loadProject,flush:flushSaves,
});
const commands = {
  projects:showProjects, templates:()=>templateUI.open(), settings:()=>settingsUI.open(), "project-config":projectConfig,
  "switch-workspace":()=>desktopBridge?.postMessage("selectWorkspace"),
  "open-workspace":()=>desktopBridge?.postMessage("openWorkspace"),
  "agent-settings":()=>settingsUI.open("agent"), "github-settings":()=>settingsUI.open("github"),
  "compile-clean":() => runCompile("clean"), "compile-marked":() => runCompile("marked"),
  "new-latex":newLatexDocument, "reply-sync":syncReply, "reply-reference":replyReferenceDialog,
  "new-comment":newComment, "new-revision":() => suggestionDialog(), baseline:baseDialog,
  "git-commit":() => gitDialog("commit"), "git-remote":() => gitDialog("remote"),
  "git-pull":() => gitAction("pull"), "git-init":() => gitAction("init"),
  "git-push":confirmPush, "older-commits":loadOlderCommits,
  diff:() => getDiff(byId("diffPath").value,byId("diffBase").value), package:downloadPackage, generate,
  "agent-cover_letter":() => prepareTask("cover_letter"), "agent-highlights":() => prepareTask("highlights"), "agent-reply":() => prepareTask("reply"),
  "copy-output":async () => { await navigator.clipboard.writeText(byId("agentOutput").value); toast("已复制草稿。"); },
  "insert-output":() => {
    if (!current()) return;
    const draft = byId("agentOutput").value;
    formDialog("插入 Agent 草稿",'<p class="muted">目标文件 '+safe(state.path)+'。若有当前选区，草稿将替换选中的文字。</p>',"确认插入",async () => insertDraft(draft));
  },
  "save-suggestion":() => suggestionDialog(byId("agentOutput").value),
};
async function safely(work) {
  try { await work(); } catch (error) { toast(error.message || "工作台操作失败。",true); }
}
document.addEventListener("click", event => {
  const button = event.target.closest("button");
  if (!button || button.disabled) return;
  const d = button.dataset;
  if (d.dialogClose !== undefined) return byId("dialog").close();
  if (d.stage) return setStage(d.stage);
  if (d.mode) return setMode(d.mode);
  if (d.side) {
    state.side = d.side;
    return renderSide();
  }
  if (d.folder) {
    if (state.collapsed.has(d.folder)) state.collapsed.delete(d.folder); else state.collapsed.add(d.folder);
    return renderTree();
  }
  if (d.file) return safely(() => openFile(d.file));
  if (d.go) return gotoLine(Number(d.go));
  if (d.close) return safely(async () => {
    await saveOne(d.close);
    state.tabs = state.tabs.filter(path => path !== d.close);
    if (state.path === d.close) {
      state.path = null;
      state.selection = null;
      if (state.tabs.length) return openFile(state.tabs.at(-1));
      state.mode = "visual";
    }
    refreshAll();
  });
  if (d.project) return safely(async () => {
    await loadProject(d.project);
    byId("dialog").close();
  });
  if (d.projectKind) return createProject(d.projectKind);
  if (d.task) return prepareTask(d.task);
  if (d.writing) return safely(() => writingTools.open(d.writing));
  if (d.editBlock !== undefined) return safely(()=>structureEditor.open(d.editKind,blockTarget(state.blocks[Number(d.editBlock)])));
  if (d.inlineEquation !== undefined) return safely(()=>openInlineEquation(button));
  if (d.sourceBlock !== undefined) {
    const {start,end} = blockTarget(state.blocks[Number(d.sourceBlock)]);
    return selectSourceBlock(start,end);
  }
  if (d.material) return safely(() => openMaterial(d.material));
  if (d.materialCompile) return safely(async()=>{ await openFile(d.materialCompile); await runCompile("clean",d.materialCompile); });
  if (d.compileTarget) return safely(()=>runCompile(d.compileVariant,d.compileTarget));
  if (d.livePath) return safely(async()=>{ await openFile(d.livePath); gotoLine(Number(d.liveLine)); });
  if (d.removeLive !== undefined) return safely(()=>{
    const anchor = captureWritingAnchor();
    const {start,end} = blockTarget(state.blocks[Number(d.removeLive)]);
    return applyWritingChange(anchor,{text:anchor.source.slice(0,start)+anchor.source.slice(end),start,end:start});
  });
  if (d.commitShow) return safely(() => showCommit(d.commitShow));
  if (d.commitDiff) return safely(() => getDiff(state.path || state.project.entry,d.commitDiff));
  if (d.commentEdit) return editComment(d.commentEdit);
  if (d.commentGo) return safely(async () => {
    const comment = state.comments.find(c => c.id === d.commentGo);
    await openFile(comment.path);
    const text = current()?.text;
    const located = comment.quote && text?.indexOf(comment.quote);
    gotoLine(Number.isInteger(located) && located >= 0 ? text.slice(0,located).split("\n").length : comment.line);
  });
  if (d.commentToggle) return safely(async () => {
    const comment = state.comments.find(c => c.id === d.commentToggle);
    await api(itemRoute("comments"),"PATCH",{id:comment.id,resolved:!comment.resolved});
    await refreshProject();
    refreshAll();
  });
  if (d.revision) return safely(async () => {
    await flushSaves();
    const revision = state.revisions.find(r => r.id === d.revision);
    await api(itemRoute("revisions"),"PATCH",{id:d.revision,action:d.decision});
    if (d.decision === "accept" && state.docs.has(revision.path)) {
      const newer = await api(itemRoute("file")+"?path="+param(revision.path));
      Object.assign(state.docs.get(revision.path),newer,{dirty:false});
      state.selection = null;
    }
    await refreshProject();
    refreshAll();
    toast(d.decision==="accept"?"已应用修订。":"已拒绝修订。");
  });
  if (d.action && commands[d.action]) return safely(commands[d.action]);
  const handlers = {
    settingsAction:()=>settingsUI.open(), templatesAction:()=>templateUI.open(), projectSelector:showProjects,
    newFile:() => newFile(), uploadFile:() => newFile(true), gitShortcut:() => setStage("review"),
    saveFile:() => saveOne(state.path), compileFile:() => runCompile("clean"),
  };
  if (handlers[button.id]) safely(handlers[button.id]);
});
document.addEventListener("change",event => {
  const input = event.target;
  if (input.id === "scope") {
    state.scope = input.value;
    renderSide();
  }
  if (input.dataset.package) {
    const set = state.stage==="revise" ? state.packageRevise : state.packageSubmit;
    if (input.checked) set.add(input.dataset.package); else set.delete(input.dataset.package);
  }
  if (input.dataset.extraMaterial) {
    const set = state.stage==="revise" ? state.extraRevise : state.extraSubmit;
    if (input.checked) set.add(input.dataset.extraMaterial); else set.delete(input.dataset.extraMaterial);
  }
});
document.addEventListener("input",event => {
  const node = event.target;
  if (node.id === "source") {
    editDoc(node.value);
    updateGutter();
    rememberSelection();
  } else if (node.id === "agentPrompt") {
    state.prompt = node.value;
  } else if (node.id === "agentOutput") {
    state.suggestion.text = node.value;
  } else if (node.matches('[data-block][contenteditable]')) {
    const block = state.blocks[Number(node.dataset.block)];
    const doc = current();
    if (!block || !doc) return;
    const content = visualSource(node).replace(/\r/g,"").replace(/\n+$/,"");
    const length = content.length-(block.end-block.start);
    const source = doc.text.slice(0,block.start)+content+doc.text.slice(block.end);
    block.end += length;
    block.outerEnd += length;
    block.content = content;
    for (const next of state.blocks.slice(Number(node.dataset.block)+1)) {
      if (next.start < block.start) continue;
      next.start += length;
      next.end += length;
      next.outerStart += length;
      next.outerEnd += length;
      next.line = source.slice(0,next.start).split("\n").length;
    }
    editDoc(source);
    rememberSelection();
  }
});
document.addEventListener("selectionchange",rememberSelection);
document.addEventListener("keydown",event => {
  if (event.isComposing) return;
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
    event.preventDefault();
    safely(flushSaves);
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f" && current() &&
      state.stage === "write" && !byId("dialog").open && texFile(state.path) && state.mode !== "pdf") {
    event.preventDefault();
    safely(() => writingTools.open("find"));
  }
  if (event.key === "Enter" && event.target.matches?.('[data-block][contenteditable]')) {
    event.preventDefault();
    const block = state.blocks[Number(event.target.dataset.block)];
    if (block?.type !== "paragraph") return event.target.blur();
    const anchor = captureWritingAnchor();
    const caret = anchor.selection;
    if (caret?.start === caret?.end && caret?.start > block.start && caret?.start < block.end) {
      safely(() => applyWritingChange(anchor,splitParagraph(anchor.source,caret.start,block)));
    } else safely(() => writingTools.open("paragraph"));
  }
});
window.addEventListener("beforeunload",event => {
  if (Array.from(state.docs.values()).some(doc => doc.dirty)) {
    event.preventDefault();
    event.returnValue = "";
  }
});
async function start() {
  const [config,engines,workspace,profile] = await Promise.all([api("assistant/config"),api("engines"),api("projects"),api("preferences")]);
  Object.assign(state,{config,engines,projects:workspace.projects});
  applyPreferences(await migratePreferences(profile));
  const last = localStorage.getItem("paperdesk.project");
  const project = state.projects.find(item => item.id === last) || state.projects[0];
  if (project) await loadProject(project.id);
  else refreshAll();
}
start().catch(error => showEmpty("file","工作台加载失败",error.message));
