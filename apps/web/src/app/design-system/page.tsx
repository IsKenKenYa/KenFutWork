import type { Metadata } from "next";
import { DesignSystemShowcase } from "@/components/design-system/DesignSystemShowcase";

export const metadata: Metadata = {
  title: "KenFut DesignSystem | 组件与风格矩阵",
  description:
    "KenFut DesignSystem 活体组件矩阵、五套内置风格包、四项壳层布局变体与 WCAG 对比度实时校验。",
};

export default function DesignSystemPage() {
  return <DesignSystemShowcase />;
}
