import type { Conversation, Task } from "../model.js";
import type { Thread } from "../../shared/types.js";
import { conversationState } from "../server/status.js";

export type Item = {
  id: string;
  task: string;
  name: string;
  state: Conversation["state"];
  turn: string;
  at: number;
};
export const priority = [
  "执行失败",
  "已中断",
  "待操作确认",
  "待用户输入",
  "结束未读",
  "执行中",
];
export function collect(
  tasks: Task[],
  threads: Thread[],
  titles: Map<string, string>,
) {
  const seen = new Set<string>();
  const index = new Map(threads.map((t) => [t.id, t]));
  const items: Item[] = [];
  for (const task of tasks) {
    if (task.stage === "done") continue;
    for (const link of task.links) {
      const t = index.get(link.id);
      if (!t || t.kind !== "user" || seen.has(t.id)) continue;
      seen.add(t.id);
      items.push({
        id: t.id,
        name: link.alias || titles.get(task.id + "/" + link.id) || t.title,
        task: task.title,
        state: conversationState(t),
        turn: t.turnUsage?.id || t.lastUserMessageAt || "",
        at:
          Date.parse(
            t.turnUsage?.updatedAt || t.lastUserMessageAt || t.updatedAt,
          ) || 0,
      });
    }
  }
  return items.sort(
    (a, b) =>
      priority.indexOf(a.state) - priority.indexOf(b.state) || b.at - a.at,
  );
}
export function eventKey(item: Item) {
  return [item.id, item.turn, item.state].join("/");
}
export class Alerts {
  private started = false;
  private previous = new Map<string, Item>();
  private pending = new Map<string, { key: string; due: number }>();
  private delivered = new Set<string>();
  tick(items: Item[], now: number) {
    const current = new Map(items.map((t) => [t.id, t]));
    for (const [id, entry] of this.pending) {
      const item = current.get(id);
      if (!item || eventKey(item) !== entry.key) this.pending.delete(id);
    }
    const ready: Item[] = [];
    for (const item of items) {
      const key = eventKey(item);
      const previous = this.previous.get(item.id);
      if (!this.started) {
        this.delivered.add(key);
        continue;
      }
      if (
        !priority.includes(item.state) ||
        item.state === "执行中" ||
        this.delivered.has(key)
      )
        continue;
      if (!previous && item.at < now - 60000) {
        this.delivered.add(key);
        continue;
      }
      if (item.state === "结束未读") {
        if (!this.pending.has(item.id))
          this.pending.set(item.id, { key, due: now + 30000 });
      } else ready.push(item);
    }
    if ([...this.pending.values()].some((v) => v.due <= now) || ready.length) {
      for (const id of this.pending.keys()) ready.push(current.get(id)!);
      this.pending.clear();
    }
    for (const t of ready) this.delivered.add(eventKey(t));
    if (this.delivered.size > 4096)
      this.delivered = new Set([...this.delivered].slice(-2048));
    this.previous = current;
    this.started = true;
    return ready;
  }
}
