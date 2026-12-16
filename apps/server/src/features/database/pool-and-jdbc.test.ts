import { describe, expect, it, vi } from "vitest";
import {
  encodeJdbcBridgeRequest,
  formatJdbcBridgeEmptyOutputError,
} from "./drivers/jdbc-bridge.js";
import { createIdleResourceCache, hashResourceKey } from "./pool-cache.js";

describe("createIdleResourceCache", () => {
  it("并发同键 acquire 自动单飞去重，并在空闲期内复用同一实例", async () => {
    vi.useFakeTimers();
    try {
      let created = 0;
      let disposed = 0;
      const cache = createIdleResourceCache<{ id: number }>({
        idleMs: 1000,
        onDispose: () => {
          disposed += 1;
        },
      });

      const factory = vi.fn(async () => {
        created += 1;
        return { id: created };
      });

      const [a, b] = await Promise.all([
        cache.acquire("k1", factory),
        cache.acquire("k1", factory),
      ]);
      expect(factory).toHaveBeenCalledTimes(1);
      expect(a.value).toBe(b.value);
      expect(cache.size()).toBe(1);

      a.release();
      // 仍有 b 占用时不应触发空闲回收
      await vi.advanceTimersByTimeAsync(2000);
      expect(disposed).toBe(0);

      b.release();
      // 尚未达到 idleMs 前再次获取应复用同一实例
      await vi.advanceTimersByTimeAsync(500);
      const c = await cache.acquire("k1", factory);
      expect(factory).toHaveBeenCalledTimes(1);
      expect(c.value).toBe(a.value);

      // 全部释放并超过 idleMs 后自动回收
      c.release();
      await vi.advanceTimersByTimeAsync(1100);
      expect(disposed).toBe(1);
      expect(cache.size()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("invalidate 立即移出缓存并在最后一个调用方释放后销毁", async () => {
    const disposed: number[] = [];
    let seq = 0;
    const cache = createIdleResourceCache<{ id: number }>({
      idleMs: 60_000,
      onDispose: (v) => {
        disposed.push(v.id);
      },
    });

    const first = await cache.acquire("k2", async () => ({ id: ++seq }));
    first.invalidate();
    expect(cache.size()).toBe(0);
    expect(disposed).toEqual([]);

    const second = await cache.acquire("k2", async () => ({ id: ++seq }));
    expect(second.value.id).toBe(2);

    first.release();
    await Promise.resolve();
    expect(disposed).toEqual([1]);

    second.release();
    await cache.disposeAll();
    expect(disposed).toEqual([1, 2]);
  });

  it("hashResourceKey 对包含密码的对象生成不可逆摘要且不泄漏明文", () => {
    const k1 = hashResourceKey({
      host: "127.0.0.1",
      password: "SuperSecret!123",
    });
    const k2 = hashResourceKey({
      host: "127.0.0.1",
      password: "OtherSecret!456",
    });
    expect(k1).not.toContain("SuperSecret");
    expect(k1).toMatch(/^[0-9a-f]{64}$/u);
    expect(k1).not.toBe(k2);
  });
});

describe("encodeJdbcBridgeRequest", () => {
  it("使用 KEY=BASE64_UTF8 逐行协议无损编码中文、引号、换行、\\uXXXX 与嵌套 JSON 字面量", () => {
    const trickySql =
      'SELECT \'{"sql":"fake","password":"\\u4e2d\\u6587"}\' AS note,\n  \'本机内嵌达梦\' AS title;';
    const wire = encodeJdbcBridgeRequest({
      action: "execute",
      sql: trickySql,
      readOnly: true,
      maxRows: 50,
      omitted: undefined,
    });

    const lines = wire.split("\n");
    expect(lines.at(-1)).toBe("");
    expect(lines.at(-2)).toBe("END");

    const decoded: Record<string, string> = {};
    for (const line of lines) {
      if (line === "END" || !line) break;
      const eq = line.indexOf("=");
      expect(eq).toBeGreaterThan(0);
      decoded[line.slice(0, eq)] = Buffer.from(
        line.slice(eq + 1),
        "base64",
      ).toString("utf8");
    }

    expect(decoded.action).toBe("execute");
    expect(decoded.sql).toBe(trickySql);
    expect(decoded.readOnly).toBe("true");
    expect(decoded.maxRows).toBe("50");
    expect("omitted" in decoded).toBe(false);
  });

  it("当 JRE 缺少 jdk.compiler 模块时返回清晰的中文 service_unavailable 错误", () => {
    const err = formatJdbcBridgeEmptyOutputError(
      'Exception in thread "main" java.lang.InternalError: Module jdk.compiler not in boot Layer',
      "C:\\data\\drivers",
    );
    expect(err.code).toBe("service_unavailable");
    expect(err.message).toContain("仅为 JRE");
    expect(err.message).toContain("JDK 11+");
    expect(err.message).toContain("JdbcBridgeRunner.class");

    const generic = formatJdbcBridgeEmptyOutputError(
      "boom",
      "C:\\data\\drivers",
    );
    expect(generic.code).toBe("application_error");
    expect(generic.message).toContain("boom");
  });
});
