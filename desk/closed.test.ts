import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { groupClosed } from "./closed.js";
import { Store } from "./server/store.js";
import type { Task } from "./model.js";

function task(): Task {
  return {
    id: randomUUID(),
    title: "测试",
    stage: "active",
    project: "test",
    kind: "other",
    goal: "",
    version: 0,
    due: "",
    note: "",
    block: "",
    links: [],
    auto: false,
  };
}

test("旧任务按最早关联会话和原更新时间回填，时间缺失可回退，重复启动保留估算", (t) => {
  const home = mkdtempSync(join(tmpdir(), "desk-times-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const dir = join(home, "task-desk");
  mkdirSync(dir);
  const db = new DatabaseSync(join(dir, "desk.sqlite"));
  db.exec("CREATE TABLE tasks(id TEXT PRIMARY KEY,body TEXT,updated INTEGER)");
  const a = task(),
    b = task();
  a.stage = "done";
  a.links = [randomUUID(), randomUUID()].map((id) => ({ id, alias: "" }));
  for (const item of [a, b])
    db.prepare("INSERT INTO tasks VALUES(?,?,?)").run(
      item.id,
      JSON.stringify(item),
      5000,
    );
  db.close();
  const index = new DatabaseSync(join(home, "state_5.sqlite"));
  index.exec("CREATE TABLE threads(id TEXT PRIMARY KEY,created_at_ms INTEGER)");
  a.links.forEach((l, i) =>
    index.prepare("INSERT INTO threads VALUES(?,?)").run(l.id, 3000 - i * 1000),
  );
  index.close();
  for (let i = 0; i < 2; i++) {
    const store = new Store(home);
    const [open, closed] = store.snapshotTasks();
    assert.equal(open.createdAt, 5000);
    assert.equal(open.closedAt, undefined);
    assert.equal(closed.createdAt, 2000);
    assert.equal(closed.closedAt, 5000);
    assert.ok(closed.createdEstimated && closed.closedEstimated);
    store.db.prepare("UPDATE tasks SET updated=7000").run();
    store.db.close();
  }
});

test("手动创建、验收、编辑、重新打开和再次关闭只在阶段切换时写时间", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "desk-times-"));
  const store = new Store(home);
  t.after(() => {
    store.db.close();
    rmSync(home, { recursive: true, force: true });
  });
  const start = Date.now();
  const a = store.save({
    ...task(),
    kind: store.kinds().automatic,
    stage: "review",
    createdAt: 1,
  });
  store.save({ ...a, stage: "done" }, true);
  const [first] = store.snapshotTasks();
  assert.ok(first.createdAt! >= start && first.closedAt! >= first.createdAt!);
  assert.ok(!first.createdEstimated && !first.closedEstimated);
  await wait(10);
  const edit = store.save({ ...first, note: "归档", closedAt: 1 });
  assert.equal(store.snapshotTasks()[0].closedAt, first.closedAt);
  const reopen = store.save({ ...edit, stage: "active" });
  assert.equal(store.snapshotTasks()[0].closedAt, undefined);
  store.quickClose(reopen.id, reopen.version);
  const [second] = store.snapshotTasks();
  assert.equal(second.createdAt, first.createdAt);
  assert.ok(second.closedAt! > first.closedAt!);
});

test("自动建卡、发言重开和归并关闭都同步时间", (t) => {
  const home = mkdtempSync(join(tmpdir(), "desk-times-"));
  const store = new Store(home);
  t.after(() => {
    store.db.close();
    rmSync(home, { recursive: true, force: true });
  });
  const event = { id: randomUUID(), at: 1000, title: "测试", project: "test" };
  store.ingest([event]);
  const [first] = store.snapshotTasks();
  assert.ok(first.createdAt! > event.at);
  store.quickClose(first.id, first.version);
  store.ingest([
    { ...event, at: 2000 },
    { ...event, id: randomUUID(), at: 3000 },
  ]);
  const [other, open] = store.snapshotTasks();
  assert.equal(open.closedAt, undefined);
  store.merge(open.id, other.id, open.version);
  const [target, source] = store.snapshotTasks();
  assert.ok(source.closedAt && !source.closedEstimated);
  assert.equal(source.createdAt, first.createdAt);
  assert.equal(target.closedAt, undefined);
});

test("按本地自然日跨年分栏，最近七天互斥，早期按月倒序", () => {
  const now = new Date(2026, 0, 3, 13);
  const days = [-7, 0, -1, -6, -2, -42, -3];
  const tasks: Task[] = days.map((d) => ({
    ...task(),
    stage: "done" as const,
    closedAt: +new Date(2026, 0, 3 + d),
  }));
  const { lanes, months } = groupClosed([...tasks, task()], now);
  assert.deepEqual(
    lanes.map((l) => l.items.map((t) => tasks.indexOf(t))),
    [[1], [2], [4, 6, 3]],
  );
  assert.deepEqual(
    [...months.values()].map((items) => items.map((t) => tasks.indexOf(t))),
    [[0], [5]],
  );
});
