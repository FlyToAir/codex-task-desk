import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { appendFile, cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { conversationState } from "./server/status";
import type { Thread } from "../shared/types";
import { Store } from "./server/store";
import { parseUsage } from "./server/usage";
import { capture, SummaryQueue } from "./server/ai";
import { signals, type Conversation, type DeskData } from "./model";
import {
  recentPrimary,
  searchPrimary,
  validPrimary,
} from "../server/local-data";

test("安装分界、旧对话新发言、侧边会话、归并与重新启动", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "desk-integration-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const db = new DatabaseSync(join(home, "state_5.sqlite"));
  db.exec(
    "CREATE TABLE threads(id TEXT PRIMARY KEY, title TEXT, name TEXT, cwd TEXT, archived INTEGER, source TEXT, thread_source TEXT, agent_role TEXT, attached_thread_parent_id TEXT,created_at_ms INTEGER,updated_at_ms INTEGER,updated_at INTEGER,rollout_path TEXT)",
  );
  // Exercise a fresh installation even if the build directory already existed.
  const plugin = join(home, "plugin");
  await cp(resolve("releases/task-desk/plugins/codex-task-desk"), plugin, {
    recursive: true,
  });
  const now = Date.now() + 1000,
    old = now - 86400000;
  const id = randomUUID(),
    second = randomUUID(),
    side = randomUUID(),
    quiet = randomUUID();
  async function put(
    key: string,
    created: number,
    at: number,
    parent: string | null = null,
    source = "vscode",
  ) {
    const path = join(home, key + ".jsonl");
    const turn_id = randomUUID();
    await writeFile(
      path,
      [
        { type: "task_started", turn_id },
        { type: "user_message", message: "核对索引", turn_id },
        { type: "task_complete", last_agent_message: "差异两笔", turn_id },
      ]
        .map((payload) =>
          JSON.stringify({
            timestamp: new Date(at).toISOString(),
            type: "event_msg",
            payload,
          }),
        )
        .join("\n") + "\n",
    );
    db.prepare(
      "INSERT OR REPLACE INTO threads VALUES(?,?,NULL,'/fixture/demo',0,?,'user',NULL,?,?,?,?,?)",
    ).run(
      key,
      "文档核对",
      source,
      parent,
      created,
      now,
      Math.floor(now / 1000),
      path,
    );
  }
  await put(quiet, old, old);
  await put(side, now, now, quiet);
  await put(randomUUID(), now, now, null, "exec");
  assert.equal(validPrimary(home, [side]), false);
  assert.equal(searchPrimary(home, "文档").length, 1);
  assert.deepEqual(await recentPrimary(home, now - 100), []);
  async function connect() {
    const client = new Client({ name: "desk-test", version: "1" });
    await client.connect(
      new StdioClientTransport({
        command: "/bin/sh",
        args: ["./scripts/start-mcp.sh"],
        cwd: plugin,
        env: { CODEX_HOME: home, PATH: process.env.PATH || "" },
        stderr: "inherit",
      }),
    );
    return client;
  }
  let client = await connect();
  t.after(async () => {
    db.close();
    await client.close();
  });
  async function call(name: string, args: Record<string, unknown> = {}) {
    const result = await client.callTool({
      name: "desk_" + name,
      arguments: args,
    });
    assert.ok(!result.isError, JSON.stringify(result.content));
    return result.structuredContent as any;
  }
  const open = (await client.listTools()).tools.find(
    (v) => v.name === "desk_open",
  )!;
  const uri = (open._meta?.ui as any).resourceUri;
  assert.ok(
    JSON.stringify((await client.readResource({ uri })).contents[0]).includes(
      "任务工作台",
    ),
  );
  const current = (await client.readResource({ uri })).contents[0];
  for (const hash of [
    "73617283b2ba1b0d",
    "61a8d0554633b0e3",
    "0000000000000000",
  ]) {
    const requested = "ui://task-desk/board-" + hash + ".html";
    const restored = (await client.readResource({ uri: requested }))
      .contents[0];
    assert.deepEqual(restored, { ...current, uri: requested });
  }
  await assert.rejects(
    client.readResource({ uri: "ui://task-desk/board-invalid.html" }),
  );
  await call("open");
  assert.equal((await call("usage", { from: 0, mode: "all" })).total.calls, 0);
  assert.equal((await call("snapshot")).tasks.length, 0);
  const { defaults } = await import("./controls");
  const options = (await call("snapshot")).settings;
  await call("settings", {
    ...options,
    ai: { ...defaults, budget: 50000, enabled: false },
  });
  assert.match((await call("snapshot")).guard.reason, /总开关/);
  const initial = await call("recap", { action: "visit" });
  assert.deepEqual(initial.items, []);
  assert.ok(
    (await client.callTool({ name: "desk_summarize", arguments: { id } }))
      .isError,
  );
  await client.close();
  client = await connect();
  const resumedSettings = await call("snapshot");
  assert.equal(resumedSettings.settings.ai.budget, 50000);
  assert.equal(resumedSettings.settings.ai.enabled, false);
  await call("settings", { ...options, ai: defaults });
  await put(id, now, now);
  await put(second, old, now);
  const data: DeskData = await call("snapshot");
  assert.equal(data.tasks.length, 2);
  assert.equal(data.chats.length, 2);
  assert.equal(data.chats[0].reply, "差异两笔");
  assert.equal(data.chats[0].input, "核对索引");
  assert.equal(data.chats[0].state, "已结束");
  const latest = data.chats.find((c) => c.id === id)!;
  const preview = await call("preview", { id });
  assert.equal(preview.data.reply, "差异两笔");
  assert.equal(preview.data.input, "核对索引");
  assert.deepEqual(await call("preview", { id, since: preview.version }), { version: preview.version });
  assert.ok((await client.callTool({ name: "desk_preview", arguments: { id: quiet } })).isError);
  const markArgs = {
    id,
    scope: latest.statusKey,
    state: "执行失败",
    revision: null,
  };
  const saved = await call("session", markArgs);
  const marked = ((await call("snapshot")) as DeskData).chats.find(
    (c) => c.id === id,
  )!;
  assert.deepEqual(marked.mark, saved.mark);
  assert.equal(marked.state, "已结束");
  assert.equal(saved.mark.state, "执行失败");
  assert.ok(
    (
      await client.callTool({
        name: "desk_session",
        arguments: { ...markArgs, state: "无效状态" },
      })
    ).isError,
  );
  const unreadMark = await call("session", {
    ...markArgs, state: "结束未读", revision: saved.mark.revision,
  });
  const opened = {
    ...markArgs, revision: unreadMark.mark.revision, opened: true, state: "结束已读",
  };
  assert.equal((await call("session", opened)).changed, true);
  assert.equal((await call("session", opened)).changed, false);
  const turn_id = randomUUID();
  const log = join(home, id + ".jsonl");
  const append = async (payload: object) => {
    await appendFile(
      log,
      JSON.stringify({
        timestamp: new Date().toISOString(),
        type: "event_msg",
        payload: { ...payload, turn_id },
      }) + "\n",
    );
  };
  async function state() {
    await new Promise((r) => setTimeout(r, 1050));
    const d: DeskData = await call("snapshot");
    return d.chats.find((c) => c.id === id)!.state;
  }
  await append({ type: "task_started" });
  assert.equal(await state(), "执行中");
  const fresh = ((await call("snapshot")) as DeskData).chats.find(
    (c) => c.id === id,
  )!;
  assert.equal(fresh.mark, undefined);
  assert.notEqual(fresh.statusKey, latest.statusKey);
  assert.ok(
    (await client.callTool({ name: "desk_session", arguments: markArgs }))
      .isError,
  );
  await append({
    type: "item_completed",
    item: {
      type: "AgentMessage",
      id: "q",
      questions: [{ title: "请选择验证范围" }],
    },
  });
  assert.equal(await state(), "待用户输入");
  await append({ type: "user_message", message: "仅验证本次改动" });
  assert.equal(await state(), "执行中");
  db.exec(
    "CREATE TABLE thread_read_receipts(thread_id TEXT PRIMARY KEY,first_unread_turn TEXT,last_published_turn TEXT)",
  );
  db.prepare("INSERT INTO thread_read_receipts VALUES(?,?,?)").run(
    id,
    latest.turn,
    latest.turn,
  );
  await append({ type: "task_complete", last_agent_message: "已核对" });
  assert.equal(await state(), "已结束");
  db.prepare(
    "UPDATE thread_read_receipts SET first_unread_turn=?,last_published_turn=?",
  ).run(turn_id, turn_id);
  assert.equal(await state(), "结束未读");
  db.exec("UPDATE thread_read_receipts SET first_unread_turn=NULL");
  assert.equal(await state(), "结束已读");
  const [a, b] = data.tasks;
  assert.equal(data.kinds.items.length, 5);
  const added = await call("kind", {
    version: 0,
    action: "add",
    name: "  技术调研  ",
  });
  const custom = added.items.at(-1);
  assert.equal(custom.name, "技术调研");
  const renamed = await call("kind", {
    version: 1,
    action: "rename",
    id: custom.id,
    name: "调研",
  });
  assert.equal(renamed.items.at(-1).name, "调研");
  assert.ok(
    (
      await client.callTool({
        name: "desk_kind",
        arguments: { version: 2, action: "remove", id: "其他" },
      })
    ).isError,
  );
  assert.ok(
    (
      await client.callTool({
        name: "desk_kind",
        arguments: { version: 2, action: "add", name: " 调研 " },
      })
    ).isError,
  );
  assert.ok(
    (
      await client.callTool({
        name: "desk_kind",
        arguments: { version: 1, action: "add", name: "已过期" },
      })
    ).isError,
  );

  const urgent = { id: randomUUID(), text: "确认回归", done: false, priority: "urgent", due: "2026-10-31" };
  const changed = await call("save", {
    task: { ...a, stage: "follow", note: "周五核对", due: "2026-11-01", todos: [urgent] },
  });
  assert.deepEqual(changed.todos, [urgent]);
  assert.ok(
    (await client.callTool({ name: "desk_save", arguments: { task: a } }))
      .isError,
  );
  assert.ok(
    (
      await client.callTool({
        name: "desk_save",
        arguments: { task: { ...changed, stage: "done" } },
      })
    ).isError,
  );
  const closed = await call("close", {
    id: changed.id,
    version: changed.version,
  });
  assert.deepEqual(closed, {
    ...changed,
    stage: "done",
    version: changed.version + 1,
  });
  assert.ok(
    (
      await client.callTool({
        name: "desk_close",
        arguments: { id: changed.id, version: changed.version },
      })
    ).isError,
  );
  const restored = await call("save", {
    task: { ...changed, version: closed.version },
  });
  assert.equal(restored.stage, "follow");
  assert.equal(restored.due, changed.due);
  await call("merge", { source: b.id, target: a.id, version: b.version });
  const migrated = await call("kind", {
    version: 2,
    action: "remove",
    id: "其他",
    target: custom.id,
  });
  assert.equal(migrated.automatic, custom.id);
  await call("settings", { effort: "medium", model: "", limit: 6 });
  await client.close();
  await put(id, now, now + 6000);
  await put(side, now, now + 7000, id);
  client = await connect();
  const again: DeskData = await call("snapshot");
  assert.equal(again.settings.limit, 6);
  assert.equal(again.kinds.items.at(-1)?.name, "调研");
  assert.ok(again.tasks.every((t) => t.kind === custom.id));
  assert.equal(again.kinds.automatic, custom.id);
  assert.equal(again.tasks.find((t) => t.id === b.id)?.stage, "done");
  assert.equal(again.tasks.length, 2);
  const merged = again.tasks.find((x) => x.id === a.id)!;
  assert.equal(merged.links.length, 2);
  assert.equal(merged.stage, "follow");
  assert.ok(signals(merged, new Map(), "2026-12-03").includes("回看逾期"));
  assert.equal(
    again.chats.some((c) => c.id === side),
    false,
  );
  assert.equal((await call("snapshot")).tasks.length, 2);
});

