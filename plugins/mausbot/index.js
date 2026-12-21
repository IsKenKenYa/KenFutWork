/**
 * MausBot 插件（市场 bundle 层）。
 *
 * 能力面：`routes`（侧栏面板用的令牌私有路由）+ `storage`（令牌持久保存，按实例隔离）。
 * MCP server 由清单 `mcp.json` 贡献，连接、重连、审批与错误可见归宿主 MCP 服务管；
 * 令牌由宿主在连接时按 `${plugin_storage.openmausbotToken}` 解析进 env，本插件不 spawn
 * 子进程、不直连 MausBot HTTP。
 */

const TOKEN_KEY = "openmausbotToken";

function requireInstance(instanceId, where) {
  if (typeof instanceId !== "string" || instanceId.trim() === "") {
    throw new Error(`${where}缺少本机实例上下文。`);
  }
  return instanceId;
}

function readToken(body) {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return null;
  }
  const value = body.token;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

export const name = "kenfutwork-mausbot";

export const inject = ["routes", "storage"];

export function apply(ctx) {
  ctx.routes.register({
    path: "state",
    handler: async (request) => {
      const instanceId = requireInstance(
        request.instanceId,
        "读取 MausBot 配置",
      );
      const token = await ctx.storage.get(instanceId, TOKEN_KEY);
      return {
        status: 200,
        body: { hasToken: token !== null && token.trim() !== "" },
      };
    },
  });

  ctx.routes.register({
    method: "POST",
    path: "token",
    handler: async (request) => {
      const instanceId = requireInstance(
        request.instanceId,
        "保存 MausBot 令牌",
      );
      const token = readToken(request.body);
      if (!token) {
        return {
          status: 400,
          body: { error: "令牌不能为空。", code: "invalid_token" },
        };
      }
      await ctx.storage.set(instanceId, TOKEN_KEY, token);
      return { status: 200, body: { hasToken: true } };
    },
  });

  ctx.routes.register({
    method: "POST",
    path: "clear-token",
    handler: async (request) => {
      const instanceId = requireInstance(
        request.instanceId,
        "清除 MausBot 令牌",
      );
      await ctx.storage.remove(instanceId, TOKEN_KEY);
      return { status: 200, body: { hasToken: false } };
    },
  });
}
