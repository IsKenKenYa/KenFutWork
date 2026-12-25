import { healthResponseSchema } from "@kenfutwork/shared";
import type { FastifyInstance } from "fastify";

import type { ServerEnv } from "../config/env.js";

export async function registerHealthRoutes(
  app: FastifyInstance,
  env: ServerEnv,
) {
  app.get("/api/health", async (_request, reply) => {
    const payload = healthResponseSchema.parse({
      ok: true,
      service: "kenfutwork-server",
      version: env.version,
      servesUi: Boolean(env.webDist),
    });

    return reply.code(200).send(payload);
  });
}
