import type { Kinds, Task } from "./model";

export const dimensions = {
  stage: "阶段",
  progress: "当前状态",
  kind: "类型",
  created: "创建时间",
};
export type Dimension = keyof typeof dimensions;

export function groupOpenTasks(
  tasks: Task[],
  field: Exclude<Dimension, "stage">,
  options: Kinds["items"],
  now = new Date(),
) {
  const open = tasks.filter((t) => t.stage !== "done");
  if (field === "created") {
    const day = (n: number) =>
      new Date(now.getFullYear(), now.getMonth(), now.getDate() - n);
    const short = (n: number) =>
      day(n).toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
    const groups = [
      { id: "today", label: "今天", range: short(0), items: [] as Task[] },
      {
        id: "recent",
        label: "前 6 天",
        range: short(6) + " – " + short(1),
        items: [] as Task[],
      },
      {
        id: "older",
        label: "更早",
        range: short(6) + "之前",
        items: [] as Task[],
      },
      { id: "unknown", label: "创建时间未知", range: "", items: [] as Task[] },
    ];
    const today = +day(0),
      start = +day(6);
    for (const t of open.sort(
      (a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0),
    )) {
      const at = t.createdAt;
      groups[!at ? 3 : at >= today ? 0 : at >= start ? 1 : 2].items.push(t);
    }
    return groups.filter((g, i) => i < 3 || g.items.length);
  }
  const groups = new Map(
    options.map(
      ({ id, name }) =>
        [id, { id, label: name, range: "", items: [] as Task[] }] as const,
    ),
  );
  for (const t of open) {
    const id = t[field] ?? "";
    const group = groups.get(id) ?? {
      id,
      label: id || "未设置",
      range: "",
      items: [] as Task[],
    };
    group.items.push(t);
    groups.set(id, group);
  }
  return [...groups.values()].filter((g) => g.items.length);
}

// Keep hidden columns in their saved slots when sorting a filtered board.
export function orderedIds(ids: string[], saved: string[]) {
  const available = new Set(ids);
  return [...new Set([...saved.filter((id) => available.has(id)), ...ids])];
}

export function moveColumn(
  saved: string[],
  visible: string[],
  from: string,
  to: string,
) {
  const order = orderedIds(visible, saved);
  const start = order.indexOf(from),
    end = order.indexOf(to);
  if (start < 0 || end < 0 || start === end) return saved;
  order.splice(start, 1);
  order.splice(end, 0, from);
  const shown = new Set(visible);
  let index = 0;
  return [...new Set([...saved, ...visible])].map((id) =>
    shown.has(id) ? order[index++] : id,
  );
}
