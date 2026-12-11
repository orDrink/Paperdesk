import { displayText, latexText, maskedLatex, visualBlocks } from "./latex.js";

const inlineKinds = new Set(["inline-equation", "citation", "crossref", "bold", "italic", "code"]);
const sectionKinds = new Set(["section", "subsection", "subsubsection"]);
const keyPattern = /^[A-Za-z0-9][A-Za-z0-9:._+/\-]*$/;

function bracedEnd(source, start) {
  let depth = 0;
  for (let i = start; i < source.length; i++) {
    if (source[i] === "\\" && "{}".includes(source[i+1])) {
      i++;
      continue;
    }
    if (source[i] === "{") depth++;
    if (source[i] === "}" && --depth === 0) return i+1;
  }
  return -1;
}

function structure(source) {
  const masked = maskedLatex(source);
  const begin = /\\begin\s*\{document\}/.exec(masked);
  const end = /\\end\s*\{document\}/.exec(masked);
  const invalid = /\\documentclass\b/.test(masked) && !begin;
  const first = begin ? begin.index + begin[0].length : 0;
  const realEnd = end && end.index >= first ? end.index : source.length;
  const body = masked.slice(first, realEnd);
  const rearMatter = /^[ \t]*\\(?:bibliographystyle|bibliography|printbibliography)(?![A-Za-z])/m.exec(body);
  const last = rearMatter ? first + rearMatter.index : realEnd;
  const ranges = [];
  const stack = [];
  const commands = /\\(begin|end)\s*\{([^{}\s]+)\}|\\\[|\\\]|\$\$/g;
  for (const match of masked.slice(first, last).matchAll(commands)) {
    const from = first + match.index;
    const to = from + match[0].length;
    if (match[1] === "begin" || match[0] === "\\[" || (match[0] === "$$" && stack.at(-1)?.type !== "$$")) {
      stack.push({ type:match[2] || match[0], from });
    } else {
      const type = match[2] || (match[0] === "\\]" ? "\\[" : "$$");
      if (stack.at(-1)?.type !== type) continue;
      const open = stack.pop();
      ranges.push({ ...open, to });
    }
  }
  for (const open of stack) ranges.push({ ...open, to:last, open:true });
  return { masked, first, last, realEnd, begin, invalid, ranges };
}

function inlineTokens(masked, first, last) {
  const text = masked.slice(first, last);
  const tokens = [];
  const commands = /\\[A-Za-z@]+\*?(?:\s*\[[^\]\n]*\])?\s*\{|\\\([^\n]*?\\\)|(?<!\\)\$[^$\n]+\$/g;
  for (const match of text.matchAll(commands)) {
    const start = first + match.index;
    let end = start + match[0].length;
    if (match[0].endsWith("{")) {
      end = bracedEnd(masked, end-1);
      if (end < 0 || end > last) end = last;
    }
    tokens.push({ start, end });
  }
  return tokens;
}

function inRange(position, first, last) {
  return first <= position && position <= last;
}

function validSelection(selection, size) {
  if (!selection || !Number.isInteger(selection.start) || !Number.isInteger(selection.end)) return null;
  return inRange(selection.start,0,size) && inRange(selection.end,selection.start,size)
    ? selection : null;
}

function proseBlocks(source, ctx) {
  return visualBlocks(source).filter(block => ["paragraph","abstract"].includes(block.type) &&
    inRange(block.start,ctx.first,ctx.last) && inRange(block.end,block.start,ctx.last));
}

function insideRange(ranges, index) {
  return ranges.filter(range => range.from < index && (index < range.to || range.open && index === range.to));
}

function safeInlineContext(source, ctx, selection, format) {
  const prose = proseBlocks(source, ctx);
  let block = selection && prose.find(item => selection.start >= item.start && selection.end <= item.end);
  let sameSelection = Boolean(block);
  if (block && insideRange(ctx.ranges, selection.end).some(range => range.type !== "abstract")) {
    block = null;
    sameSelection = false;
  }
  if (!block) block = prose.findLast(item => item.type === "paragraph" &&
    !insideRange(ctx.ranges, item.end).length);
  let end = sameSelection ? selection.end : (block?.end ?? ctx.last);
  if (!block) {
    if (ctx.ranges.some(range => range.open && range.from <= end)) {
      throw new Error("请先补齐尚未结束的 LaTeX 环境。");
    }
    return { start:end,end,block:null };
  }
  const tokens = inlineTokens(ctx.masked, block.start, block.end);
  let start = format && sameSelection ? selection.start : end;
  for (const token of tokens) {
    if (token.start < start && start < token.end) start = format ? token.start : token.end;
    if (token.start < end && end < token.end) end = token.end;
  }
  if (!format) start = end;
  const previousOnLine = source.lastIndexOf("\n",end-1) + 1;
  const comment = /(?<!\\)(?:\\\\)*%/.exec(source.slice(previousOnLine,end));
  if (comment) {
    end = previousOnLine + comment.index + comment[0].length - 1;
    if (!format) start = end;
    if (start > end) throw new Error("请将光标移到正文文字处再应用格式。");
  }
  return { start,end,block };
}