test("同一会话重复入队、缓存、模型参数和人工别名", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "desk-queue-"));
  const store = new Store(home);
  t.after(async () => {
    store.db.close();
    await rm(home, { recursive: true, force: true });
  });
  const id = randomUUID();
  store.ingest([{ id, title: "核对", project: "demo", at: 100 }]);
  const item = store.save({
    ...store.tasks()[0],
    auto: true,
    links: [{ id, alias: "我的标题" }],
  });
  const c: Conversation = {
    id,
    title: "索引",
    input: "查差异",
    reply: "两笔",
    project: "demo",
    question: "",
    state: "已结束",
    unread: false,
    updated: "",
    turn: "t1",
  };
  const chats = new Map([[id, c]]);
  const options = store.settings();
  let runs = 0;
  const queue = new SummaryQueue(
    store,
    {
      async run(prompt, settings, meter) {
        meter?.({ input: 100, output: 20, cached: 30 });
        assert.equal(settings.effort, "low");
        assert.ok(
          prompt.includes("progressOptions") && prompt.includes("方案中"),
        );
        runs++;
        return {
          progress: "方案中",
          threads: [{ id, title: "AI 标题", summary: "核对" }],
          summary: "汇总",
          suggestions: [],
          completions: [],
        };
      },
    },
    () => ({ chats, options }),
  );
  queue.enqueue(item.id);
  assert.equal(queue.busy, true);
  queue.enqueue(item.id);
  await new Promise((resolve) => setImmediate(resolve));
  queue.enqueue(item.id);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(queue.busy, false);
  assert.equal(runs, 1);
  assert.equal(
    store.result(item.id, capture(item, chats, options).hash)?.stale,
    false,
  );
  assert.equal(store.get(item.id)?.links[0].alias, "我的标题");
  assert.equal(
    store.result(item.id, capture(item, chats, options).hash)?.answer?.progress,
    "方案中",
  );
  store.save({ ...item, progress: "测试中" });
  c.turn = "t2";
  queue.enqueue(item.id);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(runs, 2);
  const manual = store.get(item.id)!;
  assert.equal(manual.progress, "测试中");
  assert.equal(manual.stage, "active");
  const reset = store.save({ ...manual, progress: null });
  assert.equal(reset.progress, null);
  assert.equal(
    store.result(item.id, capture(reset, chats, options).hash)?.answer
      ?.progress,
    "方案中",
  );
  const usage = store.usage.report();
  assert.equal(usage.total.calls, 2);
  assert.equal(usage.total.total, 240);
  assert.equal(usage.threads[0].name, "我的标题");
  assert.equal(usage.threads[0].total, 240);
  assert.equal(store.usage.report(0, "manual").total.calls, 0);
});

