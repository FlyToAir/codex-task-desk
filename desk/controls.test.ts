import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { Store } from "./server/store";
import { Guardrail, Paused } from "./server/guard";
import { features, defaults, type Controls, type Feature } from "./controls";
import { brief, deliver, due } from "./server/daily";
import { Recaps, items } from "./server/recap";
import type { Conversation, Task } from "./model";
import type { Snapshot } from "./quota";
import type { runStructured } from "./server/ai";

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "desk-budget-")),
    s = new Store(home);
  t.after(() => {
    s.db.close();
    rmSync(home, { recursive: true, force: true });
  });
  const set = (patch: Partial<Controls>) =>
    s.configure({ ...s.settings(), ai: { ...s.guard.config, ...patch } });
  const task: Task = {
    id: randomUUID(),
    title: "切换目录",
    stage: "active",
    auto: false,
    project: "演示",
    version: 1,
    goal: "",
    note: "",
    kind: "feature",
    due: "",
    block: "",
    links: [{ id: randomUUID(), alias: "" }],
  };
  const seed = () =>
    s.db
      .prepare("INSERT INTO tasks VALUES(?,?,?)")
      .run(task.id, JSON.stringify(task), Date.now());
  const event = {
    at: Date.now(),
    taskId: task.id,
    title: task.title,
    project: "test",
    manual: true,
    participants: [],
  };
  const chat: Conversation = {
    id: task.links[0].id,
    title: "界面操作",
    updated: new Date().toISOString(),
    input: "",
    reply: "请进行验证",
    question: "",
    state: "结束未读",
    project: "演示",
    turn: randomUUID(),
    unread: true,
  };
  return { home, s, set, task, seed, event, chat };
}
const cost = { input: 80, cached: 40, output: 20 };
test("预算达到边界同时阻止全部入口，手动不可绕过，零点恢复", async (t) => {
  const { s, set, event } = fixture(t);
  set({ morning: "auto", away: "auto", daily: true, budget: 100 });
  await s.guard.begin("a", "organize", event);
  s.usage.finish("a", false, cost);
  assert.equal(s.guard.status().used, 100);
  for (const f of Object.keys(features) as Feature[])
    for (const manual of [true, false])
      await assert.rejects(
        s.guard.begin(randomUUID(), f, { ...event, manual }),
        /预算/,
      );
  assert.equal(s.usage.report().total.calls, 1);
  assert.equal(s.guard.status(new Date().setHours(24, 0, 0, 0)).used, 0);
  set({ budget: 101 });
  await s.guard.begin("b", "history", event);
  s.usage.finish("b", true, null);
  assert.equal(s.guard.status().missing, 1);
});
test("手动阈值检查全部额度窗口，等于时允许，低于或读不到时暂停", async (t) => {
  const { s, set, event, home } = fixture(t);
  let sample: Snapshot | null = null;
  const gate = new Guardrail(s, home, async () => sample);
  set({ reserve: 20 });
  await assert.rejects(gate.begin("none", "history", event), /核实/);
  sample = {
    at: Date.now(),
    windows: [
      { minutes: 300, used: 0, reset: null },
      { minutes: 10080, used: 81, reset: Date.now() + 10000 },
    ],
  };
  await assert.rejects(gate.begin("low", "history", event), /低于/);
  sample.windows[1].used = 80;
  await gate.begin("ok", "history", event);
  s.usage.finish("ok", true, cost);
  set({ enabled: false });
  await assert.rejects(gate.begin("disabled", "history", event), Paused);
  set({ enabled: true, history: false });
  await assert.rejects(gate.begin("off", "history", event), Paused);
  assert.equal(s.guard.config.reserve, 20);
});
test("两个连接竞争预算，第二次调用等待结算并再次检查", async (t) => {
  const { s, set, event, home } = fixture(t),
    other = new Store(home);
  t.after(() => other.db.close());
  set({ budget: 50 });
  await s.guard.begin("one", "organize", event);
  const blocked = assert.rejects(
    other.guard.begin("two", "handoff", event),
    /预算/,
  );
  await wait(25);
  assert.equal(other.usage.report().total.calls, 1);
  s.usage.finish("one", true, cost);
  await blocked;
});
test("旧用量按既有来源分类，缓存包含在输入，任务与功能合计一致", async (t) => {
  const { s, event } = fixture(t);
  s.usage.start("old", {
    ...event,
    participants: [{ id: "a", name: "交接摘要 · 快速摘要", weight: 10 }],
  });
  s.usage.finish("old", true, cost);
  await s.guard.begin("new", "morning", { ...event, title: "同任务回顾" });
  s.usage.finish("new", true, cost);
  const r = s.usage.report();
  assert.equal(r.tasks[0].total, 200);
  assert.deepEqual(r.functions.map((x) => x.id).sort(), ["handoff", "morning"]);
  assert.equal(
    r.functions.reduce((sum, x) => sum + x.total, 0),
    r.total.total,
  );
  assert.equal(r.total.cached, 80);
});
test("首次安装不刷屏，侧聊独立定位，查看不改未读，同一内容复用", async (t) => {
  const { s, seed, chat } = fixture(t);
  seed();
  const provider = (async () => ({
    rows: [{ index: 0, summary: "核对目录" }],
  })) as unknown as typeof runStructured;
  const r = new Recaps(s, provider),
    now = Date.now();
  assert.equal(r.visit([chat], now - 3600000).items.length, 0);
  const side = {
    ...chat,
    id: randomUUID(),
    state: "待操作确认" as const,
    question: "是否继续？",
    reply: "旧的回复",
  };
  chat.sides = [side];
  const v = r.visit([chat], now);
  assert.equal(v.items[0].thread, side.id);
  assert.equal(v.items[0].text, side.question);
  assert.equal(v.compact, false);
  r.handle({ action: "generate", at: v.at, keys: [v.items[0].key] }, [chat]);
  await wait(10);
  assert.equal(v.items[0].summary, "核对目录");
  assert.equal(s.usage.report().total.calls, 1);
  assert.equal(r.visit([chat], now + 5).items[0].summary, "核对目录");
  r.handle({ action: "seen", at: now + 5 }, [chat]);
  assert.equal(r.visit([chat], now + 10).items.length, 0);
  assert.equal(chat.unread, true);
  const next = items(
    s.tasks(),
    [{ ...chat, sides: [{ ...side, question: "新问题" }] }],
    now + 15,
  );
  assert.notEqual(next[0].key, v.items[0].key);
});
test("日报以真实事件去重，重开保留且归并独立，编辑不冒充关闭", (t) => {
  const { s, task, seed } = fixture(t);
  seed();
  const update = () =>
    s.db
      .prepare("UPDATE tasks SET body=? WHERE id=?")
      .run(JSON.stringify(task), task.id);
  task.stage = "done";
  update();
  task.stage = "review";
  update();
  const now = new Date();
  let b = brief(s, now, Date.now() + 200);
  assert.equal(b.closed.length, 0);
  assert.equal(b.reopened.length, 1);
  task.stage = "done";
  update();
  task.note = "编辑";
  update();
  b = brief(s, now, Date.now() + 200);
  assert.equal(b.closed.length, 1);
  task.stage = "active";
  update();
  const other = { ...task, id: randomUUID(), links: [] };
  s.db
    .prepare("INSERT INTO tasks VALUES(?,?,?)")
    .run(other.id, JSON.stringify(other), Date.now());
  s.merge(task.id, other.id, task.version);
  b = brief(s, now, Date.now() + 200);
  assert.equal(b.merged.length, 1);
  assert.equal(b.closed.length, 0);
});
test("日报默认不发送、同日幂等，预算暂停仍投递基础私信", async (t) => {
  const { s, set, seed, event } = fixture(t);
  seed();
  const now = new Date(Date.now() + 15),
    time = [now.getHours(), now.getMinutes()]
      .map((n) => String(n).padStart(2, "0"))
      .join(":");
  const messages: string[] = [];
  const post = async (to: string, text: string) => {
    messages.push(text);
  };
  await deliver(s, now, post);
  assert.equal(messages.length, 0);
  set({
    daily: true,
    send: true,
    recipient: "ou_test123456",
    details: true,
    weekdays: false,
    time,
    budget: 10,
  });
  s.usage.start("a", event);
  s.usage.finish("a", true, cost);
  await Promise.all([deliver(s, now, post), deliver(s, now, post)]);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /切换目录/);
  assert.doesNotMatch(messages[0], /AI 回顾/);
  assert.equal(s.usage.report().total.calls, 1);
  assert.equal(
    due(
      {
        ...defaults,
        send: true,
        recipient: "ou_test123456",
        time: "18:00",
        weekdays: false,
      },
      new Date(2026, 11, 25, 19),
    ),
    false,
  );
});
test("仅数字模式不传任务名也不调用模型", async (t) => {
  const { s, set, seed } = fixture(t);
  seed();
  const now = new Date(Date.now() + 10);
  set({
    send: true,
    daily: true,
    recipient: "ou_test123456",
    time: now.toTimeString().slice(0, 5),
    weekdays: false,
  });
  let result = "";
  await deliver(s, now, async (_, body) => {
    result = body;
  });
  assert.ok(result);
  assert.doesNotMatch(result, /切换目录/);
  assert.equal(s.usage.report().total.calls, 0);
});

