import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import {
  McpServer,
  ResourceTemplate,
  ResourceNotFoundError,
} from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { OpenAIExtensions } from "@openai/mcp-extensions/server";
import { z } from "zod";
import {
  recentPrimary,
  searchPrimary,
  validPrimary,
} from "../../server/local-data.js";
import { StatusBridge } from "../../server/status-bridge.js";
import type { Thread } from "../../shared/types.js";
import { conversationState } from "./status.js";
import {
  type Conversation,
  type DeskData,
  type Model,
  settingsSchema,
  kindChange,
  taskSchema,
} from "../model.js";
import { Store } from "./store.js";
import { capture, CodexExec, SummaryQueue } from "./ai.js";
const home = process.env.CODEX_HOME || join(homedir(), ".codex");
const store = new Store(home);
const installTime = statSync(new URL("../../", import.meta.url)).birthtimeMs;
const since = store.baseline(
  installTime > 0 ? Math.min(Date.now(), Math.ceil(installTime)) : Date.now(),
);
let started = false;
let lastScan = since;
const bridge = new StatusBridge({
  home,
  primaryIds: () => store.tasks().flatMap((t) => t.links.map((l) => l.id)),
});
const icon = readFileSync(
  new URL("../../assets/task-desk-mono.svg", import.meta.url),
);
const icons = [
  {
    src: "data:image/svg+xml;base64," + icon.toString("base64"),
    mimeType: "image/svg+xml",
  },
];
const html = readFileSync(new URL("../ui/index.html", import.meta.url), "utf8");
const uri =
  "ui://task-desk/board-" +
  createHash("sha256").update(html).digest("hex").slice(0, 16) +
  ".html";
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
async function snapshot(): Promise<DeskData> {
  let problem = "";
  try {
    const scanTime = Date.now();
    store.ingest(await recentPrimary(home, since, lastScan));
    lastScan = Math.max(since, scanTime - 60000);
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
      settings,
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
    settings,
    kinds,
    progress,
    models,
    results,
    chats: [...chats.values()],
    live: data.connection.state === "connected",
    error: data.sources.metadataError || problem,
  };
}
const meta = { ui: { resourceUri: uri, visibility: ["app" as const] } };
const output = (data: object) => ({
  content: [{ type: "text" as const, text: "任务工作台" }],
  structuredContent: data,
});
const handle = serveStdio(
  () => {
    const server = new McpServer({
      name: "codex-task-desk",
      version: "0.1.18",
      icons,
    });
    new OpenAIExtensions(server);
    const readBoard = async (url: URL) => ({
      contents: [
        {
          uri: url.href,
          mimeType: "text/html;profile=mcp-app",
          text: html,
          _meta: {
            ui: {
              prefersBorder: false,
              csp: { connectDomains: [], resourceDomains: [] },
            },
            "openai/ui": {
              preferredDisplayMode: "fullscreen",
              availableDisplayModes: ["fullscreen", "inline"],
            },
          },
        },
      ],
    });
    const resourceInfo = { mimeType: "text/html;profile=mcp-app" };
    server.registerResource("任务工作台", uri, resourceInfo, readBoard);
    // 已打开的工作台和桌面工具列表可能保留跨版本的资源地址。
    server.registerResource(
      "任务工作台版本兼容入口",
      new ResourceTemplate("ui://task-desk/board-{hash}.html", {
        list: undefined,
      }),
      resourceInfo,
      (url, { hash }) => {
        if (typeof hash !== "string" || !/^[a-f0-9]{16}$/.test(hash))
          throw new ResourceNotFoundError(url.href);
        return readBoard(url);
      },
    );
    for (const entry of ["global", "thread"]) {
      server.registerTool(
        entry === "global" ? "desk_open" : "desk_panel",
        {
          title: "任务工作台",
          icons,
          description: "打开个人任务看板，管理关联会话、验收和持续跟进。",
          inputSchema: z.object({}),
          _meta: {
            ui: {
              resourceUri: uri,
              ...(entry === "thread" ? { visibility: ["app"] } : {}),
            },
            "openai/ui": { entrypoints: [{ type: entry }] },
          },
        },
        async () => output({ opened: true }),
      );
    }
    server.registerTool(
      "desk_usage",
      {
        title: "AI 整理用量",
        _meta: meta,
        inputSchema: z.object({
          from: z.number().int().nonnegative(),
          mode: z.enum(["all", "auto", "manual"]),
          taskId: z.string().uuid().optional(),
        }),
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          openWorldHint: false,
        },
      },
      async ({ from, mode, taskId }) =>
        output(store.usage.report(from, mode, taskId)),
    );
    server.registerTool(
      "desk_snapshot",
      { title: "读取工作台", inputSchema: z.object({}), _meta: meta },
      async () => output(await snapshot()),
    );
    server.registerTool(
      "desk_search",
      {
        title: "查找可关联主会话",
        inputSchema: z.object({ query: z.string().max(200) }),
        _meta: meta,
      },
      async ({ query }) => output({ hits: searchPrimary(home, query) }),
    );
    server.registerTool(
      "desk_close",
      {
        title: "快速关闭任务",
        inputSchema: z.object({
          id: z.string().uuid(),
          version: z.number().int().positive(),
        }),
        _meta: meta,
      },
      async ({ id, version }) => output(store.quickClose(id, version)),
    );
    server.registerTool(
      "desk_save",
      {
        title: "保存任务",
        inputSchema: z.object({
          task: taskSchema,
          accepted: z.boolean().optional(),
        }),
        _meta: meta,
      },
      async ({ task, accepted }) => {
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
        return output(store.save(task, accepted));
      },
    );
    server.registerTool(
      "desk_merge",
      {
        title: "归并关联会话",
        inputSchema: z.object({
          source: z.string().uuid(),
          target: z.string().uuid(),
          version: z.number().int(),
        }),
        _meta: meta,
      },
      async ({ source, target, version }) => {
        store.merge(source, target, version);
        return output({ merged: true });
      },
    );
    server.registerTool(
      "desk_kind",
      { title: "管理任务类型", inputSchema: kindChange, _meta: meta },
      async (change) => output(store.changeKind(change)),
    );
    server.registerTool(
      "desk_settings",
      { title: "保存整理设置", inputSchema: settingsSchema, _meta: meta },
      async (s) => {
        if (
          s.model &&
          !models.some((m) => m.slug === s.model && m.levels.includes(s.effort))
        )
          throw Error("模型与思考深度不匹配");
        store.configure(s);
        return output(s);
      },
    );
    server.registerTool(
      "desk_summarize",
      {
        title: "整理任务",
        inputSchema: z.object({ id: z.string().uuid() }),
        _meta: meta,
      },
      async ({ id }) => {
        const t = store.get(id);
        if (
          !t ||
          t.stage === "done" ||
          !capture(t, chats, store.settings()).ready
        )
          throw Error("请确认所有关联主会话的最新一轮已结束，并有可读的问答。");
        queue.enqueue(id, true);
        return output({ queued: true });
      },
    );
    return server;
  },
  { onerror: () => console.error("Task Desk transport error") },
);
function stop() {
  bridge.stop();
  void handle.close();
}
process.stdin.once("end", stop);
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
