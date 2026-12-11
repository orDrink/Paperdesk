function lineAt(source, offset) {
  return source.slice(0, offset).split("\n").length;
}

// Keep source offsets while hiding comments and literal examples from structural matching.
export function maskedLatex(source) {
  const tokens = /\\(?:begin\s*\{(?:verbatim\*?|Verbatim|lstlisting|minted|comment)\}|verb\*?(?![A-Za-z])|[\\%])|%[^\r\n]*/g;
  const blank = text => text.replace(/[^\r\n]/g," ");
  let result = "";
  let position = 0;
  for (let match; (match = tokens.exec(source));) {
    const value = match[0];
    result += source.slice(position,match.index);
    let end = tokens.lastIndex;
    if (value[0] === "%") {
      result += blank(value);
    } else if (/^\\begin/.test(value)) {
      const environment = value.slice(value.indexOf("{")+1,-1);
      const marker = "\\end{"+environment+"}";
      const close = source.indexOf(marker,end);
      end = close < 0 ? source.length : close+marker.length;
      result += value+blank(source.slice(match.index+value.length,close < 0 ? end : close));
      if (close >= 0) result += marker;
    } else if (value.startsWith("\\verb")) {
      const delimiter = source[end];
      if (delimiter && !/\s/.test(delimiter)) {
        const close = source.indexOf(delimiter,end+1);
        const nextLine = source.indexOf("\n",end+1);
        if (close >= 0 && (nextLine < 0 || close < nextLine)) end = close+1;
      }
      result += blank(source.slice(match.index,end));
    } else {
      result += value === "\\%" ? value : blank(value);
    }
    position = end;
    tokens.lastIndex = end;
  }
  return result+source.slice(position);
}

function groupEnd(masked,start,limit) {
  let depth = 1;
  for (let index = start+1; index < limit; index++) {
    const char = masked[index];
    if (char === "\\") {
      if (/[{}\\]/.test(masked[index+1] || " ")) index++;
    } else if (char === "{") depth++;
    else if (char === "}" && --depth === 0) return index;
  }
  return -1;
}

function balancedEnvironment(masked,name,start,limit) {
  const tokens = /\\(begin|end)\s*\{\s*([A-Za-z][\w*.-]*)\s*\}/g;
  const stack = [name];
  tokens.lastIndex = start;
  for (let match; (match = tokens.exec(masked)) && tokens.lastIndex <= limit;) {
    if (match[1] === "begin") stack.push(match[2]);
    else if (match[2] === stack.at(-1)) {
      stack.pop();
      if (!stack.length) return {end:match.index,finish:tokens.lastIndex};
    }
  }
  return null;
}

function trimBounds(masked,start,end) {
  while (start < end && /\s/.test(masked[start])) start++;
  while (end > start && /\s/.test(masked[end-1])) end--;
  return [start,end];
}

