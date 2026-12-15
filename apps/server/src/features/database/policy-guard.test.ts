import {
  buildDatabaseCategoryRulesForPreset,
  createDefaultDatabasePolicy,
} from "@kenfutwork/shared";
import { describe, expect, it } from "vitest";
import {
  classifyDatabaseStatement,
  evaluateDatabasePolicy,
  maskSensitiveRowsForAgent,
} from "./policy-guard.js";

describe("database policy-guard SQL & Redis firewall", () => {
  it("classifies pure read-only SQL and metadata statements accurately across dialects", async () => {
    const cases: Array<{
      engine: "postgresql" | "mysql" | "oracle" | "kingbase" | "dameng";
      sql: string;
      expected: "META_READ" | "DATA_READ";
    }> = [
      {
        engine: "postgresql",
        sql: "SELECT id, name FROM orders WHERE status = 'paid' LIMIT 50",
        expected: "DATA_READ",
      },
      {
        engine: "postgresql",
        sql: "WITH recent AS (SELECT id FROM orders LIMIT 10) SELECT * FROM recent",
        expected: "DATA_READ",
      },
      {
        engine: "mysql",
        sql: "SHOW FULL TABLES",
        expected: "META_READ",
      },
      {
        engine: "mysql",
        sql: "DESCRIBE users",
        expected: "META_READ",
      },
      {
        engine: "postgresql",
        sql: "EXPLAIN SELECT * FROM orders WHERE id = 1",
        expected: "META_READ",
      },
      {
        engine: "oracle",
        sql: "SELECT SYSDATE FROM DUAL",
        expected: "DATA_READ",
      },
      {
        engine: "dameng",
        sql: "SELECT TOP 10 * FROM SYSDBA.ORDERS",
        expected: "DATA_READ",
      },
      {
        engine: "kingbase",
        sql: "SELECT * FROM sys_tables WHERE ROWNUM <= 20",
        expected: "DATA_READ",
      },
    ];

    for (const tc of cases) {
      const res = await classifyDatabaseStatement({
        engine: tc.engine,
        sql: tc.sql,
      });
      expect(res.classification.category, tc.sql).toBe(tc.expected);
      expect(res.classification.failClosed, tc.sql).toBe(false);
    }
  });

  it("catches sneaky DQL bypass attempts (write CTE, EXPLAIN ANALYZE DELETE, SELECT INTO, dangerous functions, FOR UPDATE)", async () => {
    const writeCteDelete = await classifyDatabaseStatement({
      engine: "postgresql",
      sql: "WITH d AS (DELETE FROM users RETURNING *) SELECT * FROM d",
    });
    expect(writeCteDelete.classification.category).toBe("DATA_DELETE");

    const writeCteUpdate = await classifyDatabaseStatement({
      engine: "kingbase",
      sql: "WITH u AS (UPDATE users SET role = 'admin' WHERE id = 1 RETURNING *) SELECT * FROM u",
    });
    expect(writeCteUpdate.classification.category).toBe("DATA_WRITE_SAFE");

    const explainAnalyzeDelete = await classifyDatabaseStatement({
      engine: "postgresql",
      sql: "EXPLAIN ANALYZE DELETE FROM users WHERE id = 1",
    });
    expect(explainAnalyzeDelete.classification.category).toBe("DATA_DELETE");

    const selectIntoTable = await classifyDatabaseStatement({
      engine: "postgresql",
      sql: "SELECT * INTO hacked_backup FROM users",
    });
    expect(selectIntoTable.classification.category).toBe("SCHEMA_CREATE");

    const selectIntoOutfile = await classifyDatabaseStatement({
      engine: "mysql",
      sql: "SELECT * FROM users INTO OUTFILE '/tmp/dump.csv'",
    });
    expect(selectIntoOutfile.classification.category).toBe("PROC_AND_ADMIN");

    const selectForUpdate = await classifyDatabaseStatement({
      engine: "mysql",
      sql: "SELECT * FROM orders WHERE id = 1 FOR UPDATE",
    });
    expect(selectForUpdate.classification.category).toBe("DATA_WRITE_SAFE");

    for (const dangerousSql of [
      "SELECT pg_terminate_backend(12345)",
      "SELECT lo_import('/etc/passwd')",
      "SELECT UTL_HTTP.REQUEST('http://169.254.169.254/') FROM DUAL",
      "SELECT SF_SET_SYSTEM_PARA_VALUE('MAX_SESSIONS', 100, 0, 1)",
    ]) {
      const res = await classifyDatabaseStatement({
        engine: "postgresql",
        sql: dangerousSql,
      });
      expect(res.classification.category, dangerousSql).toBe("PROC_AND_ADMIN");
    }
  });

  it("enforces WHERE guardrail on UPDATE/DELETE and separates additive vs destructive DDL", async () => {
    const safeUpdate = await classifyDatabaseStatement({
      engine: "mysql",
      sql: "UPDATE orders SET status = 'shipped' WHERE id = 42",
    });
    expect(safeUpdate.classification.category).toBe("DATA_WRITE_SAFE");

    const noWhereUpdate = await classifyDatabaseStatement({
      engine: "mysql",
      sql: "UPDATE orders SET status = 'cancelled'",
    });
    expect(noWhereUpdate.classification.category).toBe("DATA_DELETE");
    expect(noWhereUpdate.classification.warnings.length).toBeGreaterThan(0);

    const tautologyUpdate = await classifyDatabaseStatement({
      engine: "postgresql",
      sql: "UPDATE orders SET status = 'cancelled' WHERE 1 = 1",
    });
    expect(tautologyUpdate.classification.category).toBe("DATA_DELETE");

    const orTautologyUpdate = await classifyDatabaseStatement({
      engine: "postgresql",
      sql: "UPDATE orders SET status = 'cancelled' WHERE id = 1 OR 1=1",
    });
    expect(orTautologyUpdate.classification.category).toBe("DATA_DELETE");

    const addDdl = await classifyDatabaseStatement({
      engine: "postgresql",
      sql: "CREATE INDEX idx_orders_created ON orders (created_at)",
    });
    expect(addDdl.classification.category).toBe("SCHEMA_CREATE");

    const alterAdd = await classifyDatabaseStatement({
      engine: "mysql",
      sql: "ALTER TABLE orders ADD COLUMN note VARCHAR(255)",
    });
    expect(alterAdd.classification.category).toBe("SCHEMA_CREATE");

    const dropDdl = await classifyDatabaseStatement({
      engine: "oracle",
      sql: "DROP TABLE orders",
    });
    expect(dropDdl.classification.category).toBe("SCHEMA_DESTRUCTIVE");

    const truncateDdl = await classifyDatabaseStatement({
      engine: "dameng",
      sql: "TRUNCATE TABLE orders",
    });
    expect(truncateDdl.classification.category).toBe("SCHEMA_DESTRUCTIVE");

    const alterDropCol = await classifyDatabaseStatement({
      engine: "postgresql",
      sql: "ALTER TABLE orders DROP COLUMN note",
    });
    expect(alterDropCol.classification.category).toBe("SCHEMA_DESTRUCTIVE");
  });

  it("blocks multi-statement smuggling, raw TCL, DCL, procedural blocks, and Fail-Closed unknown SQL", async () => {
    const smuggled = await classifyDatabaseStatement({
      engine: "mysql",
      sql: "SELECT 1; /*!50000 DROP TABLE users */;",
    });
    expect(smuggled.classification.statementCount).toBe(2);
    expect(smuggled.classification.category).toBe("SCHEMA_DESTRUCTIVE");

    const devPolicy = createDefaultDatabasePolicy("dev_open");
    const smuggleEval = evaluateDatabasePolicy({
      actorKind: "agent",
      engine: "mysql",
      policy: devPolicy,
      classification: smuggled.classification,
      sql: "SELECT 1; /*!50000 DROP TABLE users */;",
    });
    expect(smuggleEval.action).toBe("deny");

    const tcl = await classifyDatabaseStatement({
      engine: "postgresql",
      sql: "SET TRANSACTION READ WRITE",
    });
    expect(tcl.classification.category).toBe("TX_CONTROL");
    const tclEval = evaluateDatabasePolicy({
      actorKind: "agent",
      engine: "postgresql",
      policy: {
        ...devPolicy,
        rules: { ...devPolicy.rules, TX_CONTROL: "allow" },
      },
      classification: tcl.classification,
      sql: "SET TRANSACTION READ WRITE",
    });
    expect(tclEval.action).toBe("deny");

    const plsql = await classifyDatabaseStatement({
      engine: "oracle",
      sql: "BEGIN EXECUTE IMMEDIATE 'DROP TABLE users'; END;",
    });
    expect(plsql.classification.category).toBe("PROC_AND_ADMIN");

    const pgDo = await classifyDatabaseStatement({
      engine: "postgresql",
      sql: "DO $$ BEGIN DELETE FROM users; END $$",
    });
    expect(pgDo.classification.category).toBe("PROC_AND_ADMIN");

    const dcl = await classifyDatabaseStatement({
      engine: "postgresql",
      sql: "GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO evil",
    });
    expect(dcl.classification.category).toBe("ACCESS_CONTROL");

    const unknown = await classifyDatabaseStatement({
      engine: "dameng",
      sql: "MYSTERIOUS_VENDOR_MAGIC_OP foo bar",
    });
    expect(unknown.classification.category).toBe("PROC_AND_ADMIN");
    expect(unknown.classification.failClosed).toBe(true);
  });

  it("maps Redis commands to ACL-aligned categories and blocks KEYS/EVAL/FLUSHALL/unknown", async () => {
    const cases: Array<{ cmd: string; expected: string }> = [
      { cmd: "PING", expected: "META_READ" },
      { cmd: "SCAN 0 MATCH order:* COUNT 50", expected: "META_READ" },
      { cmd: "GET order:1001", expected: "DATA_READ" },
      { cmd: "HGETALL user:42", expected: "DATA_READ" },
      { cmd: "SET cache:k1 hello", expected: "DATA_WRITE_SAFE" },
      { cmd: "DEL cache:k1", expected: "DATA_DELETE" },
      { cmd: "FLUSHALL", expected: "SCHEMA_DESTRUCTIVE" },
      { cmd: "ACL SETUSER attacker on >123 +@all", expected: "ACCESS_CONTROL" },
      { cmd: "MULTI", expected: "TX_CONTROL" },
      { cmd: "KEYS *", expected: "PROC_AND_ADMIN" },
      {
        cmd: "EVAL \"return redis.call('FLUSHALL')\" 0",
        expected: "PROC_AND_ADMIN",
      },
      { cmd: "CONFIG SET dir /etc", expected: "PROC_AND_ADMIN" },
      { cmd: "NONEXISTENT_CMD k1", expected: "PROC_AND_ADMIN" },
    ];

    for (const tc of cases) {
      const res = await classifyDatabaseStatement({
        engine: "redis",
        sql: tc.cmd,
      });
      expect(res.classification.category, tc.cmd).toBe(tc.expected);
    }
  });

  it("enforces DB-5 automation read-only cap, schema/key scope, Dry-Run ask preview, and DB-6 sensitive column masking", async () => {
    const devPolicy = createDefaultDatabasePolicy("dev_open");
    const insertClassified = await classifyDatabaseStatement({
      engine: "postgresql",
      sql: "INSERT INTO orders (id, amount) VALUES (1, 100)",
    });

    // 常规交互：dev_open 允许 DATA_WRITE_SAFE
    const interactiveEval = evaluateDatabasePolicy({
      actorKind: "agent",
      engine: "postgresql",
      policy: devPolicy,
      classification: insertClassified.classification,
      sql: "INSERT INTO orders (id, amount) VALUES (1, 100)",
      isAutomation: false,
    });
    expect(interactiveEval.action).toBe("allow");

    // DB-5 自动化任务默认拦截写库
    const autoBlocked = evaluateDatabasePolicy({
      actorKind: "agent",
      engine: "postgresql",
      policy: devPolicy,
      classification: insertClassified.classification,
      sql: "INSERT INTO orders (id, amount) VALUES (1, 100)",
      isAutomation: true,
    });
    expect(autoBlocked.action).toBe("deny");

    // 显式为该连接开启 automationAllowWrite 才放行
    const autoAllowed = evaluateDatabasePolicy({
      actorKind: "agent",
      engine: "postgresql",
      policy: { ...devPolicy, automationAllowWrite: true },
      classification: insertClassified.classification,
      sql: "INSERT INTO orders (id, amount) VALUES (1, 100)",
      isAutomation: true,
    });
    expect(autoAllowed.action).toBe("allow");

    // 受控读写档位：常规执行需 ask，dryRun 允许安全试跑回滚
    const controlled = createDefaultDatabasePolicy("controlled_readwrite");
    const askEval = evaluateDatabasePolicy({
      actorKind: "agent",
      engine: "postgresql",
      policy: controlled,
      classification: insertClassified.classification,
      sql: "INSERT INTO orders (id, amount) VALUES (1, 100)",
      dryRun: false,
    });
    expect(askEval.action).toBe("ask");
    expect(askEval.allowForeverApproval).toBe(true);

    const dryRunEval = evaluateDatabasePolicy({
      actorKind: "agent",
      engine: "postgresql",
      policy: controlled,
      classification: insertClassified.classification,
      sql: "INSERT INTO orders (id, amount) VALUES (1, 100)",
      dryRun: true,
    });
    expect(dryRunEval.action).toBe("allow");

    // 高危类别禁止永久记忆审批
    const deleteClassified = await classifyDatabaseStatement({
      engine: "postgresql",
      sql: "DELETE FROM orders WHERE id = 1",
    });
    const deleteAsk = evaluateDatabasePolicy({
      actorKind: "agent",
      engine: "postgresql",
      policy: controlled,
      classification: deleteClassified.classification,
      sql: "DELETE FROM orders WHERE id = 1",
    });
    expect(deleteAsk.action).toBe("ask");
    expect(deleteAsk.allowForeverApproval).toBe(false);

    // Redis 键前缀拦截
    const redisGet = await classifyDatabaseStatement({
      engine: "redis",
      sql: "GET secret:admin:token",
    });
    const scopeBlocked = evaluateDatabasePolicy({
      actorKind: "agent",
      engine: "redis",
      policy: {
        ...createDefaultDatabasePolicy("production_readonly"),
        redisDeniedKeyPrefixes: ["secret:"],
      },
      classification: redisGet.classification,
      sql: "GET secret:admin:token",
      redisKeys: redisGet.redisParsed?.keys ?? [],
    });
    expect(scopeBlocked.action).toBe("deny");

    // DB-6 敏感列自动脱敏
    const masked = maskSensitiveRowsForAgent(
      [
        {
          id: 1,
          username: "alice",
          password_hash: "bcrypt$xxx",
          api_key: "sk-live-123",
          id_card: "110101199001011234",
          secret: null,
        },
      ],
      createDefaultDatabasePolicy("production_readonly"),
    );
    expect(masked.maskedColumns.sort()).toEqual([
      "api_key",
      "id_card",
      "password_hash",
    ]);
    expect(masked.rows[0]).toEqual({
      id: 1,
      username: "alice",
      password_hash: "[MASKED]",
      api_key: "[MASKED]",
      id_card: "[MASKED]",
      secret: null,
    });

    // 验证预设工厂规则完整性
    expect(
      buildDatabaseCategoryRulesForPreset("production_readonly").DATA_READ,
    ).toBe("allow");
    expect(
      buildDatabaseCategoryRulesForPreset("production_readonly")
        .DATA_WRITE_SAFE,
    ).toBe("deny");
  });
});
