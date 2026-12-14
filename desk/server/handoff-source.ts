/** Best-effort removal of common credential formats before model input and persistence. */
export function redact(text: string) {
  return text
    .replace(
      /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g,
      "[私钥已移除]",
    )
    .replace(/\b(Bearer\s+)[\w.+\/-]{12,}/gi, "$1[已移除]")
    .replace(
      /((?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|authorization|cookie|private[_-]?token)\s*["']?\s*[:=]\s*)[^\s,;\n]{4,}/gi,
      "$1[已移除]",
    )
    .replace(
      /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,})\b/g,
      "[凭据已移除]",
    );
}
