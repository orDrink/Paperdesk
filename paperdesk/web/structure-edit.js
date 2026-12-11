import { displayText, latexText, maskedLatex } from "./latex.js";

const tableNames = "tabular\\*?|tabularx";
const formulaNames = /^(?:equation|align|alignat|gather|multline|flalign|displaymath|math|eqnarray)\*?$/;
const keywordNames = /^(?:keywords?|IEEEkeywords|indexterms)$/i;
const rule = /^(\\(?:toprule|midrule|bottomrule|hline|addlinespace)\b(?:\[[^\]\n]*\])?)/;

function trimmed(source, from, to) {
  let start = from;
  let end = to;
  while (start < end && /\s/.test(source[start])) start++;
  while (end > start && /\s/.test(source[end-1])) end--;
  return {start,end,text:source.slice(start,end)};
}

function skipSpace(source,index) {
  while (/\s/.test(source[index] || "")) index++;
  return index;
}

function group(source,index,left = "{",right = "}") {
  if (source[index] !== left) return null;
  let level = 1;
  let braces = 0;
  for (let i = index+1; i < source.length; i++) {
    const char = source[i];
    if (char === "\\") { i++; continue; }
    if (left !== "{") {
      if (char === "{") braces++;
      if (char === "}") braces--;
      if (braces) continue;
    }
    if (char === left) level++;
    if (char === right && --level === 0) return {start:index+1,end:i,next:i+1};
  }
  return null;
}

function patch(source, edits) {
  let result = source;
  for (const {start,end,text} of [...edits].sort((a,b)=>b.start-a.start)) {
    result = result.slice(0,start)+text+result.slice(end);
  }
  return result;
}

// Tabs and row breaks outside braces and math define the rectangular grid.
function splitTabular(source,from,to) {
  const chunks = [];
  let groupDepth = 0;
  let math = null;
  let cells = [];
  let chunkStart = from;
  for (let i=from; i<to; i++) {
    const char = source[i];
    if (char === "\\") {
      const next = source[i+1];
      if (next === "\\" && !groupDepth && !math) {
        const close = i+2;
        const option = skipSpace(source,close);
        const star = source[option] === "*" ? option+1 : null;
        const bracket = skipSpace(source,star ?? close);
        const gap = group(source,bracket,"[","]");
        if (!gap && source[bracket] === "[") return null;
        const terminator = gap?.next ?? star ?? close;
        chunks.push({start:chunkStart,end:i,next:terminator,cells,spacing:!!(gap || star)});
        i = terminator-1;
        chunkStart = i+1;
        cells = [];
      } else if (next === "(") { math = "\\)"; i++; }
      else if (next === ")" && math === "\\)") { math = null; i++; }
      else i++;
    } else if (char === "{") groupDepth++;
    else if (char === "}" && --groupDepth < 0) return null;
    else if (char === "$") math = math === "$" ? null : "$";
    else if (char === "%" ) return null;
    else if (char === "&" && !groupDepth && !math) cells.push(i);
  }
  if (groupDepth || math) return null;
  chunks.push({start:chunkStart,end:to,next:null,cells,spacing:false});
  return chunks;
}

