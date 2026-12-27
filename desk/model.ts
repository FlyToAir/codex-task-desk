import { controlSchema } from "./controls.js";
import { z } from "zod";
export const stages = {
  planned: "待开始",
  active: "推进中",
  review: "待验收",
  follow: "持续跟进",
  done: "已关闭",
};
export type Stage = keyof typeof stages;
export const todoPriorities = {
  urgent: "紧急",
  high: "高优先级",
  normal: "普通",
} as const;
const todo = z.object({
  id: z.string().uuid(),
  text: z.string().trim().min(1).max(500),
  done: z.boolean(),
  priority: z.enum(["urgent", "high", "normal"]).optional(),
  due: z.union([z.literal(""), z.iso.date()]).optional(),
});
export type Todo = z.infer<typeof todo>;
export const taskSchema = z
  .object({
    id: z.string().uuid(),
    version: z.number().int().nonnegative(),
    title: z.string().trim().min(1).max(120),
    source: z
      .discriminatedUnion("platform", [
        z.object({
          platform: z.literal("jira"),
          id: z.string().regex(/^[A-Z][A-Z0-9_]*-[0-9]+$/),
        }),
        z.object({
          platform: z.literal("requirement"),
          id: z.string().regex(/^[0-9]+$/),
        }),
      ])
      .nullable()
      .optional(),
    project: z.string().trim().min(1).max(80),
    progress: z.string().min(1).max(64).nullable().optional(),
    kind: z.string().min(1).max(64),
    goal: z.string().max(3000),
    stage: z.enum(["planned", "active", "review", "follow", "done"]),
    note: z.string().max(2000),
    ignoredSuggestions: z.array(z.string().max(500)).optional(),
    keptOpen: z
      .array(
        z.object({
          todoId: z.string(),
          threadId: z.string(),
          turn: z.string(),
        }),
      )
      .optional(),
    todos: z
      .array(todo)
      .max(200)
      .refine(
        (items) => new Set(items.map((i) => i.id)).size === items.length,
        "待办重复",
      )
      .optional(),
    due: z.union([z.literal(""), z.iso.date()]),
    block: z.string().max(300),
    auto: z.boolean(),
    links: z
      .array(
        z.object({ id: z.string().uuid(), alias: z.string().trim().max(120) }),
      )
      .max(100),
  })
  .refine(
    (t) => new Set(t.links.map((l) => l.id)).size === t.links.length,
    "会话重复",
  );
// Read-only snapshot metadata. The save schema strips client-provided times.
export type Task = z.infer<typeof taskSchema> & {
  createdAt?: number;
  closedAt?: number;
  createdEstimated?: boolean;
  closedEstimated?: boolean;
};
export const answer = z.object({
  progress: z.string().nullable(),
  summary: z.string(),
  suggestions: z.array(z.object({ text: z.string(), threadId: z.string() })),
  completions: z.array(
    z.object({
      todoId: z.string(),
      threadId: z.string(),
      evidence: z.string(),
    }),
  ),
  threads: z.array(
    z.object({ id: z.string(), title: z.string(), summary: z.string() }),
  ),
});
export type Answer = z.infer<typeof answer>;
export type CachedAnswer = Omit<
  Answer,
  "threads" | "completions" | "suggestions"
> & {
  proposal?: import("./organize.js").Proposal;
  // 旧版本只有两段自由文本，升级后按候选项读取。
  remaining?: string;
  next?: string;
  suggestions?: Answer["suggestions"];
  completions?: (Answer["completions"][number] & {
    turn: string;
    todoText: string;
  })[];
  threads: (Answer["threads"][number] & { sourceHash?: string })[];
};
export const sessionStates = [
  "结束已读",
  "结束未读",
  "已结束",
  "执行中",
  "待用户输入",
  "待操作确认",
  "已中断",
  "执行失败",
  "状态未知",
] as const;
export type SessionState = (typeof sessionStates)[number];
export type SessionMark = { state: SessionState; revision: string };
export type Conversation = {
  lastActivity?: string;
  cwd?: string;
  id: string;
  title: string;
  project: string;
  updated: string;
  input: string;
  reply: string;
  question: string;
  // state 始终是运行态，手动标记只参与展示与待处理分组。
  state: SessionState;
  // Side chats belong to the parent row. Never add them to Task.links.
  sides?: Conversation[];
  mark?: SessionMark;
  statusKey?: string;
  unread: boolean | null;
  turn: string;
};
const statusPriority: SessionState[] = [
  "待操作确认",
  "待用户输入",
  "执行失败",
  "执行中",
  "结束未读",
  "已中断",
  "结束已读",
  "已结束",
  "状态未知",
];

