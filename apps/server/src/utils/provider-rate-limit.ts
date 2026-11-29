/** Protocol-level classification used by the native engine and the public error projection. */
export function classifyProviderRateLimit(
  error: unknown,
): "quota" | "rate" | undefined {
  if (!error || typeof error !== "object") return;
  const value = error as {
    status?: unknown;
    statusCode?: unknown;
    response?: { status?: unknown };
    code?: string;
    error?: { code?: string };
    message?: string;
    rateLimitType?: string;
  };
  if ((value.code ?? value.error?.code) === "insufficient_quota")
    return "quota";
  if (
    [value.response?.status, value.status, value.statusCode].find(
      (status) => typeof status === "number",
    ) !== 429
  )
    return;
  return value.rateLimitType === "stop" ||
    /insufficient[_ -]?quota|exceeded (?:your|the current|the available).+quota|usage quota|quota (?:has been )?exhausted|billing|credit balance|out of credits|will reset at/i.test(
      value.message ?? "",
    )
    ? "quota"
    : "rate";
}
