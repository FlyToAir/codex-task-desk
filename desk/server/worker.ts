import { readFileSync } from "node:fs";

import { homedir } from "node:os";
import { join } from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import { type Handlers, type Method, inputs } from "./api.js";
import {
  recentPrimary,
  searchPrimary,
  validPrimary,
} from "../../server/local-data.js";
import { StatusBridge } from "../../server/status-bridge.js";
import type { Thread } from "../../shared/types.js";
import { conversationState } from "./status.js";
import { defaultShortcut, shortcutModifiers, type Conversation, type DeskData, type Model, type Settings } from "../model.js";
import { saveWithNames, syncDraftName } from "./rename.js";
import { forkChat } from "./fork.js";
import { newChat } from "./new-chat.js";
import { Store } from "./store.js";
import { capture, CodexExec, SummaryQueue } from "./ai.js";
import { Handoff } from "./handoff.js";
import { handoffDirectory } from "./handoff-file.js";
import { History } from "./history.js";
const home: string = workerData.home;
const store = new Store(home);
const history = new History(store, home);
const handoff = new Handoff(store, home);

function readTicketRules() {
  try {
    return JSON.parse(
      readFileSync(join(home, "task-desk", "ticket-links.json"), "utf8"),
    );
  } catch {
    return undefined;
  }
}
const ticketRules = readTicketRules();
const since = store.baseline(workerData.installedAt);
let started = false;
let lastScan = since;
const bridge = new StatusBridge({
  home,
  primaryIds: () => store.tasks().flatMap((t) => t.links.map((l) => l.id)),
});
function catalog(): Model[] {
  try {
    const { models } = JSON.parse(
      readFileSync(join(home, "models_cache.json"), "utf8"),
    );
    return models
      .filter((m: any) => m.visibility === "list")
      .map((m: any) => ({
        slug: m.slug,
        levels: m.supported_reasoning_levels.map((l: any) => l.effort),
      }));
  } catch {
    return [];
  }
}
const models = catalog();
let chats = new Map<string, Conversation>();
const queue = new SummaryQueue(store, new CodexExec(), () => ({
  chats,
  options: store.settings(),
}));
function compact(t: Thread): Conversation {
  const turn = t.turnUsage;
  const state = conversationState(t);
  return {
    id: t.id,
    title: t.title,
    updated: t.lastUserMessageAt || t.updatedAt,
    lastActivity: turn?.updatedAt || t.lastUserMessageAt || t.updatedAt,
    cwd: t.cwd,
    project: t.project,
    input: turn?.userInput?.slice(0, 1800) || "",
    reply: t.latestReply || "",
    question: t.waitingQuestion || "",
    state,
    turn: turn?.id || "",
    unread: t.unread,
  };
}
const pending = new Map<string, { hash: string; since: number }>();
function shortcutStatus(settings: Settings): DeskData["shortcutStatus"] {
  try {
    const path = join(homedir(), "Library/Application Support/Task Desk Menu/status.json");
    const status = JSON.parse(readFileSync(path, "utf8"));
    if (!Number.isSafeInteger(status.pid) || status.pid <= 0) return "offline";
    process.kill(status.pid, 0);
    if (typeof status.shortcutLabel !== "string") return "upgrade";
    if (typeof status.shortcutCheckedAt !== "number" ||
        Math.abs(Date.now() / 1000 - status.shortcutCheckedAt) > 45) return "offline";
    const shortcut = settings.shortcut ?? defaultShortcut;
    const label = shortcutModifiers[shortcut.modifiers] + shortcut.key;
    if (shortcut.enabled && status.shortcutLabel === label && status.shortcutError)
      return "conflict";
    return "ready";
  } catch {
    return "offline";
  }
}

