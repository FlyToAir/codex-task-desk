import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { History, proposals } from "./server/history";
import { Store } from "./server/store";
import {
  suggestTarget,
  historyInput,
  localGroups,
  ticketKey,
  type Proposal,
} from "./history";
function setup(t: test.TestContext) {
  const home = mkdtempSync(join(tmpdir(), "history-import-")),
    store = new Store(home);
  const db = new DatabaseSync(join(home, "state_5.sqlite"));
  t.after(() => {
    store.db.close();
    db.close();
    rmSync(home, { recursive: true, force: true });
  });
  db.exec(
    "CREATE TABLE threads(id TEXT PRIMARY KEY, title TEXT,name TEXT,cwd TEXT,archived INTEGER,source TEXT,thread_source TEXT,agent_role TEXT,attached_thread_parent_id TEXT,created_at_ms INTEGER,updated_at_ms INTEGER,rollout_path TEXT,first_user_message TEXT)",
  );
  function seed(
    title: string,
    days = 1,
    source = "vscode",
    parent: string | null = null,
    archived = 0,
  ) {
    const id = randomUUID(),
      at = Date.now() - days * 86400000;
    db.prepare(
      "INSERT INTO threads VALUES(?,?,NULL,'/fixture/app',?,?,'user',NULL,?,?,?,NULL,'测试内容')",
    ).run(id, title, archived, source, parent, at, at);
    return id;
  }
  const a = seed("#1234 修复"),
    b = seed("排查 #1234"),
    c = seed("临时问答"),
    old = seed("较早", 15);
  seed("侧边", 1, "vscode", a);
  seed("命令行", 1, "exec");
  seed("归档", 1, "vscode", null, 1);
  return { home, store, db, a, b, c, old };
}
test("首次引导只读扫描，按日期过滤，手动分组和原子导入，重复不写入", (t) => {
  const { store, home, a, b, c } = setup(t);
  const h = new History(store, home);
  const scan = (days: number) =>
    (
      h.handle({ action: "scan", days }) as {
        rows: import("./history").Candidate[];
      }
    ).rows;
  assert(h.welcome());
  assert.equal(scan(30).length, 4);
  assert.equal(scan(7).length, 3);
  const rows = scan(7);
  assert(!JSON.stringify(rows).includes("测试内容"));
  const groups = localGroups(rows, store.kinds());
  assert.equal(groups.length, 2);
  assert.equal(store.tasks().length, 0);
  const g = groups.find((g) => g.ids.includes(a))!;
  assert(g.ids.includes(b));
  assert.equal(ticketKey("2026 · 更新说明"), "");
  assert.equal(ticketKey("#12 与 #34"), "");
  assert.equal(ticketKey("需求 123456 优化"), "REQ-123456");
  assert.throws(() =>
    h.handle({
      action: "import",
      groups: [{ ...g, kind: "已删除" }, groups.find((x) => x !== g)!],
    }),
  );
  assert.equal(store.tasks().length, 0);
  assert.deepEqual(h.handle({ action: "import", groups: [g] }), {
    tasks: 1,
    chats: 2,
  });
  assert(!h.welcome());
  assert.equal(scan(7).length, 1);
  assert.throws(() => h.handle({ action: "import", groups: [g] }));
  const old = store.tasks()[0];
  const suggested = suggestTarget(g, new Map(rows.map((r) => [r.id, r])), [
    old,
  ]);
  assert.equal(suggested.target, old.id);
  assert.equal(suggested.decision, "check");
  assert.equal(
    suggestTarget(g, new Map(rows.map((r) => [r.id, r])), [old, old]).target,
    undefined,
  );
  h.handle({ action: "import", groups: [{ ...g, target: old.id, ids: [c] }] });
  assert.equal(store.tasks().length, 1);
  assert.equal(store.get(old.id)!.links.length, 3);
  assert.equal(store.get(old.id)!.title, old.title);
});
test("AI 须显式确认，只发送已选内容，预览不写入，冲突与遗漏由人决定", async (t) => {
  const { store, home, a, b, c } = setup(t);
  let calls = 0;
  const h = new History(store, home, async (prompt, _, meter) => {
    calls++;
    assert(!prompt.includes("临时问答"));
    assert(prompt.includes("测试内容"));
    meter({ input: 81, output: 12, cached: 0 });
    return {
      groups: [
        {
          indices: [0, 1],
          title: "修复问题",
          stage: "review",
          decision: "include",
          kind: "Bug 修复",
          reason: "相同编号",
        },
      ],
    };
  });
  assert(!historyInput.safeParse({ action: "analyze", ids: [a, b] }).success);
  assert.equal(calls, 0);
  const { job } = h.handle({
    action: "analyze",
    ids: [a, b],
    consent: true,
  }) as { job: string };
  await new Promise((r) => setImmediate(r));
  const { groups } = h.handle({ action: "poll", job }) as {
    groups: Proposal[];
  };
  assert.equal(calls, 1);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].stage, "review");
  assert.equal(store.tasks().length, 0);
  assert.equal(store.usage.report().total.total, 93);
  const rows = [a, b, c].map((id, i) => ({
    id,
    at: 1,
    project: "p",
    title: "x",
    ticket: "T" + i,
  }));
  const pair = {
    indices: [0, 1],
    title: "x",
    kind: "其他",
    decision: "include" as const,
    stage: "active" as const,
    reason: "x",
  };
  const split = proposals(rows, store.kinds(), { groups: [pair] });
  assert.equal(split.length, 3);
  assert(split.every((g) => g.decision === "check"));
  assert.throws(() => proposals(rows, store.kinds(), { groups: [pair, pair] }));
  h.handle({ action: "dismiss" });
  assert(!new History(store, home).welcome());
  assert.equal(store.tasks().length, 0);
});
