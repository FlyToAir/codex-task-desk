import type { Task } from "./model";

export function groupClosed(tasks: Task[], now = new Date()) {
  // Calendar days in the user's timezone, including across DST changes.
  const day = (offset: number) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
  const short = (d: Date) =>
    d.toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
  const lanes = [
    {
      label: "今天",
      range: short(day(0)),
      start: +day(0),
      items: [] as Task[],
    },
    {
      label: "昨天",
      range: short(day(1)),
      start: +day(1),
      items: [] as Task[],
    },
    {
      label: "前 5 天",
      range: short(day(6)) + " – " + short(day(2)),
      start: +day(6),
      items: [] as Task[],
    },
  ];
  const months = new Map<string, Task[]>();
  const closed = tasks
    .filter((t) => t.stage === "done")
    .sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0));
  for (const t of closed) {
    const at = t.closedAt;
    const lane = lanes.find((l) => at && at >= l.start);
    if (lane) lane.items.push(t);
    else {
      const key = at
        ? new Date(at).toLocaleDateString("zh-CN", {
            year: "numeric",
            month: "long",
          })
        : "关闭时间未知";
      if (!months.has(key)) months.set(key, []);
      months.get(key)!.push(t);
    }
  }
  return { lanes, months };
}

export function timeLabel(at: number, estimated?: boolean) {
  return (
    new Date(at).toLocaleString("zh-CN", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }) + (estimated ? "（估算）" : "")
  );
}
