import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import type { SettingsSyncDiscoveryResult } from "@zcode/shared";
import { strToU8, zipSync } from "fflate";
import { afterAll, describe, expect, it } from "vitest";
import { CodeUiConnections } from "../code-ui/connections.js";
import { createLocalInstanceRepository } from "../local-instance/repository.js";
import { createTaskWorkDatabase } from "../task-work/test-postgres-schema.js";
import { createCodeUiSettingsSyncHost } from "./code-ui-settings-sync-host.js";
import {
  importExternalSkill,
  scanExternalSkillDirectories,
} from "./external-directory-import.js";
import { createSkillImportSourceStager } from "./import-source-staging.js";
import {
  createSkillCatalogRepository,
  createSkillImportReceiptRepository,
  SkillImportConflictError,
  SkillImportDeletedError,
} from "./repository.js";
import { MAX_FILES } from "./sandbox-skill-packages.js";

const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../",
);
const SCRATCH_ROOT = join(REPO_ROOT, ".scratch");
const homes: string[] = [];

function createHome(): string {
  mkdirSync(SCRATCH_ROOT, { recursive: true });
  const home = mkdtempSync(join(SCRATCH_ROOT, "skill-import-int-"));
  homes.push(home);
  return home;
}

const manifest = [
  "---",
  "name: Writer",
  "description: 写作技能",
  "---",
  "# Writer",
  "",
].join("\n");

const concurrentManifest = [
  "---",
  "name: Concurrent",
  "description: 并发技能",
  "---",
  "# Concurrent",
  "",
].join("\n");

function writePackage(
  home: string,
  slug = "writer",
  content = manifest,
): string {
  const root = join(home, ".claude", "skills");
  const packageDir = join(root, slug);
  mkdirSync(packageDir, { recursive: true });
  writeFileSync(join(packageDir, "SKILL.md"), content);
  return root;
}

function openImportHost(
  database: Awaited<ReturnType<typeof createTaskWorkDatabase>>,
  homeDir: string,
) {
  const { actor, instanceId, localInstance, persistence } = database;
  const stagedSources = createSkillImportSourceStager({
    parentDirectory: homeDir,
    readPolicy: async () => ({ ttlMs: 60_000, maxSources: 8 }),
  });
  const catalog = createSkillCatalogRepository(persistence);
  const receipts = createSkillImportReceiptRepository(persistence);
  const host = createCodeUiSettingsSyncHost({
    localInstance,
    catalog,
    receipts,
    homeDir,
    stagedSources,
  });
  const detect = host["settings-sync.detect"];
  const install = host["settings-sync.importSelected"];
  if (!detect || !install) throw new Error("技能导入入口未注册");
  const connections = new CodeUiConnections();
  const carrier = connections.open(
    instanceId,
    instanceId,
    async () => {},
    () => {},
    false,
    true,
    actor.accessClientId,
  );
  const context = connections.context(
    instanceId,
    carrier.hello.connectionId,
    actor.accessClientId,
  );
  return {
    catalog,
    receipts,
    stagedSources,
    carrier,
    context,
    install,
    scan: (sourceId: string) =>
      detect.call(
        actor,
        [{ sourceId, categories: ["skills"] }],
        context,
      ) as Promise<SettingsSyncDiscoveryResult>,
    upload: (archive: Uint8Array) =>
      stagedSources.stageZip({
        instanceId,
        fileName: "skills.zip",
        stream: Readable.from([Buffer.from(archive)]),
        limits: { timeoutMs: 15_000, maxBytes: 1_048_576, maxEntries: 1000 },
      }),
  };
}

afterAll(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { recursive: true, force: true });
  }
});

