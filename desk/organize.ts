import { ended, type Conversation, type Task } from "./model.js";
import { sourceOf, ticketTitle } from "./ticket.js";

export type Choices = {
  task: boolean;
  chats: boolean;
  source: boolean;
  preview: boolean;
};
export type Proposal = {
  request: string;
  task: string;
  names: Record<string, string>;
  source?: NonNullable<Task["source"]>;
  evidence: string;
};

// Only original, explicit references qualify. Never trust an ID invented by the model.
export function identifySource(
  fields: [string, string][],
): Pick<Proposal, "source" | "evidence"> {
  const found = new Map<string, string>();
  for (const [label, text] of fields) {
    for (const m of text.matchAll(
      /\b[A-Z][A-Z0-9_]*-\d+\b|需求(?:单(?:编号|号)?|编号|ID|号)?\s*[:：#]?\s*(\d{4,})(?![\w.-])/gi,
    )) {
      const id = m[1] || m[0].toUpperCase();
      if (!found.has(id)) found.set(id, label);
    }
  }
  if (found.size !== 1)
    return {
      evidence: found.size
        ? "发现多个编号，未填写需求来源"
        : "未找到明确的需求编号",
    };
  const [[id, label]] = found;
  return {
    source: { platform: id.includes("-") ? "jira" : "requirement", id },
    evidence: "来自" + label,
  };
}

export function readiness(t: Task, chats: Map<string, Conversation>) {
  const rows = t.links.map((l) => chats.get(l.id));
  if (
    !rows.length ||
    rows.some(
      (c) =>
        !c ||
        (!ended(c) &&
          !["执行中", "待用户输入", "待操作确认"].includes(c.state)) ||
        (ended(c) && (!c.input || !c.reply)),
    )
  )
    return "blocked";
  return rows.every((c) => c && ended(c)) ? "ready" : "waiting";
}

export type Edit = {
  key: string;
  before: string;
  value: string;
  enabled: boolean;
};
export function proposedEdits(
  t: Task,
  chats: Map<string, Conversation>,
  options: Choices,
  p: Proposal,
) {
  const edits: Edit[] = [];
  function add(key: string, before: string, suggested: string) {
    const value = suggested?.trim();
    if (value && value !== before && validName(value))
      edits.push({ key, before, value, enabled: true });
  }
  if (options.task) add("task", t.title, p.task);
  if (options.chats)
    for (const l of t.links)
      add(l.id, l.alias || chats.get(l.id)?.title || "", p.names[l.id]);
  if (options.source && !sourceOf(t) && p.source)
    add("source", "", p.source.id);
  return edits;
}

export function validName(value: string) {
  return (
    !!value.trim() &&
    value.length <= 120 &&
    !/[\r\n\u0000-\u001f]|https?:\/\/|\[Task Desk:/i.test(value) &&
    !ticketTitle(value)
  );
}

export function applyEdits(t: Task, edits: Edit[], proposal: Proposal) {
  const next = { ...t };
  for (const e of edits) {
    if (!e.enabled) continue;
    const value = e.value.trim();
    if (e.key === "source") {
      if (!sourceOf(t) && proposal.source) next.source = proposal.source;
      continue;
    }
    if (!validName(value))
      throw Error("请填写 120 字以内的名称，不含链接、换行或工单前缀");
    if (e.key === "task") {
      next.title = value;
      if (t.source === undefined) next.source = sourceOf(t) ?? undefined;
    } else {
      next.links = next.links.map((l) =>
        l.id === e.key ? { ...l, alias: value } : l,
      );
    }
  }
  return next;
}
