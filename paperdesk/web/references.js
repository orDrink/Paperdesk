const keyPattern = /^[a-z0-9][a-z0-9:._+/-]*$/i;
const fieldPattern = /[a-z][a-z0-9_-]*/iy;
const entryTypes = new Set([
  "article", "book", "booklet", "inbook", "incollection", "inproceedings",
  "conference", "manual", "mastersthesis", "misc", "online", "phdthesis",
  "proceedings", "techreport", "report", "thesis", "unpublished",
]);
const monthNames = new Map([
  ["jan","January"], ["feb","February"], ["mar","March"], ["apr","April"],
  ["may","May"], ["jun","June"], ["jul","July"], ["aug","August"],
  ["sep","September"], ["oct","October"], ["nov","November"], ["dec","December"],
]);

export function isReferenceKey(key) {
  return typeof key === "string" && keyPattern.test(key);
}

function escaped(source, index) {
  let count = 0;
  while (index > 0 && source[--index] === "\\") count++;
  return count % 2 === 1;
}

function skipSpace(source, index) {
  while (index < source.length) {
    if (/\s/.test(source[index])) index++;
    else if (source[index] === "%") {
      const newline = source.indexOf("\n", index);
      index = newline === -1 ? source.length : newline + 1;
    } else break;
  }
  return index;
}

