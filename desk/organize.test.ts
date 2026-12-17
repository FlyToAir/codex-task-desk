import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  applyEdits,
  identifySource,
  proposedEdits,
  readiness,
  type Proposal,
} from "./organize";
import { capture, SummaryQueue } from "./server/ai";
import { Store } from "./server/store";
import { saveWithNames } from "./server/rename";
import type { Conversation, Task } from "./model";

const id = randomUUID(),
  other = randomUUID();
const task: Task = {
  id: randomUUID(),
  version: 0,
  stage: "active",
  title: "自动生成的名称",
  goal: "",
  block: "",
  note: "",
  due: "",
  auto: false,
  project: "demo",
  kind: "其他",
  links: [
    { id, alias: "" },
    { id: other, alias: "已命名" },
  ],
};
const chat: Conversation = {
  id,
  title: "原名",
  state: "已结束",
  input: "继续",
  reply: "正在核对",
  question: "",
  turn: "t1",
  unread: false,
  updated: "",
  project: "demo",
};
const chats = new Map([
  [id, chat],
  [other, { ...chat, id: other }],
]);
const all = { task: true, chats: true, source: true, preview: true };
const suggestion: Proposal = {
  request: "1",
  task: "定位文档索引积压",
  names: { [id]: "定位慢查询", [other]: "验证索引时延" },
  source: { platform: "requirement", id: "123456" },
  evidence: "来自首条消息",
};

test("来源须有明确依据，去重且冲突或普通数字不写入", () => {
  const parse = (text: string) => identifySource([["用户提问", text]]).source;
  assert.deepEqual(parse("需求编号：123456，需求单 #123456"), suggestion.source);
  assert.deepEqual(parse("app_2-7 与 APP_2-7"), { platform: "jira", id: "APP_2-7" });
  assert.deepEqual(parse("REQ-123456"), { platform: "jira", id: "REQ-123456" });
  assert.deepEqual(parse("https://example.test/browse/demo-123"), {
    platform: "jira",
    id: "DEMO-123",
  });
  for (const text of [
    "页数 123456",
    "任务 [Task Desk:12345678901234567890]",
    "需求 2026-12-15",
    "需求123456 与 DEMO-123",
    "需求123456，需求123457",
    "https://example.test/search?id=123456",
  ])
    assert.equal(parse(text), undefined);
});
test("全不选、单选、取消部分会话和手动改写均独立生效", () => {
  const none = { task: false, chats: false, source: false, preview: false };
  assert.deepEqual(proposedEdits(task, chats, none, suggestion), []);
  const only = applyEdits(
    task,
    proposedEdits(task, chats, { ...none, source: true }, suggestion),
    suggestion,
  );
  assert.deepEqual(only, { ...task, source: suggestion.source });
  const edits = proposedEdits(task, chats, all, suggestion);
  edits[0].value = "校验积压";
  edits.find((e) => e.key === other)!.enabled = false;
  const next = applyEdits(task, edits, suggestion);
  assert.equal(next.title, "校验积压");
  assert.equal(next.links[0].alias, "定位慢查询");
  assert.equal(next.links[1].alias, "已命名");
  assert.equal(task.links[0].alias, "");
  edits[0].value = " ";
  assert.throws(() => applyEdits(task, edits, suggestion), /名称/);
});
test("保留旧标题推断的来源，已有来源不覆盖，拒绝链接与无关会话", () => {
  const old = { ...task, title: "DEMO-555 · 旧标题" };
  const p = {
    ...suggestion,
    names: { [id]: "https://example.test", other: "错误编号" },
  };
  const edits = proposedEdits(old, chats, all, p);
  assert.deepEqual(
    edits.map((e) => e.key),
    ["task"],
  );
  assert.deepEqual(applyEdits(old, edits, p).source, {
    platform: "jira",
    id: "DEMO-555",
  });
  const explicit = {
    ...task,
    source: { platform: "jira" as const, id: "DEMO-12" },
  };
  assert.equal(
    applyEdits(explicit, proposedEdits(task, chats, all, p), p).source?.id,
    "DEMO-12",
  );
});
test("预约等待全部关联会话结束，缺失、中断和空问答不触发", () => {
  assert.equal(readiness(task, chats), "ready");
  assert.equal(readiness(task, new Map()), "blocked");
  for (const state of [
    "执行中",
    "待用户输入",
    "待操作确认",
    "已中断",
    "执行失败",
    "已结束",
  ] as const) {
    const current = new Map(chats);
    current.set(id, { ...chat, reply: "", state });
    assert.equal(
      readiness(task, current),
      ["已中断", "执行失败", "已结束"].includes(state) ? "blocked" : "waiting",
    );
  }
});
test("手动整理只出候选，单次调用、按请求取新标题、确认后同步，改名保留摘要", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "desk-organize-"));
  const store: Store = new Store(
    home,
    (t) => capture(t, chats, store.settings()).hash,
  );
  const db = new DatabaseSync(join(home, "state_5.sqlite"));
  t.after(() => {
    db.close();
    store.db.close();
    rmSync(home, { recursive: true, force: true });
  });
  db.exec(
    "CREATE TABLE threads(id TEXT PRIMARY KEY, archived INTEGER,source TEXT,thread_source TEXT,agent_role TEXT,attached_thread_parent_id TEXT)",
  );
  for (const key of [id, other])
    db.prepare("INSERT INTO threads VALUES(?,0,'vscode','user',NULL,NULL)").run(
      key,
    );
  const item = store.save({ ...task, auto: true });
  const before = store.get(item.id);
  let runs = 0;
  const queue = new SummaryQueue(
    store,
    {
      async run(prompt, _, _meter, manual) {
        runs++;
        assert.equal(prompt.includes("需求 123456"), !!manual);
        assert(!prompt.includes("sk-abcdefghijklmnopqr"));
        return {
          taskTitle: suggestion.task,
          summary: "核对中",
          threads: [id, other].map((id) => ({
            id,
            summary: "已检查",
            title: "名称" + runs,
          })),
          suggestions: [],
          progress: null,
          completions: [],
        };
      },
    },
    () => ({ chats, options: store.settings() }),
    () => new Map([[id, "需求 123456 sk-abcdefghijklmnopqr"]]),
  );
  const read = (value: Task) =>
    store.result(item.id, capture(value, chats, store.settings()).hash);
  const run = async (force: boolean) => {
    const request = queue.enqueue(item.id, force);
    await new Promise((resolve) => setImmediate(resolve));
    return request;
  };
  await run(false);
  assert(!read(item)?.answer?.proposal);
  for (const i of [2, 3]) {
    const request = await run(true);
    const result = read(item)?.answer;
    assert.equal(result?.proposal?.request, request);
    assert.equal(result?.proposal?.names[id], "名称" + i);
    assert.equal(result?.threads[0].title, "名称1");
    assert.deepEqual(result?.proposal?.source, suggestion.source);
    assert.deepEqual(store.get(item.id), before);
  }
  const p = read(item)!.answer!.proposal!;
  const edits = proposedEdits(item, chats, all, p).filter(
    (e) => e.key !== other,
  );
  const saved = await saveWithNames(
    store,
    home,
    applyEdits(item, edits, p),
    false,
    async (_, names) => {
      assert.deepEqual(names, new Map([[id, "名称3"]]));
    },
  );
  assert.equal(saved.title, suggestion.task);
  assert.equal(read(saved)?.stale, false);
  await run(false);
  assert.equal(runs, 3);
  const changed = store.save({ ...saved, goal: "不同目标" });
  assert.equal(read(changed), undefined);
});
