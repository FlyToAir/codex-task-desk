import { features, type Feature } from "./controls.js";
export type Tokens = { input: number; output: number; cached: number };
export type Participant = { id: string; name: string; weight: number };
export type UsageEvent = {
  feature?: Feature;
  at: number;
  taskId: string;
  title: string;
  project: string;
  manual: boolean;
  participants: Participant[];
  tokens: Tokens | null;
  outcome: "running" | "success" | "failed";
};
export type Totals = Tokens & {
  calls: number;
  missing: number;
  failed: number;
  running: number;
  manual: number;
  total: number;
};
export type UsageRow = Totals & {
  id: string;
  name: string;
  subtitle: string;
  last: number;
};
export type UsageReport = {
  since: number;
  total: Totals;
  functions: UsageRow[];
  details: Omit<UsageEvent, "participants">[];
  tasks: UsageRow[];
  threads: UsageRow[];
};
export function empty(): Totals {
  return {
    calls: 0,
    missing: 0,
    failed: 0,
    running: 0,
    manual: 0,
    input: 0,
    output: 0,
    cached: 0,
    total: 0,
  };
}
function count(row: Totals, event: UsageEvent, tokens: Tokens | null) {
  row.calls++;
  if (event.manual) row.manual++;
  if (event.outcome === "failed") row.failed++;
  if (event.outcome === "running") row.running++;
  if (!tokens) {
    if (event.outcome !== "running") row.missing++;
    return;
  }
  row.input += tokens.input;
  row.output += tokens.output;
  row.cached += tokens.cached;
  row.total += tokens.input + tokens.output;
}
function row(
  map: Map<string, UsageRow>,
  id: string,
  name: string,
  subtitle: string,
  at: number,
) {
  let existing = map.get(id);
  if (!existing) {
    existing = { ...empty(), id, name, subtitle, last: at };
    map.set(id, existing);
  } else if (at >= existing.last) {
    existing.name = name;
    existing.subtitle = subtitle;
    existing.last = at;
  }
  return existing;
}
// 累计取整再求差，让会话分摊之和与每次调用严格一致。
function allocate(
  tokens: Tokens | null,
  start: number,
  end: number,
  weight: number,
): Tokens | null {
  if (!tokens) return null;
  const portion = (n: number) =>
    Math.round((n * end) / weight) - Math.round((n * start) / weight);
  const cached = portion(tokens.cached);
  return {
    input: cached + portion(tokens.input - tokens.cached),
    cached,
    output: portion(tokens.output),
  };
}
export function aggregate(
  events: Iterable<UsageEvent>,
  since: number,
): UsageReport {
  const functions = new Map<string, UsageRow>(),
    details: UsageReport["details"] = [];
  const total = empty(),
    tasks = new Map<string, UsageRow>(),
    threads = new Map<string, UsageRow>();
  for (const event of events) {
    count(total, event, event.tokens);
    const feature =
      event.feature ??
      (event.participants[0]?.name.startsWith("交接摘要 · ")
        ? "handoff"
        : event.title === "历史会话整理" && event.project === "导入预览"
          ? "history"
          : "organize");
    count(
      row(functions, feature, features[feature], "", event.at),
      event,
      event.tokens,
    );
    if (details.length < 300) {
      const { participants, ...detail } = event;
      details.push({ ...detail, feature });
    }
    count(
      row(tasks, event.taskId, event.title, event.project, event.at),
      event,
      event.tokens,
    );
    const weight = event.participants.reduce((n, p) => n + p.weight, 0);
    let start = 0;
    for (const part of event.participants) {
      const target = row(
        threads,
        part.id,
        part.name,
        part.id.slice(-8),
        event.at,
      );
      count(
        target,
        event,
        allocate(event.tokens, start, start + part.weight, weight),
      );
      start += part.weight;
    }
  }
  const ranked = (map: Map<string, UsageRow>) =>
    Array.from(map.values()).sort(
      (a, b) => b.total - a.total || b.calls - a.calls || b.last - a.last,
    );
  return {
    total,
    since,
    functions: ranked(functions),
    details,
    tasks: ranked(tasks),
    threads: ranked(threads),
  };
}