test("批量整理按权重守恒，缓存和推理不重复计数，失败缺数独立呈现", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "desk-usage-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const store = new Store(home);
  const usage = store.usage;
  const event = {
    at: 100,
    taskId: "t1",
    title: "文档核对",
    project: "demo",
    manual: false,
    participants: [
      { id: "a", name: "核对", weight: 1 },
      { id: "b", name: "定位", weight: 3 },
    ],
  };
  const tokens = parseUsage(
    [
      "not json",
      JSON.stringify({
        type: "turn.completed",
        usage: {
          input_tokens: 99,
          cached_input_tokens: 23,
          output_tokens: 12,
          reasoning_output_tokens: 5,
        },
      }),
      JSON.stringify({
        type: "turn.completed",
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
    ].join("\n"),
  );
  assert.deepEqual(tokens, { input: 100, output: 13, cached: 23 });
  assert.equal(parseUsage('{"type":"thread.started"}'), null);
  usage.start("a", event);
  usage.finish("a", true, tokens);
  usage.finish("a", true, null);
  usage.start("b", {
    ...event,
    taskId: "t2",
    manual: true,
    at: 200,
    participants: [event.participants[0]],
  });
  usage.finish("b", false, null);
  usage.start("c", { ...event, manual: true, at: 201 });
  usage.finish("c", false, tokens);
  store.db.close();
  const again = new Store(home);
  t.after(() => again.db.close());
  const report = again.usage.report();
  assert.equal(report.total.total, 226);
  assert.equal(report.total.calls, 3);
  assert.equal(report.total.manual, 2);
  assert.equal(report.total.missing, 1);
  assert.equal(report.total.failed, 2);
  assert.equal(report.tasks.length, 2);
  for (const key of ["input", "output", "cached", "total"] as const) {
    assert.equal(
      report.threads.reduce((sum, r) => sum + r[key], 0),
      report.total[key],
    );
    assert.equal(
      report.tasks.reduce((sum, r) => sum + r[key], 0),
      report.total[key],
    );
  }
  assert.equal(report.threads.find((r) => r.id === "a")?.calls, 3);
  assert.equal(report.threads.find((r) => r.id === "b")?.calls, 2);
  assert.equal(again.usage.report(0, "auto").total.calls, 1);
  assert.equal(again.usage.report(150, "manual", "t1").total.calls, 1);
  assert.equal(again.usage.report(202).total.calls, 0);
});

test("按创建顺序倒序，改名、换类型、会话续聊和重启均不重排", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "desk-order-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const store = new Store(home);
  const first = { id: randomUUID(), title: "较早", project: "demo", at: 100 };
  const second = { ...first, id: randomUUID(), title: "较新", at: 200 };
  store.ingest([second, first]);
  const [newer, older] = store.tasks();
  assert.equal(newer.title, "较新");
  const old = store.save({ ...older, title: "改名", kind: "告警处理" });
  store.ingest([{ ...first, at: 500 }]);
  assert.deepEqual(
    store.tasks().map((t) => t.id),
    [newer.id, old.id],
  );
  store.db.close();
  const reopened = new Store(home);
  assert.deepEqual(
    reopened.tasks().map((t) => t.title),
    ["较新", "改名"],
  );
  reopened.db.close();
});

