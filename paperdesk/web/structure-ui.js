import { latexText } from "./latex.js";
import {
  parseEquationEdit, parseKeywordsEdit, parseTableEdit, replaceEquationEdit, replaceKeywordsEdit, replaceTableEdit,
} from "./structure-edit.js";

const operations = {
  table: { title:"编辑表格", parse:parseTableEdit, replace:replaceTableEdit },
  equation: { title:"编辑公式", parse:parseEquationEdit, replace:replaceEquationEdit },
  keywords: { title:"编辑关键词", parse:parseKeywordsEdit, replace:replaceKeywordsEdit },
};
const mathShortcuts = [
  ["分式","\\frac{}{}",6],["根号","\\sqrt{}",6],["上标","^{}",2],["下标","_{}",2],
  ["求和","\\sum_{i=1}^{n}",0],["积分","\\int_{a}^{b}",0],["希腊字母","\\alpha",0],
];

function clipboardRows(text) {
  return text.replace(/\r\n?/g,"\n").replace(/\n$/,"").split("\n").map(line => line.split("\t"));
}

export function createStructureEditor(ui) {
  const { safe,icon,formDialog,input,textarea } = ui;
  const note = text => '<p class="field-note">'+safe(text)+'</p>';
  const action = (name,label,glyph="plus") => '<button type="button" class="button secondary small-button" data-grid-action="'+name+'">'+icon(glyph)+label+'</button>';

  function save(anchor,target,operation,fields) {
    const changed = operation.replace(target.raw,fields);
    const text = anchor.source.slice(0,target.start)+changed+anchor.source.slice(target.end);
    return ui.apply(anchor,{text,start:target.start,end:target.start});
  }

  function showTable(anchor,target,parsed) {
    const rows = parsed.rows.map(row => [...row]);
    let columnCount = parsed.columnCount;
    const span = '<div class="table-edit-scroll"><table class="table-edit-grid"><thead></thead><tbody></tbody></table></div>';
    const controls = '<div class="actions-row">'+
      (parsed.canResizeRows ? action("row-add","新增行") : "")+
      (parsed.canResizeColumns ? action("column-add","新增列")+action("column-remove","删除末列","close") : "")+
      '<span class="muted" data-grid-size></span></div>';
    const markup = (parsed.caption == null ? "" : input("caption","表题（LaTeX）",{value:parsed.caption}))+
      note("单元格接受 LaTeX。可从 Excel 复制一片区域，贴到起始单元格。Tab 移到下一格，Enter 移到下一行。")+
      span+controls+'<p class="inline-error" data-grid-message hidden></p>'+
      ((!parsed.canResizeRows || !parsed.canResizeColumns) ? note("表格样式包含自定义排版指令，可在源码中调整受限制的行列。") : "");
    const form = formDialog("编辑表格",markup,"保存表格", data => save(anchor,target,operations.table,{
      rows, ...(parsed.caption == null ? {} : {caption:data.caption}),
    }));
    ui.styleDialog();
    const grid = form.querySelector(".table-edit-grid");
    const focusCell = (row,col) => grid.querySelector('[data-grid-row="'+row+'"][data-grid-col="'+col+'"]')?.focus();
    const columnLabel = index => "列 "+(index+1);
    function refreshGrid() {
      grid.tHead.innerHTML = '<tr><th scope="col">行</th>'+Array.from({length:columnCount},(_,c)=>'<th scope="col">'+columnLabel(c)+'</th>').join("")+
        (parsed.canResizeRows?'<th scope="col" class="table-row-action"><span class="sr-only">行操作</span></th>':'')+'</tr>';
      grid.tBodies[0].innerHTML = rows.map((row,r) => '<tr><th scope="row">'+(r+1)+'</th>'+
        row.map((cell,c) => '<td><input class="field table-cell" type="text" data-grid-row="'+r+'" data-grid-col="'+c+'" value="'+safe(cell)+
          '" aria-label="第 '+(r+1)+' 行第 '+(c+1)+' 列" autocomplete="off" spellcheck="false"></td>').join("")+
        (parsed.canResizeRows?'<td class="table-row-action"><button type="button" class="square" data-remove-row="'+r+
          '" aria-label="删除第 '+(r+1)+' 行"'+(rows.length<=1?" disabled":"")+'>'+icon("close")+'</button></td>':"")+'</tr>').join("");
      form.querySelector("[data-grid-size]").textContent = rows.length+" 行 · "+columnCount+" 列";
      if (parsed.canResizeColumns) form.querySelector('[data-grid-action="column-remove"]').disabled = columnCount <= 1;
    }
    function message(text = "") {
      const output = form.querySelector("[data-grid-message]");
      output.textContent = text;
      output.hidden = !text;
    }
    function extend(targetRows,targetCols) {
      while (columnCount < targetCols) {
        columnCount++;
        for (const row of rows) row.push("");
      }
      while (rows.length < targetRows) rows.push(Array(columnCount).fill(""));
    }
    form.addEventListener("click",event => {
      const button = event.target.closest("button");
      const action = button?.dataset.gridAction;
      const remove = button?.dataset.removeRow;
      if (!action && remove === undefined) return;
      message();
      if (action === "row-add") {
        extend(rows.length+1,columnCount);
        refreshGrid();
        return focusCell(rows.length-1,0);
      }
      if (action === "column-add") {
        extend(rows.length,columnCount+1);
        refreshGrid();
        return focusCell(0,columnCount-1);
      }
      if (action === "column-remove" && columnCount > 1) {
        columnCount--;
        for (const row of rows) row.pop();
        refreshGrid();
        return focusCell(0,columnCount-1);
      }
      if (remove !== undefined && rows.length > 1) {
        rows.splice(Number(remove),1);
        refreshGrid();
        focusCell(Math.min(Number(remove),rows.length-1),0);
      }
    });
    grid.addEventListener("input",event => {
      const cell = event.target;
      if (!cell.matches(".table-cell")) return;
      rows[Number(cell.dataset.gridRow)][Number(cell.dataset.gridCol)] = cell.value;
      message();
    });
    grid.addEventListener("keydown",event => {
      const cell = event.target;
      if (event.isComposing || event.ctrlKey || event.metaKey || !cell.matches(".table-cell") || event.key !== "Enter") return;
      event.preventDefault();
      const next = Number(cell.dataset.gridRow)+(event.shiftKey?-1:1);
      const col = Number(cell.dataset.gridCol);
      if (next >= rows.length && parsed.canResizeRows) {
        extend(rows.length+1,columnCount);
        refreshGrid();
      }
      focusCell(next,col);
    });
    grid.addEventListener("paste",event => {
      const cell = event.target;
      const text = event.clipboardData?.getData("text/plain") || "";
      if (!cell.matches(".table-cell") || !/[\t\r\n]/.test(text)) return;
      event.preventDefault();
      const data = clipboardRows(text);
      const firstRow = Number(cell.dataset.gridRow);
      const firstCol = Number(cell.dataset.gridCol);
      const finalRow = firstRow+data.length;
      const finalCol = firstCol+Math.max(...data.map(row => row.length));
      if (finalRow > rows.length && !parsed.canResizeRows || finalCol > columnCount && !parsed.canResizeColumns) {
        return message("粘贴区域超出当前表格可编辑的行列范围。");
      }
      if (data.length > 200 || finalCol > 60) return message("请分批粘贴较大的区域。");
      extend(finalRow,finalCol);
      for (const [r,row] of data.entries()) for (const [c,value] of row.entries()) rows[firstRow+r][firstCol+c] = latexText(value);
      refreshGrid();
      message();
      focusCell(firstRow,firstCol);
    });
    refreshGrid();
    focusCell(0,0);
  }

  function showEquation(anchor,target,parsed) {
    const kind = parsed.inline ? "行内公式" : parsed.environment === "displaymath" ? "独立公式" : parsed.environment;
    const meta = '<div class="equation-edit-meta"><span class="pill">'+safe(kind)+'</span>'+(parsed.label ? '<code>'+safe(parsed.label)+'</code>':"")+'</div>';
    const helpers = '<div class="math-shortcuts" aria-label="公式输入快捷片段">'+mathShortcuts.map(([label,_,offset],index) =>
      '<button type="button" class="button secondary small-button" data-math-shortcut="'+index+'" data-offset="'+offset+'">'+safe(label)+'</button>'
    ).join("")+'</div>';
    const form = formDialog("编辑公式",meta+helpers+textarea("math","LaTeX 表达式",parsed.math,true)+
      note("保存后会沿用原公式环境和交叉引用标签。编译 PDF 可核对排版。"),"保存公式",
      data => save(anchor,target,operations.equation,data));
    ui.styleDialog();
    const field = form.elements.math;
    field.classList.add("formula-field");
    form.querySelector(".math-shortcuts").addEventListener("click",event => {
      const button = event.target.closest("[data-math-shortcut]");
      if (!button) return;
      const [,fragment,offset] = mathShortcuts[Number(button.dataset.mathShortcut)];
      const {selectionStart:start,selectionEnd:end} = field;
      field.setRangeText(fragment,start,end,"end");
      if (offset) field.setSelectionRange(start+offset,start+offset);
      field.focus();
    });
    field.focus();
  }

  function showKeywords(anchor,target,parsed) {
    const simple = parsed.simple && Array.isArray(parsed.items);
    const form = formDialog("编辑关键词",
      (simple ? textarea("keywords","每行一个关键词",parsed.items.join("\n"),true) : textarea("keywords","关键词（LaTeX）",parsed.text,true))+
      note(simple?"保存时沿用模板原来的关键词分隔方式。":"请保留该模板使用的 LaTeX 分隔命令，例如 \\sep。"),
      "保存关键词",data => save(anchor,target,operations.keywords,
        simple?{items:data.keywords.split(/\r?\n/).map(item=>item.trim()).filter(Boolean)}:{text:data.keywords}));
    form.elements.keywords.focus();
  }

  function open(kind,target) {
    const anchor = ui.capture();
    if (anchor.source.slice(target.start,target.end) !== target.raw) throw new Error("文稿内容已变化，请重新打开编辑入口。");
    const operation = operations[kind];
    const parsed = operation.parse(target.raw);
    if (!parsed) return ui.openSource(target.start,target.end);
    if (kind === "table") return showTable(anchor,target,parsed);
    if (kind === "equation") return showEquation(anchor,target,parsed);
    return showKeywords(anchor,target,parsed);
  }

  return {open};
}
