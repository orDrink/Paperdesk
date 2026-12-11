const sections = [
  ["author","pen","作者资料"],["agent","spark","Agent"],["github","git","GitHub"],["editor","type","编辑器"],
];

export function createPreferencesUI(ui) {
  const {byId,safe,icon,input,selectField,formDialog} = ui;
  const note = text => '<p class="form-note">'+safe(text)+'</p>';
  const grid = (...items) => '<div class="settings-fields">'+items.map(item=>"<div>"+item+"</div>").join("")+"</div>";
  const toggle = (name,label,checked=false) => '<label class="setting-switch"><input type="checkbox" name="'+name+'"'+(checked?" checked":"")+'><span>'+safe(label)+'</span></label>';
  const status = (id,label) => '<div class="actions-row"><button type="button" class="button secondary" data-test="'+id+'">'+icon("sync")+label+'</button><span class="settings-status" data-check-status="'+id+'" role="status"></span></div>';
  const group = (key,title,body) => '<section class="settings-section" data-setting-panel="'+key+'" hidden><h3>'+title+'</h3>'+body+'</section>';
  const storageLabel = value => /dpapi|windows|secure/i.test(value || "") ? "Windows 保护存储" : "本次应用会话";

  function open(initial = "author") {
    const profile = ui.profile();
    const runtime = ui.runtime();
    const {author,agent,github,editor} = profile;
    const body = group("author","作者资料",
      grid(input("displayName","批注及修订署名",{value:author.displayName}),
           input("gitName","Git 提交姓名",{value:author.name}),
           input("gitEmail","Git 提交邮箱",{type:"email",value:author.email}),
           input("affiliation","机构或单位",{value:author.affiliation}))+
      note("作者资料用于新建批注、修订建议、Git 提交和信件署名。未填写的 Git 身份使用本机 Git 配置。"))+
      group("agent","Agent 配置",
        grid(selectField("provider","默认 Agent",[
          ["auto","使用本机默认配置"],["demo","本地演示"],["api","OpenAI 兼容 API"],
          ["codex",runtime.codex_available?"Codex CLI":"Codex CLI · 本机未检测到"],
        ],agent.provider),selectField("context","默认发送范围",[
          ["none","仅提示词"],["selection","选中文字"],["document","当前文件全文"],
        ],agent.context))+
        '<div data-api-fields>'+grid(input("endpoint","API Base URL",{value:agent.endpoint,placeholder:runtime.endpoint || "https://api.openai.com/v1"}),
          input("model","API 模型",{value:agent.model,placeholder:runtime.model || "服务商的模型 ID"}))+
          input("apiKey","API 密钥",{type:"password",placeholder:agent.keyConfigured?"已有密钥，留空保留":runtime.api_key_available?"已检测到环境变量密钥":"输入服务商密钥"})+
          '<div class="actions-row">'+(profile.secureStorage?toggle("rememberKey","由 Windows 加密保存",agent.keyStorage==="dpapi"):"")+
          (agent.keyConfigured?toggle("clearKey","清除已保存密钥"):"")+'</div>'+
          (agent.keyConfigured?note("密钥已配置 · "+storageLabel(agent.keyStorage)):"")+'</div>'+
        '<div data-codex-fields hidden>'+input("codexModel","Codex 模型（可选）",{value:agent.codexModel,placeholder:"留空使用 Codex CLI 本机默认模型"})+
        note("Codex CLI 使用当前 Windows 用户的本机登录。")+'</div>'+
        status("agent","测试已保存的 Agent"))+
      group("github","GitHub 账户",
        grid(selectField("githubMode","身份认证方式",[
          ["local","本机 Git HTTPS 凭据"],["ssh","SSH 密钥"],["token","个人访问令牌 · HTTPS"],
        ],github.mode),input("githubName","GitHub 用户名",{value:github.username,placeholder:"your-github-username"}))+
        input("githubRemote","常用仓库地址",{value:github.remote,placeholder:"https://github.com/组织/仓库.git"})+
        '<div data-token-fields>'+input("githubToken","GitHub 个人访问令牌",{type:"password",placeholder:github.tokenConfigured?"已有令牌，留空保留":"输入 GitHub 令牌"})+
        '<div class="actions-row">'+(profile.secureStorage?toggle("rememberToken","由 Windows 加密保存",github.tokenStorage==="dpapi"):"")+
        (github.tokenConfigured?toggle("clearToken","清除应用中保存的令牌"):"")+'</div>'+
        (github.tokenConfigured?note("令牌已配置 · "+storageLabel(github.tokenStorage)):"")+'</div>'+
        '<p class="form-note" data-local-git>可用 Git Credential Manager 或 GitHub CLI 建立的 HTTPS 凭据。项目远程地址可在「审阅」单独设置。</p>'+
        '<p class="form-note" data-ssh-git hidden>使用本机 SSH 密钥和 SSH 仓库地址，例如 git@github.com:组织/仓库.git。</p>'+
        status("github","检查已保存的 GitHub 配置"))+
      group("editor","编辑器",
        grid(selectField("fontSize","界面和编辑字号",[
          ["13","紧凑"],["15","标准"],["18","大字"],
        ],editor.fontSize<=13?"13":editor.fontSize>=18?"18":"15"),
        selectField("fontFamily","可视正文的字体",[
          ["serif","衬线 · Cambria"],["sans","无衬线 · Segoe UI"],
        ],editor.fontFamily==="sans"?"sans":"serif"),
        selectField("defaultView","默认打开 LaTeX 的方式",[["visual","可视编辑"],["source","源码"]],editor.defaultView),
        selectField("defaultEngine","新建空白项目的编译引擎",ui.engines(),editor.defaultEngine))+
        toggle("autoSave","输入时自动保存",editor.autoSave!==false)+
        note("关闭输入时自动保存后可按 Ctrl+S。编译、提交和切换项目时仍会保存当前修改。"));
    const nav = '<nav class="settings-nav" aria-label="设置分类">'+sections.map(([key,glyph,label])=>
      '<button type="button" data-setting-tab="'+key+'">'+icon(glyph)+label+'</button>').join("")+'</nav>';
    const form = formDialog("应用设置",'<div class="settings-layout">'+nav+'<div class="settings-content">'+body+'</div></div>',
      "保存设置", async values => {
        const agentSettings = {
          provider:values.provider, endpoint:values.endpoint.trim(), context:values.context,
          model:values.model.trim(), codexModel:values.codexModel.trim(),
        };
        if (values.apiKey) Object.assign(agentSettings,{apiKey:values.apiKey,rememberKey:!!values.rememberKey});
        if (values.clearKey) agentSettings.clearKey = true;
        const githubSettings = {mode:values.githubMode,username:values.githubName.trim(),remote:values.githubRemote.trim()};
        if (values.githubToken) Object.assign(githubSettings,{token:values.githubToken,rememberToken:!!values.rememberToken});
        if (values.clearToken) githubSettings.clearToken = true;
        const saved = await ui.api("preferences","PATCH",{
          agent:agentSettings,github:githubSettings,
          author:{name:values.gitName.trim(),email:values.gitEmail.trim(),displayName:values.displayName.trim(),affiliation:values.affiliation.trim()},
          editor:{fontSize:Number(values.fontSize),fontFamily:values.fontFamily,defaultView:values.defaultView,
                  defaultEngine:values.defaultEngine,autoSave:!!values.autoSave},
        });
        ui.apply(saved);
        ui.notify("设置已保存。");
      });
    const dialog = byId("dialog");
    dialog.classList.add("preferences-dialog");
    function swap(name) {
      for (const panel of form.querySelectorAll("[data-setting-panel]")) panel.hidden = panel.dataset.settingPanel !== name;
      for (const button of form.querySelectorAll("[data-setting-tab]")) {
        const active = button.dataset.settingTab === name;
        button.classList.toggle("active",active);
        if (active) button.setAttribute("aria-current","page"); else button.removeAttribute("aria-current");
      }
      form.querySelector(".settings-content").scrollTop = 0;
    }
    const showRelevant = () => {
      form.querySelector("[data-api-fields]").hidden = !["api","auto"].includes(form.elements.provider.value);
      form.querySelector("[data-codex-fields]").hidden = form.elements.provider.value!=="codex";
      form.querySelector("[data-token-fields]").hidden = form.elements.githubMode.value!=="token";
      form.querySelector("[data-local-git]").hidden = form.elements.githubMode.value!=="local";
      form.querySelector("[data-ssh-git]").hidden = form.elements.githubMode.value!=="ssh";
    };
    form.addEventListener("change",showRelevant);
    form.addEventListener("click",event => {
      const button = event.target.closest("button");
      if (button?.dataset.settingTab) swap(button.dataset.settingTab);
      if (button?.dataset.test) test(button);
    });
    async function test(button) {
      const kind = button.dataset.test;
      const element = form.querySelector('[data-check-status="'+kind+'"]');
      button.disabled = true;
      element.classList.remove("inline-error");
      element.textContent = "正在验证…";
      try {
        const result = await ui.api("preferences/"+kind+"-check","POST",{});
        if (result.ok === false) throw new Error(result.message || result.detail || "尚未连通。");
        const account = result.username || result.login;
        element.textContent = kind==="agent" ? (result.provider==="demo"?"本地演示已就绪":"响应正常 · "+(result.model || result.provider)) :
          (account ? "已验证 @"+account : result.message || "GitHub 连接已验证");
      } catch (error) {
        element.textContent = error.message || "连接检查失败。";
        element.classList.add("inline-error");
      } finally {
        button.disabled = false;
      }
    }
    swap(sections.some(([key])=>key===initial)?initial:"author");
    showRelevant();
  }

  return {open};
}
