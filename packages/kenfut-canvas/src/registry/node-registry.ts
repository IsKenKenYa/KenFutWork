import {
  type NodeToolDescriptor,
  nodeToolDescriptorSchema,
} from "../schema/index.js";
import type {
  NodeRegistry,
  NodeToolRegistration,
  NodeTypeDefinition,
  RegisterNodeTypeOptions,
} from "./types.js";

export class DefaultNodeRegistry implements NodeRegistry {
  private readonly definitions = new Map<string, NodeTypeDefinition>();

  registerNodeType(
    definition: NodeTypeDefinition,
    options?: RegisterNodeTypeOptions,
  ): void {
    const type = definition.type.trim();
    if (!type) {
      throw new Error("Node type must be a non-empty string.");
    }
    if (!options?.override && this.definitions.has(type)) {
      throw new Error(`Node type "${type}" is already registered.`);
    }

    const inputIds = new Set<string>();
    for (const port of definition.inputs) {
      if (inputIds.has(port.id)) {
        throw new Error(
          `Duplicate input port id "${port.id}" on node type "${type}".`,
        );
      }
      inputIds.add(port.id);
    }

    const outputIds = new Set<string>();
    for (const port of definition.outputs) {
      if (outputIds.has(port.id)) {
        throw new Error(
          `Duplicate output port id "${port.id}" on node type "${type}".`,
        );
      }
      outputIds.add(port.id);
    }

    if (definition.tools) {
      const toolNames = new Set<string>();
      for (const tool of definition.tools) {
        const parsed = nodeToolDescriptorSchema.parse({
          ...tool.descriptor,
          nodeType: type,
        });
        if (toolNames.has(parsed.name)) {
          throw new Error(
            `Duplicate tool "${parsed.name}" on node type "${type}".`,
          );
        }
        toolNames.add(parsed.name);
      }
    }

    const { tools: rawTools, ...rest } = definition;
    const normalizedTools = rawTools?.map((tool) => ({
      ...tool,
      descriptor: nodeToolDescriptorSchema.parse({
        ...tool.descriptor,
        nodeType: type,
      }),
    }));

    this.definitions.set(type, {
      ...rest,
      type,
      ...(normalizedTools ? { tools: normalizedTools } : {}),
    });
  }

  unregisterNodeType(type: string): boolean {
    const normalized = type.trim();
    if (!normalized) return false;
    return this.definitions.delete(normalized);
  }

  getNodeType(type: string): NodeTypeDefinition | undefined {
    return this.definitions.get(type);
  }

  listNodeTypes(): NodeTypeDefinition[] {
    return Array.from(this.definitions.values());
  }

  getNodeTools(nodeType?: string): NodeToolDescriptor[] {
    if (nodeType !== undefined) {
      const def = this.definitions.get(nodeType);
      return def?.tools?.map((tool) => ({ ...tool.descriptor })) ?? [];
    }
    const all: NodeToolDescriptor[] = [];
    for (const def of this.definitions.values()) {
      if (def.tools) {
        for (const tool of def.tools) {
          all.push({ ...tool.descriptor });
        }
      }
    }
    return all;
  }

  getNodeToolHandler(
    nodeType: string,
    toolName: string,
  ): NodeToolRegistration | undefined {
    const def = this.definitions.get(nodeType);
    return def?.tools?.find((tool) => tool.descriptor.name === toolName);
  }
}

export function createNodeRegistry(): NodeRegistry {
  return new DefaultNodeRegistry();
}
