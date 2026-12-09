import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "./server/store";
import { forkChat } from "./server/fork";

test("原生分支跨窗口并发采集：先关联返回的 ID，再补扫，不多建卡或覆盖原任务", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "desk-fork-"));
  const store = new Store(home),
    second = new Store(home);
  t.after(() => {
    store.db.close();
    second.db.close();
    rmSync(home, { recursive: true, force: true });
  });
  const source = randomUUID(),
    child = randomUUID(),
    lease = randomUUID();
  const event = { id: source, title: "父会话", project: "demo", at: 1 };
  store.ingest([event]);
  const task = store.tasks()[0];
  store.reserveFork(task.id, source, lease);
  assert.throws(
    () => second.reserveFork(task.id, source, randomUUID()),
    /正在创建/,
  );
  const fresh = { ...event, id: child, at: 2 },
    other = { ...event, id: randomUUID(), at: 3 };
  assert.equal(second.ingest([fresh, other]), false);
  second.save({
    ...task,
    stage: "follow",
    note: "保留",
    todos: [{ id: randomUUID(), text: "检查", done: false }],
  });
  assert.throws(
    () => store.attachFork(task.id, source, child, "错误", randomUUID()),
    /已变化/,
  );
  const updated = second.get(task.id)!;
  store.attachFork(task.id, source, child, "代码评审", lease);
  second.ingest([fresh, other]);
  second.ingest([{ ...fresh, at: 4 }]);
  const current = second.get(task.id)!;
  assert.deepEqual(current, {
    ...updated,
    version: updated.version + 1,
    links: [...updated.links, { id: child, alias: "代码评审" }],
  });
  assert.equal(second.tasks().length, 2);
  assert.equal(
    second.tasks().filter((row) => row.links.some((l) => l.id === child))
      .length,
    1,
  );
  assert.equal(
    second.tasks().filter((row) => row.links.some((l) => l.id === other.id))
      .length,
    1,
  );
  await assert.rejects(
    forkChat(store, home, {
      id: task.id,
      source: other.id,
      workspace: "shared",
      message: "",
    }),
    /来源会话已移除/,
  );
});
test("分支期间任务已关闭则不重新打开，失效锁不阻塞正常采集", (t) => {
  const home = mkdtempSync(join(tmpdir(), "desk-fork-"));
  const store = new Store(home);
  t.after(() => {
    store.db.close();
    rmSync(home, { recursive: true, force: true });
  });
  const source = randomUUID(),
    lease = randomUUID();
  const event = { id: source, title: "原会话", project: "demo", at: 1 };
  store.ingest([event]);
  const task = store.tasks()[0];
  store.reserveFork(task.id, source, lease);
  store.quickClose(task.id, task.version);
  assert.throws(
    () => store.attachFork(task.id, source, randomUUID(), "分支", lease),
    /已变化/,
  );
  assert.equal(store.get(task.id)?.stage, "done");
  store.db.prepare("UPDATE fork_leases SET expires=0 WHERE lease=?").run(lease);
  store.ingest([{ ...event, id: randomUUID() }]);
  assert.equal(store.tasks().length, 2);
});
