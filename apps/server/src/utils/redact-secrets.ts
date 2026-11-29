/**
 * 原始错误只用于诊断。服务端记录和明确允许公开的提示均需隐藏凭据。
 *
 * BYOK 凭据可以在授权设置读取，日志必须脱敏——上游报错常把请求头里的 Key 原样回显
 * （`401 {"error":"invalid api key sk-..."}`），不脱敏就等于把用户凭证写进日志文件
 * 再贴到对话里。
 */
export function redactSecrets(text: string): string {
  return text
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1***")
    .replace(
      /((?:api[_-]?key|apikey|access[_-]?token|token|secret|password)["'\s:=]{1,4})[A-Za-z0-9._~+/=-]{8,}/gi,
      "$1***",
    )
    .replace(
      /\b(sk|pk|rk|ghp|xox[baprs]|QC)-[A-Za-z0-9_-]{12,}/g,
      (match) => `${match.slice(0, 5)}***`,
    );
}
