const sourceText = {builtin:"内置",imported:"已导入",project:"由项目保存"};
const engineText = {auto:"自动选择",pdflatex:"pdfLaTeX",xelatex:"XeLaTeX",lualatex:"LuaLaTeX",tectonic:"Tectonic"};

export function createTemplateUI(ui) {
  const {byId,safe,icon,api,showDialog,formDialog,input,textarea,selectField} = ui;
  const note = text => '<p class="form-note">'+safe(text)+'</p>';

  async function open(selected) {
    const {templates} = await api("templates");
    const currentProject = ui.project();
    showDialog("论文模板库",'<div class="template-tools"><button class="button primary" data-template-command="import">'+icon("upload")+
      '导入模板 ZIP</button>'+(currentProject?'<button class="button secondary" data-template-command="save">'+icon("package")+'将当前项目另存为模板</button>':"")+'</div>'+
      '<div class="template-layout"><div class="template-list" aria-label="可用模板"></div><div class="template-details"></div></div>');
    const dialog = byId("dialog");
    dialog.classList.add("template-dialog");
    const container = byId("dialogContent");
    const list = container.querySelector(".template-list");
    const details = container.querySelector(".template-details");
    list.innerHTML = templates.map(template=>
      '<button class="template-item" type="button" data-template-id="'+safe(template.id)+'">'+icon("book")+"<span><strong>"+safe(template.name)+
      "</strong><small>"+safe(sourceText[template.source] || "本地模板")+"</small></span></button>"
    ).join("") || note("导入第一个 LaTeX 模板以开始。");
    function select(id) {
      const template = templates.find(item=>item.id===id);
      if (!template) {
        details.innerHTML = '<p class="muted">可从期刊提供的 LaTeX ZIP 或另一台设备导出的 ZIP 导入。</p>';
        return;
      }
      for (const item of list.querySelectorAll("[data-template-id]")) {
        const active = item.dataset.templateId===id;
        item.classList.toggle("active",active);
        if (active) item.setAttribute("aria-current","true"); else item.removeAttribute("aria-current");
      }
      const entries = (template.files || []).map(file=>typeof file==="string"?file:file.path);
      details.innerHTML = '<div class="template-entry"><div><h3>'+safe(template.name)+'</h3>'+
        (template.description?'<p>'+safe(template.description)+'</p>':"")+
        '<dl class="template-meta"><div><dt>入口文件</dt><dd><code>'+safe(template.entry)+'</code></dd></div>'+
        '<div><dt>编译引擎</dt><dd>'+safe(engineText[template.engine] || template.engine)+'</dd></div>'+
        '<div><dt>文件</dt><dd>'+safe(template.fileCount ?? entries.length)+'</dd></div></dl></div></div>'+
        '<div class="actions-row"><button class="button primary" data-template-project="'+safe(template.id)+'">'+icon("plus")+'从模板新建</button>'+
        '<a class="button secondary" download href="/api/templates/'+encodeURIComponent(template.id)+'/download">'+icon("download")+'导出 ZIP</a></div>'+
        (entries.length?'<details class="template-file-list"><summary>查看模板文件</summary><ul>'+entries.slice(0,100).map(path=>'<li><code>'+safe(path)+'</code></li>').join("")+
          '</ul>'+(entries.length>100?note("此处显示前 100 项。"):"")+'</details>':"");
    }
    select(templates.find(item=>item.id===selected)?.id || templates[0]?.id);
    list.addEventListener("click",event => {
      const button = event.target.closest("[data-template-id]");
      if (button) select(button.dataset.templateId);
    });
    details.addEventListener("click",event=>{
      const button = event.target.closest("[data-template-project]");
      if (button) newProject(templates.find(template=>template.id===button.dataset.templateProject));
    });
    container.querySelector('[data-template-command="import"]').addEventListener("click",importTemplate);
    container.querySelector('[data-template-command="save"]')?.addEventListener("click",()=>saveProject(currentProject));
  }

  function importTemplate() {
    formDialog("导入 LaTeX 模板 ZIP",
      input("archive","选择期刊模板或 Paperdesk 模板",{type:"file",required:true,accept:".zip,application/zip"})+
      input("name","模板名称（可选）",{placeholder:"留空沿用模板原名或自动命名"})+
      textarea("description","模板说明（可选）")+
      input("entry","LaTeX 入口（可自动识别）",{placeholder:"main.tex"})+
      selectField("engine","编译引擎",[["","自动沿用模板设置"],...ui.engines()],"")+
      note("模板库保留可用的 LaTeX 文件与素材。导入后可用于多个项目。"),
      "导入模板",async values=>{
        if (!values.archive.size) throw new Error("请先选择一个 ZIP 文件。");
        if (values.archive.size>50*1024*1024) throw new Error("模板 ZIP 不能超过 50 MB。");
        const payload = {name:values.name.trim(),archive:await ui.fileBase64(values.archive),
          filename:values.archive.name,description:values.description.trim(),entry:values.entry.trim(),engine:values.engine};
        const {template} = await api("templates","POST",payload);
        await open(template.id);
        ui.notify("模板已加入本机模板库。");
      });
    byId("dialog").classList.add("writing-dialog");
  }

  function saveProject(project) {
    formDialog("将当前项目另存为模板",
      input("name","模板名称",{value:project.name+" 模板",required:true})+
      textarea("description","模板说明（可选）")+
      selectField("content","包含内容",[
        ["outline","通用论文骨架与占位内容"],["full","包括当前稿件与可用的 LaTeX 素材"],
      ],"outline")+
      note("公开或分享 ZIP 前请核对其中的正文、参考文献和图件。Paperdesk 审阅记录与 Git 历史独立保留。"),
      "保存模板",async values=>{
        await ui.flush();
        const {template} = await api("templates/from-project","POST",{
          project:project.id,name:values.name.trim(),description:values.description.trim(),
          includeContents:values.content==="full",
        });
        await open(template.id);
        ui.notify("已另存为可复用模板。");
      });
    byId("dialog").classList.add("writing-dialog");
  }

  function newProject(template) {
    formDialog("从模板新建论文",
      note(template.name+" · "+template.entry)+input("name","新项目名称",{required:true,placeholder:"例如：传热模型论文"}),
      "创建项目",async values=>{
        const {project} = await api("templates/"+encodeURIComponent(template.id)+"/project","POST",{name:values.name.trim()});
        await ui.openProject(project.id);
        ui.notify("已从模板创建论文项目。");
      });
    byId("dialog").classList.add("writing-dialog");
  }
  return {open};
}
