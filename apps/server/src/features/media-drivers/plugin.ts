import { registerMediaDriverRoutes } from "../../http/media-drivers.js";
import type { PluginDefinition } from "../../kernel/types.js";
import { createMediaDriverRepository } from "./repository.js";
import { createMediaDriverService } from "./service.js";

export interface MediaDriversPluginOptions {
  withHttpLifecycle?: boolean;
}

export function createMediaDriversPlugin(
  options: MediaDriversPluginOptions = {},
): PluginDefinition {
  return {
    name: "media-drivers",
    inject: ["localInstance", "settings", "persistence", "modelProviders"],
    apply(ctx) {
      ctx.register("mediaDrivers", () =>
        createMediaDriverService({
          localInstance: ctx.get("localInstance"),
          settings: ctx.get("settings"),
          repository: createMediaDriverRepository(ctx.get("persistence")),
          modelProviders: ctx.get("modelProviders"),
        }),
      );
    },
    mounted(ctx) {
      if (options.withHttpLifecycle === false) return;
      ctx.app.addHook("onReady", async () => ctx.get("mediaDrivers").recover());
    },
  };
}

export function createMediaDriverRoutesPlugin(): PluginDefinition {
  return {
    name: "media-drivers:http",
    inject: ["localAccess", "mediaDrivers", "modelProviders"],
    apply() {},
    mounted(ctx) {
      const browser = ctx.tryGet("browser");
      const tools = ctx.tryGet("tools");
      const webSearchTool = tools?.get("web_search");
      void registerMediaDriverRoutes(ctx.app, {
        localAccess: ctx.get("localAccess"),
        mediaDrivers: ctx.get("mediaDrivers"),
        modelProviders: ctx.get("modelProviders"),
        ...(browser ? { browser } : {}),
        ...(webSearchTool
          ? {
              webSearch: async (query: string) => {
                const res = await webSearchTool.execute(
                  { query },
                  {
                    sessionId: "media-driver-agent",
                    threadId: "media-driver-agent",
                  },
                );
                return typeof res === "string" ? res : JSON.stringify(res);
              },
            }
          : {}),
      });
    },
  };
}
