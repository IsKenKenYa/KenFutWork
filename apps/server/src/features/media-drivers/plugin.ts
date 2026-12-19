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
    inject: ["localInstance", "settings", "persistence"],
    apply(ctx) {
      ctx.register("mediaDrivers", () =>
        createMediaDriverService({
          localInstance: ctx.get("localInstance"),
          settings: ctx.get("settings"),
          repository: createMediaDriverRepository(ctx.get("persistence")),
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
      void registerMediaDriverRoutes(ctx.app, {
        localAccess: ctx.get("localAccess"),
        mediaDrivers: ctx.get("mediaDrivers"),
        modelProviders: ctx.get("modelProviders"),
      });
    },
  };
}