const blockTokens = /\\begin\s*\{\s*([A-Za-z][\w*.-]*)\s*\}|\\(title|author|section|subsection|subsubsection|keywords?)\*?[ \t]*(?:\[[^\]\r\n]*\])?\s*\{|\\\[|(?<!\\)\$\$|^[ \t]*(?:\\noindent\b[ \t]*)?(?:\\(?:textbf|textit|emph)\s*\{[ \t]*(key[ \t]*words?|index[ \t]+terms|关键词)[ \t]*[:：—–]?[ \t]*\}[ \t]*[:：—–]?|(key[ \t]*words?|index[ \t]+terms|关键词)[ \t]*[:：—–])[ \t]*|^[ \t]*\\(?:maketitle|tableofcontents|bibliography|bibliographystyle|printbibliography|input|include)\b[^\r\n]*/gim;

export function visualBlocks(source) {
  const masked = maskedLatex(source);
  const begin = /\\begin\s*\{\s*document\s*\}/.exec(masked);
  const bodyStart = begin ? begin.index+begin[0].length : 0;
  const bodyEnd = masked.slice(bodyStart).search(/\\end\s*\{\s*document\s*\}/);
  const blocks = [];
  function block(type,start,end,fields={}) {
    return {type,start,end,outerStart:start,outerEnd:end,
      content:source.slice(start,end),line:lineAt(source,start),...fields};
  }
  function keyword(start,end,bounds,label="Keywords") {
    const [first,last] = trimBounds(masked,start,end);
    return block("keywords",first,last,{...bounds,keywordLabel:label});
  }
  function paragraphs(from,to) {
    for (const match of masked.slice(from,to).matchAll(/(?:[^\n]|\n(?![ \t\r]*\n))+/g)) {
      const first = from+match.index;
      const [start,end] = trimBounds(masked,first,first+match[0].length);
      if (end > start) blocks.push(block("paragraph",start,end));
    }
  }
  function scan(first,last,mode) {
    const tokens = new RegExp(blockTokens);
    tokens.lastIndex = first;
    let previous = first;
    const found = [];
    for (let match; (match = tokens.exec(masked)) && match.index < last;) {
      const outerStart = match.index;
      const start = tokens.lastIndex;
      if (start > last) break;
      const [raw,environment,command,formattedLabel,plainLabel] = match;
      let finish = start;
      let emit;
      if (environment) {
        const closing = balancedEnvironment(masked,environment,start,last);
        const end = closing?.end ?? last;
        finish = closing?.finish ?? last;
        const bounds = {outerStart,outerEnd:finish,innerStart:start,innerEnd:end,environment};
        if (/^(keyword|keywords|ieeekeywords)\*?$/i.test(environment) && closing) {
          const label = /^ieee/i.test(environment) ? "Index Terms" : "Keywords";
          emit = () => keyword(start,end,bounds,label);
        } else if (mode === "body") {
          if (environment === "frontmatter" && closing) emit = () => scan(start,end,"body");
          else if (environment === "abstract" && closing) emit = () => {
            const nested = scan(start,end,"keywords");
            const [left,right] = trimBounds(masked,start,nested[0]?.outerStart ?? end);
            blocks.push(block("abstract",left,right,bounds));
            for (const [index,item] of nested.entries()) {
              if (index) paragraphs(nested[index-1].outerEnd,item.outerStart);
              blocks.push(item);
            }
            if (nested.length) paragraphs(nested.at(-1).outerEnd,end);
          };
          else if (["figure","figure*"].includes(environment) && closing) emit = () => {
            const text = masked.slice(start,end);
            const image = /\\includegraphics(?:\[[^\]]*\])?\{([^{}]+)\}/.exec(text)?.[1];
            const captionMatch = /\\caption(?:\[[^\]]*\])?\s*\{/.exec(text);
            const opening = captionMatch ? start+captionMatch.index+captionMatch[0].length-1 : -1;
            const captionEnd = opening < 0 ? -1 : groupEnd(masked,opening,end);
            const caption = captionEnd < 0 ? undefined : source.slice(opening+1,captionEnd);
            return block("figure",outerStart,finish,{...bounds,image,caption});
          };
          else emit = () => block("complex",outerStart,finish,{...bounds,unclosed:!closing});
        }
      } else if (command) {
        const end = groupEnd(masked,start-1,last);
        if (end < 0) continue;
        finish = end+1;
        const lower = command.toLowerCase();
        if (lower.startsWith("keyword")) {
          emit = () => keyword(start,end,{outerStart,outerEnd:finish,environment:lower});
        } else if (mode === "body" || mode === "preamble" && ["title","author"].includes(lower)) {
          if (lower.includes("section")) {
            const label = /^\s*\\label\s*\{[^{}]*\}/.exec(masked.slice(finish,last));
            finish += label?.[0].length ?? 0;
          }
          emit = () => block(lower,start,end,{outerStart,outerEnd:finish});
        }
      } else if (formattedLabel || plainLabel) {
        const newline = masked.indexOf("\n",start);
        finish = newline < 0 ? last : Math.min(newline,last);
        const shownLabel = (formattedLabel || plainLabel).replace(/[ \t]+/g," ");
        emit = () => keyword(start,finish,{outerStart,outerEnd:finish,environment:""},shownLabel);
      } else if (raw === "\\[" || raw === "$$") {
        const closing = raw === "$$" ? /(?<!\\)\$\$/g : /\\\]/g;
        closing.lastIndex = start;
        const end = closing.exec(masked)?.index ?? last;
        finish = Math.min(end+2,last);
        if (mode === "body" && end+2 <= last) emit = () => block("complex",outerStart,finish,{
          environment:"displaymath",mathDelimiter:raw,innerStart:start,innerEnd:end,
        });
      } else if (mode === "body" && /\\(?:input|include|bibliography|printbibliography)\b/.test(raw)) {
        emit = () => block("complex",outerStart,finish,{environment:""});
      }
      tokens.lastIndex = finish;
      if (mode === "body") {
        paragraphs(previous,outerStart);
        const item = emit?.();
        if (item) blocks.push(item);
        previous = finish;
      } else {
        const item = emit?.();
        if (item) found.push(item);
      }
    }
    if (mode === "body") paragraphs(previous,last);
    if (mode === "preamble") blocks.push(...found);
    if (mode === "keywords") return found;
  }
  if (begin) scan(0,begin.index,"preamble");
  scan(bodyStart,bodyEnd < 0 ? source.length : bodyStart+bodyEnd,"body");
  return blocks;
}

