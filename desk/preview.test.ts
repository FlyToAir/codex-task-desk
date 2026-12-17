import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, writeFile, appendFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PreviewReader } from "./server/preview";
import { TurnUsageReader } from "../server/turn-usage";
import { maxProgressEntries } from "../server/turn-progress";

const turn = "turn-A";
function event(payload: object, type = "event_msg") {
  return (
    JSON.stringify({ timestamp: "2026-12-16T07:00:00.000Z", type, payload }) +
    "\n"
  );
}
const begin = (id = turn) => event({ type: "task_started", turn_id: id });
const input = (message: string, id = turn) =>
  event({ type: "user_message", message, turn_id: id });
function commentary(id: string, text: string, turnId = turn) {
  return event(
    {
      type: "message",
      role: "assistant",
      phase: "commentary",
      id,
      internal_chat_message_metadata_passthrough: { turn_id: turnId },
      content: [{ type: "output_text", text }],
    },
    "response_item",
  );
}
function completed(item: object) {
  return event({ type: "item_completed", turn_id: turn, item });
}
async function fixture(t: import("node:test").TestContext, body: string) {
  const home = await mkdtemp(join(tmpdir(), "desk-preview-")),
    id = randomUUID(),
    path = join(home, "log.jsonl");
  const db = new DatabaseSync(join(home, "state_5.sqlite"));
  db.exec(
    "CREATE TABLE threads(id TEXT PRIMARY KEY, source TEXT, thread_source TEXT, agent_role TEXT, attached_thread_parent_id TEXT, archived INTEGER, rollout_path TEXT)",
  );
  db.prepare(
    "INSERT INTO threads VALUES(?, 'vscode', 'user', NULL, NULL, 0, ?)",
  ).run(id, path);
  t.after(async () => {
    db.close();
    await rm(home, { recursive: true, force: true });
  });
  await writeFile(path, body);
  const reader = new PreviewReader(home);
  const read = (since?: string, live?: unknown) =>
    reader.read(id, since, () => live);
  return { db, path, read };
}
test("会话预览只包含本轮公开输出，合并重复消息和连续工具动作，不泄漏工具原文", async (t) => {
  const { path, read } = await fixture(
    t,
    begin() +
      input("用户输入") +
      completed({
        type: "AgentMessage",
        id: "a",
        phase: "commentary",
        content: [{ type: "Text", text: "进展 A" }],
      }) +
      commentary("a", "进展 A") +
      completed({ type: "Reasoning", content: "private" }) +
      completed({
        type: "CommandExecution",
        status: "completed",
        id: "b",
        command: "private",
        aggregated_output: "private",
      }) +
      completed({
        type: "CommandExecution",
        status: "completed",
        id: "c",
        command: "private",
      }) +
      completed({
        type: "McpToolCall",
        status: "completed",
        id: "d",
        arguments: "private",
        result: { content: "private" },
      }) +
      completed({
        type: "FileChange",
        status: "failed",
        id: "e",
        stderr: "private",
      }) +
      event(
        {
          type: "message",
          role: "assistant",
          phase: "analysis",
          content: [{ type: "output_text", text: "private" }],
        },
        "response_item",
      ),
  );
  const one = await read();
  assert.equal(one.data!.input, "用户输入");
  assert.deepEqual(
    one.data!.entries.map((e) => e.kind),
    ["message", "command", "tool", "file"],
  );
  assert.equal(one.data!.entries[1].count, 2);
  assert.doesNotMatch(JSON.stringify(one), /private/);
  assert.deepEqual(await read(one.version), { version: one.version });
  const old = await new TurnUsageReader(true).read(path);
  assert.equal(old.progress, undefined);
  assert.equal(old.latestReply, null);
});
test("增量跟随、半行、补充输入、轮次隔离和完成后保留进展", async (t) => {
  const { read, path, db } = await fixture(
    t,
    begin() + input("先检查") + commentary("a", "开始检查"),
  );
  const one = await read();
  const next = commentary("b", "新进展");
  await appendFile(path, next.slice(0, -1));
  assert.equal((await read(one.version)).data, undefined);
  await appendFile(path, "\n" + input("只检查最新改动"));
  const second = (await read(one.version)).data!;
  assert.equal(second.input, "只检查最新改动");
  assert.equal(second.entries.length, 2);
  assert.equal(one.data!.entries.length, 1);
  await appendFile(
    path,
    event({
      type: "task_complete",
      turn_id: turn,
      last_agent_message: "已完成",
    }),
  );
  const done = (await read()).data!;
  assert.ok(done.finished);
  assert.equal(done.reply, "已完成");
  assert.equal(done.entries.length, 2);
  await appendFile(
    path,
    begin("turn-B") +
      input("第二轮", "turn-B") +
      commentary("old", "迟到的旧回复") +
      commentary("new", "第二轮进度", "turn-B"),
  );
  const fresh = (await read()).data!;
  assert.equal(fresh.input, "第二轮");
  assert.equal(fresh.turn, "turn-B");
  assert.equal(fresh.reply, "");
  assert.deepEqual(
    fresh.entries.map((e) => e.text),
    ["第二轮进度"],
  );
  await appendFile(path, event({ type: "turn_aborted", turn_id: "turn-B" }));
  const interrupted = (await read()).data!;
  assert.equal(interrupted.interrupted, true);
  assert.equal(interrupted.entries.length, 1);
  db.exec("UPDATE threads SET archived=1");
  await assert.rejects(read(), /无法读取/);
});
test("桌面端流式尾部只补同一回合的公开消息，不污染本地增量缓存", async (t) => {
  const { read, path } = await fixture(
    t,
    begin() + input("测试") + commentary("a", "进展"),
  );
  const live = {
    turnId: turn,
    items: [
      { type: "agentMessage", id: "b", phase: "commentary", text: "实时增量" },
      { type: "reasoning", text: "private" },
    ],
  };
  const r = (await read(undefined, live)).data!;
  assert.deepEqual(
    r.entries.map((e) => e.text),
    ["进展", "实时增量"],
  );
  assert.equal(
    (await read(undefined, { ...live, turnId: "other" })).data!.entries.length,
    1,
  );
  await appendFile(path, commentary("b", "实时增量"));
  assert.equal((await read(undefined, live)).data!.entries.length, 2);
  const final = {
    turnId: turn,
    items: [
      {
        type: "agentMessage",
        id: "c",
        phase: "final_answer",
        text: "生成中的最终回复",
      },
    ],
  };
  assert.equal((await read(undefined, final)).data!.reply, "生成中的最终回复");
});
test("历史进度按条数和字符数限制，自动续跑保留最后一条真实输入", async (t) => {
  const { read } = await fixture(
    t,
    begin("prev") +
      input("最后的输入", "prev") +
      begin() +
      Array.from({ length: 90 }, (_, i) =>
        commentary(String(i), "进展 " + i + "…".repeat(1220)),
      ).join(""),
  );
  const data = (await read()).data!;
  assert.equal(data.input, "最后的输入");
  assert.equal(data.entries.length, maxProgressEntries);
  assert.equal(data.entries.at(-1)?.id, "89");
  assert.equal(data.entries.at(-1)?.text.length, 1201);
});
