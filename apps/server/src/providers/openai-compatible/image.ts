import { OpenAIImageProvider } from "../../generation/providers/openai-image.js";
import type { ImageProvider } from "../../generation/types.js";
import type { InstanceImageAdapterOptions } from "../types.js";
export function createInstanceImageProvider(
  options: InstanceImageAdapterOptions,
): ImageProvider {
  const delegate = new OpenAIImageProvider(
    options.credentials.apiKey,
    options.credentials.baseUrl,
    options.credentials.headers,
  );
  return {
    name: "openai-compatible",
    models: options.models.map((m) => ({
      id: m.id,
      displayName: m.name,
      description: "BYOK instance model",
    })),
    generate: (params) => delegate.generate(params),
    generateMany: (params) => delegate.generateMany(params),
  };
}