function blockPosition(source, ctx, selection) {
  let position = selection && inRange(selection.end,ctx.first,ctx.last) ? selection.end : ctx.last;
  const container = insideRange(ctx.ranges, position).sort((a,b)=>a.from-b.from)[0];
  if (container?.open) throw new Error("请先补齐尚未结束的 LaTeX 环境。");
  if (container) return container.to;
  const nearby = visualBlocks(source).find(block =>
    (block.outerStart ?? block.start) <= position && position <= (block.outerEnd ?? block.end) && block.end >= ctx.first);
  if (nearby) position = Math.min(ctx.last, nearby.outerEnd ?? nearby.end);
  const lineEnd = source.indexOf("\n",position);
  const right = lineEnd < 0 ? source.length : lineEnd;
  if (/^[ \t]*%/.test(source.slice(position,right))) position = right;
  return position;
}

function cleanText(value, fallback = "") {
  return String(value ?? fallback).replace(/\r\n?/g,"\n").trim();
}

function singleText(value, fallback = "") {
  return latexText(cleanText(value,fallback).replace(/\s+/g," "));
}

function referenceKey(value, desc) {
  const key = cleanText(value);
  if (!keyPattern.test(key)) throw new Error(desc + "应使用英文字母、数字及常见分隔符。");
  return key;
}

function labelLine(value, ctx) {
  if (!cleanText(value)) return "";
  const key = referenceKey(value,"LaTeX 标签");
  if (ctx && Array.from(ctx.masked.matchAll(/\\label\s*\{([^{}]+)\}/g)).some(match => match[1] === key)) {
    throw new Error("当前稿件文件已有标签 " + key + "。");
  }
  return "\\label{" + key + "}";
}

function mathBody(value, inline) {
  let math = cleanText(value, "E = mc^2");
  if (math.startsWith("\\(") && math.endsWith("\\)") || math.startsWith("\\[") && math.endsWith("\\]")) {
    math = math.slice(2,-2).trim();
  } else if (math.startsWith("$$") && math.endsWith("$$")) {
    math = math.slice(2,-2).trim();
  } else if (math.startsWith("$") && math.endsWith("$")) {
    math = math.slice(1,-1).trim();
  }
  if (!math) throw new Error("请输入数学公式。");
  const syntax = maskedLatex(math);
  if (/(?<!\\)\$|\\[()[\]]|\\(?:begin|end)\s*\{(?:document|equation\*?|align\*?|displaymath)\}/.test(syntax) ||
      (inline && (/\n/.test(math) || /(?<!\\)(?:\\\\)*%/.test(math)))) {
    throw new Error(inline ? "请输入一行公式内容。" : "请输入公式内容，外层公式环境由工作台生成。");
  }
  if (syntax.trim().length === 0 || /\n\s*\n/.test(syntax)) throw new Error("公式内请避免空白段落。");
  return math;
}

