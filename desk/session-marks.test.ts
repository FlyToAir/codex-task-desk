import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Store } from "./server/store";
import { setMark, readMarks, scopeOf, markRead } from "./server/session-marks";
import {
  sessionStates,
  signals,
  ended,
  type Task,
  type Conversation,
  type SessionMark,
} from "./model";
import { collect, priority, Alerts } from "./menu/events";
import type { Thread } from "../shared/types";
import { towardPreview } from "./ui/use-preview";

function fixture(t: import("node:test").TestContext) {
  const home = mkdtempSync(join(tmpdir(), "session-marks-"));
  const store = new Store(home);
  const monitor = new DatabaseSync(join(home, "task-desk/desk.sqlite"));
  t.after(() => {
    monitor.close();
    store.db.close();
    rmSync(home, { recursive: true, force: true });
  });
  const thread = {
    id: randomUUID(),
    kind: "user",
    turnUsage: { id: randomUUID(), status: "interrupted" },
    lastUserMessageAt: "2026-12-16T04:00:00Z",
    unread: false,
  } as Thread;
  const task = {
    id: randomUUID(),
    stage: "active",
    links: [{ id: thread.id, alias: "demo" }],
  } as Task;
  return { thread, db: store.db, monitor, task };
}
test("九种手动标记跨连接共享，菜单栏按原规则筛选去重，不触发新通知", (t) => {
  const { thread, db, monitor, task } = fixture(t);
  const scope = scopeOf(thread);
  const alerts = new Alerts();
  alerts.tick([], 0);
  let revision: string | null = null;
  for (const state of sessionStates) {
    const next: SessionMark = setMark(db, thread, {
      scope,
      revision,
      state,
    }).mark!;
    revision = next.revision;
    const marks = readMarks(monitor, [thread]);
    assert.deepEqual(marks.get(thread.id), next);
    const items = collect([task, task], [thread], new Map(), marks);
    assert.equal(items.length, 1);
    assert.equal(items[0].state, state);
    assert.equal(
      priority.includes(state),
      !["结束已读", "已结束", "状态未知"].includes(state),
    );
    assert.deepEqual(alerts.tick(items, 100), []);
    assert.deepEqual(alerts.tick(items, 40000), []);
  }
  setMark(db, thread, { scope, revision, state: null });
  const items = collect(
    [task],
    [thread],
    new Map(),
    readMarks(monitor, [thread]),
  );
  assert.equal(items[0].state, "已中断");
  assert.deepEqual(alerts.tick(items, 50000), []);
});
test("手动未读跨刷新保留，按版本确认阅读，过期点击和旧撤销不会覆盖新标记", (t) => {
  const { thread, db, monitor } = fixture(t);
  const scope = scopeOf(thread);
  const a = setMark(db, thread, {
    state: "结束未读",
    scope,
    revision: null,
  }).mark!;
  for (let i = 0; i < 3; i++)
    assert.deepEqual(readMarks(db, [thread]).get(thread.id), a);
  assert.equal(markRead(monitor, thread.id, a.revision), 1);
  const b = readMarks(db, [thread]).get(thread.id)!;
  assert.equal(b.state, "结束已读");
  const c = setMark(db, thread, {
    state: "结束未读",
    revision: b.revision,
    scope,
  }).mark!;
  assert.equal(markRead(monitor, thread.id, a.revision), 0);
  assert.throws(
    () => setMark(db, thread, { state: null, scope, revision: b.revision }),
    /变化/,
  );
  assert.deepEqual(readMarks(monitor, [thread]).get(thread.id), c);
});
test("本轮新消息和新回合都解除手动标记，旧回合请求被拒绝", (t) => {
  const { thread, db } = fixture(t);
  const scope = scopeOf(thread);
  setMark(db, thread, { scope, state: "执行失败", revision: null });
  const changed = { ...thread, lastUserMessageAt: "2026-12-16T04:05:00Z" };
  assert.equal(readMarks(db, [changed]).size, 0);
  const next = {
    ...thread,
    turnUsage: { ...thread.turnUsage!, id: randomUUID() },
  };
  assert.equal(readMarks(db, [next]).size, 0);
  assert.throws(
    () => setMark(db, next, { state: "已中断", scope, revision: null }),
    /新一轮/,
  );
  assert.ok(
    setMark(db, next, {
      state: "结束未读",
      scope: scopeOf(next),
      revision: null,
    }).mark,
  );
});
test("原生阅读回执变化转已读，手动结束不影响真实执行的 AI 整理条件", (t) => {
  const { thread, task, db } = fixture(t);
  thread.unread = true;
  setMark(db, thread, {
    state: "结束未读",
    scope: scopeOf(thread),
    revision: null,
  });
  const chat = {
    id: thread.id,
    state: "执行中",
    mark: readMarks(db, [thread]).get(thread.id),
  } as Conversation;
  assert.deepEqual(signals(task, new Map([[thread.id, chat]]), ""), [
    "结束未读",
  ]);
  thread.unread = false;
  chat.mark = readMarks(db, [thread]).get(thread.id);
  assert.equal(chat.mark?.state, "结束已读");
  assert.deepEqual(signals(task, new Map([[thread.id, chat]]), ""), [
    "待定下一步",
  ]);
  assert.equal(ended(chat), false);
});
test("左右两侧斜向移入预览与反向移动区分", () => {
  const box = { left: 400, right: 700, top: 150, bottom: 550 } as DOMRect;
  assert.ok(towardPreview(260, 235, 200, 200, box));
  assert.ok(towardPreview(810, 235, 850, 200, box));
  assert.ok(!towardPreview(190, 210, 200, 200, box));
  assert.ok(!towardPreview(210, 390, 200, 200, box));
});
