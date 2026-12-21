/**
 * 插件 MCP env 的插件存储引用解析：`${plugin_storage.<key>}`。
 *
 * 插件清单随包分发，不能保存用户令牌；用户填写的内容由插件私有路由写入
 * 插件存储（`ctx.storage`）。MCP 插件在连接或重连插件贡献的 server 时，按当前
 * 本机实例读取这些键并替换进 env；取不到值的 env 键直接省略（不把字面占位符
 * 传给子进程）。解析结果只进入子进程环境，不进日志、事件、run 快照或 HTTP
 * 状态（`DEC-7`）。
 */
export const PLUGIN_STORAGE_REFERENCE =
  /\$\{plugin_storage\.([A-Za-z0-9_.-]+)\}/gu;

export interface PluginServerStorageEnvSource {
  pluginId: string;
  env: Record<string, string>;
}

export async function resolvePluginServerStorageEnv<
  T extends PluginServerStorageEnvSource,
>(
  servers: readonly T[],
  readValue: (pluginId: string, key: string) => Promise<string | null>,
): Promise<T[]> {
  const resolved: T[] = [];
  for (const server of servers) {
    const env: Record<string, string> = {};
    for (const [key, rawValue] of Object.entries(server.env)) {
      const value = await resolveEnvValue(server.pluginId, rawValue, readValue);
      if (value !== null) env[key] = value;
    }
    resolved.push({ ...server, env });
  }
  return resolved;
}

async function resolveEnvValue(
  pluginId: string,
  rawValue: string,
  readValue: (pluginId: string, key: string) => Promise<string | null>,
): Promise<string | null> {
  const references = [...rawValue.matchAll(PLUGIN_STORAGE_REFERENCE)];
  if (references.length === 0) return rawValue;
  let output = "";
  let cursor = 0;
  for (const reference of references) {
    const key = reference[1];
    const index = reference.index ?? 0;
    const stored = key ? await readValue(pluginId, key) : null;
    if (stored === null || stored.trim() === "") return null;
    output += rawValue.slice(cursor, index) + stored;
    cursor = index + reference[0].length;
  }
  return output + rawValue.slice(cursor);
}