describe("外部技能目录导入（真实 Postgres）", () => {
  it.skipIf(process.env.KENFUTWORK_CRUD_TEST_PG !== "1")(
    "同名压缩包按本次来源扫描并导入根目录里的技能和附件",
    async () => {
      const database = await createTaskWorkDatabase();
      const { actor, instanceId } = database;
      const homeDir = createHome();
      const {
        carrier,
        context,
        stagedSources,
        catalog,
        receipts,
        scan,
        upload,
        install,
      } = openImportHost(database, homeDir);
      try {
        writePackage(homeDir, "local");
        const collection = await upload(
          zipSync({
            "one/SKILL.md": strToU8(manifest),
            "two/SKILL.md": strToU8(concurrentManifest),
          }),
        );
        const archive = zipSync({
          "SKILL.md": strToU8(manifest),
          "references/guide.md": strToU8("写作说明"),
          "references/example/SKILL.md": strToU8(concurrentManifest),
          ...Object.fromEntries(
            Array.from({ length: MAX_FILES }, (_, index) => [
              `docs/${index}.md`,
              strToU8("项目文档"),
            ]),
          ),
        });
        const single = await upload(archive);
        const discovered = await scan(single.id);
        expect(discovered.agents).toHaveLength(1);
        const skills =
          discovered.agents[0]?.categories[0]?.sourceRoots?.[0]?.skills;
        expect(skills).toMatchObject([{ name: "Writer", importable: true }]);
        const selections = [
          {
            agent: "zipArchive",
            category: "skills",
            skillPaths: skills?.map((skill) => skill.path),
          },
        ];
        await expect(
          install.call(actor, [{ selections }], context),
        ).resolves.toMatchObject({ successCount: 1, failedCount: 0 });
        const skill = await receipts.findSkillBySlug(instanceId, "writer");
        if (!skill) throw new Error("未保存写作技能");
        const attachments = await catalog.listSkillFiles(instanceId, [
          skill.id,
        ]);
        expect(
          attachments.sort((a, b) => a.path.localeCompare(b.path)),
        ).toEqual([
          {
            skillId: skill.id,
            path: "references/example/SKILL.md",
            content: concurrentManifest,
          },
          {
            skillId: skill.id,
            path: "references/guide.md",
            content: "写作说明",
          },
        ]);
        const again = await upload(archive);
        expect((await scan(again.id)).agents[0]?.categories[0]).toMatchObject({
          discoveredCount: 1,
          importableCount: 0,
        });
        expect(
          (await scan(collection.id)).agents[0]?.categories[0],
        ).toMatchObject({
          discoveredCount: 2,
        });
        const mixed = await upload(
          zipSync({
            "SKILL.md": strToU8(manifest),
            "skills/other/SKILL.md": strToU8(concurrentManifest),
          }),
        );
        expect((await scan(mixed.id)).agents[0]?.categories[0]).toMatchObject({
          discoveredCount: 2,
        });
        const empty = await upload(zipSync({ "README.md": strToU8("说明") }));
        expect((await scan(empty.id)).agents).toEqual([]);
        await stagedSources.release(instanceId, single.id);
        expect((await scan(single.id)).agents).toEqual([]);
      } finally {
        await carrier.dispose();
        stagedSources.dispose();
        await database.close();
      }
    },
  );

  it.skipIf(process.env.KENFUTWORK_CRUD_TEST_PG !== "1")(
    "不同父目录下的同名技能包独立导入和重放",
    async () => {
      const database = await createTaskWorkDatabase();
      const homeDir = createHome();
      const rootPath = writePackage(homeDir, "vendor-a/common");
      writePackage(homeDir, "vendor-b/common", concurrentManifest);
      try {
        const instanceId = await createLocalInstanceRepository(
          database.persistence,
        ).ensure();
        const receipts = createSkillImportReceiptRepository(
          database.persistence,
        );
        const catalog = createSkillCatalogRepository(database.persistence);
        const input = {
          instanceId,
          homeDir,
          rootPath,
          installedByClientId: null,
          receipts,
          catalog,
        };
        const first = await importExternalSkill({
          ...input,
          relativePath: "vendor-a/common",
        });
        const second = await importExternalSkill({
          ...input,
          relativePath: "vendor-b/common",
        });
        expect(first.skillId).not.toBe(second.skillId);
        const replay = await importExternalSkill({
          ...input,
          relativePath: "vendor-a/common",
        });
        expect(replay.skillId).toBe(first.skillId);
        const scan = await scanExternalSkillDirectories({
          instanceId,
          homeDir,
          receipts,
        });
        for (const relativePath of ["vendor-a/common", "vendor-b/common"]) {
          expect(
            scan.candidates.find((row) => row.relativePath === relativePath),
          ).toMatchObject({ imported: true });
        }
      } finally {
        await database.close();
      }
    },
  );

  it.skipIf(process.env.KENFUTWORK_CRUD_TEST_PG !== "1")(
    "导入落库、重放、变更冲突、删除墓碑与并发同键都一致",
    async () => {
      const database = await createTaskWorkDatabase();
      const home = createHome();
      const root = writePackage(home);
      try {
        const instanceId = await createLocalInstanceRepository(
          database.persistence,
        ).ensure();
        const catalog = createSkillCatalogRepository(database.persistence);
        const receipts = createSkillImportReceiptRepository(
          database.persistence,
        );

        const first = await importExternalSkill({
          instanceId,
          homeDir: home,
          rootPath: root,
          relativePath: "writer",
          installedByClientId: null,
          receipts,
          catalog,
        });
        expect(first.replayed).toBe(false);
        expect(first.slug).toBe("writer");

        const skills = await database.persistence
          .forInstance(instanceId)
          .query<Record<string, unknown>>(
            `select s.slug, s.name, s.skill_content, s.metadata,
                  exists (
                    select 1 from public.instance_skills ws
                     where ws.instance_id = s.instance_id
                       and ws.skill_id = s.id
                       and ws.enabled
                  ) as installed
             from public.skills s
            where s.instance_id = :instance`,
          );
        expect(skills).toHaveLength(1);
        expect(skills[0]).toMatchObject({
          slug: "writer",
          name: "Writer",
          installed: true,
        });
        const files = await catalog.listSkillFiles(instanceId, [first.skillId]);
        expect(files).toEqual([]);

        const scanAfterImport = await scanExternalSkillDirectories({
          instanceId,
          homeDir: home,
          receipts,
        });
        expect(scanAfterImport.candidates[0]).toMatchObject({ imported: true });

        expect(await catalog.uninstall(instanceId, first.skillId)).toBe(1);
        const afterUninstall = await scanExternalSkillDirectories({
          instanceId,
          homeDir: home,
          receipts,
        });
        expect(afterUninstall.candidates[0]).toMatchObject({
          imported: false,
          changed: false,
          deleted: false,
        });
        const replay = await importExternalSkill({
          instanceId,
          homeDir: home,
          rootPath: root,
          relativePath: "writer",
          installedByClientId: null,
          receipts,
          catalog,
        });
        expect(replay).toEqual({
          skillId: first.skillId,
          slug: "writer",
          name: "Writer",
          replayed: true,
        });
        expect(await catalog.listInstanceSkills(instanceId)).toMatchObject([
          { skillId: first.skillId, enabled: true },
        ]);

        writeFileSync(
          join(root, "writer", "SKILL.md"),
          `${manifest}\n补充内容\n`,
        );
        await expect(
          importExternalSkill({
            instanceId,
            homeDir: home,
            rootPath: root,
            relativePath: "writer",
            installedByClientId: null,
            receipts,
            catalog,
          }),
        ).rejects.toBeInstanceOf(SkillImportConflictError);

        const concurrentHome = createHome();
        const concurrentRoot = writePackage(
          concurrentHome,
          "concurrent",
          concurrentManifest,
        );
        const concurrent = await Promise.all([
          importExternalSkill({
            instanceId,
            homeDir: concurrentHome,
            rootPath: concurrentRoot,
            relativePath: "concurrent",
            installedByClientId: null,
            receipts,
            catalog,
          }),
          importExternalSkill({
            instanceId,
            homeDir: concurrentHome,
            rootPath: concurrentRoot,
            relativePath: "concurrent",
            installedByClientId: null,
            receipts,
            catalog,
          }),
        ]);
        expect(concurrent.filter((entry) => !entry.replayed)).toHaveLength(1);
        expect(new Set(concurrent.map((entry) => entry.skillId)).size).toBe(1);

        expect(await catalog.deleteOwnedById(instanceId, first.skillId)).toBe(
          1,
        );
        await expect(
          importExternalSkill({
            instanceId,
            homeDir: home,
            rootPath: root,
            relativePath: "writer",
            installedByClientId: null,
            receipts,
            catalog,
          }),
        ).rejects.toBeInstanceOf(SkillImportDeletedError);
      } finally {
        await database.close();
      }
    },
  );
});