function parseTabular(source) {
  const masked = maskedLatex(source);
  const openings = [...masked.matchAll(new RegExp("\\\\begin\\s*\\{("+tableNames+")\\}","g"))];
  if (openings.length !== 1) return null;
  const header = openings[0];
  const name = header[1];
  let at = skipSpace(masked,header.index+header[0].length);
  if (name !== "tabular") {
    const width = group(masked,at);
    if (!width) return null;
    at = skipSpace(masked,width.next);
  }
  if (masked[at] === "[") {
    const position = group(masked,at,"[","]");
    if (!position) return null;
    at = skipSpace(masked,position.next);
  }
  const colspec = group(masked,at);
  if (!colspec) return null;
  const close = [...masked.matchAll(/\\end\s*\{(tabular\*?|tabularx)\}/g)].filter(item=>item[1] === name);
  if (close.length !== 1 || close[0].index < colspec.next) return null;
  const bodyEnd = close[0].index;
  const body = masked.slice(colspec.next,bodyEnd);
  if (/\\verb\*?(?![A-Za-z])/.test(source.slice(colspec.next,bodyEnd)) ||
      /\\(?:multicolumn|multirow|cline|cmidrule|specialrule|noalign|begin|end|omit|span|tabularnewline|cr)\b/.test(body)) return null;
  const chunks = splitTabular(source,colspec.next,bodyEnd);
  if (!chunks) return null;
  const rows = [];
  for (const chunk of chunks) {
    const rules = [];
    let contentStart = skipSpace(source,chunk.start);
    while (contentStart < chunk.end) {
      const command = rule.exec(source.slice(contentStart,chunk.end));
      if (!command) break;
      rules.push(command[1]);
      contentStart = skipSpace(source,contentStart+command[1].length);
    }
    if (contentStart >= chunk.end && !chunk.cells.length) {
      if (chunk.next !== null) return null;
      continue;
    }
    const ranges = [];
    for (const end of [...chunk.cells,chunk.end]) {
      ranges.push(trimmed(source,contentStart,end));
      contentStart = end+1;
    }
    const start = ranges[0].start;
    const end = ranges.at(-1).end;
    if (ranges.some(range=>range.text.includes("\n"))) return null;
    rows.push({start,end,ranges,rules,terminated:chunk.next !== null,terminatorEnd:chunk.next,spacing:chunk.spacing});
  }
  if (!rows.length || rows.some(row=>row.ranges.length !== rows[0].ranges.length)) return null;
  const caption = tableCaption(source,masked,header.index,close[0].index+close[0][0].length);
  const alignment = trimmed(source,colspec.start,colspec.end);
  const simpleAlign = /^[lcr]+$/.test(alignment.text) && alignment.text.length === rows[0].ranges.length;
  const canResizeRows = rows.every((row,index)=>!row.spacing && (index<2 || row.rules.length===0));
  return {rows,caption,alignment,bodyStart:colspec.next,bodyEnd,canResizeRows,canResizeColumns:simpleAlign};
}

function tableCaption(source,masked,tableStart,tableEnd) {
  const captions = [];
  for (const match of masked.matchAll(/\\caption\b\*?/g)) {
    if (match.index >= tableStart && match.index < tableEnd) continue;
    let start = skipSpace(masked,match.index+match[0].length);
    if (masked[start] === "[") {
      const short = group(masked,start,"[","]");
      if (!short) continue;
      start = skipSpace(masked,short.next);
    }
    const long = group(masked,start);
    if (long) captions.push(trimmed(source,long.start,long.end));
  }
  return captions.length === 1 ? captions[0] : null;
}

export function parseTableEdit(source) {
  const shape = parseTabular(source);
  if (!shape) return null;
  const rows = shape.rows.map(row=>row.ranges.map(range=>range.text));
  return {
    rows,caption:shape.caption?.text ?? null,columnCount:rows[0].length,
    canResizeRows:shape.canResizeRows,canResizeColumns:shape.canResizeColumns,
  };
}

function tableCell(value) {
  const cell = String(value ?? "").trim();
  if (/[\n\r]/.test(cell)) throw new Error("请在单元格内使用单行 LaTeX。");
  const split = splitTabular(cell,0,cell.length);
  if (!split || split.length !== 1 || split[0].cells.length || /\\(?:multicolumn|multirow|begin|end|cline|noalign|[a-z]+rule|hline)\b/.test(cell)) {
    throw new Error("单元格内容必须是一个完整的 LaTeX 片段。表格中的 & 和 % 请写为 \\& 和 \\%。");
  }
  return cell;
}

function validFragment(text) {
  let level = 0;
  for (let i=0; i<text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === "{") level++;
    else if (text[i] === "}" && --level < 0) return false;
    else if (text[i] === "%") return false;
  }
  return level === 0;
}

function editFragment(value,field) {
  const text = String(value ?? "").trim();
  if (!validFragment(text)) throw new Error(field+"含有未配对的大括号或未转义的 %。");
  return text;
}

function resizedTableRows(source,shape,values) {
  const rows = shape.rows;
  const first = rows[0];
  const last = rows.at(-1);
  const firstPrefix = source.slice(shape.bodyStart,first.start);
  const footer = source.slice(last.terminatorEnd ?? last.end,shape.bodyEnd);
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const owner = rows[1] ?? first;
  const lineStart = source.lastIndexOf("\n",owner.start-1)+1;
  const indent = /^[ \t]*/.exec(source.slice(lineStart,owner.start))[0];
  const defaultPrefix = eol+indent;
  const headerTransition = rows[1] ? source.slice(first.terminatorEnd,rows[1].start) : defaultPrefix;
  const rowText = values.map((row,index)=>{
    const old = rows[index];
    const reuse = old && row.length === old.ranges.length && row.every((cell,col)=>cell === old.ranges[col].text);
    const content = reuse ? source.slice(old.start,old.end) : row.join(" & ");
    const pref = index === 0 ? firstPrefix : index === 1 ? headerTransition : defaultPrefix;
    const addTerminator = index < values.length-1 || last.terminated;
    const terminator = old?.terminated ? source.slice(old.end,old.terminatorEnd) : " \\\\";
    return pref+content+(addTerminator?terminator:"");
  }).join("");
  return rowText+footer;
}

