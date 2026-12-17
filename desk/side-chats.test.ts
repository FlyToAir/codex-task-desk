import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as zlib from "node:zlib";
import { readLocalData, validPrimary } from "../server/local-data";
import type { Thread } from "../shared/types";
import { collect, Alerts } from "./menu/events";
import {
  statusSource,
  sourceIndex,
  displayState,
  ended,
  signals,
  type Conversation,
  type Task,
  type SessionState,
} from "./model";
import { conversationState, groupThreads } from "./server/status";
import { scopeOf, setMark, readMarks, markRead } from "./server/session-marks";
import { Store } from "./server/store";
import { PreviewReader } from "./server/preview";

const fixture = (c: Partial<Thread> = {}) =>
  ({
    id: randomUUID(),
    kind: "user",
    title: "工作台演示",
    unread: false,
    turnUsage: {
      id: randomUUID(),
      status: "completed",
      updatedAt: new Date().toISOString(),
    },
    lastUserMessageAt: new Date().toISOString(),
    ...c,
  }) as Thread;
const task = (id: string) =>
  ({
    id: randomUUID(),
    title: "任务",
    stage: "active",
    links: [{ id, alias: "联调" }],
  }) as Task;
test("主会话和侧聊按同一套优先级展示，平级优先主会话", () => {
  const order: SessionState[] = [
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
  for (const [i, a] of order.entries()) {
    for (const [j, b] of order.entries()) {
      assert.equal(sourceIndex([a, b]), i <= j ? 0 : 1);
      const c = {
        id: "main",
        state: a,
        sides: [{ id: "side", state: b }],
      } as Conversation;
      assert.equal(displayState(c), i <= j ? a : b);
      assert.equal(statusSource(c).id, i <= j ? "main" : "side");
    }
  }
});
test("看板待处理与菜单只计一次，通知定位侧聊，真实主状态不变", () => {
  const root = fixture();
  const wait = fixture({
    attachedTo: root.id,
    sideNumber: 2,
    pendingUserInput: true,
  });
  const run = fixture({
    attachedTo: root.id,
    sideNumber: 1,
    runtime: { type: "active" },
    fresh: true,
  });
  const extra = fixture({ attachedTo: root.id, kind: "agent" });
  const [row] = groupThreads([extra, wait, root, run]);
  assert.deepEqual(
    row.sides?.map((s) => s.id),
    [run.id, wait.id],
  );
  assert.ok(!root.attachedTo);
  const c = {
    id: root.id,
    state: conversationState(row),
    sides: row.sides!.map((s) => ({ state: conversationState(s), id: s.id })),
  } as Conversation;
  const t = task(root.id);
  assert.deepEqual(signals(t, new Map([[root.id, c]]), ""), ["待用户输入"]);
  const list = collect([t, t], [row], new Map());
  assert.equal(list.length, 1);
  assert.equal(list[0].id, root.id);
  assert.equal(list[0].target, wait.id);
  assert.equal(list[0].sideNumber, 2);
  assert.equal(list[0].state, displayState(c));
  assert.ok(ended(c));
  const alerts = new Alerts();
  alerts.tick([], 0);
  assert.equal(alerts.tick(list, 20).length, 1);
  assert.equal(alerts.tick(list, 100).length, 0);
  const mark = { state: "结束已读" as const, revision: randomUUID() };
  c.mark = mark;
  assert.deepEqual(signals(t, new Map([[root.id, c]]), ""), ["待定下一步"]);
  const manual = collect([t], [row], new Map(), new Map([[root.id, mark]]));
  assert.equal(manual[0].state, "结束已读");
  assert.equal(manual[0].target, undefined);
  assert.equal(statusSource(c).id, wait.id);
});
test("整组标记跨刷新共享，六条侧聊不会超出接口长度，新发言或新回合使旧写入失效", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "side-scope-"));
  const store = new Store(home);
  t.after(async () => {
    store.db.close();
    await rm(home, { recursive: true, force: true });
  });
  const root = fixture(),
    sides = Array.from({ length: 6 }, () => fixture({ attachedTo: root.id }));
  const row = { ...root, sides };
  const scope = scopeOf(row);
  const blank = fixture({
    attachedTo: root.id,
    lastUserMessageAt: null,
    turnUsage: null,
  });
  assert.equal(scopeOf({ ...root, sides: [blank] }), scopeOf(root));
  assert.equal(scopeOf({ ...row, sides: [...sides, blank] }), scope);
  assert.equal(
    scopeOf(row),
    scopeOf({ ...root, sides: sides.slice().reverse() }),
  );
  assert.ok(scope.length < 512);
  const mark = setMark(store.db, row, {
    scope,
    revision: null,
    state: "结束未读",
  }).mark!;
  assert.deepEqual(readMarks(store.db, [row]).get(row.id), mark);
  assert.equal(markRead(store.db, root.id, mark.revision), 1);
  assert.equal(readMarks(store.db, [row]).get(row.id)?.state, "结束已读");
  for (const member of [row, ...sides]) {
    const before = member.lastUserMessageAt;
    member.lastUserMessageAt = "2030-01-01T00:00:00.000Z";
    assert.notEqual(scopeOf(row), scope);
    member.lastUserMessageAt = before;
  }
  sides[5].turnUsage!.id = randomUUID();
  assert.equal(readMarks(store.db, [row]).size, 0);
  assert.throws(
    () => setMark(store.db, row, { scope, revision: null, state: "执行中" }),
    /新一轮/,
  );
  assert.deepEqual(groupThreads(sides), []);
});
test("仅载入已关联主会话的直接侧聊，兼容压缩记录，不开放侧聊为独立关联入口", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "side-load-"));
  const index = new DatabaseSync(join(home, "state_5.sqlite"));
  t.after(async () => {
    index.close();
    await rm(home, { recursive: true, force: true });
  });
  index.exec(
    "CREATE TABLE threads(id TEXT PRIMARY KEY,title TEXT,cwd TEXT,updated_at INTEGER,created_at_ms INTEGER,source TEXT,thread_source TEXT,agent_role TEXT,attached_thread_parent_id TEXT,archived INTEGER,rollout_path TEXT)",
  );
  const root = randomUUID(),
    child = randomUUID(),
    sibling = randomUUID(),
    other = randomUUID();
  const insert = index.prepare(
    "INSERT INTO threads VALUES(?, '示例', '/demo', 12345, ?, ?, 'user', ?, ?, ?, ?)",
  );
  const path = join(home, child + ".jsonl"),
    turn_id = randomUUID();
  insert.run(root, 0, "vscode", null, null, 0, null);
  insert.run(sibling, 3, "vscode", null, root, 0, null);
  insert.run(child, 2, "vscode", null, root, 0, path);
  insert.run(other, 1, "vscode", null, null, 0, null);
  insert.run(randomUUID(), 4, "vscode", null, other, 0, null);
  insert.run(randomUUID(), 4, "vscode", null, root, 1, null);
  insert.run(randomUUID(), 4, "vscode", "worker", root, 0, null);
  insert.run(randomUUID(), 4, "exec", null, root, 0, null);
  const body = Buffer.from(
    [
      { type: "task_started" },
      { type: "user_message", message: "请验证分页" },
      { type: "agent_message", phase: "commentary", message: "开始回归" },
      { type: "task_complete", last_agent_message: "验证通过" },
    ]
      .map((p) =>
        JSON.stringify({
          timestamp: new Date().toISOString(),
          type: "event_msg",
          payload: { ...p, turn_id },
        }),
      )
      .join("\n") + "\n",
  );
  // A single raw block in a Zstandard frame for older Node versions.
  const header = Buffer.from([40, 181, 47, 253, 96, 0, 0, 0, 0, 0]);
  header.writeUInt16LE(body.length - 256, 5);
  header.writeUIntLE(body.length * 8 + 1, 7, 3);
  await writeFile(
    path + ".zst",
    zlib.zstdCompressSync
      ? zlib.zstdCompressSync(body)
      : Buffer.concat([header, body]),
  );
  index.exec(
    "CREATE TABLE thread_read_receipts(thread_id TEXT PRIMARY KEY,first_unread_turn TEXT,last_published_turn TEXT)",
  );
  index
    .prepare("INSERT INTO thread_read_receipts VALUES(?,?,?)")
    .run(child, turn_id, turn_id);
  const normal = await readLocalData(home, null, [root, child]);
  assert.deepEqual(
    normal.threads.map((c) => c.id),
    [root],
  );
  const result = await readLocalData(home, null, [root, root], true);
  assert.equal(result.metadataError, null);
  assert.equal(result.threads.length, 3);
  const [group] = groupThreads(result.threads);
  assert.deepEqual(
    group.sides!.map((s) => s.id),
    [child, sibling],
  );
  assert.equal(conversationState(group.sides![0]), "结束未读");
  assert.equal(validPrimary(home, [child]), false);
  const reader = new PreviewReader(home);
  await assert.rejects(reader.read(child, undefined, () => null));
  await assert.rejects(reader.read(child, undefined, () => null, other));
  const { data } = await reader.read(child, undefined, () => null, root);
  assert.equal(data!.input, "请验证分页");
  assert.equal(data!.reply, "验证通过");
  assert.equal(data!.entries[0].text, "开始回归");
  index.exec("UPDATE thread_read_receipts SET first_unread_turn=NULL");
  const fresh = await readLocalData(home, null, [root], true);
  assert.equal(
    conversationState(fresh.threads.find((c) => c.id === child)!),
    "结束已读",
  );
});
