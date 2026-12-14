import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Store } from "./server/store";
import { forkChat } from "./server/fork";
import { inputs } from "./server/api";
import type { Rpc } from "./server/app-server";

test("分支显式命名只改新会话，留空兼容旧规则，名称未确认时保留关联", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "desk-fork-name-"));
  const store = new Store(home);
  const index = new DatabaseSync(join(home, "state_5.sqlite"));
  t.after(() => {
    index.close();
    store.db.close();
    rmSync(home, { recursive: true, force: true });
  });
  index.exec(
    "CREATE TABLE threads(id TEXT, cwd TEXT, archived INTEGER, source TEXT, thread_source TEXT, agent_role TEXT, attached_thread_parent_id TEXT, first_user_message TEXT)",
  );
  const source = randomUUID();
  index.prepare("INSERT INTO threads VALUES(?,?,0,'vscode',NULL,NULL,NULL,'')").run(source, home);
  store.ingest([{ id: source, title: "原会话", project: "示例", at: 1 }]);
  const task = store.tasks()[0];
  for (const example of [
    { name: " 代码复核 ", expected: "代码复核", verify: true, status: "local" },
    { name: "  ", expected: "继续核对", verify: true, status: undefined },
    { name: "确认回归", expected: "确认回归", verify: false, status: "unverified" },
  ]) {
    const child = randomUUID();
    let storedName: string | undefined;
    const methods: string[] = [];
    const rpc: Rpc = async (method, params) => {
      methods.push(method);
      if (method === "thread/turns/list")
        return { data: [{ id: "turn-1", status: "completed" }] };
      if (method === "thread/fork") {
        assert.equal((params as { threadId: string }).threadId, source);
        return { thread: { id: child, forkedFromId: source, cwd: home, ephemeral: false } };
      }
      if (method === "thread/name/set") {
        const change = params as { threadId: string; name: string };
        assert.equal(change.threadId, child);
        storedName = change.name;
        return {};
      }
      if (method === "thread/read")
        return { thread: { id: child, name: example.verify ? storedName : "默认名称" } };
      throw Error("意外的 RPC 调用");
    };
    const input = inputs.desk_fork.parse({
      id: task.id, source, workspace: "shared", message: "继续核对\n检查测试", name: example.name,
    });
    const result = await forkChat(store, home, input, async (_home, work) => work(rpc));
    assert.equal(result.threadId, child);
    assert.equal(result.nameSync, example.status);
    assert.equal(storedName, example.expected);
    assert.equal(methods.filter((method) => method === "thread/fork").length, 1);
    assert.equal(methods.includes("thread/read"), !!input.name);
    assert.deepEqual(store.get(task.id)?.links.at(-1), { id: child, alias: example.expected });
  }
  assert.equal(store.tasks().length, 1);
  assert.deepEqual(store.get(task.id)?.links[0], task.links[0]);
});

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