const escapePairs = new Map([
  ["\\textbackslash{}", "\\"], ["\\textasciitilde{}", "~"], ["\\textasciicircum{}", "^"],
  ["\\{", "{"], ["\\}", "}"], ["\\$", "$"], ["\\&", "&"], ["\\#", "#"], ["\\_", "_"], ["\\%", "%"],
]);
const latexSpecial = /\\textbackslash\{\}|\\textasciitilde\{\}|\\textasciicircum\{\}|\\[{}$&#_%]/g;
const textToLatex = new Map(Array.from(escapePairs, ([key, value]) => [value, key]));
const inlinePattern = /(?<![\\$])\$(?!\$)(?:\\[^\r\n]|[^\\$\r\n])+?\$(?!\$)|\\\((?:\\(?!\))|[^\\\r\n])+?\\\)|\\(textbf|textit|emph|texttt|cite[tp]?|ref|eqref)\{((?:\\[{}]|[^{}])+)\}/g;

export function canEdit(block) {
  return !["complex", "figure"].includes(block.type) &&
    !/[\\{}$&#_%^~]/.test(block.content.replace(inlinePattern, "").replace(latexSpecial, ""));
}

export function displayText(source) {
  return source.replace(latexSpecial, part => escapePairs.get(part) ?? part);
}

export function inlinePieces(source) {
  const parts = [];
  let offset = 0;
  for (const match of source.matchAll(inlinePattern)) {
    const start = match.index;
    const raw = match[0];
    const end = start+raw.length;
    if (start > offset) parts.push({text:displayText(source.slice(offset,start)),start:offset,end:start});
    if (!match[1]) {
      const delimiters = raw.startsWith("$") ? 1 : 2;
      const text = raw.slice(delimiters,-delimiters).replace(/(?:\^\{\\circ\}|\\circ)/g,"°")
        .replace(/\\Omega\b/g,"Ω").replace(/\\mu\b/g,"μ").replace(/\\times\b/g,"×")
        .replace(/\\mathrm\{([^{}]*)\}/g,"$1").replace(/([_^])\{([^{}]*)\}/g,"$1$2");
      parts.push({raw,text,kind:"math",start,end});
    } else if (["textbf","textit","emph","texttt"].includes(match[1])) {
      const kind = {textbf:"bold",textit:"italic",emph:"italic",texttt:"code"}[match[1]];
      parts.push({raw,text:displayText(match[2]),kind,start,end});
    } else {
      parts.push({raw,text:"["+match[2]+"]",kind:"reference",start,end});
    }
    offset = end;
  }
  if (offset < source.length) parts.push({text:displayText(source.slice(offset)),start:offset,end:source.length});
  return parts;
}

export function latexText(text) {
  return Array.from(text, char => textToLatex.get(char) ?? char).join("");
}

export function lineRange(source, first, last = first) {
  const rows = source.split("\n");
  const index = Math.min(Math.max(first - 1, 0), rows.length - 1);
  const end = Math.max(index, Math.min(last - 1, rows.length - 1));
  const start = rows.slice(0, index).reduce((size, row) => size + row.length + 1, 0);
  return { start, end: start + rows.slice(index, end + 1).join("\n").length };
}