test("卡片新建类型与选用原子提交，旧任务的待办和备注跨重启恢复", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "desk-notes-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const store = new Store(home);
  store.ingest([{ id: randomUUID(), title: "页面核对", project: "demo", at: 1 }]);
  const task = store.tasks()[0];
  const assign = { id: task.id, version: task.version };
  assert.throws(() =>
    store.changeKind({
      version: 0,
      action: "add",
      name: "联调",
      assign: { ...assign, version: 9 },
    }),
  );
  assert.equal(store.kinds().version, 0);
  const next = store.changeKind({
    version: 0,
    action: "add",
    name: "联调",
    assign,
  });
  const linked = store.get(task.id)!;
  assert.equal(linked.kind, next.items.at(-1)?.id);
  assert.equal(linked.version, 2);
  const todo = { id: randomUUID(), text: "确认回归结果", done: false };
  const saved = store.save({
    ...linked,
    note: "周五核对\n等待反馈",
    todos: [todo],
  });
  // An old client can complete or rename a todo without clearing its metadata.
  const scheduled = store.save({
    ...saved,
    todos: [{ ...todo, priority: "high", due: "2026-12-10" }],
  });
  const checked = store.save({ ...scheduled, todos: [{ ...todo, done: true }] });
  assert.deepEqual(checked.todos, [{ ...todo, done: true, priority: "high", due: "2026-12-10" }]);
  assert.throws(() => store.save({ ...checked, todos: [todo, todo] }));
  assert.throws(() => store.save({ ...checked, todos: [{ ...todo, due: "2026-02-30" }] }));
  store.save({ ...checked, todos: undefined, title: "保留待办" });
  store.db.close();
  const again = new Store(home);
  const reopened = again.get(task.id)!;
  assert.deepEqual(reopened.todos, checked.todos);
  assert.equal(again.get(task.id)?.note, saved.note);
  const cleared = again.save({ ...reopened, todos: [{ ...todo, priority: "normal", due: "" }] });
  assert.deepEqual(cleared.todos, [{ ...todo, priority: "normal", due: "" }]);
  assert.deepEqual(again.save({ ...cleared, todos: [] }).todos, []);
  again.db.close();
});

