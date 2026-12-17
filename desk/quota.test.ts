import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdir, mkdtemp, writeFile, rm, appendFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as zlib from "node:zlib";
import { Store } from "./server/store";
import { Ledger, QuotaReader } from "./server/quota";
import { rows } from "./ui/quota-data";
import type { Task } from "./model";
import {
  advice,
  median,
  total,
  sum,
  week,
  hit,
  type SessionUsage,
} from "./quota";

const dates = week();
const event = (
  at: number,
  counter: number,
  cached: number | null = 90,
  used = 62,
) =>
  JSON.stringify({
    timestamp: new Date(at).toISOString(),
    type: "event_msg",
    payload: {
      type: "token_count",
      info: {
        total_token_usage: { total_tokens: counter },
        last_token_usage: {
          input_tokens: 100,
          cached_input_tokens: cached,
          output_tokens: 10,
          reasoning_output_tokens: 8,
        },
        model_context_window: 150000,
      },
      rate_limits: {
        limit_id: "codex",
        primary: {
          window_minutes: 10080,
          used_percent: used,
          resets_at: 2000000000,
        },
      },
    },
  });
test("只计单次消耗，忽略分支继承值及重复计数，额度可单独更新", () => {
  const l = new Ledger(dates);
  l.accept(event(dates[5], 900000));
  l.accept(event(dates[6], 900000, 90, 70));
  l.accept(event(dates[6] + 1, 900110, 50, 71));
  assert.equal(total(sum(l.days)), 220);
  assert.equal(total(l.days[6]), 110);
  assert.equal(hit(sum(l.days)), 0.7);
  assert.equal(l.recent.length, 2);
  assert.deepEqual(l.snapshots[6]?.windows, [
    { minutes: 10080, used: 71, reset: 2000000000000 },
  ]);
  assert.equal(l.snapshots[4], null);
});
test("跨日和压缩上下文分开处理，累计不清零，缺失缓存不显示为零命中", () => {
  const l = new Ledger(dates);
  l.accept(event(dates[0] - 1, 110));
  l.accept(event(dates[1], 220));
  l.accept(JSON.stringify({ type: "compacted" }));
  l.accept(event(dates[1], 330, null));
  assert.equal(l.recent.length, 1);
  assert.equal(total(sum(l.days)), 220);
  assert.equal(hit(sum(l.days)), null);
  const start = JSON.stringify({
    type: "event_msg",
    payload: { type: "task_started", turn_id: "one" },
  });
  l.accept(start);
  l.accept(start);
  assert.equal(l.turns, 1);
});
const session = (id = "main", parent: string | null = null): SessionUsage => ({
  id,
  parent,
  title: id,
  days: dates.map(() => ({ input: 120, cached: 90, output: 10 })),
  turns: 24,
  recent: [1, 2, 3].map(() => ({ input: 100000, cached: 20000, output: 700 })),
  window: 250000,
  incomplete: false,
});
test("同一主会话关联两个任务，主侧聊行明细各自展示，全局按组去重", () => {
  const tasks = ["A", "B"].map(
    (id) => ({ id, title: id, links: [{ id: "main", alias: "别名" }] }) as Task,
  );
  const all = [session(), session("side", "main")];
  const r = rows(tasks, all, 6);
  assert.equal(r.taskRows.length, 2);
  assert.equal(r.groups.length, 1);
  assert.equal(r.groups[0].name, "别名");
  assert.equal(total(r.groups[0].spend), 260);
  assert.deepEqual(
    r.groups[0].children.map((c) => c.role),
    ["主会话", "侧聊 1"],
  );
  assert.equal(total(rows(tasks, all, -1).groups[0].spend), 1820);
});
test("摘要成本始终计入，80% 临界值、稳定命中与上下文压力", () => {
  const r = session(),
    data = { summary: 35000, first: 45000 };
  assert.equal(advice(r, data).candidate, 80000);
  assert.equal(advice(r, data).action, "summary");
  assert.equal(advice(r, { ...data, first: 45001 }).action, "continue");
  for (const c of r.recent) c.cached = 95000;
  assert.equal(advice(r, data).action, "continue");
  r.window = 120000;
  assert.equal(advice(r, data).action, "summary");
  assert.deepEqual(advice(r, data), advice(r, data));
});
test("近期记录和历史样本不足不编造建议，短会话优先继续", () => {
  const r = session(),
    data = { summary: 35000, first: 20000 };
  assert.equal(median([900, 0, 90]), null);
  assert.equal(median([5, 2, 6, 3]), 4);
  assert.equal(advice(r, { ...data, summary: null }).action, null);
  r.recent[1].cached = null;
  assert.equal(advice(r, data).action, null);
  r.recent[2].input = 16000;
  assert.equal(advice(r, data).action, "continue");
  r.recent.pop();
  assert.equal(advice(r, data).action, null);
});
test("仅处理关联日志，支持压缩、日志更新、失败降级、样本及并发复用", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "quota-test-"));
  const store = new Store(dir),
    idx = new DatabaseSync(join(dir, "state_5.sqlite"));
  t.after(async () => {
    idx.close();
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  await mkdir(join(dir, "sessions"));
  idx.exec(
    "CREATE TABLE threads(id,name,title,rollout_path,attached_thread_parent_id,created_at_ms,first_user_message,source,thread_source,agent_role)",
  );
  const marker = "12345678901234567890";
  store.db
    .prepare(
      "INSERT INTO handoff_drafts VALUES('r','t','source','',?,NULL,NULL,0,'opened')",
    )
    .run(marker);
  for (const [i, id] of [
    "main",
    "side",
    "child",
    "other",
    "missing",
    "outside",
  ].entries()) {
    const path = join(dir, id === "outside" ? "" : "sessions", id + ".jsonl");
    idx
      .prepare("INSERT INTO threads VALUES(?,?,?,?,?,?,?,'vscode','user',NULL)")
      .run(
        id,
        id,
        id,
        path,
        i === 1 ? "main" : null,
        i,
        "[Task Desk:" + marker + "]",
      );
    const log = event(dates[6], 110) + String.fromCharCode(10);
    if (id === "side" && zlib.zstdCompressSync)
      await writeFile(path + ".zst", zlib.zstdCompressSync(log));
    else if (id !== "missing") await writeFile(path, log);
    store.db
      .prepare("INSERT INTO desk_usage VALUES(?,0,'t','','',1,?,'success',?)")
      .run(
        id,
        JSON.stringify([{ name: "交接摘要 · 快速摘要" }]),
        JSON.stringify({ input: 30, output: 5 }),
      );
  }
  let calls = 0;
  const reader = new QuotaReader(dir, store.db, async () => {
    calls++;
    throw Error("offline");
  });
  const ids = ["main", "main", "child", "missing", "outside"];
  const first = reader.read(ids);
  assert.equal(first, reader.read(ids));
  const r = await first;
  assert.equal(r.sessions.length, 3);
  assert.equal(r.missing, 2);
  assert.equal(r.live, null);
  assert.equal(r.first, 100);
  assert.equal(r.summary, 35);
  assert.equal(r.snapshots[6]?.windows[0].minutes, 10080);
  await appendFile(join(dir, "sessions/main.jsonl"), event(dates[6] + 1, 220));
  const next = await reader.read(ids);
  assert.equal(total(next.sessions[0].days[6]), 220);
  assert.equal(calls, 1);
});
