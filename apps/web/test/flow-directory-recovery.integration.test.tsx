// @vitest-environment node
import { randomUUID } from "node:crypto";
import { mkdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { projectCreateResponseSchema } from "@kenfutwork/shared";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { useCanvasProjectDirectory } from "@zui/host/canvasProjectDirectories.js";
import { setSurfaceApiBase } from "@zui/host/surfaceApi.js";
import { describe, expect, it, vi } from "vitest";
import { installCodePublicHostDom } from "./setup/code-public-host-dom.js";
import { connectMenu, type MenuFixture } from "./setup/code-public-session.js";

type Fixture = MenuFixture & {
  directory: string;
  database: {
    persistence: {
      execute(sql: string, values: unknown[]): Promise<number>;
    };
  };
};

describe.skipIf(process.env.RUN_CODE_UI_INTEGRATION !== "1")(
  "Flow 目录恢复",
  () => {
    it.each(["idle", "available"] as const)(
      "提交中断后按原项目最新的 %s 状态恢复操作",
      async (phase) => {
        const http: { createCodeUiHttpFixture(): Promise<Fixture> } =
          await import(
            join(
              import.meta.dirname,
              "../../server/src/features/code-ui/code-ui-http.fixture.ts",
            )
          );
        const fixture = await http.createCodeUiHttpFixture();
        let releaseDom: (() => void) | undefined;
        try {
          const root = join(fixture.directory, "flow-project");
          await mkdir(root);
          const created = await fixture.client.request("/api/projects", {
            kind: "flow",
            name: "目录恢复",
            work_dir: root,
          });
          expect(created.status, JSON.stringify(created.body)).toBe(201);
          const { project } = projectCreateResponseSchema.parse(created.body);
          const operationId = randomUUID();
          const { persistence } = fixture.database;
          // 从已发布目录、等待确认的项目进入，当前窗口已有上次选中的目标。
          await persistence.execute(
            `insert into public.project_directory_relink_operations
              (instance_id,project_id,operation_id,previous_root,next_root,expected_flow_generation,phase)
             select instance_id,id,$2,$3,work_dir,1,'complete_unknown'
             from public.projects where id=$1`,
            [project.id, operationId, join(fixture.directory, "previous")],
          );
          releaseDom = await installCodePublicHostDom();
          await connectMenu(fixture);
          const hook = renderHook(() =>
            useCanvasProjectDirectory("flow", project.id),
          );
          await waitFor(() =>
            expect(hook.result.current.snapshot?.flow?.phase).toBe(
              "complete_unknown",
            ),
          );
          // 另一窗口已结束该操作。目录若又被移走，用户应能选择其他目录。
          await persistence.execute(
            `update public.project_directory_relink_operations
             set phase='complete' where project_id=$1 and operation_id=$2`,
            [project.id, operationId],
          );
          if (phase === "idle") await rename(root, `${root}-moved`);
          const request = globalThis.fetch;
          const posts: string[] = [];
          vi.stubGlobal(
            "fetch",
            (input: RequestInfo | URL, init?: RequestInit) => {
              if (init?.method !== "POST") return request(input, init);
              const url = new URL(input instanceof Request ? input.url : input);
              posts.push(url.pathname);
              // 在传输层取消提交和系统目录框，状态读取仍使用真实服务。
              return request(input, { ...init, signal: AbortSignal.abort() });
            },
          );
          const recovered = await act(() => hook.result.current.recover());
          await waitFor(() =>
            expect(hook.result.current.snapshot?.flow?.phase).toBe(phase),
          );
          expect(posts).toEqual([
            `/api/projects/${project.id}/relink-directory`,
          ]);
          if (phase === "available") {
            expect(hook.result.current.error).toBeNull();
            expect(recovered?.projectId).toBe(project.id);
          } else {
            await act(async () => {
              await hook.result.current.recover();
            });
            expect(posts[1]).toBe("/api/system/pick-directory");
          }
        } finally {
          cleanup();
          setSurfaceApiBase("");
          releaseDom?.();
          vi.unstubAllGlobals();
          await fixture.close();
        }
      },
      120_000,
    );
  },
);
