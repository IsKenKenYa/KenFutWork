import { workspaceActivitySchema } from "@kenfutwork/shared";

/**
 * 同页容器级活动态隔离：只收束当前工作台容器内的人机输入（`container.inert`），
 * 不设置 `document.documentElement.inert`，以免锁住覆盖其上的管理设置页或插件面板；
 * 数据订阅、后台工作与转录继续运行。
 */
export function applyContainerWorkspaceActivity(
  container: HTMLElement,
  active: boolean,
): () => void {
  const previousInert = container.inert;
  container.inert = !active;
  if (!active && document.activeElement instanceof HTMLElement) {
    if (container.contains(document.activeElement)) {
      document.activeElement.blur();
    }
  }
  const stopInactiveInput = (event: Event) => {
    if (active) return;
    event.stopImmediatePropagation();
    if (event.cancelable) event.preventDefault();
  };
  const inputs = [
    "keydown",
    "keyup",
    "keypress",
    "beforeinput",
    "focus",
    "focusin",
  ] as const;
  for (const type of inputs)
    container.addEventListener(type, stopInactiveInput, true);
  return () => {
    for (const type of inputs)
      container.removeEventListener(type, stopInactiveInput, true);
    container.inert = previousInert;
  };
}

/** 独立文档（iframe）兼容路径：只收束人机输入；数据订阅、后台工作及转录继续运行。 */
export function installHostWorkspaceActivity(parent: Window) {
  const root = document.documentElement;
  const previousInert = root.inert;
  const frame = window.frameElement;
  // frame 属于父文档的 Realm，不能用子文档的构造器判断。
  let active = !frame?.hasAttribute("inert");
  root.inert = !active;
  const receive = (event: MessageEvent) => {
    if (event.source !== parent || event.origin !== window.location.origin)
      return;
    const parsed = workspaceActivitySchema.safeParse(event.data);
    if (!parsed.success) return;
    active = parsed.data.active;
    root.inert = !active;
    if (!active && document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
  };
  const stopInactiveInput = (event: Event) => {
    if (active) return;
    event.stopImmediatePropagation();
    if (event.cancelable) event.preventDefault();
  };
  const inputs = [
    "keydown",
    "keyup",
    "keypress",
    "beforeinput",
    "focus",
    "focusin",
  ] as const;
  window.addEventListener("message", receive);
  for (const type of inputs)
    window.addEventListener(type, stopInactiveInput, true);
  return () => {
    window.removeEventListener("message", receive);
    for (const type of inputs)
      window.removeEventListener(type, stopInactiveInput, true);
    root.inert = previousInert;
  };
}
