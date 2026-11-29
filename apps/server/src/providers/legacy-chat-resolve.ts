import type { ProviderProtocol } from "@kenfutwork/shared";
import * as anthropic from "./anthropic/index.js";
import * as gemini from "./gemini/index.js";
import * as openaiCompatible from "./openai-compatible/index.js";
import { validateInstanceModelExtraBody } from "./request-options.js";
import type { InstanceCredentials } from "./types.js";

type ChatAdapterFactory = (
  model: string,
  credentials: InstanceCredentials,
  /** 三种聊天协议消费同一本轮模型参数快照。 */
  extraBody?: Record<string, unknown>,
) =>
  | ReturnType<typeof openaiCompatible.createInstanceChatModel>
  | ReturnType<typeof anthropic.createInstanceChatModel>
  | ReturnType<typeof gemini.createInstanceChatModel>;

const CHAT_ADAPTERS: Partial<Record<ProviderProtocol, ChatAdapterFactory>> = {
  "openai-compatible": openaiCompatible.createInstanceChatModel,
  anthropic: anthropic.createInstanceChatModel,
  gemini: gemini.createInstanceChatModel,
};

/** 按用户实例实例化聊天模型；协议不支持聊天即 fail loud。 */
export function resolveInstanceChatModel(
  protocol: ProviderProtocol,
  model: string,
  credentials: InstanceCredentials,
  /** 模型级请求体参数，包含宿主编译的本轮选项。 */
  extraBody?: Record<string, unknown>,
) {
  if (!credentials.apiKey.trim())
    throw new Error("[providers] 未配置 API Key，无法调用供应商模型。");
  validateInstanceModelExtraBody(extraBody);
  const factory = CHAT_ADAPTERS[protocol];
  if (!factory) {
    throw new Error(
      `[providers] 协议 ${protocol} 不支持聊天模型实例化（fail loud）。`,
    );
  }
  return factory(model, credentials, extraBody);
}
