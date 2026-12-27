import { readFileSync } from "node:fs";

import { homedir } from "node:os";
import { join } from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import { type Handlers, type Method, inputs } from "./api.js";
import {
  readLocalData,
  recentPrimary,
  searchPrimary,
  validPrimary,
} from "../../server/local-data.js";
import { StatusBridge } from "../../server/status-bridge.js";
import type { Thread } from "../../shared/types.js";
import { markRead, readMarks, scopeOf, setMark } from "./session-marks.js";
import { PreviewReader } from "./preview.js";
import { conversationState, groupThreads } from "./status.js";
import { defaultShortcut, shortcutModifiers, type Conversation, type DeskData, type Model, type Settings } from "../model.js";
import { saveWithNames, syncDraftName } from "./rename.js";
import { forkChat } from "./fork.js";
import { newChat } from "./new-chat.js";
import { Store } from "./store.js";
import { capture, CodexExec, SummaryQueue } from "./ai.js";
import { Handoff } from "./handoff.js";
import { handoffDirectory } from "./handoff-file.js";
import { History, readIndex } from "./history.js";
import { QuotaReader } from "./quota.js";
import { week } from "../quota.js";
import {fileURLToPath} from "node:url";
import {UpdateManager} from "./updates.js";
import {running} from "./update-package.js";
import {updatePrefix} from "../updates.js";

import { Recaps } from "./recap.js";
import { recordActivity, deliver, due } from "./daily.js";
import { allows } from "../controls.js";
const home: string = workerData.home;
let chats = new Map<string, Conversation>();
const store: Store = new Store(home, (t) =>
  capture(t, chats, store.settings()).hash,
);
let updater:UpdateManager|undefined;
function updateService(){
 if(!updater){
 const root=fileURLToPath(new URL("../../",import.meta.url)).replace(/\/$/,"");
 updater=new UpdateManager(store.db,running(root,home),root,home);
 }
 return updater;
}
const recaps = new Recaps(store);
let latest: Conversation[] = [];
let loading: Promise<DeskData> | undefined;
let updatedAt = 0,
  dailyBusy = false,
  reportCheck = 0;
function fresh() {
  return (loading ??= snapshot()
    .then((data) => {
      latest = data.chats;
      updatedAt = data.error ? 0 : Date.now();
      return data;
    })
    .finally(() => {
      loading = undefined;
    }));
}
const history = new History(store, home);
const handoff = new Handoff(store, home);
const quota = new QuotaReader(home, store.db);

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
const queue = new SummaryQueue(
  store,
  new CodexExec(),
  () => ({ chats, options: store.settings() }),
  (ids) => new Map(readIndex(home, 0, ids).map((row) => [row.id, row.first])),
);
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
const preview = new PreviewReader(home);
const parents = new Map<string,string>();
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
  const tasks = store.snapshotTasks(),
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
    parents.clear();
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
  const groups = groupThreads(data.threads);
  // Summaries and forks still operate on the actual root thread only.
  chats = new Map(groups.map((t) => [t.id, compact(t)]));
  parents.clear();
  for (const t of groups) {
    for (const side of t.sides ?? []) parents.set(side.id, t.id);
  }
  const marks = readMarks(store.db, groups);
  const canOrganize=allows(store.guard.config,"organize",false)&&!store.guard.inspect().reason
  const results: DeskData["results"] = {};
  for (const t of tasks) {
    const { hash, ready } = capture(t, chats, settings);
    const result = store.result(t.id, hash);
    if (result) results[t.id] = result;
    if (queue.pending(t.id)) results[t.id] = { ...result, state: "等待中" };
    if (
      !canOrganize || !t.auto ||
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
    chats: groups.map((t) => ({
      ...chats.get(t.id)!,
      sides: t.sides?.map(compact),
      mark: marks.get(t.id),
      statusKey: scopeOf(t),
    })),
    live: data.connection.state === "connected",
    error: data.sources.metadataError || problem,
  };
}

