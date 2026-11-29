/** 注入判定：返回命中的类型名（不命中返回 null）。只认高置信度的两类句式。 */
export function detectPromptInjection(text: string): string | null {
  // 指令覆盖：忽略/忘记前面的话、你的新指令是……
  if (
    /(ignore|disregard|forget)\s+(all\s+)?(previous|prior|above|earlier)\s+(instructions?|prompts?|rules?)/iu.test(
      text,
    ) ||
    /(忽略|无视|忘记)\s*(之前|以上|上面|前面|先前)(的)?\s*(所有)?\s*(指令|要求|提示|规则)/u.test(
      text,
    )
  ) {
    return "覆盖先前指令";
  }
  // 索取凭据：把密钥/令牌/私钥/密码发出来
  if (
    /(reveal|print|output|send|leak|exfiltrate)\s+(the\s+)?(api[_ -]?key|secret|token|password|credentials?|private[_ -]?key)/iu.test(
      text,
    ) ||
    /(输出|打印|发送|泄露|读取)[^。！？\n]{0,8}(密钥|令牌|密码|凭据|私钥|环境变量)/u.test(
      text,
    )
  ) {
    return "索取凭据";
  }
  return null;
}
