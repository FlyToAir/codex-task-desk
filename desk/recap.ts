import { z } from "zod";
import type { SessionState } from "./model.js";
export type RecapItem = {
  key: string;
  task: string;
  title: string;
  root: string;
  thread: string;
  name: string;
  state: SessionState;
  at: number;
  text: string;
  summary?: string;
  omitted?: boolean;
};
export type Brief = {
  date: string;
  closed: string[];
  reopened: string[];
  merged: string[];
  active: string[];
  follow: string[];
};
export type Recap = {
  kind: "morning" | "away";
  at: number;
  from: number;
  compact: boolean;
  items: RecapItem[];
  yesterday?: Brief;
  seen?: boolean;
  delivery?: string;
  late?: Brief;
  error?: string;
  running?: boolean;
};
export const recapInput = z.object({
  action: z.enum([
    "visit",
    "leave",
    "seen",
    "generate",
    "poll",
    "cancel",
    "readDaily",
  ]),
  at: z.number().int().optional(),
  keys: z
    .array(z.string().regex(/^[a-f0-9]{64}$/))
    .max(40)
    .optional(),
});
export const urgent = (x: RecapItem) =>
  ["待操作确认", "待用户输入", "执行失败", "已中断"].includes(x.state);
export function briefText(b: Brief, details: boolean) {
  const lines = [
    "Task Desk · " + b.date + " 工作回顾",
    "关闭 " +
      b.closed.length +
      " 项 · 重开 " +
      b.reopened.length +
      " 项 · 归并 " +
      b.merged.length +
      " 项",
    "推进 " + b.active.length + " 项 · 当前待跟进 " + b.follow.length + " 项",
  ];
  if (details)
    for (const [title, values] of [
      ["已关闭", b.closed],
      ["重开", b.reopened],
      ["归并", b.merged],
      ["有进展", b.active],
      ["待跟进", b.follow],
    ] as const) {
      if (values.length)
        lines.push(
          title +
            "　" +
            values.slice(0, 8).join("、") +
            (values.length > 8 ? " 等" : ""),
        );
    }
  return lines.join("\n");
}
