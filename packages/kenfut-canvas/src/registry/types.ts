import type { ComponentType } from "react";
import type { KenFutCanvasHostAdapter } from "../adapter/types.js";
import type { ResolvedNodeInputs } from "../engine/flow.js";
import type { CanvasStoreApi } from "../engine/store.js";
import type {
  CanvasNode,
  NodePortDescriptor,
  NodeToolDescriptor,
} from "../schema/index.js";

export type NodeCategory =
  | "input"
  | "generate"
  | "media"
  | "edit"
  | "utility"
  | "group";

export interface NodeToolExecutionContext {
  node: CanvasNode;
  args: Record<string, unknown>;
  store: CanvasStoreApi;
  adapter?: KenFutCanvasHostAdapter;
  resolvedInputs: ResolvedNodeInputs;
}

export interface NodeToolRegistration {
  descriptor: NodeToolDescriptor;
  execute: (ctx: NodeToolExecutionContext) => Promise<Record<string, unknown>>;
}

export interface NodeTypeDefinition {
  type: string;
  label: string;
  /** 节点图标，唯一来源；NodeShell 与宿主工具栏都从这里取 */
  icon?: ComponentType<{ size?: number | string; className?: string }>;
  category: NodeCategory;
  description?: string;
  inputs: NodePortDescriptor[];
  outputs: NodePortDescriptor[];
  defaultData?: Record<string, unknown>;
  defaultSize?: { width: number; height: number };
  tools?: NodeToolRegistration[];
}

export interface RegisterNodeTypeOptions {
  override?: boolean;
}

export interface NodeRegistry {
  registerNodeType(
    definition: NodeTypeDefinition,
    options?: RegisterNodeTypeOptions,
  ): void;
  unregisterNodeType(type: string): boolean;
  getNodeType(type: string): NodeTypeDefinition | undefined;
  listNodeTypes(): NodeTypeDefinition[];
  getNodeTools(nodeType?: string): NodeToolDescriptor[];
  getNodeToolHandler(
    nodeType: string,
    toolName: string,
  ): NodeToolRegistration | undefined;
}
