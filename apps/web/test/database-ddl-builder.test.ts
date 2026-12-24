import type { DatabaseTableDetailResponse } from "@kenfutwork/shared";
import { describe, expect, it } from "vitest";
import {
  buildAlterTableDdl,
  buildCreateTableDdl,
  buildDropObjectDdl,
  buildRenameTableDdl,
  buildTruncateTableDdl,
  createDraftFromDetail,
  createEmptyTableDraft,
  type TableDesignDraft,
} from "@/components/database/ddl-builder";

const baseDetail: DatabaseTableDetailResponse = {
  schema: "public",
  table: "orders",
  tableComment: "订单表",
  columns: [
    {
      name: "id",
      dataType: "bigint",
      nullable: false,
      defaultValue: null,
      isPrimaryKey: true,
      comment: "主键",
      maxLength: null,
    },
    {
      name: "title",
      dataType: "varchar(100)",
      nullable: true,
      defaultValue: "'demo'",
      isPrimaryKey: false,
      comment: "标题",
      maxLength: 100,
    },
    {
      name: "legacy",
      dataType: "text",
      nullable: true,
      defaultValue: null,
      isPrimaryKey: false,
      comment: null,
      maxLength: null,
    },
  ],
  indexes: [
    {
      name: "orders_pkey",
      columns: ["id"],
      unique: true,
      primary: true,
      method: "btree",
    },
    {
      name: "idx_orders_title",
      columns: ["title"],
      unique: false,
      primary: false,
      method: "btree",
    },
  ],
  foreignKeys: [
    {
      name: "fk_orders_user",
      columns: ["user_id"],
      referencedSchema: "public",
      referencedTable: "users",
      referencedColumns: ["id"],
      onDelete: "NO ACTION",
    },
  ],
  ddl: null,
};

