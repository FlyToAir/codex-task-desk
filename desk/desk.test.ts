import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { appendFile, mkdtemp, rm, writeFile } from "node:fs/promises";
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
      "订单核对",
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
  assert.equal(searchPrimary(home, "订单").length, 1);
  assert.deepEqual(await recentPrimary(home, now - 100), []);
  const plugin = resolve("releases/task-desk/plugins/codex-task-desk");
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
  await put(id, now, now);
  await put(second, old, now);
  const data: DeskData = await call("snapshot");
  assert.equal(data.tasks.length, 2);
  assert.equal(data.chats.length, 2);
  assert.equal(data.chats[0].reply, "差异两笔");
  assert.equal(data.chats[0].input, "核对索引");
  assert.equal(data.chats[0].state, "已结束");
  const latest = data.chats.find((c) => c.id === id)!;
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

  const changed = await call("save", {
    task: { ...a, stage: "follow", note: "周五核对", due: "2026-11-01" },
  });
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
          prompt.includes("progressOptions") && prompt.includes("已定位"),
        );
        runs++;
        return {
          progress: "已定位",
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
    "已定位",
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
    "已定位",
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
    title: "订单核对",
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
  const checked = store.save({ ...saved, todos: [{ ...todo, done: true }] });
  assert.throws(() => store.save({ ...checked, todos: [todo, todo] }));
  store.save({ ...checked, todos: undefined, title: "保留待办" });
  store.db.close();
  const again = new Store(home);
  assert.deepEqual(again.get(task.id)?.todos, [{ ...todo, done: true }]);
  assert.equal(again.get(task.id)?.note, saved.note);
  assert.deepEqual(again.save({ ...again.get(task.id)!, todos: [] }).todos, []);
  again.db.close();
});

test("进展池独立于类型，支持从卡片新增、改名、迁移和恢复 AI", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "desk-progress-"));
  const store = new Store(home);
  t.after(async () => {
    store.db.close();
    await rm(home, { recursive: true, force: true });
  });
  store.ingest([{ id: randomUUID(), title: "索引核对", project: "demo", at: 1 }]);
  const initial = store.tasks()[0];
  const pool = store.changeKind({
    field: "progress",
    action: "add",
    version: 0,
    name: "等用户回复",
    assign: { id: initial.id, version: initial.version },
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
    name: "等待用户",
  });
  assert.equal(store.kinds("progress").items.at(-1)?.name, "等待用户");
  assert.throws(() =>
    store.changeKind({ field: "progress", action: "remove", version: 2, id }),
  );
  store.changeKind({
    field: "progress",
    action: "remove",
    version: 2,
    id,
    target: "待确认",
  });
  const task = store.tasks()[0];
  assert.equal(task.progress, "待确认");
  assert.throws(() => store.save({ ...task, progress: id }));
  assert.equal(store.save({ ...task, progress: null }).progress, null);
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
  const todo = { id: randomUUID(), text: "核对流水", done: false };
  const other = { id: randomUUID(), text: "复查页面", done: false };
  const task = store.save({
    ...store.tasks()[0],
    auto: true,
    note: "只核对测试店",
    todos: [todo, other, { id: randomUUID(), text: "提交修复", done: true }],
    ignoredSuggestions: ["通知用户"],
  });
  const chat: Conversation = {
    id,
    title: "索引",
    input: "核对",
    reply: "两笔流水已核对",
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
          prompt.includes("只核对测试店") &&
            prompt.includes("通知用户") &&
            prompt.includes("提交修复"),
        );
        return {
          summary: "已核对",
          progress: null,
          threads: [{ id, title: "核对", summary: "核对" }],
          suggestions: [
            ...[
              "核对流水",
              "提交修复",
              "通知用户",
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
    ignoredSuggestions: ["通知用户", "补充测试"],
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
