import type { Task } from "../model";
import { sum, total, type SessionUsage, type Spend } from "../quota";

export type Item = {
  key: string;
  name: string;
  context: string;
  level: "task" | "group" | "leaf";
  spend: Spend;
  members: SessionUsage[];
  children: Item[];
  member?: SessionUsage;
  role?: string;
};
export function rows(tasks: Task[], sessions: SessionUsage[], day: number) {
  const byId = new Map(sessions.map((x) => [x.id, x]));
  const sides = new Map<string, SessionUsage[]>();
  for (const x of sessions)
    if (x.parent) {
      const list = sides.get(x.parent) ?? [];
      list.push(x);
      sides.set(x.parent, list);
    }
  const measure = (m: SessionUsage) => (day < 0 ? sum(m.days) : m.days[day]);
  const ordered = (a: Item, b: Item) => total(b.spend) - total(a.spend);
  const taskRows: Item[] = [],
    groups = new Map<string, Item>();
  for (const t of tasks) {
    const children: Item[] = [];
    for (const link of t.links) {
      const main = byId.get(link.id);
      const members = [
        ...(main && !main.parent ? [main] : []),
        ...(sides.get(link.id) ?? []),
      ];
      const spend = sum(members.map(measure));
      if (!total(spend)) continue;
      const title = link.alias || main?.title || "主会话不可用";
      const key = t.id + ":" + link.id;
      const nested = members.length > 1 || !main;
      const group: Item = {
        key,
        name: title,
        level: "group",
        context: t.title,
        spend,
        members,
        member: nested ? undefined : main,
        children: nested
          ? members.map((m, i) => ({
              key: key + ":" + m.id,
              level: "leaf",
              name: m.title || title,
              context: title,
              role: m.parent ? "侧聊 " + (main ? i : i + 1) : "主会话",
              member: m,
              spend: measure(m),
              members: [m],
              children: [],
            }))
          : [],
      };
      children.push(group);
      if (!groups.has(link.id)) groups.set(link.id, group);
    }
    if (children.length)
      taskRows.push({
        key: t.id,
        name: t.title,
        level: "task",
        context: t.project,
        spend: sum(children.map((g) => g.spend)),
        members: children.flatMap((g) => g.members),
        children: children.sort(ordered),
      });
  }
  return {
    taskRows: taskRows.sort(ordered),
    groups: [...groups.values()].sort(ordered),
  };
}