test("任务状态支持自定义、迁移和清除，且与看板列和类型独立", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "desk-progress-"));
  const store = new Store(home);
  t.after(async () => {
    store.db.close();
    await rm(home, { recursive: true, force: true });
  });
  store.ingest([{ id: randomUUID(), title: "索引核对", project: "demo", at: 1 }]);
  const initial = store.tasks()[0];
  assert.deepEqual(
    store.kinds("progress").items.map(({ name }) => name),
    ["方案中", "开发中", "测试中", "待发布", "待切流", "切流中", "已发布", "已完成"],
  );
  const finished = store.save({ ...initial, progress: "已完成" });
  assert.equal(finished.stage, initial.stage);
  const pool = store.changeKind({
    field: "progress",
    action: "add",
    version: 0,
    name: "等作者回复",
    assign: { id: initial.id, version: finished.version },
  });
  const id = pool.items.at(-1)!.id;
  assert.equal(store.tasks()[0].progress, id);
  assert.equal(store.tasks()[0].kind, initial.kind);
  assert.equal(store.kinds().version, 0);
  store.changeKind({
    field: "progress",
    action: "rename",
    version: 1,
    id,
    name: "等待作者",
  });
  assert.equal(store.kinds("progress").items.at(-1)?.name, "等待作者");
  assert.throws(() =>
    store.changeKind({ field: "progress", action: "remove", version: 2, id }),
  );
  store.changeKind({
    field: "progress",
    action: "remove",
    version: 2,
    id,
    target: "待发布",
  });
  const task = store.tasks()[0];
  assert.equal(task.progress, "待发布");
  assert.throws(() => store.save({ ...task, progress: id }));
  assert.equal(store.save({ ...task, progress: null }).progress, null);
});

