import { once } from "node:events";
import { join } from "node:path";
import {
  providerInstanceCreateRequestSchema,
  providerInstanceUpdateRequestSchema,
} from "@kenfutwork/shared";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";

import { registerProviderInstanceRoutes } from "../../http/provider-instances.js";
import { createLocalInstanceRepository } from "../local-instance/repository.js";
import { createLocalInstanceService } from "../local-instance/service.js";
import { createTaskWorkDatabase } from "../task-work/test-postgres-schema.js";
import { createLocalCredentialStore } from "./local-credential-store.js";
import { createModelProviderService } from "./model-provider-service.js";
import { createModelProviderRepository } from "./repository.js";

/** 独占临时数据库与数据目录，默认跳过；不连接开发或用户数据库。 */
describe.skipIf(process.env.KENFUTWORK_PROVIDER_TEST_PG !== "1")(
  "原供应商设置本地 draft/CAS 真实 Postgres",
  () => {
    it("用户停止检测时中断在途的上游 HTTP 请求", async () => {
      const db = await createTaskWorkDatabase();
      const app = Fastify({ forceCloseConnections: true });
      const client = new AbortController();
      let disconnected: Promise<boolean> | undefined;
      try {
        // 只观察回环连接的生命周期，等上游收到请求后再断开客户端。
        app.addHook("onRequest", async (request, reply) => {
          if (request.url !== "/hold/v1/messages") return;
          request.raw.resume();
          disconnected = once(reply.raw, "close", {
            signal: AbortSignal.timeout(2000),
          }).then(
            () => true,
            () => false,
          );
          client.abort();
          await disconnected;
        });
        await registerProviderInstanceRoutes(app, {
          localAccess: db.localAccess,
          modelProviders: createModelProviderService({
            localInstance: db.localInstance,
            repository: createModelProviderRepository(db.persistence),
          }),
        });
        const origin = await app.listen({ host: "127.0.0.1", port: 0 });
        const response = fetch(origin + "/api/provider-instances/detect-apis", {
          method: "POST",
          headers: {
            authorization: "Bearer " + db.desktopToken,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            baseUrl: origin,
            endpoints: { anthropic: origin + "/hold" },
            apiKey: "TEST_TOKEN",
            models: ["first", "second"],
          }),
          signal: client.signal,
        });
        await expect(response).rejects.toMatchObject({ name: "AbortError" });
        await expect(disconnected).resolves.toBe(true);
      } finally {
        await app.close();
        await db.close();
      }
    });

    it("同一供应商按模型选择地址，检测失败不写入，更换地址移除旧网关覆盖", async () => {
      const db = await createTaskWorkDatabase();
      const app = Fastify();
      try {
        const service = createModelProviderService({
          localInstance: db.localInstance,
          repository: createModelProviderRepository(db.persistence),
        });
        await registerProviderInstanceRoutes(app, {
          localAccess: db.localAccess,
          modelProviders: service,
        });
        const origin = await app.listen({ host: "127.0.0.1", port: 0 });
        const created = await service.createInstance(
          db.actor,
          providerInstanceCreateRequestSchema.parse({
            name: "网关",
            protocol: "openai-compatible",
            apiKey: "TEST_TOKEN",
            baseUrl: origin + "/v1",
            compat: {
              endpoints: { anthropic: origin + "/native" },
              mediaBaseUrl: origin + "/media",
              chatApi: "responses",
            },
            models: [
              { id: "text", name: "普通", capability: "chat" },
              {
                id: "claude",
                name: "对话",
                capability: "chat",
                chatApi: "anthropic",
              },
              { id: "draw", name: "绘图", capability: "image" },
            ],
          }),
        );
        const resolve = (id: string) =>
          service.resolveCredentials(db.actor, created.id, id);
        expect(await resolve("text")).toMatchObject({
          baseUrl: origin + "/v1",
          useResponsesApi: true,
        });
        expect(await resolve("claude")).toMatchObject({
          protocol: "anthropic",
          baseUrl: origin + "/native",
        });
        expect(await resolve("draw")).toMatchObject({
          baseUrl: origin + "/media",
        });
        const response = await app.inject({
          method: "POST",
          url: "/api/provider-instances/detect-apis",
          headers: { authorization: `Bearer ${db.desktopToken}` },
          payload: { instanceId: created.id, models: ["text", "text", "draw"] },
        });
        expect(response.statusCode).toBe(200);
        const { results } = response.json();
        expect(results).toHaveLength(4);
        for (const item of results)
          expect(item).toMatchObject({
            model: "text",
            ok: false,
            error: "HTTP 404",
          });
        expect(response.body).not.toContain("TEST_TOKEN");
        expect(await service.listInstances(db.actor)).toEqual([created]);
        const other = { instanceId: created.id, baseUrl: "http://127.0.0.1:1" };
        await expect(service.detectApis(db.actor, other)).rejects.toMatchObject(
          { statusCode: 403 },
        );
        await expect(
          service.discoverModels(db.actor, other),
        ).rejects.toMatchObject({ statusCode: 403 });
        const preview = await service.detectApis(db.actor, {
          ...other,
          apiKey: "TEST_TOKEN",
          endpoints: created.compat?.endpoints,
          model: "claude",
        });
        expect(
          preview.results.find((row) => row.api === "anthropic")?.baseUrl,
        ).toBe(other.baseUrl);
        const updated = await service.updateInstance(db.actor, created.id, {
          baseUrl: "https://relay.example.test/v1",
          expectedRevision: created.configRevision,
        });
        expect(updated.compat).toEqual({ chatApi: "responses" });
        expect(await resolve("claude")).toMatchObject({
          baseUrl: "https://relay.example.test",
        });
        const implicit = await service.createInstance(db.actor, {
          name: "默认地址",
          protocol: "openai-compatible",
          models: created.models,
          compat: { endpoints: { responses: "https://api.openai.com/v1" } },
        });
        const changed = await service.updateInstance(db.actor, implicit.id, {
          baseUrl: "https://relay.example.test/v1",
          apiKey: "TEST_TOKEN",
        });
        expect(changed.compat?.endpoints).toBeUndefined();
      } finally {
        await app.close();
        await db.close();
      }
    });

    it("真实 NULL 草稿、同修订 Key 并发单赢家、清除及重启读取都沿原设置语义", async () => {
      const database = await createTaskWorkDatabase();
      try {
        const localInstance = createLocalInstanceService({
          repository: createLocalInstanceRepository(database.persistence),
          dataDir: join(database.directory, "local-data"),
        });
        const actor = await localInstance.serviceActor();
        const repository = createModelProviderRepository(database.persistence);
        const service = createModelProviderService({
          repository,
          localInstance,
        });
        const created = await service.createInstance(
          actor,
          providerInstanceCreateRequestSchema.parse({
            name: "原 UI 草稿",
            protocol: "openai-compatible",
            models: [],
          }),
        );
        expect(created).toMatchObject({
          hasCredential: false,
          configRevision: 1,
          models: [],
        });
        expect(
          (await repository.findInstance(actor.instanceId, created.id))
            ?.api_key_ref,
        ).toBeNull();
        const keys = ["private-concurrent-a", "private-concurrent-b"];
        const attempts = await Promise.allSettled(
          keys.map((apiKey) =>
            service.updateInstance(
              actor,
              created.id,
              providerInstanceUpdateRequestSchema.parse({
                apiKey,
                expectedRevision: 1,
              }),
            ),
          ),
        );
        const winners = attempts.flatMap((result, index) =>
          result.status === "fulfilled" ? [index] : [],
        );
        expect(winners).toHaveLength(1);
        const failure = attempts.find((result) => result.status === "rejected");
        if (failure?.status !== "rejected")
          throw new Error("并发 CAS 必须有一个冲突回执。");
        expect(failure.reason).toMatchObject({
          code: "instance_revision_conflict",
          statusCode: 409,
        });
        const [latest] = await service.listInstances(actor);
        if (!latest) throw new Error("供应商草稿丢失。");
        expect(latest.configRevision).toBe(2);
        expect(JSON.stringify(latest)).not.toContain("private-concurrent");
        expect(await service.readCredential(actor, created.id)).toBe(
          keys[winners[0] ?? -1],
        );
        const restarted = createModelProviderService({
          repository,
          localInstance: createLocalInstanceService({
            repository: createLocalInstanceRepository(database.persistence),
            dataDir: join(database.directory, "local-data"),
          }),
        });
        expect(
          (await restarted.resolveCredentialsById(created.id)).apiKey,
        ).toBe(keys[winners[0] ?? -1]);
        const cleared = await service.updateInstance(
          actor,
          created.id,
          providerInstanceUpdateRequestSchema.parse({
            apiKey: null,
            protocol: "anthropic",
            expectedRevision: latest.configRevision,
          }),
        );
        expect(cleared).toMatchObject({
          hasCredential: false,
          protocol: "anthropic",
          configRevision: 3,
        });
        expect(
          (await repository.findInstance(actor.instanceId, created.id))
            ?.api_key_ref,
        ).toBeNull();
        expect(
          await createLocalCredentialStore(
            join(database.directory, "local-data"),
          ).get(created.id),
        ).toBeNull();
        await expect(
          restarted.resolveCredentialsById(created.id),
        ).rejects.toMatchObject({
          code: "credential_unavailable",
          statusCode: 409,
        });
        await expect(
          service.readCredential(
            { instanceId: "foreign", accessClientId: null },
            created.id,
          ),
        ).rejects.toMatchObject({
          code: "instance_forbidden",
          statusCode: 403,
        });
      } finally {
        await database.close();
      }
    });
  },
);
