import { insertWriting, ensureGraphicx } from "./writing.js";
import {
  findBibliographyEntries, findBibliographySources, findLabels, formatBibTeX, validateBibTeX, connectBibliography,
} from "./references.js";

const texFiles = /\.(tex|ltx)$/i;
const bibFiles = /\.bib$/i;
const imageFiles = /\.(png|jpe?g|pdf)$/i;
const referenceNames = {figure:"图片",table:"表格",equation:"公式",section:"章节",other:"标签"};

function remapPosition(result, text) {
  if (text === result.text) return result;
  const left = Math.max(0,result.insertedStart-30);
  const sample = result.text.slice(left,result.end);
  const match = text.indexOf(sample);
  const shift = match >= 0 ? match-left : text.startsWith(result.text.slice(0,result.end)) ? 0 : text.length-result.text.length;
  return {...result,text,start:result.start+shift,end:result.end+shift,insertedStart:result.insertedStart+shift};
}

function splitTable(text) {
  const lines = text.trim().split(/\r?\n/).filter(line => line.trim());
  if (lines.length < 2) throw new Error("请填写一行表头和至少一行数据。");
  const header = lines[0];
  const delimiter = header.includes("\t") ? "\t" : header.includes("|") ? "|" : header.includes(",") ? "," : "\t";
  const rows = lines.map(line => {
    if (delimiter === "|") return line.replace(/^\s*\||\|\s*$/g,"").split(delimiter).map(cell => cell.trim());
    const cells = [];
    let cell = "";
    let quoted = false;
    for (let i=0; i<line.length; i++) {
      const char = line[i];
      if (char === '"' && delimiter === ",") {
        if (quoted && line[i+1] === '"') { cell += char; i++; } else quoted = !quoted;
      } else if (char === delimiter && !quoted) { cells.push(cell.trim()); cell = ""; }
      else cell += char;
    }
    if (quoted) throw new Error("CSV 行含有未关闭的双引号。");
    cells.push(cell.trim());
    return cells;
  });
  if (rows.some(row => row.length !== rows[0].length)) throw new Error("表头和各行的数据列数应一致。");
  return {headers:rows[0],rows:rows.slice(1)};
}

function duplicateKeys(items,keyOf) {
  const counts = new Map();
  for (const item of items) {
    const key = keyOf(item);
    counts.set(key,(counts.get(key) || 0)+1);
  }
  return new Set(Array.from(counts).filter(([,count]) => count > 1).map(([key]) => key));
}

