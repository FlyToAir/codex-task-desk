import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { Store } from "./server/store";
import { saveWithNames } from "./server/rename";

test("手动改名仅同步目标会话，所有关联任务同步，旧别名与普通保存不触发改名", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "desk-name-"));
  const store = new Store(home),
    db = new DatabaseSync(join(home, "state_5.sqlite"));
  t.after(() => {
    db.close();
    store.db.close();
    rmSync(home, { recursive: true, force: true });
  });
  db.exec(
    "CREATE TABLE threads(id TEXT PRIMARY KEY, archived INTEGER,source TEXT,thread_source TEXT,agent_role TEXT,attached_thread_parent_id TEXT)",
  );
  const id = randomUUID(),
    other = randomUUID();
  db.prepare("INSERT INTO threads VALUES(?,0,'vscode','user',NULL,NULL)").run(
    id,
  );
  store.ingest(
    [id, other].map((id) => ({ id, title: id, project: "demo", at: 2 })),
  );
  const a = store.tasks().find((t) => t.links[0].id === id)!,
    b = store.tasks().find((t) => t.id !== a.id)!;
  const peer = store.save({
    ...b,
    links: [...b.links, { id, alias: "旧别名" }],
  });
  const calls: Map<string, string>[] = [];
  const save = (task: typeof a) =>
    saveWithNames(store, home, task, false, async (_, names) => {
      calls.push(names);
    });
  await save({ ...peer, note: "不改名" });
  assert.equal(calls.length, 0);
  const next = await save({ ...a, links: [{ id, alias: "新名称" }] });
  assert.deepEqual(calls, [new Map([[id, "新名称"]])]);
  assert.equal(store.get(b.id)!.links[1].alias, "新名称");
  assert.equal(store.get(b.id)!.links[0].alias, "");
  assert.equal(store.get(b.id)!.note, "不改名");
  await assert.rejects(
    save({ ...a, links: [{ id, alias: "旧版本写入" }] }),
    /其他窗口/,
  );
  await assert.rejects(
    saveWithNames(
      store,
      home,
      { ...next, links: [{ id, alias: "失败改名" }] },
      false,
      async () => {
        throw Error("offline");
      },
    ),
    /尚未保存/,
  );
  assert.equal(store.get(a.id)!.links[0].alias, "新名称");
  assert.equal(
    (await save({ ...next, links: [{ id, alias: "" }] })).links[0].alias,
    "新名称",
  );
  assert.equal(calls.length, 1);
});
