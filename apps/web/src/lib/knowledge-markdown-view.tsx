"use client";

import "katex/dist/katex.min.css";
import { defaultRemarkPlugins, Streamdown } from "streamdown";
import type { Plugin } from "unified";

type MarkdownTreeNode = {
  type?: string;
  url?: string;
  children?: MarkdownTreeNode[];
};

/** 知识库文档中的相对图片路径改写为字节路由；绝对 URL 原样保留。 */
function resolveAssetUrl(src: string, filePath: string): string {
  if (!src) return src;
  if (/^(?:https?:|data:|blob:)/iu.test(src)) return src;
  let decoded = src;
  try {
    decoded = decodeURIComponent(src);
  } catch {
    // 非法百分号序列保留原值
  }
  const base = filePath.replace(/[\\/][^\\/]*$/u, "");
  const target =
    decoded.startsWith("/") || /^[a-zA-Z]:[\\/]/u.test(decoded)
      ? decoded
      : `${base}/${decoded.replace(/^\.\//u, "")}`;
  return `/api/knowledge/file?path=${encodeURIComponent(target)}`;
}

/** 在语法树阶段改写相对图片路径，避免 Streamdown 默认安全策略拦截裸相对地址。 */
const rewriteKnowledgeImageUrls: Plugin<[{ filePath: string }]> = (options) => {
  return (tree: MarkdownTreeNode) => {
    const visitNode = (node: MarkdownTreeNode) => {
      if (node.type === "image" && node.url) {
        node.url = resolveAssetUrl(node.url, options.filePath);
      }
      for (const child of node.children ?? []) visitNode(child);
    };
    visitNode(tree);
  };
};

export function KnowledgeMarkdownView({
  content,
  filePath,
}: {
  content: string;
  filePath: string;
}) {
  return (
    <div className="space-y-3 px-5 py-4 text-sm leading-6 [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_h1]:text-lg [&_h1]:font-semibold [&_h2]:text-base [&_h2]:font-semibold [&_h3]:font-medium [&_img]:max-w-full [&_img]:rounded-md [&_li]:ml-5 [&_li]:list-disc [&_pre]:overflow-auto [&_pre]:rounded-md [&_pre]:bg-muted [&_pre]:p-3 [&_table]:w-full [&_td]:border [&_td]:border-border [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:border-border [&_th]:bg-muted [&_th]:px-2 [&_th]:py-1">
      <Streamdown
        mode="static"
        parseIncompleteMarkdown={false}
        animated={false}
        isAnimating={false}
        controls={false}
        linkSafety={{ enabled: false }}
        lineNumbers={false}
        tableMaxHeight={0}
        codeBlockMaxHeight={0}
        remarkPlugins={[
          ...Object.values(defaultRemarkPlugins),
          [rewriteKnowledgeImageUrls, { filePath }],
        ]}
        components={{
          img: ({ node: _node, src, alt }) => (
            // biome-ignore lint/performance/noImgElement: 知识库预览图片走服务端动态字节路由，不适用静态优化
            <img src={src} alt={alt ?? ""} />
          ),
          table: ({ node: _node, children, ...tableProps }) => (
            <table {...tableProps}>{children}</table>
          ),
          code: ({ node: _node, ...codeProps }) => <code {...codeProps} />,
          a: ({ node: _node, children, ...anchorProps }) => (
            <a {...anchorProps}>{children}</a>
          ),
        }}
      >
        {content}
      </Streamdown>
    </div>
  );
}

export default KnowledgeMarkdownView;