function matchingLibrary(entry,bibPath) {
  if (entry.source === bibPath) return true;
  const parent = entry.path.includes("/") ? entry.path.slice(0,entry.path.lastIndexOf("/")+1) : "";
  return (parent+entry.source).replace(/\/\.\//g,"/").replace(/^\.\//,"") === bibPath;
}

function stripLineComments(text) {
  return text.replace(/(?<!\\)%.*/g,match => " ".repeat(match.length))
    .replace(/\\begin\s*\{(verbatim\*?|Verbatim|lstlisting|minted|comment)\}[\s\S]*?\\end\s*\{\1\}/g,match => match.replace(/[^\n]/g," "));
}

export function createWritingTools(ui) {
  const {safe,icon,formDialog,showDialog,input,textarea,selectField} = ui;
  const note = text => '<p class="field-note">'+safe(text)+'</p>';
  let menuAnchor;
  function writeForm(title,markup,label,apply) {
    const form = formDialog(title,markup,label,apply);
    ui.byId("dialog").classList.add("writing-dialog");
    form.querySelector(".field")?.focus();
    return form;
  }
  function writeDialog(title,markup) {
    showDialog(title,markup);
    ui.byId("dialog").classList.add("writing-dialog");
  }
  function prepare(anchor,kind,fields) {
    ui.assertAnchor(anchor);
    return insertWriting(anchor.source,kind,fields,anchor.selection);
  }
  async function save(anchor,kind,fields) {
    return ui.apply(anchor,prepare(anchor,kind,fields));
  }
  async function planLibraries(anchor,result,paths,tex) {
    const main = ui.project().entry;
    const previous = main === anchor.path ? {path:anchor.path,text:anchor.source} :
      tex.find(file => file.path === main) || await ui.readFile(main);
    const source = previous.path === anchor.path ? result.text : previous.text;
    let linked = source;
    const outside = findBibliographySources(tex.filter(file => file.path !== main));
    for (const path of new Set(paths)) {
      if (outside.some(entry=>matchingLibrary(entry,path))) continue;
      linked = connectBibliography(linked,main,path);
    }
    if (previous.path === anchor.path) return {result:remapPosition(result,linked),related:[]};
    return {result,related:linked === source ? [] : [{previous,text:linked}]};
  }
  async function showCitation(anchor) {
    const [bib,tex] = await Promise.all([ui.readFiles(bibFiles),ui.readFiles(texFiles)]);
    ui.assertAnchor(anchor);
    const entries = findBibliographyEntries(bib);
    const duplicate = duplicateKeys(entries,entry=>entry.key.toLowerCase());
    const selected = new Set();
    const form = writeForm("插入论文引用",input("query","搜索项目文献库",{placeholder:"标题、作者、年份、DOI 或文献键"})+
      '<div id="bibliographyResults" class="library-results" aria-live="polite"></div>'+
      '<div class="actions-row"><button class="button secondary small-button" type="button" data-add-reference>'+icon("plus")+
      '新增 BibTeX 条目</button><span class="form-note" id="referenceSelectionCount">已选 0 项</span></div>',
      "插入引用",async () => {
        const chosen = entries.filter(entry => selected.has(entry.key));
        const insertion = prepare(anchor,"citation",{keys:chosen.map(entry => entry.key)});
        const plan = await planLibraries(anchor,insertion,chosen.map(entry => entry.path),tex);
        await ui.apply(anchor,plan.result,plan.related);
      });
    const update = () => {
      const query = form.elements.query.value.trim().toLowerCase();
      const matches = entries.filter(e=>query.split(/\s+/).every(term=>[e.title,e.author,e.year,e.doi,e.key,e.journal].join(" ").toLowerCase().includes(term)));
      ui.byId("bibliographyResults").innerHTML = matches.slice(0,80).map(entry => {
        const repeated = duplicate.has(entry.key.toLowerCase());
        const metadata = [entry.author,entry.journal,entry.year].filter(Boolean).join(" · ");
        return '<label class="library-entry"><input type="checkbox" data-bib-key="'+safe(entry.key)+'"'+
          (selected.has(entry.key)?" checked":"")+(repeated?" disabled":"")+'><span><strong>'+safe(entry.title || entry.key)+'</strong>'+
          (metadata?'<small>'+safe(metadata)+'</small>':"")+'<code>'+safe(entry.key)+'</code> <small>'+safe(entry.path)+(repeated?" · 文献键重复":"")+'</small></span></label>';
      }).join("") || note(bib.length?"没有匹配的文献。":"项目还没有 BibTeX 文献库。可新建文献或粘贴 BibTeX。");
      if (matches.length > 80) ui.byId("bibliographyResults").insertAdjacentHTML("beforeend",note("显示前 80 条。可继续缩小检索范围。"));
    };
    form.elements.query.addEventListener("input",update);
    form.addEventListener("change",event => {
      const key = event.target.dataset.bibKey;
      if (!key) return;
      if (event.target.checked) selected.add(key); else selected.delete(key);
      ui.byId("referenceSelectionCount").textContent = "已选 "+selected.size+" 项";
    });
    form.querySelector("[data-add-reference]").addEventListener("click",() => showAddReferences(anchor,bib,tex,entries));
    update();
    form.elements.query.focus();
  }
  function showAddReferences(anchor,bib,tex,entries) {
    const links = findBibliographySources(tex);
    const library = bib.find(file=>links.some(entry=>matchingLibrary(entry,file.path)))?.path || bib[0]?.path || "references.bib";
    const html = input("path","保存到项目内的 .bib 文件",{required:true,value:library})+
      selectField("method","条目录入方式",[["paste","粘贴 BibTeX"],["manual","手动填写文献信息"]],"paste")+
      '<div data-bib-method="paste">'+textarea("bibtex","BibTeX（可粘贴多个条目）")+
      note("可粘贴 Zotero 或期刊页面导出的 BibTeX。")+'</div>'+
      '<div data-bib-method="manual" hidden>'+selectField("type","文献类型",[
        ["article","期刊论文"],["inproceedings","会议论文"],["book","专著"],["phdthesis","博士论文"],["misc","其他"],
      ],"article")+
      input("key","文献键",{placeholder:"smith2026"})+input("title","标题")+input("author","作者（多人用 and 连接）")+
      '<div class="insert-grid"><div>'+input("year","年份",{placeholder:"2026"})+'</div><div>'+input("journal","期刊或会议")+'</div></div>'+
      input("doi","DOI（可选）",{placeholder:"10.xxxx/xxxxx"})+'</div>'+
      '<label class="file-option"><span>保存后插入到当前正文</span><input type="checkbox" name="insert" checked></label>';
    const form = writeForm("新增参考文献",html,"保存文献",async data => {
      ui.assertAnchor(anchor);
      const path = data.path.trim();
      if (!/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\.bib$/i.test(path) || path.split("/").some(part=>part==="." || part==="..")) {
        throw new Error("请输入项目内相对 .bib 路径，可使用字母、数字、斜线、点、下划线和连字符。");
      }
      const text = data.method === "manual" ? formatBibTeX(data) : data.bibtex.trim();
      const parsed = validateBibTeX(text,entries);
      const previous = await ui.readFile(path,true);
      const next = previous.text.trimEnd()+(previous.text.trim()?"\n\n":"")+text+"\n";
      const change = {previous,text:next};
      if (!data.insert) {
        await ui.apply(anchor,{text:anchor.source},[change],{focus:false});
        ui.notify("参考文献已保存到 "+path);
        return;
      }
      const result = prepare(anchor,"citation",{keys:parsed.map(entry=>entry.key)});
      const plan = await planLibraries(anchor,result,[path],tex);
      return ui.apply(anchor,plan.result,[change,...plan.related]);
    });
    form.elements.method.addEventListener("change",() => {
      for (const group of form.querySelectorAll("[data-bib-method]")) group.hidden = group.dataset.bibMethod !== form.elements.method.value;
    });
  }
  async function showFigure(anchor) {
    const files = ui.files().filter(file=>file.type==="asset" && imageFiles.test(file.path));
    const form = writeForm("插入图片",
      selectField("existing","项目图片",[["","选择已有项目图片"],...files.map(file=>[file.path,file.path])],"")+
      input("upload","或上传新图片",{type:"file",accept:".png,.jpg,.jpeg,.pdf"})+
      '<div class="insert-grid"><div>'+input("caption","图题",{required:true,placeholder:"电流及温度随时间的变化"})+'</div><div>'+
      input("width","正文宽度倍数",{type:"number",value:"0.85"})+'</div></div>'+
      input("label","交叉引用标签（可选）",{placeholder:"fig:charging-profile"})+
      note("新图保存到 figures/。PNG、JPEG 可在正文中预览，PDF 图件见编译结果。"),"插入图片",async data => {
        ui.assertAnchor(anchor);
        const file = data.upload?.size ? data.upload : null;
        if (file && !imageFiles.test(file.name)) throw new Error("请上传 PNG、JPEG 或 PDF 图件。");
        const extension = file?.name.match(/\.[^.]+$/)?.[0].toLowerCase();
        const slug = file?.name.slice(0,-extension.length).replace(/[^\w.-]+/g,"-").replace(/^[.-]+|[.-]+$/g,"") || "image";
        const existing = new Set(ui.files().map(item=>item.path.toLowerCase()));
        let path = file ? "figures/"+slug+extension : data.existing;
        if (!path) throw new Error("请选择或上传一张图片。");
        if (file) for (let n=2; existing.has(path.toLowerCase()); n++) path = "figures/"+slug+"-"+n+extension;
        const result = prepare(anchor,"figure",{path,caption:data.caption,width:data.width,label:data.label});
        const related = [];
        if (ui.project().entry !== anchor.path) {
          const previous = await ui.readFile(ui.project().entry);
          related.push({previous,text:ensureGraphicx(previous.text)});
        }
        if (file) await ui.upload(anchor,path,file);
        return ui.apply(anchor,result,related);
      });
    Object.assign(form.elements.width,{min:"0.1",max:"1",step:"0.05"});
  }
async function showCrossReference(anchor) {
    const labels = findLabels(await ui.readFiles(texFiles));
    ui.assertAnchor(anchor);
    const duplicate = duplicateKeys(labels,label=>label.key);
    const options = labels.filter(label=>!duplicate.has(label.key)).map(label=>[
      label.key,(referenceNames[label.kind] || "标签")+" · "+label.key+" · "+label.path+":"+label.line,
    ]);
    if (!options.length) return writeDialog("插入交叉引用",note("项目中暂无可用的唯一标签。可在插入章节、公式、图片或表格时填写标签。"));
    writeForm("插入交叉引用",selectField("label","选择要引用的文稿位置",options)+
      note("LaTeX 编译时会引用相应的章节号、公式号、图号或表号。"),"插入引用",data=>save(anchor,"crossref",data));
  }

  function showFind(anchor) {
    writeDialog("查找文稿",input("needle","在 "+anchor.path+" 中查找",{value:anchor.selection?.text?.slice(0,100) || "",placeholder:"术语、公式片段或 LaTeX 标签"})+
      '<div id="writingFindResults" class="library-results" aria-live="polite"></div>');
    const inputNode = ui.byId("field-needle");
    const results = ui.byId("writingFindResults");
    const update = () => {
      const query = inputNode.value.trim();
      if (!query) { results.innerHTML = note("输入要查找的文字。"); return; }
      const literal = Array.from(query,char=>"\\^$.*+?()[]{}|".includes(char)?"\\"+char:char).join("");
      const matches = [];
      for (const match of anchor.source.matchAll(new RegExp(literal,"giu"))) {
        const offset = match.index;
        const end = offset+match[0].length;
        const line = anchor.source.slice(0,offset).split("\n").length;
        const left = anchor.source.lastIndexOf("\n",offset-1)+1;
        const right = anchor.source.indexOf("\n",end);
        matches.push({offset,end,line,excerpt:anchor.source.slice(left,right<0?undefined:right).trim().slice(0,170)});
        if (matches.length === 80) break;
      }
      results.innerHTML = matches.map(({offset,end,line,excerpt})=>'<button type="button" class="library-entry" data-writing-find="'+offset+'" data-end="'+end+'" data-line="'+line+'"><span><code>L'+line+'</code><small>'+safe(excerpt)+'</small></span></button>').join("") || note("未找到匹配文字。");
      if (matches.length === 80) results.insertAdjacentHTML("beforeend",note("显示前 80 项。"));
    };
    inputNode.addEventListener("input",update);
    results.addEventListener("click",event=>{
      const button = event.target.closest("[data-writing-find]");
      if (button) action(()=>ui.go(anchor.path,Number(button.dataset.line),{start:Number(button.dataset.writingFind),end:Number(button.dataset.end)}));
    });
    update();
    inputNode.focus();
    inputNode.select();
  }

  async function showCheck(anchor) {
    const [tex,bib] = await Promise.all([ui.readFiles(texFiles),ui.readFiles(bibFiles)]);
    ui.assertAnchor(anchor);
    const labels = findLabels(tex);
    const refs = findBibliographyEntries(bib);
    const citationDuplicates = duplicateKeys(refs,ref=>ref.key.toLowerCase());
    const labelDuplicates = duplicateKeys(labels,label=>label.key);
    const knownRefs = new Set(refs.map(ref=>ref.key));
    const knownLabels = new Set(labels.map(label=>label.key));
    const issues = [];
    function add(path,line,message) { issues.push({path,line,message}); }
    for (const label of labels) if (labelDuplicates.has(label.key)) add(label.path,label.line,"重复标签 "+label.key);
    for (const ref of refs) if (citationDuplicates.has(ref.key.toLowerCase())) add(ref.path,1,"重复文献键 "+ref.key);
    for (const link of findBibliographySources(tex)) {
      if (!bib.some(file=>matchingLibrary(link,file.path))) add(link.path,1,"找不到文献库 "+link.source);
    }
    const masked = tex.map(file=>({...file,text:stripLineComments(file.text)}));
    for (const file of masked) {
      for (const match of file.text.matchAll(/\\bibitem\s*(?:\[[^\]]*\])?\s*\{([^{}]+)\}/g)) knownRefs.add(match[1].trim());
    }
    for (const {path,text} of masked) {
      for (const match of text.matchAll(/\\(cite|citet|citep|citeauthor|citeyear|parencite|textcite|autocite|nocite|ref|eqref|autoref|cref|Cref)\*?(?:\s*\[[^\]]*\])*\s*\{([^{}]+)\}/g)) {
        const references = /cite/.test(match[1]);
        const available = references ? knownRefs : knownLabels;
        for (const key of match[2].split(",").map(key=>key.trim()).filter(Boolean)) {
          if (key !== "*" && !available.has(key)) add(path,text.slice(0,match.index).split("\n").length,(references?"缺少文献键 ":"缺少引用标签 ")+key);
        }
      }
    }
    writeDialog("检查文稿",note("检查常见的文献引用、交叉引用和重复键。期刊模板的专用命令可结合编译日志检查。")+
      (issues.length?'<div class="library-results">'+issues.slice(0,80).map(({path,line,message})=>
        '<button type="button" class="library-entry" data-check-path="'+safe(path)+'" data-line="'+line+'"><span><strong>'+safe(message)+'</strong><small>'+safe(path)+':'+line+'</small></span></button>'
      ).join("")+'</div>':'<p class="form-note">'+icon("check")+' 未发现缺失引用、重复键或缺失的 BibTeX 文件。</p>')+
      (issues.length>80?note("显示前 80 项。"):""));
    ui.byId("dialogContent").querySelector(".library-results")?.addEventListener("click",event=>{
      const button = event.target.closest("[data-check-path]");
      if (button) action(()=>ui.go(button.dataset.checkPath,Number(button.dataset.line)));
    });
  }

  const moreOptions = [
    ["list","list","插入列表"],["crossref","link","交叉引用"],["bold","bold","加粗"],
    ["italic","italic","强调"],["code","code","等宽文本"],["find","search","查找文稿"],
    ["check","check","检查文稿"],["bib-add","book","新增参考文献"],
  ];
  function showMore(anchor) {
    menuAnchor = anchor;
    writeDialog("写作工具",'<div class="insert-grid writing-command-grid">'+moreOptions.map(([key,glyph,label])=>
      '<button class="button secondary" data-writing="'+key+'">'+icon(glyph)+label+'</button>'
    ).join("")+'</div>');
  }
  async function open(kind) {
    const dialog = ui.byId("dialog");
    const anchor = dialog.open && menuAnchor ? menuAnchor : ui.capture();
    menuAnchor = null;
    if (kind === "more") return showMore(anchor);
    if (kind === "paragraph") return writeForm("新增段落",textarea("text","段落正文","",true)+note("将正文作为独立段落插入到当前位置之后。"),"插入段落",data=>save(anchor,kind,data));
    if (kind === "heading") return writeForm("插入章节标题",
      selectField("level","标题层级",[["section","一级章节"],["subsection","二级小节"],["subsubsection","三级小节"]],
        /\\section\b/.test(anchor.source)?"subsection":"section")+
      input("title","标题文字",{required:true,placeholder:"例如：Sensitivity analysis"})+
      input("label","交叉引用标签（可选）",{placeholder:"sec:sensitivity"}),"插入标题",data=>save(anchor,data.level,data));
    if (kind === "math") {
      const form = writeForm("插入公式",
        selectField("display","公式形式",[["numbered","独立公式 · 编号"],["display","独立公式 · 无编号"],["inline","行内公式"]],"numbered")+
        textarea("math","LaTeX 数学表达式","",true)+note("输入公式内部表达式，例如 E = mc^2。环境和定界符由工作台添加。")+
        '<div id="equationLabel">'+input("label","交叉引用标签（可选）",{placeholder:"eq:energy"})+'</div>',
        "插入公式",data=>save(anchor,data.display==="inline"?"inline-equation":"equation",{...data,numbered:data.display==="numbered"}));
      form.elements.display.addEventListener("change",()=>ui.byId("equationLabel").hidden=form.elements.display.value!=="numbered");
      return;
    }
    if (kind === "figure") return showFigure(anchor);
    if (kind === "table") return writeForm("插入表格",
      input("caption","表题",{required:true,placeholder:"模型参数与取值"})+
      textarea("rows","表格数据（首行为表头）","",true)+note("可直接粘贴电子表格单元格，也可输入 CSV 或用 | 分隔各列。")+
      input("label","交叉引用标签（可选）",{placeholder:"tab:parameters"}),"插入表格",
      data=>save(anchor,kind,{...data,...splitTable(data.rows)}));
    if (kind === "citation") return showCitation(anchor);
    if (kind === "bib-add") {
      const [bib,tex] = await Promise.all([ui.readFiles(bibFiles),ui.readFiles(texFiles)]);
      ui.assertAnchor(anchor);
      return showAddReferences(anchor,bib,tex,findBibliographyEntries(bib));
    }
    if (kind === "crossref") return showCrossReference(anchor);
    if (kind === "find") return showFind(anchor);
    if (kind === "check") return showCheck(anchor);
    if (kind === "list") return writeForm("插入列表",
      selectField("style","列表类型",[["bullet","项目符号列表"],["ordered","编号列表"]],"bullet")+
      textarea("items","每行一项","",true),"插入列表",data=>save(anchor,kind,{items:data.items.split("\n"),ordered:data.style==="ordered"}));
    if (["bold","italic","code"].includes(kind)) {
      const submit = {bold:"加粗",italic:"强调",code:"插入等宽文本"}[kind];
      if (anchor.selection?.text) {
        if (dialog.open) dialog.close();
        return save(anchor,kind,{});
      }
      return writeForm(submit,input("text","文字",{required:true}),submit,data=>save(anchor,kind,data));
    }
  }
  async function action(work) {
    try { await work(); } catch (error) { ui.notify(error.message || "写作操作失败。",true); }
  }
  return {open};
}