test("旧任务状态和自定义名称随升级保留，删除预置项后保持删除", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "desk-status-compat-"));
  const store = new Store(home);
  t.after(async () => {
    store.db.close();
    await rm(home, { recursive: true, force: true });
  });
  store.ingest([{ id: randomUUID(), title: "旧任务", project: "示例", at: 1 }]);
  const task = store.tasks()[0];
  store.db.prepare("UPDATE tasks SET body=? WHERE id=?")
    .run(JSON.stringify({ ...task, progress: "方案设计" }), task.id);
  assert.equal(store.kinds("progress").items.find((item) => item.id === "方案设计")?.name, "方案设计");
  const legacy = { version: 4, automatic: "", items: [
    { id: "方案设计", name: "整理方案" },
    { id: "custom", name: "等待评审" },
  ] };
  store.db.prepare("INSERT INTO preferences VALUES('progress',?)")
    .run(JSON.stringify(legacy));
  const options = store.kinds("progress");
  assert.deepEqual(options.items.slice(0, 2), legacy.items);
  assert(options.items.some((item) => item.id === "待切流"));
  store.changeKind({ field: "progress", action: "remove", version: options.version, id: "待切流" });
  assert(!store.kinds("progress").items.some((item) => item.id === "待切流"));
  assert.equal(store.get(task.id)?.progress, "方案设计");
});

