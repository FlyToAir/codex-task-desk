import { z } from "zod";
import type { Kinds, Task } from "./model";

const id = z.string().uuid();
const ids = z.array(id).min(1).max(100);
export const historyInput = z.discriminatedUnion("action", [
  z.object({ action: z.literal("dismiss") }),
  z.object({
    action: z.literal("scan"),
    days: z.number().int().min(1).max(365),
  }),
  z.object({
    action: z.literal("analyze"),
    ids: ids.max(40),
    consent: z.literal(true),
  }),
  z.object({ action: z.literal("poll"), job: id }),
  z.object({
    action: z.literal("import"),
    groups: z
      .array(
        z.object({
          title: z.string().trim().max(120),
          kind: z.string().max(64),
          stage: z.enum(["active", "review", "follow", "planned"]),
          target: z.string().uuid().optional(),
          ids,
        }),
      )
      .min(1)
      .max(100),
  }),
]);
export type HistoryRequest = z.infer<typeof historyInput>;
export type Candidate = {
  id: string;
  title: string;
  project: string;
  at: number;
  ticket: string;
};
export type Proposal = {
  title: string;
  kind: string;
  stage: "active" | "review" | "follow" | "planned";
  target?: string;
  ids: string[];
  decision: "include" | "check" | "ignore";
  reason: string;
};

export function ticketKey(title: string) {
  const keys = new Set(
    Array.from(title.matchAll(/(?:需求(?:编号)?\s*#?\s*|(?:^|\s)#)(\d+)\b/g), m => "REQ-" + m[1]),
  );
  return keys.size === 1 ? [...keys][0] : "";
}
export function localGroups(rows: Candidate[], kinds: Kinds): Proposal[] {
  const map = new Map<string, Proposal>();
  for (const r of rows) {
    const key = r.ticket || r.id;
    const prev = map.get(key);
    if (prev) {
      prev.ids.push(r.id);
      continue;
    }
    const kind = (r.ticket && kinds.items.find(k => k.name === "项目需求")?.id) || kinds.automatic;
    map.set(key, {
      title: r.title.slice(0, 120),
      kind,
      stage: "active",
      ids: [r.id],
      decision: "include",
      reason: r.ticket ? "按编号归类 · " + r.ticket : "手动选择",
    });
  }
  return [...map.values()];
}

// Only a unique, exact external reference may suggest an existing destination.
// The user must still opt in before a link is added.
export function suggestTarget(
  group: Proposal,
  rows: Map<string, Candidate>,
  tasks: Task[],
): Proposal {
  const keys = new Set(group.ids.map((id) => rows.get(id)?.ticket));
  if (keys.size !== 1 || group.decision === "ignore") return group;
  const [ticket] = keys;
  if (!ticket) return group;
  const matches = tasks.filter((t) => {
    return t.stage !== "done" && ticketKey(t.title) === ticket;
  });
  if (matches.length !== 1) return group;
  return {
    ...group,
    target: matches[0].id,
    decision: "check",
    reason: "与已有任务编号一致，请确认关联",
  };
}