export function replaceTableEdit(source,{rows,caption} = {}) {
  const shape = parseTabular(source);
  if (!shape) throw new Error("此表格使用需要在源码中维护的结构。");
  if (!Array.isArray(rows) || !rows.length || !Array.isArray(rows[0]) || !rows[0].length ||
      rows.some(row=>!Array.isArray(row) || row.length !== rows[0].length)) throw new Error("表格需至少有一行一列，各行列数相同。");
  const next = rows.map((row,index)=>row.map((cell,col)=>
    cell === shape.rows[index]?.ranges[col]?.text ? cell : tableCell(cell)));
  const edits = [];
  if (caption != null && shape.caption && caption !== shape.caption.text) {
    edits.push({...shape.caption,text:editFragment(caption,"表题")});
  }
  const columns = next[0].length;
  const previousColumns = shape.rows[0].ranges.length;
  if (columns !== previousColumns) {
    if (!shape.canResizeColumns) throw new Error("该表格使用自定义列格式，请在源码中调整列数。");
    const old = shape.alignment.text;
    const newSpec = old.slice(0,columns)+old.at(-1).repeat(Math.max(0,columns-old.length));
    edits.push({...shape.alignment,text:newSpec});
  }
  if (next.length !== shape.rows.length) {
    if (!shape.canResizeRows) throw new Error("该表格含有附行格式，请在源码中调整行数。");
    edits.push({start:shape.bodyStart,end:shape.bodyEnd,text:resizedTableRows(source,shape,next)});
  } else {
    for (const [index,row] of shape.rows.entries()) {
      if (columns !== previousColumns) edits.push({start:row.start,end:row.end,text:next[index].join(" & ")});
      else for (const [col,range] of row.ranges.entries()) if (range.text !== next[index][col]) {
        edits.push({...range,text:next[index][col]});
      }
    }
  }
  return patch(source,edits);
}
function equationShape(source) {
  const outer = trimmed(source,0,source.length);
  const text = maskedLatex(outer.text);
  const opening = /^\\begin\s*\{([A-Za-z*]+)\}/.exec(text);
  let start;
  let end;
  let environment;
  let inline = false;
  if (opening && formulaNames.test(opening[1])) {
    environment = opening[1];
    const closing = [...text.matchAll(/\\end\s*\{([A-Za-z*]+)\}\s*$/g)].find(match=>match[1] === environment);
    if (!closing) return null;
    start = opening[0].length;
    if (/^alignat\*?$/.test(environment)) {
      const pairs = group(text,skipSpace(text,start));
      if (!pairs) return null;
      start = pairs.next;
    }
    end = closing.index;
    inline = environment === "math";
  } else {
    const delimiters = [["\\[","\\]","displaymath",false],["\\(","\\)","math",true],["$$","$$","displaymath",false],["$","$","math",true]];
    const candidate = delimiters.find(([left,right])=>text.startsWith(left) && text.endsWith(right) && text.length >= left.length+right.length);
    if (!candidate) return null;
    if (candidate[0] === "$" && text.startsWith("$$")) return null;
    start = candidate[0].length;
    end = text.length-candidate[1].length;
    environment = candidate[2];
    inline = candidate[3];
  }
  const body = text.slice(start,end);
  const labels = [...body.matchAll(/\\label\s*\{([^{}]+)\}/g)];
  if (!labels.length && /\\label\b/.test(body)) return null;
  let label = null;
  if (labels.length) {
    const tail = labels[0];
    if (labels.length > 1 || body.slice(tail.index+tail[0].length).trim()) return null;
    label = tail[1].trim();
    end = start+tail.index;
  }
  const math = trimmed(source,outer.start+start,outer.start+end);
  if (!math.text) return null;
  return {math,label,environment,inline};
}

export function parseEquationEdit(source) {
  const shape = equationShape(source);
  return shape && {math:shape.math.text,label:shape.label,environment:shape.environment,inline:shape.inline};
}

