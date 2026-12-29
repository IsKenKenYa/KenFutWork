const get = (id) => document.getElementById(id);
const nav = document.querySelector("nav");
const links = new Map();
const preview = get("preview");
const stage = get("stage");
const spec = "样式规范";
let dark = isDark;
let pageName = scenes[0];

for (const [group, names] of Object.entries(sections)) {
  const block = document.createElement("section");
  const title = document.createElement("h2");
  title.textContent = group;
  block.append(title);
  for (const name of names) {
    const link = document.createElement("a");
    link.textContent = name;
    link.href = "#" + name;
    links.set(name, link);
    block.append(link);
  }
  nav.append(block);
}

function toggleNav(open) {
  get("browse").setAttribute("aria-expanded", String(open));
  get("catalog").classList.toggle("visible", open);
}
function fitPreview() {
  const full = pageName === spec;
  const w = full ? stage.clientWidth : 1440;
  const h = full ? stage.clientHeight : 900;
  const scale = full
    ? 1
    : Math.min(1, stage.clientWidth / w, stage.clientHeight / h);
  preview.width = w;
  preview.height = h;
  preview.style.transform = "scale(" + scale + ")";
  get("sheet").style.width = w * scale + "px";
  get("sheet").style.height = h * scale + "px";
  get("size").textContent = full
    ? "ZCode 经典"
    : "1440 × 900  ·  " + Math.round(scale * 100) + "%";
}
function render() {
  const hash = decodeURIComponent(location.hash.slice(1));
  pageName = hash === spec || links.has(hash) ? hash : scenes[0];
  dark = new URLSearchParams(location.search).has("dark");
  document.documentElement.classList.toggle("dark", dark);
  get("scheme").textContent = dark ? "浅色" : "深色";
  for (const node of document.querySelectorAll("[aria-current]"))
    node.removeAttribute("aria-current");
  const full = pageName === spec;
  get(full ? "rules" : "pages").setAttribute("aria-current", "page");
  get("position").textContent = full
    ? ""
    : scenes.indexOf(pageName) + 1 + " / " + scenes.length;
  document.querySelector(".paging").hidden = full;
  document.querySelector("h1").textContent = full
    ? spec
    : sceneGroup(pageName) + " / " + pageName;
  document.title = pageName + " · KenFutWork";
  if (!full) {
    const selected = links.get(pageName);
    selected.setAttribute("aria-current", "page");
    selected.scrollIntoView({ block: "nearest" });
    get("pages").href = "#" + pageName;
  }
  const url =
    (full ? "样式规范" : "页面/" + pageName) + ".html" + (dark ? "?dark" : "");
  get("open").href = url;
  fitPreview();
  preview.src = url;
  toggleNav(false);
}
function navigate(name, night = dark) {
  if (name !== spec && !links.has(name)) return;
  history.pushState(
    null,
    "",
    location.pathname + (night ? "?dark" : "") + "#" + name,
  );
  render();
}
get("search").addEventListener("input", (event) => {
  const query = event.target.value.trim().toLowerCase();
  for (const [name, el] of links)
    el.hidden = !(sceneGroup(name) + name).toLowerCase().includes(query);
  for (const block of nav.children)
    block.hidden = !block.querySelector("a:not([hidden])");
  get("empty").hidden = !!nav.querySelector("section:not([hidden])");
});
get("browse").onclick = () =>
  toggleNav(!get("catalog").classList.contains("visible"));
get("scheme").onclick = () => navigate(pageName, !dark);
get("previous").onclick = () => navigate(neighbor(pageName, -1));
get("next").onclick = () => navigate(neighbor(pageName, 1));
nav.onclick = () => toggleNav(false);
window.addEventListener("message", (event) => {
  if (event.source === preview.contentWindow && links.has(event.data?.scene)) {
    navigate(event.data.scene, event.data.dark);
  }
});
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape") toggleNav(false);
  if (
    event.target === get("search") ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey
  )
    return;
  if (event.key === "ArrowLeft" && pageName !== spec) get("previous").click();
  if (event.key === "ArrowRight" && pageName !== spec) get("next").click();
  if (event.key.toLowerCase() === "d") get("scheme").click();
});
window.addEventListener("popstate", render);
new ResizeObserver(fitPreview).observe(stage);
render();
