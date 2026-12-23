import type {
  CanvasCommand,
  CanvasEdge,
  CanvasNode,
  CanvasPosition,
} from "../schema/index.js";
import { findOpenPosition } from "./layout.js";
import type { CanvasStoreApi } from "./store.js";

export interface CanvasWorkflowTemplate {
  id: string;
  name: string;
  summary: string;
  category: string;
  buildGraph(origin?: CanvasPosition): {
    nodes: CanvasNode[];
    edges: CanvasEdge[];
  };
}

let templateInstanceSeq = 0;

function createTemplatePrefix(templateId: string): string {
  templateInstanceSeq += 1;
  return `tpl-${templateId}-${Date.now().toString(36)}-${templateInstanceSeq.toString(36)}`;
}

function offsetPos(
  origin: CanvasPosition,
  dx: number,
  dy: number,
): CanvasPosition {
  return { x: origin.x + dx, y: origin.y + dy };
}

function makeEdge(
  prefix: string,
  source: string,
  sourceHandle: string,
  target: string,
  targetHandle: string,
  order: number,
  dataType: CanvasEdge["dataType"],
): CanvasEdge {
  return {
    id: `${prefix}-e-${source}-${sourceHandle}-${target}-${targetHandle}-${order}`,
    source,
    sourceHandle,
    target,
    targetHandle,
    order,
    ...(dataType ? { dataType } : {}),
    kind: "data",
  };
}

const DEFAULT_TEMPLATE_ORIGIN: CanvasPosition = { x: 80, y: 120 };