function readValueSegment(source, index, macros) {
  const start = index;
  const opening = source[index];
  if (opening !== "{" && opening !== '"') {
    while (index < source.length && !/[\s,{}()"=#%@]/.test(source[index])) index++;
    if (index === start) return null;
    const token = source.slice(start,index);
    return {value:macros.get(token.toLowerCase()) ?? token, end:index};
  }
  let depth = 0;
  for (index++; index < source.length; index++) {
    const char = source[index];
    if (escaped(source,index)) continue;
    if (char === opening && opening === "{") depth++;
    else if (char === "{" && opening === '"') depth++;
    else if (char === "}" && depth > 0) depth--;
    else if ((char === "}" && opening === "{") || (char === '"' && opening === '"' && !depth)) {
      return {value:source.slice(start+1,index),end:index+1};
    }
  }
  return null;
}

function readValue(source, index, macros) {
  let value = "";
  for (;;) {
    const segment = readValueSegment(source,skipSpace(source,index),macros);
    if (!segment) return null;
    value += segment.value;
    index = skipSpace(source,segment.end);
    if (source[index] !== "#") return {value,end:index};
    index++;
  }
}

function readFields(source, index, close, macros) {
  const fields = new Map();
  index = skipSpace(source,index);
  while (source[index] !== close) {
    fieldPattern.lastIndex = index;
    const field = fieldPattern.exec(source);
    if (!field) return null;
    index = skipSpace(source,fieldPattern.lastIndex);
    if (source[index] !== "=") return null;
    const value = readValue(source,index+1,macros);
    const name = field[0].toLowerCase();
    if (!value || fields.has(name)) return null;
    fields.set(name,value.value);
    index = value.end;
    if (source[index] === close) break;
    if (source[index] !== ",") return null;
    index = skipSpace(source,index+1);
  }
  return {fields,end:index+1};
}

function readCommentRecord(source,index,open,close) {
  let depth = 1;
  while (index < source.length) {
    const char = source[index];
    if (!escaped(source,index)) {
      if (char === open) depth++;
      else if (char === close && --depth === 0) return index+1;
    }
    index++;
  }
  return null;
}

function readRecord(source, index, macros) {
  const signature = /^@([a-z][a-z0-9_-]*)\s*([{(])/i.exec(source.slice(index));
  if (!signature) return null;
  const type = signature[1].toLowerCase();
  const opening = signature[2];
  const close = opening === "{" ? "}" : ")";
  index += signature[0].length;
  if (type === "comment") {
    const end = readCommentRecord(source,index,opening,close);
    return end == null ? null : {end};
  }
  index = skipSpace(source,index);
  if (type === "string") {
    const record = readFields(source,index,close,macros);
    if (!record || record.fields.size !== 1) return null;
    for (const [name,value] of record.fields) macros.set(name,value);
    return {end:record.end};
  }
  if (type === "preamble") {
    const value = readValue(source,index,macros);
    if (!value) return null;
    const end = source[value.end] === "," ? skipSpace(source,value.end+1) : value.end;
    return source[end] === close ? {end:end+1} : null;
  }

  const keyMatch = /^[^\s,{}()"=%#\\@]+/.exec(source.slice(index));
  if (!keyMatch) return null;
  const key = keyMatch[0];
  index = skipSpace(source,index+key.length);
  if (source[index] === close) return {type,key,fields:new Map(),end:index+1};
  if (source[index] !== ",") return null;
  const data = readFields(source,index+1,close,macros);
  return data && {type,key,...data};
}

function readableValue(value = "") {
  return value.replace(/\\([%&_$#{}])|[{}]/g,(_match,literal) => literal || "").trim().replace(/\s+/g," ");
}

function parse(text, path, strict) {
  const source = String(text ?? "").replace(/^\uFEFF/,"");
  const entries = [];
  const macros = new Map(monthNames);
  let index = skipSpace(source,0);
  while (index < source.length) {
    const record = source[index] === "@" ? readRecord(source,index,macros) : null;
    if (!record) {
      if (strict) {
        const line = source.slice(0,index).split("\n").length;
        throw new Error("第 "+line+" 行附近的 BibTeX 格式无效。请检查条目类型、字段分隔符和括号。");
      }
      index = source.indexOf("@",index+1);
      if (index < 0) break;
      continue;
    }
    if (record.key) {
      const value = name => readableValue(record.fields.get(name));
      entries.push({
        key:record.key,type:record.type,title:value("title"),author:value("author") || value("editor"),
        year:value("year") || value("date").match(/^\d{4}/)?.[0] || "",doi:value("doi"),
        journal:value("journal") || value("journaltitle") || value("booktitle"),path,
      });
    }
    index = skipSpace(source,record.end);
  }
  return entries;
}

export function parseBibTeX(text,path = "") {
  return parse(text,path,false);
}

export function validateBibTeX(text,existingEntries = []) {
  const entries = parse(text,"",true);
  if (!entries.length) throw new Error("请粘贴至少一条完整的 BibTeX 记录。");
  const seen = new Set(existingEntries.map(record => String(record.key ?? record).toLowerCase()));
  for (const entry of entries) {
    const key = entry.key.toLowerCase();
    if (seen.has(key)) throw new Error("文献键 "+entry.key+" 已存在。请选择现有条目或更换键。");
    seen.add(key);
  }
  return entries;
}

function termsMatch(query,values) {
  const candidate = values.join(" ").toLowerCase();
  return query.trim().toLowerCase().split(/\s+/).every(term => candidate.includes(term));
}

export function findBibliographyEntries(files, query = "") {
  return files.filter(file => /\.bib$/i.test(file.path))
    .flatMap(file => parseBibTeX(file.text,file.path))
    .filter(entry => termsMatch(query,[entry.key,entry.title,entry.author,entry.year,entry.doi,entry.journal,entry.path]));
}

function maskTeX(text) {
  const mask = fragment => fragment.replace(/[^\r\n]/g," ");
  let source = text.replace(/\\verb\*?([^\sA-Za-z])(?:(?!\1)[^\n])*\1/g,mask);
  source = source.replace(/[^\n]+/g,line => {
    let position = line.indexOf("%");
    while (position >= 0) {
      if (!escaped(line,position)) return line.slice(0,position)+mask(line.slice(position));
      position = line.indexOf("%",position+1);
    }
    return line;
  });
  return source.replace(
    /\\begin\s*\{(verbatim\*?|Verbatim|lstlisting|minted|comment)\}[\s\S]*?\\end\s*\{\1\}/g,mask,
  );
}

function labelKind(key,environments,lastSection,position) {
  const prefix = key.split(":",1)[0].toLowerCase();
  const known = {fig:"figure",figure:"figure",tab:"table",tbl:"table",table:"table",eq:"equation",equation:"equation",sec:"section",chap:"section",app:"section"};
  if (key.includes(":") && Object.hasOwn(known,prefix)) return known[prefix];
  const target = environments.findLast(name => /^(?:figure|table|equation|align|gather|multline|flalign|alignat|displaymath)\*?$/.test(name));
  if (target) {
    return target.startsWith("figure") ? "figure" : target.startsWith("table") ? "table" : "equation";
  }
  return position - lastSection < 320 ? "section" : "other";
}

export function findLabels(files,query = "") {
  return files.filter(file => /\.(?:tex|ltx)$/i.test(file.path)).flatMap(({path,text}) => {
    const source = maskTeX(String(text ?? ""));
    const labels = [];
    const environments = [];
    let lastSection = -Infinity;
    let line = 1;
    let newline = source.indexOf("\n");
    for (const match of source.matchAll(/\\(begin|end|label)\s*\{([^{}]+)\}|\\(?:chapter|section|subsection|subsubsection)\*?(?=[\s{[])/g)) {
      const [,cmd,value] = match;
      if (escaped(source,match.index)) continue;
      if (cmd === "begin") environments.push(value);
      else if (cmd === "end") {
        const locator = environments.lastIndexOf(value);
        if (locator >= 0) environments.length = locator;
      } else if (cmd === "label") {
        const key = value.trim();
        while (newline !== -1 && newline < match.index) {
          line++;
          newline = source.indexOf("\n",newline+1);
        }
        if (isReferenceKey(key)) labels.push({
          key,path,line,
          kind:labelKind(key,environments,lastSection,match.index),
        });
      } else lastSection = match.index;
    }
    return labels;
  }).filter(label => termsMatch(query,[label.key,label.path,label.kind]));
}

function referencesOn(source) {
  return Array.from(source.matchAll(/\\(addbibresource|bibliography)\s*(?:\[[^\]\r\n]*\]\s*)?\{([^{}]+)\}/g))
    .filter(match => !escaped(source,match.index));
}

function withBibExt(path) {
  return /\.bib$/i.test(path) ? path : path+".bib";
}

export function findBibliographySources(files) {
  return files.filter(file => /\.(?:tex|ltx)$/i.test(file.path)).flatMap(({path,text}) =>
    referencesOn(maskTeX(String(text ?? ""))).flatMap(match =>
      (match[1] === "bibliography" ? match[2].split(",") : [match[2]]).map(value => value.trim()).filter(Boolean)
        .map(value => ({path,command:match[1],source:withBibExt(value)})),
    ),
  );
}

function usesBiblatex(source) {
  return /\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\]\s*)?\{(?:[^{}]*,\s*)?biblatex(?:\s*,[^{}]*)?\s*\}/.test(source) ||
    /\\(?:addbibresource\s*(?=[{[])|printbibliography\b)/.test(source);
}

export function bibliographySetup(files) {
  const sources = files.filter(file => /\.(?:tex|ltx)$/i.test(file.path)).map(file => maskTeX(String(file.text ?? "")));
  return {
    sources:findBibliographySources(files),
    usesBiblatex:sources.some(usesBiblatex),
    usesThebibliography:sources.some(source => /\\begin\s*\{thebibliography\}/.test(source)),
    printsBibliography:sources.some(source => /\\printbibliography\b/.test(source)),
  };
}

function normalizedPath(path) {
  const pieces = [];
  for (const segment of path.split("/")) {
    if (segment === ".") continue;
    if (segment === "..") pieces.pop();
    else if (segment) pieces.push(segment);
  }
  return pieces.join("/");
}

export function connectBibliography(mainText,entryPath,bibPath) {
  const source = maskTeX(mainText);
  const target = normalizedPath(bibPath);
  const parent = entryPath.includes("/") ? entryPath.slice(0,entryPath.lastIndexOf("/")) : "";
  const commands = referencesOn(source);
  const referenced = command => (command[1] === "bibliography" ? command[2].split(",") : [command[2]]);
  const alreadyLinked = commands.some(command => referenced(command).some(value => {
    const linked = withBibExt(value.trim());
    return normalizedPath(linked) === target || (parent && normalizedPath(parent+"/"+linked) === target);
  }));
  const latex = usesBiblatex(source);
  const printed = /\\printbibliography\b/.test(source);
  if (alreadyLinked && (!latex || printed)) return mainText;
  if (!/^[a-z0-9_./-]+\.bib$/i.test(bibPath) || bibPath.startsWith("/") || bibPath.split("/").some(part => !part || part === "." || part === "..")) {
    throw new Error("自动连接文献库使用项目内的 .bib 路径，路径可包含字母、数字、下划线、连字符、点和斜线。");
  }
  const begin = /\\begin\s*\{document\}/.exec(source);
  const end = /\\end\s*\{document\}/.exec(source);
  if (!begin || !end || end.index <= begin.index) throw new Error("请在完整的 LaTeX 入口文稿中配置参考文献。");
  if (/\\begin\s*\{(?:thebibliography|refsection|refsegment)\}|\\(?:bibliographystyle|bibliography)\s*\{[^{}]*\\/.test(source)) {
    throw new Error("该模板具有自定义参考文献结构。请在 LaTeX 源码中连接文献库。");
  }
  const newline = mainText.includes("\r\n") ? "\r\n" : "\n";
  const after = value => newline+value+newline;
  if (latex) {
    const addResource = alreadyLinked ? "" : "\\addbibresource{"+target+"}"+newline;
    let next = mainText;
    if (!printed) next = next.slice(0,end.index)+after("\\printbibliography")+next.slice(end.index);
    return next.slice(0,begin.index)+addResource+next.slice(begin.index);
  }
  const standard = commands.filter(command => command[1] === "bibliography");
  if (standard.length > 1) throw new Error("模板配置了多个参考文献列表。请在 LaTeX 源码中连接文献库。");
  const withoutExt = target.slice(0,-4);
  if (standard.length === 1) {
    const directive = standard[0];
    const close = directive.index+directive[0].length-1;
    const separator = directive[2].trimEnd().endsWith(",") ? "" : ",";
    return mainText.slice(0,close)+separator+withoutExt+mainText.slice(close);
  }
  const style = /\\bibliographystyle\s*\{[^{}]+\}/.test(source) ? "" : "\\bibliographystyle{plain}"+newline;
  return mainText.slice(0,end.index)+after(style+"\\bibliography{"+withoutExt+"}")+mainText.slice(end.index);
}

const latexEscapes = {
  "\\":"\\textbackslash{}", "{":"\\{", "}":"\\}", "%":"\\%", "$":"\\$", "&":"\\&", "#":"\\#",
  "_":"\\_", "~":"\\textasciitilde{}", "^":"\\textasciicircum{}",
};

function formattedValue(value) {
  return value.replace(/[\\{}%$&#_~^]/g,char => latexEscapes[char]);
}

export function formatBibTeX(fields) {
  const value = (name,fallback = "") => String(fields[name] ?? fallback).trim().replace(/\s+/g," ");
  const type = value("type","article").toLowerCase();
  const key = value("key");
  const title = value("title");
  const author = value("author");
  const year = value("year");
  const doi = value("doi").replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/i,"");
  const url = value("url");
  if (!isReferenceKey(key)) throw new Error("文献键应以字母或数字开头，且只使用字母、数字或 : . _ + / -。");
  if (!entryTypes.has(type)) throw new Error("请选择受支持的 BibTeX 条目类型。");
  if (!title || !author || !/^\d{4}$/.test(year)) throw new Error("请填写文献标题、作者和四位年份。");
  if (doi && !/^10\.\d{4,9}\/[^\s{}"\\]+$/i.test(doi)) throw new Error("DOI 格式无效。");
  if (url && !/^https?:\/\/[^\s{}"\\]+$/i.test(url)) throw new Error("链接填入以 http:// 或 https:// 开头的地址。");
  const journalField = ["incollection","inproceedings","conference"].includes(type) ? "booktitle" : "journal";
  const rows = [
    ["author",author],["title",title],["year",year],[journalField,value("journal")],
    ["publisher",value("publisher")],["volume",value("volume")],["number",value("number")],["pages",value("pages")],["doi",doi],["url",url],
  ].filter(([,content]) => content).map(([field,content]) => {
    const formatted = ["doi","url"].includes(field) ? content : formattedValue(content);
    return "  "+field+" = {"+formatted+"}";
  });
  return "@"+type+"{"+key+",\n"+rows.join(",\n")+"\n}";
}