function figurePath(value) {
  const path = cleanText(value).replaceAll("\\","/");
  if (!path || path.split("/").some(part => !part || part === "." || part === "..") ||
    /[{}#%&$^~:\r\n]/.test(path)) {
    throw new Error("请选择项目内可供 LaTeX 使用的图件路径。");
  }
  return path;
}

function tableData(fields) {
  const headers = fields.headers ?? ["Item","Value"];
  const rows = fields.rows ?? [["Sample","1"]];
  if (!Array.isArray(headers) || !headers.length || headers.length > 16 ||
      !Array.isArray(rows) || rows.length > 200 || rows.some(row => !Array.isArray(row) || row.length !== headers.length)) {
    throw new Error("请提供表头，并确认每行和表头的列数相同。");
  }
  return { headers, rows };
}

function result(source, start, end, insert, selectedStart = insert.length, selectedEnd = selectedStart) {
  return {
    text:source.slice(0,start) + insert + source.slice(end),
    start:start + selectedStart, end:start + selectedEnd, insertedStart:start,
  };
}

function boundaryBefore(text, offset) {
  if (!offset) return "";
  const tail = text.slice(0,offset);
  return /\n[ \t]*\n[ \t]*$/.test(tail) ? "" : /\n[ \t]*$/.test(tail) ? "\n" : "\n\n";
}

function boundaryAfter(text, offset) {
  if (offset === text.length) return "\n";
  const head = text.slice(offset);
  return /^[ \t]*\n[ \t]*\n/.test(head) ? "" : /^[ \t]*\n/.test(head) ? "\n" : "\n\n";
}

function blockInsert(source, position, markup, selection = null) {
  const before = boundaryBefore(source,position);
  const after = boundaryAfter(source,position);
  const start = selection ? before.length + selection.start : before.length + markup.length;
  const finish = selection ? before.length + selection.end : start;
  return {
    ...result(source,position,position,before+markup+after,start,finish),
    insertedStart:position + before.length,
  };
}

function fieldSelection(markup, field) {
  const start = field ? markup.indexOf(field) : 0;
  return { start, end:start+field.length };
}

function blockMarkup(kind, fields, ctx) {
  if (kind === "paragraph") {
    const text = latexText(cleanText(fields.text));
    return { markup:text, selection:fieldSelection(text,text) };
  }
  if (sectionKinds.has(kind)) {
    const title = singleText(fields.title,"Section title");
    if (!title) throw new Error("请输入标题。");
    const label = labelLine(fields.label,ctx);
    return { markup:"\\"+kind+"{"+title+"}"+(label?"\n"+label:""),
      selection:{ start:kind.length+2,end:kind.length+2+title.length } };
  }
  if (kind === "equation") {
    const equation = mathBody(fields.math,false);
    const numbered = fields.numbered !== false;
    const label = numbered ? labelLine(fields.label,ctx) : "";
    const prefix = numbered ? "\\begin{equation}\n  " : "\\[\n  ";
    return { markup:prefix+equation+(label?"\n  "+label:"")+"\n"+(numbered?"\\end{equation}":"\\]"),
      selection:{ start:prefix.length,end:prefix.length+equation.length } };
  }
  if (kind === "figure") {
    const path = figurePath(fields.path);
    const caption = singleText(fields.caption,"Figure caption");
    const label = labelLine(fields.label,ctx);
    const width = fields.width === "" || fields.width == null ? 0.85 : Number(fields.width);
    if (!Number.isFinite(width) || width < 0.1 || width > 1) throw new Error("图宽应是正文宽度的 0.1 到 1 倍。");
    const markup = [
      "\\begin{figure}[htbp]", "  \\centering", "  \\includegraphics[width="+width+"\\linewidth]{"+path+"}",
      "  \\caption{"+caption+"}", label ? "  "+label : "", "\\end{figure}",
    ].filter(Boolean).join("\n");
    return { markup, selection:fieldSelection(markup,caption) };
  }
  if (kind === "table") {
    const caption = singleText(fields.caption,"Table caption");
    const label = labelLine(fields.label,ctx);
    const data = tableData(fields);
    const lines = [data.headers,...data.rows].map(row => "    "+row.map(cell=>singleText(cell)).join(" & ")+" \\\\");
    const markup = [
      "\\begin{table}[htbp]","  \\centering","  \\caption{"+caption+"}",label ? "  "+label : "",
      "  \\begin{tabular}{"+"l".repeat(data.headers.length)+"}","    \\hline",lines[0],"    \\hline",
      ...lines.slice(1),"    \\hline","  \\end{tabular}","\\end{table}",
    ].filter(Boolean).join("\n");
    return { markup,selection:fieldSelection(markup,caption) };
  }
  if (kind === "list") {
    const list = fields.ordered ? "enumerate" : "itemize";
    const items = (Array.isArray(fields.items) ? fields.items : ["First item","Second item"])
      .map(item=>singleText(item)).filter(Boolean).slice(0,100);
    if (!items.length) throw new Error("请输入至少一个列表项目。");
    const markup = "\\begin{"+list+"}\n"+items.map(item=>"  \\item "+item).join("\n")+"\n\\end{"+list+"}";
    return { markup,selection:fieldSelection(markup,items[0]) };
  }
  throw new Error("未识别的 LaTeX 插入操作。");
}

function inlineMarkup(source, kind, fields, target) {
  if (kind === "citation") {
    const keys = Array.isArray(fields.keys) ? [...new Set(fields.keys.map(key=>referenceKey(key,"文献键")))] : [];
    if (!keys.length) throw new Error("请先选择参考文献。");
    return { markup:"\\cite{"+keys.join(",")+"}" };
  }
  if (kind === "crossref") return { markup:"\\ref{"+referenceKey(fields.label,"交叉引用标签")+"}" };
  if (kind === "inline-equation") {
    const math = mathBody(fields.math,true);
    return { markup:"$"+math+"$", selection:{start:1,end:math.length+1} };
  }
  const selected = source.slice(target.start,target.end);
  const text = fields.text != null ? singleText(fields.text) : kind === "code" ? singleText(displayText(selected)) : selected;
  if (!text) throw new Error("请先选择需要应用格式的文字。");
  const command = { bold:"textbf",italic:"emph",code:"texttt" }[kind];
  return { markup:"\\"+command+"{"+text+"}", selection:{start:command.length+2,end:command.length+2+text.length} };
}

export function ensureGraphicx(source) {
  const ctx = structure(source);
  if (!ctx.begin) return source;
  const head = ctx.masked.slice(0,ctx.begin.index);
  const packages = /\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\]\s*)?\{([^{}]*)\}/g;
  if (Array.from(head.matchAll(packages)).some(match => match[1].split(",").some(name=>name.trim() === "graphicx"))) {
    return source;
  }
  const at = ctx.begin.index;
  const before = source.slice(0,at);
  return before + (before.endsWith("\n") ? "" : "\n") + "\\usepackage{graphicx}\n" + source.slice(at);
}

