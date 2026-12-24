import {
  applicationErrorResponseSchema,
  marketplaceInstallRequestSchema,
  marketSourceValidateRequestSchema,
  marketSourceValidateResponseSchema,
  skillDetailResponseSchema,
  unauthenticatedErrorResponseSchema,
} from "@kenfutwork/shared";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { LocalAccessVerifier } from "../features/local-access/types.js";
import type { LocalInstanceService } from "../features/local-instance/types.js";
import {
  SQLSTATE_UNIQUE_VIOLATION,
  SqlError,
} from "../features/persistence/errors.js";
import {
  ANTHROPIC_SKILLS_SOURCE_ID,
  clearSkillCustomSourceCache,
  downloadSkillFromSkillsShUrl,
  getCachedBuiltinSkillSources,
  getCachedCustomSkillSourceSummaries,
  getMarketplaceDetail,
  installFromMarketplace,
  MarketplaceError,
  OFFICIAL_SKILL_SOURCE_ID,
  OFFICIAL_SKILL_SOURCE_NAME,
  SKILLS_SH_SEARCH_SOURCE_ID,
  type SkillMarketplaceSource,
  searchAnthropicSkillsMarketplace,
  searchCustomSkillSourcesWithMeta,
  searchMarketplace,
  searchSkillsShLive,
  validateCustomSkillMarketSource,
} from "../features/skills/marketplace-service.js";
import type { SkillCatalogRepository } from "../features/skills/repository.js";
import {
  importSkillFromUrl,
  SkillImportError,
} from "../features/skills/skill-import-service.js";

// ---------------------------------------------------------------------------
// Skill row mappers (duplicated from skills.ts to avoid circular imports)
// ---------------------------------------------------------------------------

type SkillRow = {
  id: string;
  name: string;
  slug: string;
  description: string;
  author: string;
  version: string;
  license: string | null;
  category: string;
  icon_name: string | null;
  source: string;
  skill_content: string;
  metadata: Record<string, unknown> | null;
  is_featured: boolean;
  created_by_client_id: string | null;
  created_at: string;
  updated_at: string;
  source_url: string | null;
  package_name: string | null;
};

