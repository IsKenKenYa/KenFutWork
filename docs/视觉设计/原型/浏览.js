// 保留浏览、键盘切换和本地控件反馈。页面没有连接实例的业务代码。
const root = document.documentElement;
const current = root.dataset.scene;
const scene = current.replace(/内容$/, "");
if (isDark) {
  for (const [key, value] of Object.entries(JSON.parse(root.dataset.nightRoot)))
    root.setAttribute(key, value);
  for (const sheet of document.querySelectorAll("link[data-dark-href]"))
    sheet.href = sheet.dataset.darkHref;
  const layout = document.getElementById("dark-layout");
  if (layout) document.body.replaceChildren(layout.content);
  for (const el of document.querySelectorAll("[data-night]")) {
    const { props, txt } = JSON.parse(el.dataset.night);
    for (const [key, value] of Object.entries(props)) {
      if (value === null) el.removeAttribute(key);
      else el.setAttribute(key, value);
    }
    for (const [idx, value] of Object.entries(txt))
      el.childNodes[idx].data = value;
  }
}
for (const frame of document.querySelectorAll("iframe[data-inner]")) {
  frame.src = frame.dataset.inner + ".html" + modeQuery;
}
for (const canvas of document.querySelectorAll("canvas[data-bitmap]")) {
  const picture = new Image();
  picture.onload = () => canvas.getContext("2d").drawImage(picture, 0, 0);
  picture.src = canvas.dataset.bitmap;
}
window.addEventListener("load", () => {
  for (const el of document.querySelectorAll(
    "[data-scroll-top],[data-scroll-left]",
  )) {
    el.scrollTop = Number(el.dataset.scrollTop || 0);
    el.scrollLeft = Number(el.dataset.scrollLeft || 0);
  }
  document
    .querySelector(
      'input[data-focused],textarea[data-focused],[contenteditable="true"][data-focused],.kfc-viewbar__help-btn[data-focused]',
    )
    ?.focus({ preventScroll: true });
});

