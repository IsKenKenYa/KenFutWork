import { OpenAIImageProvider } from "../../generation/providers/openai-image.js";
import type { ImageProvider } from "../../generation/types.js";
import { validateInstanceModelExtraBody } from "../request-options.js";
import type { InstanceImageAdapterOptions } from "../types.js";

export function createInstanceImageProvider(
  options: InstanceImageAdapterOptions,
): ImageProvider {
  const modelExtraBodies = new Map<string, Record<string, unknown>>();
  for (const model of options.models) {
    if (model.extraBody) {
      validateInstanceModelExtraBody(model.extraBody);
      modelExtraBodies.set(model.id, model.extraBody);
    }
  }
  const delegate = new OpenAIImageProvider(
    options.credentials.apiKey,
    options.credentials.baseUrl,
    options.credentials.headers,
    modelExtraBodies,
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