// Prefer the parent on ties, then side chats in stable creation order.
export function sourceIndex(states: SessionState[]) {
  return states.reduce(
    (best, state, i) =>
      statusPriority.indexOf(state) < statusPriority.indexOf(states[best])
        ? i
        : best,
    0,
  );
}

export function statusSource(c: Conversation) {
  if (!c.sides?.length) return c;
  const entries = [c, ...c.sides];
  return entries[sourceIndex(entries.map((item) => item.state))];
}
export function displayState(c: Conversation) {
  return c.mark?.state ?? statusSource(c).state;
}
export type Result = {
  answer?: CachedAnswer;
  state: "等待中" | "整理中" | "已整理" | "失败";
  error?: string;
  updated?: string;
  stale?: boolean;
};
export type Snapshot = {
  tasks: Task[];
  chats: Conversation[];
  results: Record<string, Result>;
  live: boolean;
  error: string;
};
export function ended(c: Conversation) {
  return (
    c.state === "结束已读" || c.state === "结束未读" || c.state === "已结束"
  );
}
export function signals(
  t: Task,
  chats: Map<string, Conversation>,
  today: string,
) {
  const items = t.links.map((l) => {
    const c = chats.get(l.id);
    return c && (c.mark || c.sides?.length) ? { ...c, state: displayState(c) } : c;
  });
  const reasons = new Set<string>();
  for (const c of items) {
    if (
      c?.state === "待用户输入" ||
      c?.state === "待操作确认" ||
      c?.state === "执行失败" ||
      c?.state === "已中断"
    )
      reasons.add(c.state);
    if (c?.state === "结束未读") reasons.add("结束未读");
  }
  if (t.stage === "done") return [];
  if (t.block) reasons.add("受阻");
  if (t.stage === "follow" && t.due && t.due <= today)
    reasons.add(t.due === today ? "今天回看" : "回看逾期");
  if (t.stage === "review") reasons.add("待验收");
  if (
    t.stage === "active" &&
    !reasons.size &&
    items.length &&
    items.every((c) => c && ended(c))
  )
    reasons.add("待定下一步");
  return [...reasons];
}
export const shortcutModifiers = {
  option: "⌥⌘",
  shift: "⇧⌘",
  control: "⌃⌘",
  optionShift: "⌥⇧⌘",
  controlOption: "⌃⌥⌘",
  controlShift: "⌃⇧⌘",
  controlOptionShift: "⌃⌥⇧⌘",
} as const;
export const shortcutSchema = z.object({
  enabled: z.boolean(),
  modifiers: z.enum(Object.keys(shortcutModifiers) as (keyof typeof shortcutModifiers)[]),
  key: z.string().regex(/^[A-Z0-9]$/),
});
export const defaultShortcut = { enabled: true, modifiers: "option", key: "K" } as const;
export const settingsSchema = z.object({
  ai: controlSchema.optional(),
  shortcut: shortcutSchema.optional(),
  model: z
    .string()
    .max(100)
    .regex(/^[a-zA-Z0-9._-]*$/),
  effort: z.enum(["low", "medium", "high", "xhigh", "max", "ultra"]),
  limit: z.number().int().min(1).max(50),
});
export type Settings = z.infer<typeof settingsSchema>;
export type Model = { slug: string; levels: string[] };
export type Kinds = {
  version: number;
  items: { id: string; name: string; color?: string }[];
  automatic: string;
};
export const kindChange = z.object({
  field: z.enum(["kind", "progress"]).optional(),
  version: z.number().int().nonnegative(),
  action: z.enum(["add", "rename", "remove", "default", "color"]),
  id: z.string().optional(),
  name: z.string().trim().min(1).max(32).optional(),
  target: z.string().optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(),
  assign: z
    .object({ id: z.string().uuid(), version: z.number().int().positive() })
    .optional(),
});
export type Change = z.infer<typeof kindChange>;
export type DeskData = Snapshot & {
  guard?: import("./controls.js").Guard;
  welcome?: boolean;
  ticketRules?: import("./ticket.js").TicketRules;
  updates?: import("./updates").UpdateStatus;
  release?: { version: string; id: string; ui: string; failed: boolean };
  kinds: Kinds;
  progress: Kinds;
  settings: Settings;
  shortcutStatus?: "offline" | "upgrade" | "conflict" | "ready";
  models: Model[];
};
