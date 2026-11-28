import {
  MemorySaver,
  type SerializerProtocol,
} from "@langchain/langgraph-checkpoint";
import type { ContentStorage } from "./content-storage.js";

export const CONTENT_TYPE = "kfw-value-v1";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Encoded =
  | null
  | boolean
  | number
  | string
  | ["array", Encoded[]]
  | ["record", [string, Encoded][]]
  | ["text", string]
  | ["base64", string, string, string?];
type Payload = {
  type: string;
  tree?: Encoded;
  object?: string;
  treeObject?: string;
};

function decodeBase64(value: string): Buffer | undefined {
  const compact = value
    .replace(/\s/gu, "")
    .replace(/-/gu, "+")
    .replace(/_/gu, "/");
  if (!/^[A-Za-z0-9+/]+={0,2}$/u.test(compact)) return undefined;
  const bytes = Buffer.from(compact, "base64");
  if (
    bytes.toString("base64").replace(/=+$/u, "") !== compact.replace(/=+$/u, "")
  )
    return undefined;
  return bytes;
}

/** 先使用 SDK 序列化全部类型，再处理 JSON 中的正文。普通 JSON 数组和字段均有独立结构标记。 */
export class ContentCodec {
  constructor(
    private readonly contentStore: Pick<
      ContentStorage,
      "putObject" | "getObject" | "putNode" | "getNode"
    >,
    private readonly native: SerializerProtocol = new MemorySaver().serde,
  ) {}

  async encode(
    instanceId: string,
    value: unknown,
    threshold: number,
  ): Promise<[string, Uint8Array]> {
    const [type, bytes] = await this.native.dumpsTyped(value);
    const objects = new Set<string>();
    const store = async (body: Uint8Array) => {
      const hash = await this.contentStore.putObject(instanceId, body);
      objects.add(hash);
      return hash;
    };
    const visit = async (item: Json, image = false): Promise<Encoded> => {
      if (typeof item === "string") {
        const prefix = /^data:[^,]*;base64,/iu.exec(item)?.[0] ?? "";
        if (prefix || image) {
          const data = item.slice(prefix.length);
          const binary = decodeBase64(data);
          if (binary) {
            const hash = await store(binary);
            const spelling =
              binary.toString("base64") === data
                ? undefined
                : await store(Buffer.from(JSON.stringify(data)));
            return spelling === undefined
              ? ["base64", hash, prefix]
              : ["base64", hash, prefix, spelling];
          }
        }
        if (Buffer.byteLength(item, "utf8") >= threshold)
          return ["text", await store(Buffer.from(JSON.stringify(item)))];
        return item;
      }
      if (Array.isArray(item))
        return ["array", await Promise.all(item.map((entry) => visit(entry)))];
      if (item !== null && typeof item === "object") {
        const imageData =
          item.type === "image" ||
          item.type === "image_url" ||
          item.source_type === "base64" ||
          (typeof item.media_type === "string" &&
            item.media_type.startsWith("image/"));
        return [
          "record",
          await Promise.all(
            Object.entries(item).map(
              async ([key, entry]): Promise<[string, Encoded]> => [
                key,
                await visit(
                  entry,
                  imageData && (key === "data" || key === "base64"),
                ),
              ],
            ),
          ),
        ];
      }
      return item;
    };
    let payload: Payload;
    if (type === "json") {
      const tree = await visit(
        JSON.parse(Buffer.from(bytes).toString("utf8")) as Json,
      );
      if (objects.size === 0 && bytes.byteLength < threshold)
        return [type, bytes];
      const treeBytes = Buffer.from(JSON.stringify(tree));
      payload =
        treeBytes.byteLength >= threshold
          ? { type, treeObject: await store(treeBytes) }
          : { type, tree };
    } else {
      if (bytes.byteLength < threshold) return [type, bytes];
      payload = { type, object: await store(bytes) };
    }
    const hash = await this.contentStore.putNode(
      instanceId,
      Buffer.from(JSON.stringify(payload)),
      bytes.byteLength,
      [...objects].sort(),
    );
    return [CONTENT_TYPE, Buffer.from(hash, "hex")];
  }

  async decode(
    instanceId: string,
    type: string,
    bytes: Uint8Array | string,
  ): Promise<unknown> {
    if (type !== CONTENT_TYPE) return this.native.loadsTyped(type, bytes);
    if (typeof bytes === "string" || bytes.byteLength !== 32)
      throw new Error("内容根摘要无效。");
    const payload = JSON.parse(
      (
        await this.contentStore.getNode(
          instanceId,
          Buffer.from(bytes).toString("hex"),
        )
      ).toString("utf8"),
    ) as Payload;
    const load = (hash: string) =>
      this.contentStore.getObject(instanceId, hash);
    const restore = async (item: Encoded): Promise<Json> => {
      if (!Array.isArray(item)) return item;
      switch (item[0]) {
        case "array":
          return Promise.all(item[1].map(restore));
        case "record":
          return Object.fromEntries(
            await Promise.all(
              item[1].map(async ([key, value]) => [key, await restore(value)]),
            ),
          );
        case "text":
          return JSON.parse(
            Buffer.from(await load(item[1])).toString("utf8"),
          ) as string;
        case "base64": {
          const binary = Buffer.from(await load(item[1]));
          return (
            item[2] +
            (item[3]
              ? (JSON.parse(
                  Buffer.from(await load(item[3])).toString("utf8"),
                ) as string)
              : binary.toString("base64"))
          );
        }
      }
    };
    if (payload.object)
      return this.native.loadsTyped(payload.type, await load(payload.object));
    const tree = payload.treeObject
      ? (JSON.parse(
          Buffer.from(await load(payload.treeObject)).toString("utf8"),
        ) as Encoded)
      : payload.tree;
    if (tree === undefined) throw new Error("内容节点正文缺失。");
    return this.native.loadsTyped(
      payload.type,
      Buffer.from(JSON.stringify(await restore(tree))),
    );
  }
}
