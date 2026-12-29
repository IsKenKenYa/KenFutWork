import type { Metadata } from "next";
import { DesignSystemShowcase } from "@/components/design-system/DesignSystemShowcase";

export const metadata: Metadata = {
  title: "KenFut DesignSystem",
  description: "KenFutWork 主题包与组件矩阵预览",
};

export default function DesignSystemPage() {
  return <DesignSystemShowcase />;
}
