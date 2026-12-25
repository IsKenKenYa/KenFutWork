import { resolveDesktopDataDir } from "../../desktop/paths.js";
import { isDesktopRuntime } from "../../desktop/runtime.js";
import type { PluginDefinition } from "../../kernel/types.js";
import {
  PLUGIN_STATE_LIFECYCLE_CAPABILITY,
  type PluginStateChangedEvent,
  type PluginStateLifecycle,
} from "../plugins/state-lifecycle.js";
import { provisionHomeAssistant } from "./stack.js";

export const HA_PLUGIN_NAME = "kenfutwork-ha";

export interface HomeAssistantStackPluginDeps {
  provision?: (options: {
    dataDir: string;
    desktop: boolean;
  }) => ReturnType<typeof provisionHomeAssistant>;
}

/**
 * HA 自带实例插件（`specs/ha-zero-config.md` 的「拉起」那一半）。
 *
 * 按需门控：只有当用户在插件市场安装并启用了 `kenfutwork-ha` 插件（启动期 restore
 * 或运行期 install/enable 触发 `PLUGIN_STATE_LIFECYCLE_CAPABILITY`）时，才在桌面本机
 * 探测 Docker 并拉起 Home Assistant 容器；未安装该插件的桌面启动零探测、零镜像拉取。
 */
export function createHomeAssistantStackPlugin(
  deps: HomeAssistantStackPluginDeps = {},
): PluginDefinition {
  const provision = deps.provision ?? provisionHomeAssistant;
  return {
    name: "homeassistant-stack",
    inject: ["capabilities"],
    // 配置 fail loud：只有桌面形态（服务端与用户同机）才允许在本地建容器。
    enabled: (env) => isDesktopRuntime(env),
    apply(ctx) {
      const dataDir = resolveDesktopDataDir({
        env: {
          ...(ctx.env.desktopDataDir
            ? { KENFUTWORK_DATA_DIR: ctx.env.desktopDataDir }
            : {}),
        },
      });
      let inFlight: Promise<void> | null = null;
      const triggerProvision = () => {
        if (inFlight) return;
        inFlight = provision({ dataDir, desktop: true })
          .then((result) => {
            if (result.action === "provisioned") {
              console.log(`[ha-stack] ${result.reason}`);
              return;
            }
            // skip 是常态（用户自建 HA、容器已在、没装 docker），按 info 记；
            // 真正的失败才 warn，且原因必须说清去哪儿改。
            console.log(`[ha-stack] 未拉起自带实例：${result.reason}`);
          })
          .catch((error: unknown) => {
            console.warn(
              "[ha-stack] 自带实例拉起异常：",
              error instanceof Error ? error.message : String(error),
            );
          })
          .finally(() => {
            inFlight = null;
          });
      };

      const lifecycle: PluginStateLifecycle = {
        afterStateChanged(event: PluginStateChangedEvent) {
          if (
            event.reason !== "restore" &&
            event.reason !== "install" &&
            event.reason !== "enable" &&
            event.reason !== "replace"
          ) {
            return;
          }
          if (
            event.current?.name !== HA_PLUGIN_NAME ||
            event.current.enabled !== true
          ) {
            return;
          }
          triggerProvision();
        },
      };

      ctx.effect(() =>
        ctx.get("capabilities").register(PLUGIN_STATE_LIFECYCLE_CAPABILITY, {
          id: "homeassistant-stack:auto-provision",
          value: lifecycle,
        }),
      );
    },
  };
}