test("状态颜色持久化，改名保留颜色并支持恢复默认", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "desk-status-color-"));
  const store = new Store(home);
  t.after(async () => {
    store.db.close();
    await rm(home, { recursive: true, force: true });
  });
  store.ingest([{ id: randomUUID(), title: "颜色验证", project: "示例", at: 1 }]);
  const saved = store.save({ ...store.tasks()[0], progress: "开发中" });
  const task = store.get(saved.id)!;
  const color = { field: "progress", action: "color", id: "开发中" } as const;
  assert.throws(() => store.changeKind({ ...color, version: 0, color: "url(test)" }));
  assert.throws(() => store.changeKind({ ...color, field: "kind", version: 0, color: "#AB2D5F" }));
  store.changeKind({ ...color, version: 0, color: "#AB2D5F" });
  assert.throws(() => store.changeKind({ ...color, version: 0, color: null }));
  store.changeKind({ field: "progress", action: "rename", version: 1, id: "开发中", name: "编码中" });
  const reopened = new Store(home);
  try {
    assert.deepEqual(
      reopened.kinds("progress").items.find(({ id }) => id === "开发中"),
      { id: "开发中", name: "编码中", color: "#ab2d5f" },
    );
    reopened.changeKind({ ...color, version: 2, color: null });
    assert.deepEqual(
      reopened.kinds("progress").items.find(({ id }) => id === "开发中"),
      { id: "开发中", name: "编码中" },
    );
    assert.deepEqual(reopened.get(task.id), task);
  } finally {
    reopened.db.close();
  }
});

test("实时状态优先，运行、待回复、待确认与异常独立于阅读标记", () => {
  const t = {
    fresh: true,
    unread: true,
    runtime: { type: "active" },
    turnUsage: { status: "completed" },
  } as Thread;
  assert.equal(conversationState(t), "执行中");
  t.runtime = { type: "active", activeFlags: ["waitingOnUserInput"] };
  assert.equal(conversationState(t), "待用户输入");
  t.runtime.activeFlags = ["waitingOnApproval"];
  assert.equal(conversationState(t), "待操作确认");
  t.runtime = { type: "systemError" };
  assert.equal(conversationState(t), "执行失败");
  t.fresh = false;
  t.turnUsage!.status = "interrupted";
  assert.equal(conversationState(t), "已中断");
  t.turnUsage!.status = "inProgress";
  t.turnUsage!.updatedAt = "2020-01-01T00:00:00Z";
  assert.equal(conversationState(t), "状态未知");
  t.turnUsage = null;
  assert.equal(conversationState(t), "状态未知");
});

