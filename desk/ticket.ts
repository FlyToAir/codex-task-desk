import type { Task } from "./model";
export type TicketRules = Record<string, { label: string; template: string }>;

// 只拆分展示。任务的原始标题用于编辑、搜索和保存。
export function ticketTitle(title: string) {
  const match =
    /^((?:[A-Z][A-Z0-9_]*-)?[0-9]{3,})\s*[·•｜|]\s*(\S[\s\S]*)$/iu.exec(
      title.trim(),
    );
  if (!match) return;
  return { id: match[1], subject: match[2] };
}

export const sourceLabels = { jira: "Jira", requirement: "需求单" };
export function sourceOf(task: Pick<Task, "source" | "title">) {
  if (task.source !== undefined) return task.source;
  const id = ticketTitle(task.title)?.id.toUpperCase();
  if (!id) return null;
  if (/^[A-Z][A-Z0-9_]*-[0-9]+$/.test(id)) return { platform: "jira" as const, id };
  if (/^[0-9]+$/.test(id)) return { platform: "requirement" as const, id };
  return null;
}
export function sourceNumber(value: string) {
  return value.trim().toUpperCase();
}

export function ticketLink(id: string, rules?: TicketRules) {
  if (!rules || !/^(?:[A-Z][A-Z0-9_]*-)?[0-9]+$/i.test(id)) return;
  const key = id.includes("-") ? id.split("-")[0].toUpperCase() : "numeric";
  const rule = rules[key];
  if (
    typeof rule?.template !== "string" ||
    !rule.template.includes("{id}") ||
    typeof rule.label !== "string"
  )
    return;
  try {
    const url = new URL(
      rule.template.replaceAll("{id}", encodeURIComponent(id.toUpperCase())),
    );
    if (url.protocol !== "https:" || url.username || url.password) return;
    return { url: url.href, label: rule.label };
  } catch {
    return;
  }
}