export function replaceEquationEdit(source,{math} = {}) {
  const shape = equationShape(source);
  if (!shape) throw new Error("这个公式需在源码中编辑。");
  let text = String(math ?? "").trim();
  if (text === shape.math.text) return source;
  const masked = maskedLatex(text);
  if (!text) throw new Error("请输入公式表达式。");
  if (shape.inline && /[\r\n]/.test(text)) throw new Error("行内公式请使用单行表达式。");
  if (!validFragment(masked) || /(?<!\\)\$|\\(?:\[|\]|\(|\)|label\b)/.test(masked)) {
    throw new Error("请输入成对括号的公式内部表达式。编辑器将保留现有环境和标签。");
  }
  const nested = [];
  for (const match of masked.matchAll(/\\(begin|end)\s*\{([^{}]+)\}/g)) {
    if (formulaNames.test(match[2])) throw new Error("公式内部可用 aligned、cases 等环境。");
    if (match[1] === "begin") nested.push(match[2]);
    else if (nested.pop() !== match[2]) throw new Error("公式内部的 LaTeX 环境未成对。");
  }
  if (nested.length) throw new Error("公式内部的 LaTeX 环境未成对。");
  if (/%/.test(text) && masked.split("\n").at(-1).trimEnd().length !== text.split("\n").at(-1).trimEnd().length && !/\n/.test(source.slice(shape.math.end))) {
    throw new Error("公式尾部的注释可能隐藏后续定界符。");
  }
  if (source.includes("\r\n")) text = text.replace(/\r?\n/g,"\r\n");
  return patch(source,[{...shape.math,text}]);
}

function keywordsShape(source) {
  const outer = trimmed(source,0,source.length);
  const text = maskedLatex(outer.text);
  const environment = /^\\begin\s*\{([^{}]+)\}/.exec(text);
  if (environment && keywordNames.test(environment[1])) {
    const closing = /\\end\s*\{([^{}]+)\}\s*$/.exec(text);
    if (!closing || closing[1] !== environment[1]) return null;
    return {range:trimmed(source,outer.start+environment[0].length,outer.start+closing.index),environment:environment[1]};
  }
  const command = /^\\(keywords?|indexterms)\b\s*/i.exec(text);
  if (command) {
    const terms = group(text,command[0].length);
    if (!terms || text.slice(terms.next).trim()) return null;
    return {range:trimmed(source,outer.start+terms.start,outer.start+terms.end),environment:command[1]};
  }
  const prefix = /^(?:\\(?:noindent|small)\b\s*)*(?:\\(?:textbf|textit|textsc|emph)\b\s*\{\s*(?:key\s*words?|index\s+terms|关键词|关键字)\s*[:：—–]?\s*\}\s*[:：—–]?|(?:key\s*words?|index\s+terms|关键词|关键字)\s*[:：—–])/i.exec(text);
  if (!prefix) return null;
  const tail = /(?:\\par\b|\\\\)\s*$/.exec(text.slice(prefix[0].length));
  const end = tail ? prefix[0].length+tail.index : text.length;
  return {range:trimmed(source,outer.start+prefix[0].length,outer.start+end),environment:"text"};
}

function keywordItems(text,environment) {
  const patterns = [/\s*\\(?:sep|and)\b\s*/,/\s*[;；、]\s*/,/\s*[,，]\s*/];
  const delimiter = patterns.find(pattern=>pattern.test(text));
  const fallback = environment === "keyword" ? " \\sep " : environment === "IEEEkeywords" ? ", " : "; ";
  const separator = delimiter?.exec(text)?.[0] || fallback;
  const terms = (delimiter ? text.split(delimiter) : [text]).map(term=>term.trim()).filter(Boolean);
  const items = terms.map(displayText);
  const simple = terms.every((term,index)=>latexText(items[index]) === term);
  return {items,separator,simple};
}

export function parseKeywordsEdit(source) {
  const shape = keywordsShape(source);
  return shape && {text:shape.range.text,environment:shape.environment,...keywordItems(shape.range.text,shape.environment)};
}

export function replaceKeywordsEdit(source,{text,items} = {}) {
  const shape = keywordsShape(source);
  if (!shape) throw new Error("没有识别到关键词结构。");
  const previous = keywordItems(shape.range.text,shape.environment);
  let changed = text;
  if (Array.isArray(items)) {
    if (!previous.simple) throw new Error("此关键词含有期刊自定义命令，请用 LaTeX 模式编辑。");
    const values = items.map(value=>String(value).trim()).filter(Boolean);
    if (values.some(value=>/[\r\n]/.test(value))) throw new Error("关键词每项只使用一行。");
    if (values.length === previous.items.length && values.every((value,index)=>value === previous.items[index])) return source;
    changed = values.map(latexText).join(previous.separator);
  }
  if (String(changed ?? "").trim() === shape.range.text) return source;
  const next = editFragment(changed,"关键词");
  return patch(source,[{...shape.range,text:next}]);
}
