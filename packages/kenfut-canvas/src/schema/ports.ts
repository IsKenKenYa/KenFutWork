import { z } from "zod";

export const PORT_DATA_TYPES = [
  "text",
  "image",
  "video",
  "audio",
  "scene3d",
  "file",
  "any",
] as const;

export const portDataTypeSchema = z.enum(PORT_DATA_TYPES);
export type PortDataType = z.infer<typeof portDataTypeSchema>;

export const portDirectionSchema = z.enum(["input", "output"]);
export type PortDirection = z.infer<typeof portDirectionSchema>;

export const nodePortDescriptorSchema = z.object({
  id: z.string().min(1),
  label: z.string().optional(),
  dataType: portDataTypeSchema,
  /** 默认允许多个连接以支持 `@` 多引用，仅在显式设为 `false` 时限制单连接。 */
  multiple: z.boolean().optional(),
  required: z.boolean().optional(),
});

export type NodePortDescriptor = z.infer<typeof nodePortDescriptorSchema>;
