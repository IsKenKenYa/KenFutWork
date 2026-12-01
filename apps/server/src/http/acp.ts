import {
  acpRpcResponseSchema,
  unauthenticatedErrorResponseSchema,
} from "@kenfutwork/shared";
import type { FastifyInstance } from "fastify";
import { ACP_ERROR_CODES, jsonRpcError } from "../features/acp/protocol.js";
import type { AcpService } from "../features/acp/types.js";
import type { LocalAccessVerifier } from "../features/local-access/types.js";

/**
 * ACP 外部客户端接入入口（`POST /api/acp/rpc`）。
 *
 * 本机实例鉴权与其余 HTTP 端点一致（HttpOnly 会话 cookie 或脚本 Bearer）；
 * 协议错误一律以 JSON-RPC 错误对象回 200，无 id 的通知回 204，便于标准客户端解析。
 */
/** 通知（无 id）按 JSON-RPC 2.0 不产生响应体。 */
function isJsonRpcNotification(body: unknown): boolean {
  return body !== null && typeof body === "object" && !("id" in body);
}

export async function registerAcpRoutes(
  app: FastifyInstance,
  options: { localAccess: LocalAccessVerifier; acp: AcpService },
) {
  app.post("/api/acp/rpc", async (request, reply) => {
    const actor = await options.localAccess.authenticate(request);
    if (!actor)
      return reply.code(401).send(
        unauthenticatedErrorResponseSchema.parse({
          error: {
            code: "unauthorized",
            message: "本机连接凭据缺失或无效。",
          },
        }),
      );
    let response: Awaited<ReturnType<AcpService["handle"]>>;
    try {
      response = await options.acp.handle(actor, request.body);
    } catch (error) {
      // 未预期异常仍按协议回报内部错误，同时保留服务端日志（不静默吞掉）。
      request.log.error({ err: error }, "ACP JSON-RPC 处理失败");
      // 通知没有 id：规范要求不返回响应体，HTTP 侧以 204 收尾。
      if (!isJsonRpcNotification(request.body)) return reply.code(204).send();
      response = jsonRpcError(null, {
        code: ACP_ERROR_CODES.internalError,
        message: "ACP 处理失败，请查看服务端日志。",
      });
    }
    if (!response) return reply.code(204).send();
    return reply.code(200).send(acpRpcResponseSchema.parse(response));
  });
  // 关停前先中止全部在途提示：长请求不能阻塞 Fastify close，也不能占着 Task 前台锁。
  app.addHook("preClose", async () => {
    await options.acp.close();
  });
}
