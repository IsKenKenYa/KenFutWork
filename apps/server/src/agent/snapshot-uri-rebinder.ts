function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function mapChanged<T>(values: T[], map: (value: T) => T): T[] {
  const next = values.map(map);
  return next.some((value, index) => value !== values[index]) ? next : values;
}
export function createSnapshotUriRebinder(
  sourceTaskId: string,
  targetTaskId: string,
) {
  const snapshotIds = new Set<string>();
  function rebind(value: unknown): unknown {
    if (typeof value === "string")
      return value.replace(
        /\/api\/computer-use\/snapshots\?taskId=([0-9a-f-]{36})&digest=([a-f0-9]{64})(?![a-f0-9])/gu,
        (uri, taskId: string, digest: string) => {
          if (taskId !== sourceTaskId) return uri;
          snapshotIds.add(digest);
          return `/api/computer-use/snapshots?taskId=${targetTaskId}&digest=${digest}`;
        },
      );
    if (Array.isArray(value)) return mapChanged(value, rebind);
    if (!record(value) || Object.getPrototypeOf(value) !== Object.prototype)
      return value;
    const entries = Object.entries(value);
    const mapped = entries.map(([key, entry]) => [key, rebind(entry)] as const);
    return mapped.some(([, entry], index) => entry !== entries[index]?.[1])
      ? Object.fromEntries(mapped)
      : value;
  }
  return { snapshotIds, value: <T>(value: T): T => rebind(value) as T };
}
