const root = document.documentElement;
root.classList.add(
  ...(isDark ? ["dark", "theme-zai-dark"] : ["light", "theme-zai-light"]),
);
const mode = document.getElementById("mode");
mode.hidden = window !== window.top;
mode.href = isDark ? "样式规范.html" : "?dark";
mode.textContent = isDark ? "浅色" : "深色";
const styles = getComputedStyle(root);
const colors = {
  bg: "背景",
  "bg-alt": "次级背景",
  sidebar: "侧栏",
  panel: "面板",
  card: "卡片",
  popover: "浮层",
  input: "输入区",
  surface: "表面",
  "surface-hover": "悬停",
  selected: "已选中",
  fg: "正文",
  "fg-muted": "辅助文字",
  "fg-subtle": "提示文字",
  "fg-inverse": "反色文字",
  primary: "主要操作",
  "primary-hover": "主要操作悬停",
  "primary-fg": "主要操作文字",
  accent: "强调背景",
  "accent-fg": "强调文字",
  border: "边框",
  "border-strong": "强调边框",
  "input-border": "输入区边框",
  "focus-ring": "焦点",
  success: "成功",
  warning: "警告",
  destructive: "危险操作",
  info: "信息",
};
const numbers = {
  "space-unit": "间距单位",
  "row-gap": "行间距",
  "panel-pad": "面板内距",
  "card-pad": "卡片内距",
  "target-min": "最小点击区",
  "border-width": "边框宽度",
  "font-size-base": "基础字号",
  "control-h-xs": "微型控件",
  "control-h-sm": "小型控件",
  "control-h-md": "中型控件",
  "control-h-lg": "大型控件",
  "radius-xs": "微型圆角",
  "radius-sm": "小型圆角",
  "radius-md": "中型圆角",
  "radius-lg": "大型圆角",
  "radius-xl": "加大圆角",
  "radius-pill": "胶囊圆角",
  "duration-fast": "快速动效",
  "duration-base": "常规动效",
  "duration-slow": "慢速动效",
  "ease-out": "减速曲线",
};
const shadows = {
  "shadow-xs": "微型",
  "shadow-sm": "小型",
  "shadow-md": "中型",
  "shadow-lg": "大型",
};

for (const [id, group] of Object.entries({ colors, numbers, shadows })) {
  for (const [key, label] of Object.entries(group)) {
    const name = "--kf-" + key;
    const row = document.createElement("div");
    const title = document.createElement("div");
    const code = document.createElement("code");
    const value = document.createElement("span");
    row.className = id === "numbers" ? "number" : "color";
    title.textContent = label;
    code.textContent = name;
    title.append(code);
    value.className = "value";
    if (id !== "numbers") {
      const chip = document.createElement("i");
      if (id === "colors") chip.style.backgroundColor = "var(" + name + ")";
      else chip.style.boxShadow = "var(" + name + ")";
      row.append(chip);
    }
    row.append(title, value);
    document.getElementById(id).append(row);
    value.textContent =
      id === "colors"
        ? getComputedStyle(row.firstElementChild).backgroundColor
        : styles.getPropertyValue(name).trim();
  }
}
window.addEventListener("keydown", (event) => {
  if (window === window.top && (event.key === "?" || event.key === "Escape"))
    location.href = "index.html" + modeQuery;
  if (
    event.key.toLowerCase() === "d" &&
    window === window.top &&
    !event.metaKey &&
    !event.ctrlKey
  )
    mode.click();
});
