import { z } from "zod";
export const features = {
  morning: "晨间回顾",
  away: "离开后返回",
  daily: "机器人日报",
  organize: "任务整理",
  handoff: "摘要续聊",
  history: "历史会话整理",
} as const;
export type Feature = keyof typeof features;
const mode = z.enum(["off", "manual", "auto"]);
export const controlSchema = z
  .object({
    enabled: z.boolean(),
    morning: mode,
    away: mode,
    daily: z.boolean(),
    organize: z.boolean(),
    handoff: z.boolean(),
    history: z.boolean(),
    budget: z.number().int().min(0).max(1e10),
    reserve: z.number().int().min(0).max(100),
    minutes: z.union([z.literal(15), z.literal(30), z.literal(60)]),
    send: z.boolean(),
    recipient: z.string().regex(/^(?:ou_[a-zA-Z0-9_-]{8,80})?$/),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    weekdays: z.boolean(),
    details: z.boolean(),
  })
  .refine((x) => !x.send || !!x.recipient, "请填写本人 Open ID");
export type Controls = z.infer<typeof controlSchema>;
export const defaults: Controls = {
  enabled: true,
  morning: "manual",
  away: "manual",
  daily: false,
  organize: true,
  handoff: true,
  history: true,
  budget: 0,
  reserve: 0,
  minutes: 30,
  send: false,
  recipient: "",
  time: "18:00",
  weekdays: true,
  details: false,
};
export type Guard = {
  used: number;
  missing: number;
  reason: string;
  remaining?: number;
  checked?: number;
  windows?: string;
};
export const allows = (c: Controls, f: Feature, manual: boolean) =>
  c.enabled &&
  (typeof c[f] === "boolean"
    ? c[f]
    : c[f] === "auto" || (manual && c[f] === "manual"));
export function dayKey(now = new Date()) {
  return [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("-");
}
