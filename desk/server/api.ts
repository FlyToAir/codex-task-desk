import { z } from "zod";
import { taskSchema, kindChange, settingsSchema } from "../model.js";
import { historyInput } from "../history.js";
const id = z.string().uuid();
const chatName = z.string().trim().max(120).optional();
export const inputs = {
  desk_handoff: z.object({
    id,
    source: id,
    action: z.enum(["start", "status", "cancel", "draft"]),
    force: z.boolean().optional(),
    fingerprint: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    summary: z.string().trim().min(1).max(6000).optional(),
    message: z.string().max(2000).optional(),
    name: chatName,
    workspace: z.enum(["shared", "worktree"]).optional(),
    request: id.optional(),
  }),
  desk_history: historyInput,
  desk_fork: z.object({
    id,
    source: id,
    workspace: z.enum(["shared", "worktree"]),
    message: z.string().max(2000),
    name: chatName,
  }),
  desk_chat: z.object({
    id,
    draft: z
      .object({
        cwd: z.string().trim().min(1).max(4096),
        message: z.string().trim().min(1).max(2000),
      })
      .optional(),
  }),
  desk_usage: z.object({
    from: z.number().int().nonnegative(),
    mode: z.enum(["all", "auto", "manual"]),
    taskId: id.optional(),
  }),
  desk_snapshot: z.object({}),
  desk_search: z.object({ query: z.string().max(200) }),
  desk_close: z.object({ id, version: z.number().int().positive() }),
  desk_save: z.object({ task: taskSchema, accepted: z.boolean().optional() }),
  desk_merge: z.object({ source: id, target: id, version: z.number().int() }),
  desk_kind: kindChange,
  desk_settings: settingsSchema,
  desk_summarize: z.object({ id }),
};
export type Method = keyof typeof inputs;
export type Handlers = {
  [K in Method]: (
    args: z.infer<(typeof inputs)[K]>,
  ) => object | Promise<object>;
};