describe("ddl-builder 五方言 DDL 生成器", () => {
  it("无改动时返回空数组", () => {
    const orig = createDraftFromDetail(baseDetail);
    const same = createDraftFromDetail(baseDetail);
    expect(buildAlterTableDdl("postgresql", orig, same)).toEqual([]);
    expect(buildAlterTableDdl("mysql", orig, same)).toEqual([]);
    expect(buildAlterTableDdl("oracle", orig, same)).toEqual([]);
    expect(buildAlterTableDdl("dameng", orig, same)).toEqual([]);
  });

  it("PostgreSQL 与人大金仓：CREATE TABLE 包含主键、外键、表/列注释与索引", () => {
    const draft: TableDesignDraft = {
      schema: "public",
      table: 'my"orders',
      tableComment: "用户'订单",
      columns: [
        {
          id: "c1",
          originalName: null,
          name: "id",
          dataType: "bigint",
          nullable: false,
          defaultValue: null,
          isPrimaryKey: true,
          comment: "ID",
        },
        {
          id: "c2",
          originalName: null,
          name: "user_id",
          dataType: "bigint",
          nullable: false,
          defaultValue: "0",
          isPrimaryKey: false,
          comment: null,
        },
      ],
      indexes: [
        {
          id: "i1",
          originalName: null,
          name: "idx_uid",
          columns: ["user_id"],
          unique: true,
        },
      ],
      foreignKeys: [
        {
          id: "f1",
          originalName: null,
          name: "fk_uid",
          columns: ["user_id"],
          referencedSchema: "public",
          referencedTable: "users",
          referencedColumns: ["id"],
          onDelete: "CASCADE",
        },
      ],
    };
    const pgSql = buildCreateTableDdl("postgresql", draft);
    expect(pgSql[0]).toContain(`CREATE TABLE "public"."my""orders"`);
    expect(pgSql[0]).toContain(`"user_id" bigint DEFAULT 0 NOT NULL`);
    expect(pgSql[0]).toContain(`PRIMARY KEY ("id")`);
    expect(pgSql[0]).toContain(
      `CONSTRAINT "fk_uid" FOREIGN KEY ("user_id") REFERENCES "public"."users" ("id") ON DELETE CASCADE`,
    );
    expect(pgSql).toContain(
      `COMMENT ON TABLE "public"."my""orders" IS '用户''订单';`,
    );
    expect(pgSql).toContain(
      `COMMENT ON COLUMN "public"."my""orders"."id" IS 'ID';`,
    );
    expect(pgSql).toContain(
      `CREATE UNIQUE INDEX "idx_uid" ON "public"."my""orders" ("user_id");`,
    );
    expect(buildCreateTableDdl("kingbase", draft)).toEqual(pgSql);
  });

  it("PostgreSQL：ALTER TABLE 按安全顺序生成删外键/删索引/改表名/改列/加列/改主键/加外键", () => {
    const orig = createDraftFromDetail(baseDetail);
    const next = createDraftFromDetail(baseDetail);
    next.table = "order_items";
    next.tableComment = "订单明细";
    next.columns[1]!.name = "subject";
    next.columns[1]!.dataType = "text";
    next.columns[1]!.nullable = false;
    next.columns[1]!.defaultValue = null;
    next.columns[1]!.comment = null;
    next.columns[2]!.deleted = true;
    next.columns.push({
      id: "new-1",
      originalName: null,
      name: "amount",
      dataType: "numeric(18,2)",
      nullable: false,
      defaultValue: "0",
      isPrimaryKey: false,
      comment: "金额",
    });
    next.indexes[1]!.deleted = true;
    next.indexes.push({
      id: "new-idx",
      originalName: null,
      name: "idx_subject",
      columns: ["subject"],
      unique: false,
    });
    next.foreignKeys[0]!.onDelete = "SET NULL";

    const stmts = buildAlterTableDdl("postgresql", orig, next);
    expect(stmts).toEqual([
      `ALTER TABLE "public"."orders" DROP CONSTRAINT "fk_orders_user";`,
      `DROP INDEX "public"."idx_orders_title";`,
      `ALTER TABLE "public"."orders" RENAME TO "order_items";`,
      `COMMENT ON TABLE "public"."order_items" IS '订单明细';`,
      `ALTER TABLE "public"."order_items" DROP COLUMN "legacy";`,
      `ALTER TABLE "public"."order_items" RENAME COLUMN "title" TO "subject";`,
      `ALTER TABLE "public"."order_items" ALTER COLUMN "subject" TYPE text;`,
      `ALTER TABLE "public"."order_items" ALTER COLUMN "subject" SET NOT NULL;`,
      `ALTER TABLE "public"."order_items" ALTER COLUMN "subject" DROP DEFAULT;`,
      `COMMENT ON COLUMN "public"."order_items"."subject" IS NULL;`,
      `ALTER TABLE "public"."order_items" ADD COLUMN "amount" numeric(18,2) DEFAULT 0 NOT NULL;`,
      `COMMENT ON COLUMN "public"."order_items"."amount" IS '金额';`,
      `CREATE INDEX "idx_subject" ON "public"."order_items" ("subject");`,
      `ALTER TABLE "public"."order_items" ADD CONSTRAINT "fk_orders_user" FOREIGN KEY ("user_id") REFERENCES "public"."users" ("id") ON DELETE SET NULL;`,
    ]);
  });

  it("MySQL：使用反引号、内联 COMMENT、RENAME TABLE、CHANGE COLUMN 与 DROP FOREIGN KEY", () => {
    const orig = createDraftFromDetail({
      ...baseDetail,
      schema: "shop",
      table: "items",
    });
    const next = createDraftFromDetail({
      ...baseDetail,
      schema: "shop",
      table: "items",
    });
    next.table = "goods";
    next.tableComment = "a\\b'c";
    next.columns[1]!.name = "name";
    next.columns[1]!.dataType = "VARCHAR(200)";
    next.columns[1]!.comment = "商品名";
    next.foreignKeys[0]!.deleted = true;
    next.indexes[1]!.deleted = true;
    next.columns[0]!.isPrimaryKey = false;
    next.columns[1]!.isPrimaryKey = true;

    const stmts = buildAlterTableDdl("mysql", orig, next);
    expect(stmts).toContain(
      "ALTER TABLE `shop`.`items` DROP FOREIGN KEY `fk_orders_user`;",
    );
    expect(stmts).toContain("DROP INDEX `idx_orders_title` ON `shop`.`items`;");
    expect(stmts).toContain("RENAME TABLE `shop`.`items` TO `shop`.`goods`;");
    expect(stmts).toContain(
      "ALTER TABLE `shop`.`goods` COMMENT = 'a\\\\b''c';",
    );
    expect(stmts).toContain(
      "ALTER TABLE `shop`.`goods` CHANGE COLUMN `title` `name` VARCHAR(200) DEFAULT 'demo' NULL COMMENT '商品名';",
    );
    expect(stmts).toContain("ALTER TABLE `shop`.`goods` DROP PRIMARY KEY;");
    expect(stmts).toContain(
      "ALTER TABLE `shop`.`goods` ADD PRIMARY KEY (`name`);",
    );
  });

  it("Oracle 与达梦：MODIFY 仅在可空性变更时输出 NULL/NOT NULL，ADD 不带 COLUMN，空注释用空串", () => {
    const orig = createDraftFromDetail({
      ...baseDetail,
      schema: "FDXG",
      table: "USERS",
      indexes: [baseDetail.indexes[0]!],
      foreignKeys: [],
    });
    const next = createDraftFromDetail({
      ...baseDetail,
      schema: "FDXG",
      table: "USERS",
      indexes: [baseDetail.indexes[0]!],
      foreignKeys: [],
    });
    next.tableComment = "";
    // 仅修改类型与注释，不改 nullable
    next.columns[1]!.dataType = "VARCHAR2(500)";
    next.columns[1]!.comment = null;
    next.columns.push({
      id: "ora-new",
      originalName: null,
      name: "SCORE",
      dataType: "NUMBER(10)",
      nullable: false,
      defaultValue: "0",
      isPrimaryKey: false,
      comment: "分数",
    });

    const oraStmts = buildAlterTableDdl("oracle", orig, next);
    expect(oraStmts).toEqual([
      `COMMENT ON TABLE "FDXG"."USERS" IS '';`,
      `ALTER TABLE "FDXG"."USERS" MODIFY ("title" VARCHAR2(500));`,
      `COMMENT ON COLUMN "FDXG"."USERS"."title" IS '';`,
      `ALTER TABLE "FDXG"."USERS" ADD ("SCORE" NUMBER(10) DEFAULT 0 NOT NULL);`,
      `COMMENT ON COLUMN "FDXG"."USERS"."SCORE" IS '分数';`,
    ]);
    expect(buildAlterTableDdl("dameng", orig, next)).toEqual(oraStmts);
  });

  it("仅重命名主键列时不误删重建主键", () => {
    const orig = createDraftFromDetail({
      ...baseDetail,
      foreignKeys: [],
      indexes: [baseDetail.indexes[0]!],
    });
    const next = createDraftFromDetail({
      ...baseDetail,
      foreignKeys: [],
      indexes: [baseDetail.indexes[0]!],
    });
    next.columns[0]!.name = "order_id";
    const stmts = buildAlterTableDdl("postgresql", orig, next);
    expect(stmts).toEqual([
      `ALTER TABLE "public"."orders" RENAME COLUMN "id" TO "order_id";`,
    ]);
  });

  it("生成重命名 / 清空 / 删除语句及默认新表草稿", () => {
    expect(buildRenameTableDdl("postgresql", "public", "a", "b")).toBe(
      `ALTER TABLE "public"."a" RENAME TO "b";`,
    );
    expect(buildRenameTableDdl("mysql", "db", "a", "b")).toBe(
      "RENAME TABLE `db`.`a` TO `db`.`b`;",
    );
    expect(buildTruncateTableDdl("dameng", "FDXG", "T1")).toBe(
      `TRUNCATE TABLE "FDXG"."T1";`,
    );
    expect(buildDropObjectDdl("postgresql", "public", "v1", "view")).toBe(
      `DROP VIEW "public"."v1";`,
    );
    expect(
      buildDropObjectDdl("postgresql", "public", "mv1", "materialized_view"),
    ).toBe(`DROP MATERIALIZED VIEW "public"."mv1";`);
    expect(buildDropObjectDdl("mysql", "db", "t1", "table")).toBe(
      "DROP TABLE `db`.`t1`;",
    );
    expect(buildDropObjectDdl("postgresql", "public", "idx_a", "index")).toBe(
      `DROP INDEX "public"."idx_a";`,
    );
    expect(buildDropObjectDdl("mysql", "db", "idx_a", "index", "t1")).toBe(
      "DROP INDEX `idx_a` ON `db`.`t1`;",
    );
    expect(
      buildDropObjectDdl("postgresql", "public", "trg_a", "trigger", "t1"),
    ).toBe(`DROP TRIGGER "public"."trg_a" ON "public"."t1";`);
    expect(
      buildDropObjectDdl("postgresql", "public", "sp_a", "procedure"),
    ).toBe(`DROP PROCEDURE "public"."sp_a";`);
    expect(buildDropObjectDdl("postgresql", "public", "fn_a", "function")).toBe(
      `DROP FUNCTION "public"."fn_a";`,
    );
    expect(
      buildDropObjectDdl("postgresql", "public", "seq_a", "sequence"),
    ).toBe(`DROP SEQUENCE "public"."seq_a";`);
    expect(
      buildDropObjectDdl("postgresql", "public", "typ_a", "data_type"),
    ).toBe(`DROP TYPE "public"."typ_a";`);
    expect(createEmptyTableDraft("oracle", "HR").columns[0]?.dataType).toBe(
      "NUMBER(19)",
    );
  });
});
