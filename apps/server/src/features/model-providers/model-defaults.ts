import type { ModelCatalogEntry, ModelDefaults } from "@kenfutwork/shared";

/** 配置与执行共用真实模型身份；Flow 连接不作为本机候选。 */
export function validateModelDefaults(
  defaults: ModelDefaults,
  entries: readonly ModelCatalogEntry[],
): void {
  const selections = [
    {
      label: "聊天",
      capabilities: ["chat"],
      models: defaults.chat ? [defaults.chat] : [],
    },
    {
      label: "审批",
      capabilities: ["chat"],
      models: defaults.approval ? [defaults.approval] : [],
    },
    {
      label: "图像",
      capabilities: ["image", "image-edit"],
      models: defaults.image.mode === "manual" ? defaults.image.models : [],
    },
    {
      label: "视频",
      capabilities: ["video"],
      models: defaults.video.mode === "manual" ? defaults.video.models : [],
    },
    {
      label: "语音识别",
      capabilities: ["asr", "audio"],
      models: defaults.asr ? [defaults.asr] : [],
    },
    {
      label: "语音合成",
      capabilities: ["tts", "audio"],
      models: defaults.tts ? [defaults.tts] : [],
    },
    {
      label: "向量",
      capabilities: ["embedding"],
      models: defaults.embedding ? [defaults.embedding] : [],
    },
    {
      label: "重排",
      capabilities: ["rerank"],
      models: defaults.rerank ? [defaults.rerank] : [],
    },
  ];
  for (const selection of selections) {
    for (const reference of selection.models) {
      const valid = entries.some(
        (entry) =>
          entry.provider.protocol !== "dify-engine" &&
          entry.model.enabled !== false &&
          entry.provider.instanceId === reference.providerId &&
          entry.id === reference.modelId &&
          selection.capabilities.includes(entry.capability),
      );
      if (!valid)
        throw new Error(`所选${selection.label}模型不可用，请重新选择。`);
    }
  }
}
