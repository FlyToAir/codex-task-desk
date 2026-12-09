import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { Store } from "./server/store";
import { newChat } from "./server/new-chat";
import { recentPrimary } from "../server/local-data";

test("会话草稿按目录和一次性标记归属，重启、并发、侧边会话和重复采集不串卡", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "task-chat-"));
  let store = new Store(home);
  const db = new DatabaseSync(join(home, "state_5.sqlite"));
  t.after(() => {
    db.close();
    store.db.close();
    rmSync(home, { recursive: true, force: true });
  });
  db.exec(
    "CREATE TABLE threads(id TEXT PRIMARY KEY, title TEXT,name TEXT,cwd TEXT,archived INTEGER,source TEXT,thread_source TEXT,agent_role TEXT,attached_thread_parent_id TEXT,created_at_ms INTEGER,updated_at_ms INTEGER,rollout_path TEXT,first_user_message TEXT)",
  );
  const a = join(home, "one & two", "repo"),
    b = join(home, "second", "repo");
  for (const dir of [a, b]) mkdirSync(dir, { recursive: true });
  const now = Date.now();
  function insert(
    cwd: string,
    first: string,
    when = now - 5000,
    parent: string | null = null,
  ) {
    const id = randomUUID();
    db.prepare(
      "INSERT INTO threads VALUES(?,'测试',NULL,?,0,'vscode','user',NULL,?,?,?,NULL,?)",
    ).run(id, cwd, parent, when, when, first);
    return id;
  }
  const one = insert(a, "已有会话"),
    two = insert(a, "另一条"),
    three = insert(b, "另一个工作树");
  store.ingest(
    [one, two].map((id) => ({
      id,
      title: id,
      project: "repo",
      at: now - 5000,
    })),
  );
  const [left, right] = store.tasks();
  assert.deepEqual(await newChat(store, home, left.id), { dirs: [a] });
  const saved = store.save({
    ...left,
    links: [
      ...left.links,
      { id: three, alias: "" },
      { id: insert(a, "同目录"), alias: "" },
    ],
  });
  assert.deepEqual(await newChat(store, home, left.id), { dirs: [a, b] });
  const msg = "核对 + 号 & #号？\n验证中文";
  const launch = async (id: string, cwd: string) => {
    let first = "";
    await newChat(store, home, id, { cwd, message: msg }, async (url) => {
      const u = new URL(url);
      assert.equal(u.protocol, "codex:");
      assert.equal(u.host, "threads");
      assert.equal(u.pathname, "/new");
      assert.equal(u.searchParams.get("path"), cwd);
      first = u.searchParams.get("prompt")!;
      assert.ok(first.startsWith(msg + "\n\n[Task Desk:"));
    });
    return first;
  };
  await assert.rejects(launch(right.id, b), /目录已变化/);
  await assert.rejects(launch(right.id, join(home, "missing")), /不可用/);
  await assert.rejects(
    newChat(store, home, right.id, { cwd: a, message: msg }, async () => {
      throw Error("未打开");
    }),
    /未打开/,
  );
  assert.equal(
    store.db.prepare("SELECT count(*) AS n FROM chat_drafts").get()!.n,
    0,
  );
  const [p, q] = await Promise.all([launch(saved.id, a), launch(right.id, a)]);
  assert.notEqual(p, q);
  store.db.close();
  store = new Store(home);
  const at = Date.now() + 100;
  insert(a, p, at, one);
  const second = insert(a, q, at),
    first = insert(a, "", at);
  const sync = async () => store.ingest(await recentPrimary(home, now));
  await sync();
  assert.equal(store.tasks().length, 2);
  db.prepare("UPDATE threads SET first_user_message=? WHERE id=?").run(
    p + "\n补充说明：请先排查原因。",
    first,
  );
  await sync();
  await sync();
  assert.equal(store.tasks().length, 2);
  assert.equal(store.get(left.id)!.links.at(-1)!.id, first);
  assert.equal(store.get(right.id)!.links.at(-1)!.id, second);
  const extra = await launch(left.id, a);
  const appended = insert(a, extra + " 继续说明", Date.now() + 200);
  await sync();
  assert.equal(store.get(left.id)!.links.at(-1)!.id, appended);
  assert.equal(store.tasks().length, 2);
  insert(a, p, at + 1);
  insert(b, await launch(right.id, a), Date.now() + 200);
  await sync();
  assert.equal(store.tasks().length, 4);
  const conflict =
    (await launch(left.id, a)) + " " + (await launch(right.id, a));
  const ambiguous = insert(a, conflict, Date.now() + 300);
  db.prepare("UPDATE threads SET title=? WHERE id=?").run(conflict, ambiguous);
  await sync();
  assert.equal(store.tasks().length, 5);
  const fallback = store
    .tasks()
    .find((t) => t.links.some((l) => l.id === ambiguous))!;
  assert.ok(!fallback.title.includes("Task Desk:"));
  assert.notEqual(fallback.id, left.id);
  assert.notEqual(fallback.id, right.id);
});
