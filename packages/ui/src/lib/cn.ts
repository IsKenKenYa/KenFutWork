import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

/** 合并并去重 Tailwind 工具类。 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