test("日报模型失败仍按已知用量入账，投递超时不能再次发送", async (t) => {
  const { s, set, seed } = fixture(t);
  seed();
  const now = new Date(Date.now() + 5);
  set({
    daily: true,
    details: true,
    send: true,
    recipient: "ou_test123456",
    time: now.toTimeString().slice(0, 5),
    weekdays: false,
  });
  let calls = 0,
    text = "";
  const post = async (_: string, message: string) => {
    calls++;
    text = message;
    throw Error("超时");
  };
  const model = (async (
    _: unknown,
    _p: string,
    _s: unknown,
    meter: (x: typeof cost) => void,
  ) => {
    meter(cost);
    throw Error("测试失败");
  }) as typeof runStructured;
  await Promise.all([
    deliver(s, now, post, model),
    deliver(s, now, post, model),
  ]);
  await deliver(s, now, post, model);
  assert.equal(calls, 1);
  assert.doesNotMatch(text, /AI 回顾/);
  const report = s.usage.report(0, "auto");
  assert.equal(report.functions[0].id, "daily");
  assert.equal(report.total.failed, 1);
  assert.equal(report.total.total, 100);
  assert.equal(
    s.db.prepare("SELECT status FROM desk_reports").get()?.status,
    "未确认送达",
  );
});
test("晨间自动总结只发一次，取消选择的片段不在其他回顾中自动补发", async (t) => {
  const { s, set, seed, chat } = fixture(t);
  seed();
  const now = new Date().setHours(9, 0, 0, 0);
  chat.updated = new Date(now - 30000).toISOString();
  chat.sides = [
    { ...chat, id: randomUUID(), turn: randomUUID(), reply: "不要提交这条" },
  ];
  let count = 0;
  const model = (async (_: unknown, prompt: string) => {
    count++;
    assert.doesNotMatch(prompt, /不要提交这条/);
    return { rows: [{ index: 0, summary: "摘要" }] };
  }) as unknown as typeof runStructured;
  const r = new Recaps(s, model);
  r.visit([], now - 86400000);
  const first = r.visit([chat], now);
  r.handle({ action: "generate", keys: [first.items[0].key], at: now }, [chat]);
  await wait(10);
  assert.equal(first.items[0].summary, "摘要");
  set({ away: "auto", morning: "auto" });
  r.visit([chat], now + 3600000);
  await wait(10);
  assert.equal(count, 1);
  chat.turn = randomUUID();
  chat.updated = new Date(now + 86400000 - 10).toISOString();
  const next = r.visit([chat], now + 86400000);
  await wait(10);
  assert.equal(next.kind, "morning");
  assert.equal(count, 2);
  assert.equal(s.usage.report(0, "auto").functions[0].id, "morning");
});
test("预算保护下取消等待不会启动新模型调用", async (t) => {
  const { s, set, event } = fixture(t);
  set({ budget: 200 });
  await s.guard.begin("a", "handoff", event);
  const cancel = new AbortController();
  const second = s.guard.begin("b", "handoff", event, cancel.signal);
  cancel.abort();
  await assert.rejects(second, /abort/i);
  s.usage.finish("a", true, cost);
  assert.equal(s.usage.report().total.calls, 1);
});
