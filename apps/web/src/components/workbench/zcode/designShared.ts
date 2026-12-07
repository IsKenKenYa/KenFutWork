/** Design 既有共享叶子的编译入口；保留原组件，避免 Next 装载声明或改变 Code 文档隔离。 */

export {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "./components/ui/hover-card";
export { TooltipProvider } from "./components/ui/tooltip";
export { PlatformProvider } from "./hooks/usePlatform";
export { ServiceProvider } from "./hooks/useServices";
export { DesktopWorkbenchTitlebar } from "./host/DesktopWorkbenchTitlebar";
export {
  createMacDesktopChrome,
  installDesktopTitlebarDrag,
} from "./host/desktopChrome";
export { CodeHttpChannelClient } from "./host/httpChannelClient";
export { MediaModelPreferencePopover } from "./host/media/MediaModelPreferencePopover";
export {
  type MediaModelPreference,
  toggleMediaModel,
} from "./host/media/mediaModelPreference";
export {
  type ImageModelPreference,
  readImageModelPreference,
  useImageModelPreference,
} from "./host/media/useImageModelPreference";
export {
  readVideoModelPreference,
  useVideoModelPreference,
  type VideoModelPreference,
} from "./host/media/useVideoModelPreference";
export { createWebPlatform } from "./host/upstream/browserPlatform";
export { WorkbenchModeNavigation } from "./host/WorkbenchModeNavigation";
export { ZCodeIntlProvider } from "./i18n/IntlProvider";
export { ChatPromptEditor } from "./prompt-editor/ChatPromptEditor";
export { TabStoreProvider } from "./store/TabStoreProvider";