export const BUILTIN_CANVAS_TEMPLATES: readonly CanvasWorkflowTemplate[] = [
  {
    id: "short-drama-storyboard",
    name: "短剧分镜工作流",
    summary: "从分集剧本拆解角色与场景设定，合成关键帧并驱动动态视频",
    category: "短剧制片",
    buildGraph(origin = DEFAULT_TEMPLATE_ORIGIN) {
      const p = createTemplatePrefix("short-drama-storyboard");
      const scriptId = `${p}-script`;
      const scriptText =
        "夜幕下的天台，主角手持旧怀表回头望向霓虹城市，远方传来低沉钟声";
      const charId = `${p}-character`;
      const sceneId = `${p}-scene`;
      const keyframeId = `${p}-keyframe`;
      const videoId = `${p}-video`;

      const nodes: CanvasNode[] = [
        {
          id: scriptId,
          type: "text",
          position: offsetPos(origin, 0, 10),
          size: { width: 260, height: 170 },
          data: {
            label: "分集剧本",
            status: "idle",
            expanded: false,
            params: {
              textType: "script",
              text: scriptText,
            },
            outputs: {
              text: { id: `${scriptId}:text`, kind: "text", text: scriptText },
            },
          },
        },
        {
          id: charId,
          type: "image-gen",
          position: offsetPos(origin, 340, -140),
          size: { width: 290, height: 240 },
          data: {
            label: "角色设定板",
            status: "idle",
            expanded: false,
            params: {
              prompt: "{{ref 1}}，提取主角全身造型与面部特征，生成角色设定板",
              aspectRatio: "16:9",
            },
          },
        },
        {
          id: sceneId,
          type: "image-gen",
          position: offsetPos(origin, 340, 150),
          size: { width: 290, height: 240 },
          data: {
            label: "场景主视图",
            status: "idle",
            expanded: false,
            params: {
              prompt: "{{ref 1}}，绘制故事主场景广角主视图与光影氛围",
              aspectRatio: "16:9",
            },
          },
        },
        {
          id: keyframeId,
          type: "image-gen",
          position: offsetPos(origin, 720, 10),
          size: { width: 290, height: 240 },
          data: {
            label: "分镜关键帧",
            status: "idle",
            expanded: false,
            params: {
              prompt:
                "以 {{ref 1}} 为主角形象，置于 {{ref 2}} 的场景构图中，生成电影级分镜关键帧",
              aspectRatio: "16:9",
            },
          },
        },
        {
          id: videoId,
          type: "video-gen",
          position: offsetPos(origin, 1100, 10),
          size: { width: 290, height: 240 },
          data: {
            label: "镜头动态视频",
            status: "idle",
            expanded: false,
            params: {
              prompt:
                "保持 {{ref 1}} 画面一致性，缓慢推进镜头并添加自然微风动态",
              durationSec: 5,
              aspectRatio: "16:9",
            },
          },
        },
      ];

      const edges: CanvasEdge[] = [
        makeEdge(p, scriptId, "text", charId, "prompt", 0, "text"),
        makeEdge(p, scriptId, "text", sceneId, "prompt", 0, "text"),
        makeEdge(p, charId, "image", keyframeId, "refs", 0, "image"),
        makeEdge(p, sceneId, "image", keyframeId, "refs", 1, "image"),
        makeEdge(p, keyframeId, "image", videoId, "refs", 0, "image"),
      ];

      return { nodes, edges };
    },
  },
  {
    id: "character-turnaround",
    name: "角色三视图设定",
    summary: "由外貌描述生成多角度四视图角色板并附带一致性评审批注",
    category: "角色设计",
    buildGraph(origin = DEFAULT_TEMPLATE_ORIGIN) {
      const p = createTemplatePrefix("character-turnaround");
      const briefId = `${p}-brief`;
      const briefText =
        "短发青年侦探，深灰色长风衣，棕色皮质斜挎包，左袖口磨损细节";
      const sheetId = `${p}-sheet`;
      const reviewId = `${p}-review`;

      const nodes: CanvasNode[] = [
        {
          id: briefId,
          type: "text",
          position: offsetPos(origin, 0, 0),
          size: { width: 260, height: 170 },
          data: {
            label: "角色外貌设定",
            status: "idle",
            expanded: false,
            params: {
              textType: "prompt",
              text: briefText,
            },
            outputs: {
              text: { id: `${briefId}:text`, kind: "text", text: briefText },
            },
          },
        },
        {
          id: sheetId,
          type: "image-gen",
          position: offsetPos(origin, 340, 0),
          size: { width: 290, height: 240 },
          data: {
            label: "四视图角色板",
            status: "idle",
            expanded: false,
            params: {
              prompt:
                "{{ref 1}}，正面、侧面、背面与面部特写四视图设定板，纯净浅灰背景，均匀布光",
              aspectRatio: "16:9",
            },
          },
        },
        {
          id: reviewId,
          type: "annotation",
          position: offsetPos(origin, 710, 0),
          size: { width: 230, height: 150 },
          data: {
            label: "一致性评审",
            status: "idle",
            expanded: false,
            params: {
              note: "核对五官比例、服饰配色、配饰位置与正背轮廓一致性",
              tag: "评审",
              resolved: false,
            },
          },
        },
      ];

      const edges: CanvasEdge[] = [
        makeEdge(p, briefId, "text", sheetId, "prompt", 0, "text"),
        makeEdge(p, sheetId, "image", reviewId, "target", 0, "image"),
      ];

      return { nodes, edges };
    },
  },
  {
    id: "commercial-visual",
    name: "商业视觉成片",
    summary: "串联创意简报、主视觉画面与动态宣传镜头生成",
    category: "商业广告",
    buildGraph(origin = DEFAULT_TEMPLATE_ORIGIN) {
      const p = createTemplatePrefix("commercial-visual");
      const briefId = `${p}-brief`;
      const briefText =
        "极简陶瓷手冲壶新品发布，暖木桌面与清晨斜射阳光，传达安静克制的生活质感";
      const visualId = `${p}-visual`;
      const motionId = `${p}-motion`;

      const nodes: CanvasNode[] = [
        {
          id: briefId,
          type: "text",
          position: offsetPos(origin, 0, 0),
          size: { width: 260, height: 170 },
          data: {
            label: "创意简报",
            status: "idle",
            expanded: false,
            params: {
              textType: "document",
              text: briefText,
            },
            outputs: {
              text: { id: `${briefId}:text`, kind: "text", text: briefText },
            },
          },
        },
        {
          id: visualId,
          type: "image-gen",
          position: offsetPos(origin, 340, 0),
          size: { width: 290, height: 240 },
          data: {
            label: "主视觉画面",
            status: "idle",
            expanded: false,
            params: {
              prompt: "{{ref 1}}，商业产品主视觉构图，主体居中，细腻材质高光",
              aspectRatio: "16:9",
            },
          },
        },
        {
          id: motionId,
          type: "video-gen",
          position: offsetPos(origin, 720, 0),
          size: { width: 290, height: 240 },
          data: {
            label: "动态宣传镜头",
            status: "idle",
            expanded: false,
            params: {
              prompt: "{{ref 1}}，缓慢横移推镜，柔和热气上升，光影平稳流转",
              durationSec: 5,
              aspectRatio: "16:9",
            },
          },
        },
      ];

      const edges: CanvasEdge[] = [
        makeEdge(p, briefId, "text", visualId, "prompt", 0, "text"),
        makeEdge(p, visualId, "image", motionId, "refs", 0, "image"),
      ];

      return { nodes, edges };
    },
  },
  {
    id: "video-remix",
    name: "视频拉片二创",
    summary: "对参考视频执行镜头拉片切分，结合二创提示词重绘关键帧",
    category: "视频二创",
    buildGraph(origin = DEFAULT_TEMPLATE_ORIGIN) {
      const p = createTemplatePrefix("video-remix");
      const sourceId = `${p}-source`;
      const analysisId = `${p}-analysis`;
      const promptId = `${p}-prompt`;
      const remixText =
        "保留参考镜头景别与机位节奏，将画面风格转为赛博水彩插画";
      const remixId = `${p}-remix`;

      const nodes: CanvasNode[] = [
        {
          id: sourceId,
          type: "video",
          position: offsetPos(origin, 0, 10),
          size: { width: 280, height: 220 },
          data: {
            label: "参考源视频",
            status: "idle",
            expanded: false,
            params: {},
          },
        },
        {
          id: analysisId,
          type: "frame-analysis",
          position: offsetPos(origin, 360, 0),
          size: { width: 300, height: 240 },
          data: {
            label: "镜头拉片分析",
            status: "idle",
            expanded: false,
            params: {},
          },
        },
        {
          id: promptId,
          type: "text",
          position: offsetPos(origin, 740, -110),
          size: { width: 260, height: 170 },
          data: {
            label: "二创分镜提示词",
            status: "idle",
            expanded: false,
            params: {
              textType: "prompt",
              text: remixText,
            },
            outputs: {
              text: { id: `${promptId}:text`, kind: "text", text: remixText },
            },
          },
        },
        {
          id: remixId,
          type: "image-gen",
          position: offsetPos(origin, 1080, 0),
          size: { width: 290, height: 240 },
          data: {
            label: "风格重绘关键帧",
            status: "idle",
            expanded: false,
            params: {
              prompt: "{{ref 1}}，参考关键帧 {{ref 2}} 的主体构图进行风格重绘",
              aspectRatio: "16:9",
            },
          },
        },
      ];

      const edges: CanvasEdge[] = [
        makeEdge(p, sourceId, "video", analysisId, "video", 0, "video"),
        makeEdge(p, analysisId, "analysis", promptId, "in", 0, "text"),
        makeEdge(p, promptId, "text", remixId, "prompt", 0, "text"),
        makeEdge(p, analysisId, "frames", remixId, "refs", 1, "image"),
      ];

      return { nodes, edges };
    },
  },
  {
    id: "motion-product-launch",
    name: "动效产品宣传片",
    summary: "串联创意简报、主视觉画面、动效片头舞台与动态宣传镜头",
    category: "商业广告",
    buildGraph(origin = DEFAULT_TEMPLATE_ORIGIN) {
      const p = createTemplatePrefix("motion-product-launch");
      const briefId = `${p}-brief`;
      const briefText = "极简光学投影灯新品发布\n微光浮雕纹理与无声散热结构";
      const visualId = `${p}-visual`;
      const motionId = `${p}-motion`;
      const videoId = `${p}-video`;

      const nodes: CanvasNode[] = [
        {
          id: briefId,
          type: "text",
          position: offsetPos(origin, 0, 10),
          size: { width: 260, height: 170 },
          data: {
            label: "创意简报",
            status: "idle",
            expanded: false,
            params: {
              textType: "document",
              text: briefText,
            },
            outputs: {
              text: { id: `${briefId}:text`, kind: "text", text: briefText },
            },
          },
        },
        {
          id: visualId,
          type: "image-gen",
          position: offsetPos(origin, 340, -120),
          size: { width: 290, height: 240 },
          data: {
            label: "主视觉画面",
            status: "idle",
            expanded: false,
            params: {
              prompt: "{{ref 1}}，商业产品主视觉特写，冷暖对比轮廓光",
              aspectRatio: "16:9",
            },
          },
        },
        {
          id: motionId,
          type: "motion",
          position: offsetPos(origin, 720, 0),
          size: { width: 320, height: 290 },
          data: {
            label: "动效片头舞台",
            status: "idle",
            expanded: false,
            params: {
              templateId: "product-launch",
              title: "极简光学投影灯",
              subtitle: "微光浮雕纹理与无声散热结构",
              kicker: "NEW RELEASE",
              durationSec: 5,
              aspectRatio: "16:9",
              bgColor: "#111318",
              accentColor: "#38bdf8",
              textColor: "#f8fafc",
              easing: "spring",
            },
          },
        },
        {
          id: videoId,
          type: "video-gen",
          position: offsetPos(origin, 1120, 0),
          size: { width: 290, height: 240 },
          data: {
            label: "动态宣传镜头",
            status: "idle",
            expanded: false,
            params: {
              prompt: "延续 {{ref 1}} 的片头光影与品牌色调，缓慢环绕产品推镜",
              durationSec: 5,
              aspectRatio: "16:9",
            },
          },
        },
      ];

      const edges: CanvasEdge[] = [
        makeEdge(p, briefId, "text", visualId, "prompt", 0, "text"),
        makeEdge(p, briefId, "text", motionId, "text", 0, "text"),
        makeEdge(p, visualId, "image", motionId, "refs", 0, "image"),
        makeEdge(p, motionId, "image", videoId, "refs", 0, "image"),
      ];

      return { nodes, edges };
    },
  },
];

export function instantiateCanvasTemplate(
  store: CanvasStoreApi,
  templateId: string,
  origin?: CanvasPosition,
): {
  template: CanvasWorkflowTemplate;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
} {
  const template = BUILTIN_CANVAS_TEMPLATES.find(
    (item) => item.id === templateId,
  );
  if (!template) {
    throw new Error(`未找到画布模板: ${templateId}`);
  }

  const currentDoc = store.getState().document;
  const resolvedOrigin =
    origin ??
    (currentDoc.nodes.length === 0
      ? DEFAULT_TEMPLATE_ORIGIN
      : findOpenPosition(currentDoc, { width: 1380, height: 520 }));

  const { nodes, edges } = template.buildGraph(resolvedOrigin);
  // 合并为单次批处理派发，保证整个模板实例化只占用一次撤销步骤。
  const commands: CanvasCommand[] = [
    ...nodes.map((node) => ({ type: "addNode" as const, node })),
    ...edges.map((edge) => ({ type: "connectEdge" as const, edge })),
  ];
  store.getState().dispatchBatch(commands);
  return { template, nodes, edges };
}
