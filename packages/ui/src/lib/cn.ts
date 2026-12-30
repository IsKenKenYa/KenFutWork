import { type ClassValue, clsx } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

const mergeUiClasses = extendTailwindMerge({
  extend: {
    classGroups: {
      // text-ui-* 是字号而不是文字颜色，显式注册避免和 text-foreground 等颜色类互相覆盖。
      "font-size": [
        "text-ui-xl",
        "text-ui-lg",
        "text-ui-base",
        "text-ui-caption",
        "text-ui-sm",
        "text-ui-xs",
        "text-mobile-input-safe",
      ],
    },
  },
});

/** 合并并去重 Tailwind 工具类。 */
export function cn(...inputs: ClassValue[]): string {
  return mergeUiClasses(clsx(inputs));
}