test("整理仅给建议，过滤重复、已完成和忽略项，核对原话后才提示完成", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "desk-suggestions-"));
  const store = new Store(home);
  t.after(async () => {
    store.db.close();
    await rm(home, { recursive: true, force: true });
  });
  const id = randomUUID();
  store.ingest([{ id, title: "页面", at: 1, project: "索引" }]);
  const todo = { id: randomUUID(), text: "核对记录", done: false };
  const other = { id: randomUUID(), text: "复查页面", done: false };
  const task = store.save({
    ...store.tasks()[0],
    auto: true,
    note: "只核对测试页",
    todos: [todo, other, { id: randomUUID(), text: "提交修复", done: true }],
    ignoredSuggestions: ["通知作者"],
  });
  const chat: Conversation = {
    id,
    title: "索引",
    input: "核对",
    reply: "两条记录已核对",
    project: "索引",
    state: "结束已读",
    updated: "",
    unread: false,
    turn: "t1",
    question: "",
  };
  const chats = new Map([[id, chat]]);
  const options = store.settings();
  let runs = 0;
  const queue = new SummaryQueue(
    store,
    {
      async run(prompt) {
        runs++;
        assert.ok(
          prompt.includes("只核对测试页") &&
            prompt.includes("通知作者") &&
            prompt.includes("提交修复"),
        );
        return {
          summary: "已核对",
          progress: null,
          threads: [{ id, title: "核对", summary: "核对" }],
          suggestions: [
            ...[
              "核对记录",
              "提交修复",
              "通知作者",
              "补充测试",
              "补充测试。",
            ].map((text) => ({ text, threadId: id })),
            { text: "无来源", threadId: "other" },
          ],
          completions: [
            { todoId: todo.id, threadId: id, evidence: chat.reply },
            { todoId: other.id, threadId: id, evidence: "并不存在" },
          ],
        };
      },
    },
    () => ({ chats, options }),
  );
  queue.enqueue(task.id);
  await new Promise((r) => setImmediate(r));
  const read = () =>
    store.result(task.id, capture(task, chats, options).hash)?.answer;
  assert.deepEqual(read()?.suggestions, [{ text: "补充测试", threadId: id }]);
  assert.equal(read()?.completions?.length, 1);
  assert.deepEqual(store.get(task.id)?.todos, task.todos);
  const edited = store.save({
    ...task,
    ignoredSuggestions: ["通知作者", "补充测试"],
    keptOpen: [{ todoId: todo.id, threadId: id, turn: "t1" }],
  });
  queue.enqueue(task.id);
  await new Promise((r) => setImmediate(r));
  assert.equal(runs, 1);
  queue.enqueue(task.id, true);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(read()?.suggestions, []);
  assert.deepEqual(read()?.completions, []);
  assert.equal(store.get(task.id)?.version, edited.version);
  chat.turn = "t2";
  queue.enqueue(task.id);
  await new Promise((r) => setImmediate(r));
  assert.equal(read()?.completions?.length, 1);
});

test("工单编号由本地规则生成链接，保留标题和未配置编号", async () => {
  const { ticketTitle, ticketLink } = await import("./ticket");
  const rules = {
    DEMO: { label: "Jira", template: "https://jira.example.org/browse/{id}" },
    numeric: {
      label: "需求",
      template: "https://example.org/requests/{id}",
    },
  };
  assert.deepEqual(ticketTitle("Demo-1234 · 测试"), {
    id: "Demo-1234",
    subject: "测试",
  });
  assert.equal(
    ticketLink("Demo-1234", rules)?.url,
    "https://jira.example.org/browse/DEMO-1234",
  );
  assert.equal(
    ticketLink("123456", rules)?.url,
    "https://example.org/requests/123456",
  );
  assert.equal(ticketLink("BUG-1234", rules), undefined);
  assert.equal(ticketLink("DEMO-1234"), undefined);
  assert.equal(ticketTitle("统计 2026 年的数据"), undefined);
  assert.equal(
    ticketLink("1234", {
      numeric: { label: "错误配置", template: "javascript:{id}" },
    }),
    undefined,
  );
});

test("需求来源可从旧标题推断、手动切换、清除并跨重启保存", async (t) => {
  const { sourceOf, sourceNumber } = await import("./ticket");
  const home = await mkdtemp(join(tmpdir(), "desk-source-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const db = new Store(home);
  db.ingest([
    { id: randomUUID(), title: "123456 · 演示任务", project: "示例", at: 1 },
  ]);
  const task = db.tasks()[0];
  assert.deepEqual(sourceOf(task), { platform: "requirement", id: "123456" });
  const jira = { platform: "jira" as const, id: sourceNumber("demo-1234") };
  const changed = db.save({ ...task, title: "演示任务", source: jira });
  assert.equal(jira.id, "DEMO-1234");
  assert.throws(() =>
    db.save({ ...changed, source: { platform: "requirement", id: jira.id } }),
  );
  db.db.close();
  const reopened = new Store(home);
  assert.deepEqual(sourceOf(reopened.tasks()[0]), jira);
  const empty = reopened.save({
    ...changed,
    source: null,
    title: "123456 · 演示任务",
  });
  assert.equal(sourceOf(empty), null);
  reopened.db.close();
});