function show(name, dark = isDark) {
  if (!scenes.includes(name)) return;
  if (window !== window.top) {
    window.parent.postMessage({ scene: name, dark }, "*");
    return;
  }
  location.href = name + ".html" + (dark ? "?dark" : "");
}
window.addEventListener("message", (event) => {
  if (
    event.source === document.querySelector("iframe[data-inner]")?.contentWindow
  ) {
    show(event.data?.scene, event.data?.dark);
  }
});
const byId = {
  "task-settings-button": "常规",
  "settings-back-button": "代码工作台",
  "project-add": "新建项目",
  "composer-workspace-trigger": "选择项目",
  "chat-mode-select-trigger": "执行方式与权限",
  "chat-attachment-button": "添加上下文",
  "chat-model-select-trigger": "模型菜单",
  "workspace-more-button": "会话菜单",
  "side-pane-toggle": "侧边面板",
  "terminal-toggle": "终端",
  "task-new-button": "代码工作台",
  "conversation-new-task": "代码工作台",
  "toggle-asset-library": "资产库",
  "toggle-storyboard-studio": "分镜工坊",
  "toggle-style-lock": "画风",
  "toggle-agent-pane": "纯画布",
  "restore-agent-pane": "设计工作台",
  "plugin-store-sidebar-open": "插件市场",
  "model-provider-add-provider-button": "添加供应商",
  "add-provider-choice-custom": "自定义供应商",
  "add-provider-choice-import": "读取供应商配置",
  "add-provider-choice-templates": "供应商模板",
  "login-trigger": "本地用户",
  "context-usage-ring": "上下文分析",
  "plugin-settings-add": "添加插件",
  "mcp-add-trigger": "添加 MCP",
  "mcp-add-create": "新建 MCP",
  "skill-add-trigger": "添加技能",
  "skill-add-import-url": "导入技能",
};
const byLabel = {
  Code: "代码工作台",
  Design: "设计工作台",
  Flow: "工作流",
  展开侧栏: "代码工作台",
  归档: "任务归档",
  返回工作区: "代码工作台",
  配置: "模型设置",
  管理模型: "模型设置",
  浏览市场: "插件市场",
  审查: "审查面板",
  画布: "设计工作台",
  列表: "画布列表",
  剪辑: "多轨剪辑",
  短剧分镜工作流: "分镜工作流",
  快捷键说明: "画布快捷键",
  切换模式: "执行方式与权限",
  新建套件: "编辑品牌套件",
  创建品牌套件: "编辑品牌套件",
  引擎: "工作流引擎",
  添加节点: "工作流节点",
  创建并进入编辑: "工作流画布",
  返回工作流列表: "工作流",
  文本模型: "模型设置",
  插件: "插件·MCP·技能",
  分组: "任务分组",
  项目: "项目工作区",
  在分屏打开: "分屏会话",
  浏览器: "浏览器面板",
  通用基础: "基础工具",
  "AI 生成": "生成工具",
  打开小地图: "画布小地图",
  菜单: "画布菜单",
};
const previous = {
  管理主题: "外观",
  主题选择: "外观",
  界面主题: "外观",
  添加供应商: "模型设置",
  自定义供应商: "添加供应商",
  节点编辑: "分镜工作流",
  会话菜单: "项目会话",
  任务菜单: "项目会话",
  终端: "项目会话",
  工作流节点: "工作流画布",
  创建工作流: "工作流",
  侧边面板: "项目会话",
  审查面板: "侧边面板",
  编辑品牌套件: "品牌套件",
  节点列表: "分镜工作流",
  插件市场: "代码工作台",
  项目会话: "项目工作区",
  项目工作区: "代码工作台",
  分屏会话: "项目会话",
  上下文分析: "项目会话",
  浏览器面板: "侧边面板",
  新增标签: "浏览器面板",
  添加插件: "插件·MCP·技能",
  "添加 MCP": "MCP",
  "新建 MCP": "MCP",
  添加技能: "技能",
  导入技能: "技能",
  供应商模板: "添加供应商",
  读取供应商配置: "添加供应商",
};
function back() {
  const parent = previous[scene] || sections[sceneGroup(scene)]?.[0];
  if (parent && parent !== scene) show(parent);
  else if (window === window.top)
    location.href = "../index.html" + modeQuery + "#" + scene;
  else if (scene !== "代码工作台") show("代码工作台");
}
document.addEventListener("submit", (event) => event.preventDefault());
const projectName = document.getElementById("kenfutwork-project-name");
projectName?.addEventListener("input", () => {
  const create = [
    ...projectName.closest("[role=dialog]").querySelectorAll("button"),
  ].find((el) => el.innerText === "创建");
  create.disabled = !projectName.value.trim();
});
document.addEventListener("contextmenu", (event) => {
  if (event.target.closest("[data-task-item-key],[data-grouped-task-key]")) {
    event.preventDefault();
    show("任务菜单");
  }
});
document.addEventListener("click", (event) => {
  const el = event.target.closest(
    "button,[role=button],[role=tab],[role=option],[role=radio],[role=menuitem],[data-task-item-key],.react-flow__node",
  );
  if (!el) {
    if (event.target.closest('[data-slot="dialog-overlay"]')) back();
    return;
  }
  const id = el.dataset.testid;
  const label =
    el.getAttribute("aria-label") || el.innerText.trim().split("\n")[0];
  if (label === "新增标签" && sceneGroup(scene) === "设计与画布")
    return show("画布标签");
  if (id === "toggle-agent-pane" && scene === "纯画布")
    return show("设计工作台");
  if (el.matches("[role=switch],[role=checkbox]")) {
    const checked = el.getAttribute("aria-checked") !== "true";
    el.setAttribute("aria-checked", String(checked));
    el.dataset.state = checked ? "checked" : "unchecked";
    return;
  }
  if (
    ["关闭", "Close", "close", "取消", "返回"].includes(label) ||
    el.dataset.slot === "dialog-close"
  )
    return back();
  if (label === "创建" && scene === "新建项目") return show("项目工作区");
  if (id === "side-pane-toggle" && el.ariaLabel === "收起侧边面板")
    return show("项目会话");
  if (["浅色", "深色", "系统"].includes(label) && scene === "界面主题") {
    return show(
      "外观",
      label === "系统"
        ? matchMedia("(prefers-color-scheme: dark)").matches
        : label === "深色",
    );
  }
  if (scene === "主题选择" && label === "ZCode 经典") return show("外观");
  if (
    scene === "执行方式与权限" &&
    el.closest("[role=menu], [data-radix-popper-content-wrapper]")
  )
    return back();
  if (el.closest(".react-flow__node")) return show("节点编辑");
  if (el.closest("[data-task-item-key],[data-grouped-task-key]"))
    return show("项目会话");
  if (el.matches('[role="tab"]') && /^(插件|技能|MCP|钩子)/.test(label)) {
    const name = label.replace(/\s*\d+$/, "");
    return show(byLabel[name] || name);
  }
  if (label.startsWith("品牌套件"))
    return show(scene === "选择品牌套件" ? "品牌套件" : "选择品牌套件");
  if (label === "返回工作区" || label === "新建任务") return show("代码工作台");
  if (label === "列表" && ["分镜工作流", "节点编辑"].includes(scene))
    return show("节点列表");
  if (label === "画布" && scene === "节点列表") return show("分镜工作流");
  const target = byId[id] || byLabel[label] || label;
  if (scenes.includes(target))
    show(target === scene ? sections[sceneGroup(scene)][0] : target);
});
document.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    return show("搜索");
  }
  if (event.key === "Escape") return back();
  if (event.target.closest("input,textarea,select,[contenteditable=true]"))
    return;
  if (event.key === "ArrowRight") show(neighbor(scene, 1));
  if (event.key === "ArrowLeft") show(neighbor(scene, -1));
  if (event.key.toLowerCase() === "d" && !event.metaKey && !event.ctrlKey)
    show(scene, !isDark);
  if (event.key === "?" && window === window.top)
    location.href = "../index.html" + modeQuery + "#" + scene;
});