const handlers: Handlers = {
  desk_recap: async (a) => {
    if (a.action === "visit" || a.action === "generate") {
      if (loading || Date.now() - updatedAt > 1000) {
        const data = await fresh();
        if (data.error) throw Error("暂时无法核对最新变化，请稍后刷新回顾");
      }
    }
    return recaps.handle(a, latest);
  },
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
  desk_usage: async ({ from, mode, taskId }) => {
    const report = store.usage.report(from, mode, taskId);
    // Add the local breakdown to the unfiltered weekly report. Keep the
    // existing read-only host protocol and older AI usage clients compatible.
    if (taskId || mode !== "all" || from !== week()[0]) return report;
    const ids = store.tasks().flatMap(t => t.links.map(l => l.id));
    try {
      return { ...report, quota: await quota.read(ids) };
    } catch {
      return { ...report, quotaError: "无法读取本机会话统计，请检查 Codex 索引后刷新。" };
    }
  },
  desk_snapshot: async () => {
    const data = await fresh();
    data.guard = store.guard.inspect();
    if (!data.error) {
      recordActivity(
        store.db,
        data.tasks,
        new Map(
          latest.map((c) => [
            c.id,
            Math.max(
              ...[c, ...(c.sides ?? [])].map(
                (x) => Date.parse(x.lastActivity || x.updated) || 0,
              ),
            ),
          ]),
        ),
      );
      if (
        data.settings.ai &&
        due(data.settings.ai, new Date()) &&
        !dailyBusy &&
        Date.now() - reportCheck >= 30000
      ) {
        reportCheck = Date.now();
        dailyBusy = true;
        void deliver(store)
          .catch(() => {})
          .finally(() => {
            dailyBusy = false;
          });
      }
    }
    try {
      data.updates = updateService().status();
    } catch {
      /* update failures must not stop the board */
    }
    return data;
  },
  desk_preview: ({ id, since }) => {
    const parent = parents.get(id);
    if (!chats.has(parent ?? id)) throw Error("请先刷新关联会话");
    return preview.read(id, since, () => bridge.observedTurn(id), parent);
  },
  desk_session: async (args) => {
    if (args.opened) {
      // The native receipt or the menu may have acknowledged this exact mark already.
      if (!args.revision || args.state !== "结束已读") throw Error("无效的阅读回执");
      return { changed: !!markRead(store.db, args.id, args.revision) };
    }
    const data = await readLocalData(home, null, [args.id], true);
    const thread = groupThreads(data.threads).find((t) => t.id === args.id);
    if (!thread || !store.tasks().some((task) => task.links.some((l) => l.id === args.id)))
      throw Error("会话未同步或已解除关联，请刷新看板");
    return setMark(store.db, thread, args);
  },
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
    if(s.model.startsWith(updatePrefix) && s.effort==="low" && s.limit===1 && !s.shortcut)
      return updateService().handle(s.model);
    if (
      s.model &&
      !models.some((m) => m.slug === s.model && m.levels.includes(s.effort))
    )
      throw Error("模型与思考深度不匹配");
    store.configure(s);
    return store.settings();
  },
  desk_summarize: async ({ id }) => {
    if(!allows(store.guard.config,"organize",true))throw Error("任务整理已关闭")
    const paused=store.guard.inspect().reason
    if(paused)throw Error(paused)
    if (!chats.size) await snapshot();
    const t = store.get(id);
    if (!t || t.stage === "done" || !capture(t, chats, store.settings()).ready)
      throw Error("请确认所有关联主会话的最新一轮已结束，并有可读的问答。");
    const request = queue.enqueue(id, true);
    if (!request) throw Error("该任务正在整理，请稍后再试");
    return { queued: true, request };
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
      port.postMessage({ id, value, busy: queue.busy || history.busy || handoff.busy || recaps.busy || dailyBusy });
    } catch (error) {
      port.postMessage({
        id,
        error: error instanceof Error ? error.message : "工作台调用失败",
        busy: queue.busy || history.busy || handoff.busy || recaps.busy || dailyBusy,
      });
    }
  },
);
// 预检只读任务和设置，候选实例尚不监听会话或调度 AI。
store.tasks();
store.settings();
port.postMessage({ ready: true, protocol: 1 });