export function insertWriting(source, kind, fields = {}, selection = null) {
  const ctx = structure(source);
  if (ctx.invalid) throw new Error("请先补齐 LaTeX 入口文件的 document 环境。");
  selection = validSelection(selection,source.length);
  if (inlineKinds.has(kind)) {
    const target = safeInlineContext(source,ctx,selection,["bold","italic","code"].includes(kind));
    const item = inlineMarkup(source,kind,fields,target);
    if (!target.block) return blockInsert(source,target.start,item.markup,item.selection);
    const { start,end } = target;
    return result(source,start,end,item.markup,item.selection?.start,item.selection?.end);
  }
  const item = blockMarkup(kind,fields,ctx);
  const changed = blockInsert(source,blockPosition(source,ctx,selection),item.markup,item.selection);
  if (kind === "paragraph" && !item.markup) return { ...changed,openSource:true };
  if (kind !== "figure" || !ctx.begin) return changed;
  const text = ensureGraphicx(changed.text);
  const shift = text.length - changed.text.length;
  return { text,start:changed.start+shift,end:changed.end+shift,insertedStart:changed.insertedStart+shift };
}

export function splitParagraph(source, caret, block) {
  if (!block || block.type !== "paragraph" || !Number.isInteger(caret) || !inRange(caret,block.start,block.end)) {
    throw new Error("请将光标放在段落文字中。");
  }
  const ctx = structure(source);
  const token = inlineTokens(ctx.masked,block.start,block.end).find(item=>item.start < caret && caret < item.end);
  if (token) caret = token.end;
  const before = source.slice(block.start,caret);
  const following = source.slice(caret,block.end);
  if (!before.trim()) return { text:source,start:caret,end:caret,insertedStart:caret };
  const start = caret - (before.match(/[ \t]*$/)?.[0].length || 0);
  const end = caret + (following.match(/^[ \t]*/)?.[0].length || 0);
  return { ...result(source,start,end,"\n\n"),openSource:!following.trim() };
}

export function labelEntries(source) {
  const ctx = structure(source);
  return Array.from(ctx.masked.matchAll(/\\label\s*\{([^{}]+)\}/g), match => {
    const environment = insideRange(ctx.ranges,match.index).sort((a,b)=>b.from-a.from).find(range=>
      /^(?:figure|table|equation|align|gather)/.test(range.type));
    const kind = environment?.type.replace(/\*$/,"") || "other";
    return { label:match[1],kind };
  });
}