function mapSkillRow(row: SkillRow) {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    description: row.description,
    author: row.author,
    version: row.version,
    category: row.category,
    iconName: row.icon_name,
    source: row.source,
    isFeatured: row.is_featured,
    metadata: (row.metadata as Record<string, unknown>) ?? {},
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapSkillDetailRow(row: SkillRow) {
  return {
    ...mapSkillRow(row),
    license: row.license,
    skillContent: row.skill_content,
    createdByClientId: row.created_by_client_id,
    sourceUrl: row.source_url ?? null,
    packageName: row.package_name ?? null,
  };
}

function mapSkillFileRow(row: Record<string, unknown>) {
  return {
    id: row.id as string,
    filePath: row.file_path as string,
    content: row.content as string,
    mimeType: row.mime_type as string,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

function generateSlug(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 100);
}

// ---------------------------------------------------------------------------
// Route registration
// ---------------------------------------------------------------------------

export async function registerMarketplaceRoutes(
  app: FastifyInstance,
  options: {
    localAccess: LocalAccessVerifier;
    /** 安装态与目录的数据访问（persistence 缝）。 */
    skillsRepository: SkillCatalogRepository;
    localInstance: LocalInstanceService;
    /** 自定义技能市场清单地址（实例设置）；仅首页搜索时合并。 */
    listSources?: () => Promise<readonly string[]>;
    /** 用户为自定义市场源指定的显示名称（URL → 名称）。 */
    listSourceNames?: () => Promise<Record<string, string>>;
  },
) {
  // POST /api/skills/marketplace/sources/validate — 校验自定义技能市场清单（不落盘）
  app.post(
    "/api/skills/marketplace/sources/validate",
    async (request, reply) => {
      const user = await options.localAccess.authenticate(request);
      if (!user) return sendUnauthenticated(reply);
      const parsed = marketSourceValidateRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return sendError(
          reply,
          "invalid_request",
          parsed.error.issues[0]?.message ?? "市场地址必须是 http(s) 地址。",
          400,
        );
      }
      try {
        const result = await validateCustomSkillMarketSource(parsed.data.url);
        return reply
          .code(200)
          .send(marketSourceValidateResponseSchema.parse(result));
      } catch (error) {
        return sendError(
          reply,
          "marketplace_search_failed",
          error instanceof Error ? error.message : "技能市场清单校验失败。",
          400,
        );
      }
    },
  );

  // GET /api/skills/marketplace/search — search skills.sh via npm registry + custom sources
  app.get("/api/skills/marketplace/search", async (request, reply) => {
    try {
      const user = await options.localAccess.authenticate(request);
      if (!user) return sendUnauthenticated(reply);

      const {
        q = "",
        page = "1",
        limit = "20",
        source = "all",
        refresh = "",
      } = request.query as Record<string, string>;
      const pageNumber = Math.max(1, Number.parseInt(page, 10) || 1);
      const limitNumber = Math.max(
        1,
        Math.min(Number.parseInt(limit, 10) || 20, 100),
      );
      const normalizedSource = source.trim() || "all";
      const forceRefresh = refresh === "1" || refresh === "true";
      if (forceRefresh) clearSkillCustomSourceCache();
      const [sourceUrls, sourceNames] = await Promise.all([
        options.listSources ? options.listSources() : Promise.resolve([]),
        options.listSourceNames
          ? options.listSourceNames()
          : Promise.resolve({}),
      ]);

      if (normalizedSource === SKILLS_SH_SEARCH_SOURCE_ID) {
        const live = await searchSkillsShLive(q, limitNumber, {
          refresh: forceRefresh,
        });
        const cachedBuiltins = getCachedBuiltinSkillSources();
        const anthropicSummary = cachedBuiltins.find(
          (item) => item.id === ANTHROPIC_SKILLS_SOURCE_ID,
        );
        const sources: SkillMarketplaceSource[] = [
          {
            id: OFFICIAL_SKILL_SOURCE_ID,
            name: OFFICIAL_SKILL_SOURCE_NAME,
            kind: "official",
            url: null,
            state: "ready",
            count: 0,
            message: null,
          },
          live.source,
          ...(anthropicSummary ? [anthropicSummary] : []),
          ...getCachedCustomSkillSourceSummaries(sourceUrls, sourceNames),
        ];
        return reply.code(200).send({
          skills: live.skills,
          total: live.skills.length,
          sources,
        });
      }

      if (normalizedSource === ANTHROPIC_SKILLS_SOURCE_ID) {
        const anthropic = await searchAnthropicSkillsMarketplace(q, {
          refresh: forceRefresh,
        });
        const offset = (pageNumber - 1) * limitNumber;
        const cachedBuiltins = getCachedBuiltinSkillSources();
        const skillsShSummary = cachedBuiltins.find(
          (item) => item.id === SKILLS_SH_SEARCH_SOURCE_ID,
        );
        const sources: SkillMarketplaceSource[] = [
          {
            id: OFFICIAL_SKILL_SOURCE_ID,
            name: OFFICIAL_SKILL_SOURCE_NAME,
            kind: "official",
            url: null,
            state: "ready",
            count: 0,
            message: null,
          },
          ...(skillsShSummary ? [skillsShSummary] : []),
          anthropic.source,
          ...getCachedCustomSkillSourceSummaries(sourceUrls, sourceNames),
        ];
        return reply.code(200).send({
          skills: anthropic.skills.slice(offset, offset + limitNumber),
          total: anthropic.skills.length,
          sources,
        });
      }

      if (normalizedSource.startsWith("custom:")) {
        const custom = await searchCustomSkillSourcesWithMeta(sourceUrls, q, {
          refresh: forceRefresh,
          onlySourceId: normalizedSource,
          sourceNames,
        });
        const offset = (pageNumber - 1) * limitNumber;
        const pagedSkills = custom.skills.slice(offset, offset + limitNumber);
        const sources: SkillMarketplaceSource[] = [
          {
            id: OFFICIAL_SKILL_SOURCE_ID,
            name: OFFICIAL_SKILL_SOURCE_NAME,
            kind: "official",
            url: null,
            state: "ready",
            count: 0,
            message: null,
          },
          ...getCachedBuiltinSkillSources(),
          ...custom.sources,
        ];
        return reply.code(200).send({
          skills: pagedSkills,
          total: custom.skills.length,
          sources,
        });
      }

      const result = await searchMarketplace(q, pageNumber, limitNumber);
      const officialSource: SkillMarketplaceSource = {
        id: OFFICIAL_SKILL_SOURCE_ID,
        name: OFFICIAL_SKILL_SOURCE_NAME,
        kind: "official",
        url: null,
        state: "ready",
        count: result.total,
        message: null,
      };

      if (normalizedSource === OFFICIAL_SKILL_SOURCE_ID) {
        return reply.code(200).send({
          ...result,
          sources: [
            officialSource,
            ...getCachedBuiltinSkillSources(),
            ...getCachedCustomSkillSourceSummaries(sourceUrls, sourceNames),
          ],
        });
      }

      if (pageNumber === 1) {
        const [anthropic, custom] = await Promise.all([
          searchAnthropicSkillsMarketplace(q, { refresh: forceRefresh }),
          options.listSources
            ? searchCustomSkillSourcesWithMeta(sourceUrls, q, {
                refresh: forceRefresh,
                sourceNames,
              })
            : Promise.resolve({ skills: [], sources: [] }),
        ]);
        const cachedBuiltins = getCachedBuiltinSkillSources();
        const skillsShSummary = cachedBuiltins.find(
          (item) => item.id === SKILLS_SH_SEARCH_SOURCE_ID,
        );
        return reply.code(200).send({
          skills: [...custom.skills, ...anthropic.skills, ...result.skills],
          total: result.total + custom.skills.length + anthropic.skills.length,
          sources: [
            officialSource,
            ...(skillsShSummary ? [skillsShSummary] : []),
            anthropic.source,
            ...custom.sources,
          ],
        });
      }
      return reply.code(200).send({
        ...result,
        sources: [
          officialSource,
          ...getCachedBuiltinSkillSources(),
          ...getCachedCustomSkillSourceSummaries(sourceUrls, sourceNames),
        ],
      });
    } catch (error) {
      if (error instanceof MarketplaceError) {
        return sendError(
          reply,
          "marketplace_search_failed",
          error.message,
          502,
        );
      }
      request.log.error({ err: error }, "marketplace search error");
      return sendError(
        reply,
        "marketplace_search_failed",
        "Marketplace search failed.",
      );
    }
  });

  // GET /api/skills/marketplace/detail — get package detail from npm registry
  app.get("/api/skills/marketplace/detail", async (request, reply) => {
    try {
      const user = await options.localAccess.authenticate(request);
      if (!user) return sendUnauthenticated(reply);

      const { name } = request.query as { name?: string };
      if (!name) {
        return reply.code(400).send(
          applicationErrorResponseSchema.parse({
            error: {
              code: "marketplace_detail_failed",
              message: "Package name is required (use ?name=package-name)",
            },
          }),
        );
      }
      const detail = await getMarketplaceDetail(name);
      return reply.code(200).send(detail);
    } catch (error) {
      if (error instanceof MarketplaceError) {
        const status = error.code === "package_not_found" ? 404 : 502;
        return sendError(
          reply,
          "marketplace_detail_failed",
          error.message,
          status,
        );
      }
      request.log.error({ err: error }, "marketplace detail error");
      return sendError(
        reply,
        "marketplace_detail_failed",
        "Failed to fetch package detail.",
      );
    }
  });

  // POST /api/skills/marketplace/install — install a skill from skills.sh
  app.post("/api/skills/marketplace/install", async (request, reply) => {
    try {
      const user = await options.localAccess.authenticate(request);
      if (!user) return sendUnauthenticated(reply);

      const { packageName, installUrl } = marketplaceInstallRequestSchema.parse(
        request.body,
      );
      const viewer = await options.localInstance.resolve(user);
      const instanceId = viewer.instanceId;

      // Download and parse from npm registry, skills.sh download API, or custom URL
      const { imported, packageName: pkgName } = installUrl
        ? {
            imported: installUrl.startsWith("https://skills.sh/api/download/")
              ? await downloadSkillFromSkillsShUrl(installUrl)
              : await importSkillFromUrl(installUrl),
            packageName,
          }
        : await installFromMarketplace(packageName);
      const slug = generateSlug(imported.manifest.name);

      // Insert skill
      let skillData: Record<string, unknown> | null;
      try {
        skillData = await options.skillsRepository.insertOwned(
          user.instanceId,
          {
            createdByClientId: user.accessClientId,
            author: imported.manifest.author ?? "unknown",
            category: "custom",
            description: imported.manifest.description,
            license: imported.manifest.license ?? null,
            metadata: {
              ...(imported.manifest.metadata ?? {}),
              source_url:
                installUrl ?? `https://www.npmjs.com/package/${packageName}`,
              package_name: pkgName,
            },
            name: imported.manifest.name,
            skillContent: imported.skillContent,
            slug,
            version: imported.manifest.version ?? "1.0",
          },
        );
      } catch (error) {
        request.log.error(
          { err: error },
          "marketplace install DB insert failed",
        );
        if (
          error instanceof SqlError &&
          error.code === SQLSTATE_UNIQUE_VIOLATION
        ) {
          return sendError(
            reply,
            "marketplace_install_failed",
            "This skill is already installed.",
            409,
          );
        }
        return sendError(
          reply,
          "marketplace_install_failed",
          "Failed to save marketplace skill.",
        );
      }

      if (!skillData) {
        return sendError(
          reply,
          "marketplace_install_failed",
          "Failed to save marketplace skill.",
        );
      }

      const skillId = skillData.id as string;

      // Insert files
      if (imported.files.length > 0) {
        const fileError = await options.skillsRepository
          .insertFilesForOwnedSkill(user.instanceId, skillId, imported.files)
          .then(() => null)
          .catch((caught: unknown) => caught);
        if (fileError) {
          request.log.error(
            { err: fileError },
            "marketplace install file insert failed (non-fatal)",
          );
        }
      }

      // Auto-install to workspace
      await options.skillsRepository.upsertInstallation({
        enabled: true,
        installedByClientId: user.accessClientId,
        skillId,
        instanceId,
      });

      // Return full skill detail with files
      const fileData = await options.skillsRepository.listFilesForVisibleSkill(
        user.instanceId,
        skillId,
      );

      const skill = {
        ...mapSkillDetailRow(skillData as unknown as SkillRow),
        files: fileData.map(mapSkillFileRow),
      };

      return reply.code(201).send(skillDetailResponseSchema.parse({ skill }));
    } catch (error) {
      if (error instanceof SkillImportError) {
        return sendError(reply, "skill_import_failed", error.message, 400);
      }
      if (error instanceof MarketplaceError) {
        return sendError(
          reply,
          "marketplace_install_failed",
          error.message,
          502,
        );
      }
      request.log.error({ err: error }, "marketplace install error");
      return sendError(
        reply,
        "marketplace_install_failed",
        "Failed to install marketplace skill.",
      );
    }
  });
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function sendUnauthenticated(reply: FastifyReply) {
  return reply.code(401).send(
    unauthenticatedErrorResponseSchema.parse({
      error: {
        code: "unauthorized",
        message: "Missing or invalid bearer token.",
      },
    }),
  );
}

function sendError(
  reply: FastifyReply,
  code: string,
  message: string,
  statusCode = 500,
) {
  return reply.code(statusCode).send(
    applicationErrorResponseSchema.parse({
      error: { code, message },
    }),
  );
}
