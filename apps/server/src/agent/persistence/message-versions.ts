import {
  AIMessage,
  BaseMessage,
  ChatMessage,
  FunctionMessage,
  HumanMessage,
  RemoveMessage,
  SystemMessage,
  ToolMessage,
} from "@langchain/core/messages";
import {
  MessagesValue,
  messagesStateReducer,
  ReducedValue,
  StateSchema,
} from "@langchain/langgraph";

const messagePrototypes = new Set([
  AIMessage.prototype,
  ChatMessage.prototype,
  FunctionMessage.prototype,
  HumanMessage.prototype,
  RemoveMessage.prototype,
  SystemMessage.prototype,
  ToolMessage.prototype,
]);
const immutableMessages = new WeakSet<BaseMessage>();

export function isImmutableMessage(value: unknown): value is BaseMessage {
  return BaseMessage.isInstance(value) && immutableMessages.has(value);
}

/** 仅普通 SDK 消息及纯数据字段可复用版本。Map、二进制等仍由 SDK 重新编码。 */
function copyImmutable(
  value: unknown,
  seen: Map<object, object>,
  message = false,
): unknown {
  if (value === null || typeof value !== "object") {
    if (typeof value === "function") throw new TypeError("消息包含函数");
    return value;
  }
  const known = seen.get(value);
  if (known) return known;
  const prototype = Object.getPrototypeOf(value);
  if (
    !Array.isArray(value) &&
    prototype !== Object.prototype &&
    prototype !== null &&
    !(message && messagePrototypes.has(prototype))
  )
    throw new TypeError("消息包含可变类型");
  const copy = Array.isArray(value) ? [] : Object.create(prototype);
  seen.set(value, copy);
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !("value" in descriptor))
      throw new TypeError("消息包含访问器");
    Object.defineProperty(copy, key, {
      ...descriptor,
      value: copyImmutable(descriptor.value, seen),
    });
  }
  return Object.freeze(copy);
}

export function immutableMessage(message: BaseMessage): BaseMessage {
  if (isImmutableMessage(message)) return message;
  try {
    const copy = copyImmutable(message, new Map(), true) as BaseMessage;
    immutableMessages.add(copy);
    return copy;
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return message;
  }
}

export const immutableMessagesValue = new ReducedValue(
  MessagesValue.valueSchema,
  {
    inputSchema: MessagesValue.inputSchema,
    reducer: (left, right) =>
      messagesStateReducer(left, right).map(immutableMessage),
    jsonSchemaExtra: {
      langgraph_type: "messages",
      description: "A list of chat messages",
    },
  },
);

export const immutableMessageState = new StateSchema({
  messages: immutableMessagesValue,
});