async function snapshot(): Promise<DeskData> {
  let problem = "";
  try {
    if (!started && history.welcome() && store.tasks().length)
      history.dismiss();
    const scanTime = Date.now();
    if (store.ingest(await recentPrimary(home, since, lastScan)) !== false)
      lastScan = Math.max(since, scanTime - 60000);
    void syncDraftName(store, home).catch(() => {});
  } catch {
    problem = "无法同步新增主会话，请检查本地 Codex 索引版本。";
  }
  const tasks = store.tasks(),
    kinds = store.kinds(),
    progress = store.kinds("progress"),
    settings = store.settings();
  const ids = tasks
    .filter((t) => t.stage !== "done")
    .flatMap((t) => t.links.map((l) => l.id));
  const observed = [...new Set(ids)].slice(0, 200);
  if (!tasks.some((t) => t.links.length)) {
    if (started) {
      bridge.stop();
      started = false;
    }
    chats.clear();
    pending.clear();
    return {
      tasks,
      welcome: history.welcome(),
      ticketRules,
      settings,
      shortcutStatus: shortcutStatus(settings),
      kinds,
      progress,
      models,
      results: {},
      chats: [],
      live: false,
      error: problem,
    };
  }
  if (!started) {
    bridge.start();
    started = true;
  }
  const data = await bridge.snapshot(null, observed);
  chats = new Map(
    data.threads
      .filter((c) => c.kind === "user")
      .map((t) => [t.id, compact(t)]),
  );
  const results: DeskData["results"] = {};
  for (const t of tasks) {
    const { hash, ready } = capture(t, chats, settings);
    const result = store.result(t.id, hash);
    if (result) results[t.id] = result;
    if (queue.pending(t.id)) results[t.id] = { ...result, state: "等待中" };
    if (
      !t.auto ||
      t.stage === "done" ||
      !ready ||
      result?.state === "失败" ||
      result?.state === "整理中" ||
      (result && !result.stale)
    ) {
      pending.delete(t.id);
      continue;
    }
    const last = pending.get(t.id);
    if (!last || last.hash !== hash)
      pending.set(t.id, { hash, since: Date.now() });
    else if (Date.now() - last.since >= 30000) {
      queue.enqueue(t.id);
      pending.delete(t.id);
    }
  }
  return {
    tasks,
    welcome: history.welcome(),
    ticketRules,
    settings,
    shortcutStatus: shortcutStatus(settings),
    kinds,
    progress,
    models,
    results,
    chats: [...chats.values()],
    live: data.connection.state === "connected",
    error: data.sources.metadataError || problem,
  };
}

const handlers: Handlers = {
  desk_handoff: async (args) => {
    if (args.action === "status") return {
      ...handoff.status(args.id, args.source),
      filesDirectory: handoffDirectory(home),
    };
    if (args.action === "start") return handoff.start(args.id, args.source, args.force);
    if (args.action === "cancel") {
      if (!args.request) throw Error("缺少生成请求 ID");
      return handoff.cancel(args.id, args.source, args.request);
    }
    const { fingerprint, summary, message, workspace, request, name } = args;
    if (!fingerprint || !summary || message === undefined || !workspace || !request) throw Error("缺少摘要草稿参数");
    return handoff.draft({ id: args.id, source: args.source, fingerprint, summary, message, workspace, request, name: name || undefined });
  },
  desk_history: (args) => history.handle(args),
  desk_fork: (args) => forkChat(store, home, args),
  desk_chat: ({ id, draft }) => newChat(store, home, id, draft),
  desk_usage: ({ from, mode, taskId }) =>
    store.usage.report(from, mode, taskId),
  desk_snapshot: snapshot,
  desk_search: ({ query }) => ({ hits: searchPrimary(home, query) }),
  desk_close: ({ id, version }) => store.quickClose(id, version),
  desk_save: ({ task, accepted }) => {
    const previous = store.get(task.id);
    const added = task.links.filter(
      (l) => !previous?.links.some((p) => p.id === l.id),
    );
    if (
      added.length &&
      !validPrimary(
        home,
        added.map((l) => l.id),
      )
    )
      throw Error("请选择可用的主会话");
    return saveWithNames(store, home, task, accepted);
  },
  desk_merge: ({ source, target, version }) => {
    store.merge(source, target, version);
    return { merged: true };
  },
  desk_kind: (change) => store.changeKind(change),
  desk_settings: (s) => {
    if (
      s.model &&
      !models.some((m) => m.slug === s.model && m.levels.includes(s.effort))
    )
      throw Error("模型与思考深度不匹配");
    store.configure(s);
    return store.settings();
  },
  desk_summarize: async ({ id }) => {
    if (!chats.size) await snapshot();
    const t = store.get(id);
    if (!t || t.stage === "done" || !capture(t, chats, store.settings()).ready)
      throw Error("请确认所有关联主会话的最新一轮已结束，并有可读的问答。");
    queue.enqueue(id, true);
    return { queued: true };
  },
};
const port = parentPort!;
port.on(
  "message",
  async (
    message: { pause: true } | { id: number; name: Method; args: unknown },
  ) => {
    if ("pause" in message) {
      if (started) bridge.stop();
      started = false;
      pending.clear();
      return;
    }
    const { id, name, args } = message;
    try {
      const handler = handlers[name] as (
        input: unknown,
      ) => Promise<object> | object;
      const value = await handler(inputs[name].parse(args));
      port.postMessage({ id, value, busy: queue.busy || history.busy || handoff.busy });
    } catch (error) {
      port.postMessage({
        id,
        error: error instanceof Error ? error.message : "工作台调用失败",
        busy: queue.busy || history.busy || handoff.busy,
      });
    }
  },
);
// 预检只读任务和设置，候选实例尚不监听会话或调度 AI。
store.tasks();
store.settings();
port.postMessage({ ready: true, protocol: 1 });
