import test from "node:test";
import assert from "node:assert/strict";
import {
  appendFileSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  readFileSync,
  readdirSync,
  statSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import * as zlib from "node:zlib";
import { Store } from "./server/store";
import { Handoff, type HandoffProvider } from "./server/handoff";
import { SummaryContextLimitError } from "./server/ai";
import { syncDraftName } from "./server/rename";
import { collectHandoff } from "./server/handoff-history";
import { inputs } from "./server/api";
import type { Rpc } from "./server/app-server";

function fixture(t: any) {
  const home = mkdtempSync(join(tmpdir(), "handoff-test-"));
  const sessions = join(home, "sessions");
  mkdirSync(sessions);
  const db = new DatabaseSync(join(home, "state_5.sqlite"));
  db.exec(
    "CREATE TABLE threads(id TEXT PRIMARY KEY,title TEXT,name TEXT,cwd TEXT,archived INTEGER,source TEXT,thread_source TEXT,agent_role TEXT,attached_thread_parent_id TEXT,rollout_path TEXT,first_user_message TEXT)",
  );
  const store = new Store(home),
    source = randomUUID();
  const event = (ordinal: number, type: string, payload: object) => ({
    ordinal,
    timestamp: "2026-12-10T01:00:00Z",
    type,
    payload,
  });
  const message = (
    ordinal: number,
    text: string,
    role = "user",
    channel?: string,
  ) =>
    event(ordinal, "response_item", {
      type: "message",
      role,
      channel,
      content: [{ type: "input_text", text }],
    });
  function put(id: string, events: object[]) {
    const path = join(sessions, id + ".jsonl");
    writeFileSync(path, events.map((e) => JSON.stringify(e)).join("\n") + "\n");
    db.prepare(
      "INSERT OR REPLACE INTO threads VALUES(?,'测试',NULL,?,0,'vscode','user',NULL,NULL,?,NULL)",
    ).run(id, home, path);
    return path;
  }
  put(source, [
    event(0, "session_meta", { id: source }),
    message(1, "保留约束，禁止生产写入"),
    message(2, "代码仍待验证", "assistant"),
  ]);
  store.ingest([
    { id: source, title: "交接", project: "test", at: Date.now() },
  ]);
  const task = store.tasks()[0];
  const children = new Map<string, { id: string; cwd: string; ephemeral: false; name?: string }>();
  const run = async <T>(_home: string, work: (rpc: Rpc) => Promise<T>) =>
    work(async (method, params) => {
      const { threadId, name } = params as { threadId: string; name?: string };
      if (method === "thread/turns/list")
        return { data: threadId === source ? [{ status: "completed" }] : [] };
      if (method === "thread/start") {
        assert.deepEqual(params, {
          cwd: home, runtimeWorkspaceRoots: [home], ephemeral: false, threadSource: "user",
        });
        const child = { id: randomUUID(), cwd: home, ephemeral: false as const };
        children.set(child.id, child);
        return { thread: child, cwd: home, runtimeWorkspaceRoots: [home] };
      }
      const child = children.get(threadId);
      assert.ok(child);
      if (method === "thread/name/set") {
        assert.ok(name?.trim());
        child.name = name;
        put(child.id, [event(0, "session_meta", { id: child.id })]);
        db.prepare("UPDATE threads SET name=? WHERE id=?").run(name!, child.id);
        return {};
      }
      assert.equal(method, "thread/read");
      return { thread: child };
    });
  t.after(() => {
    db.close();
    store.db.close();
    rmSync(home, { recursive: true, force: true });
  });
  return { home, store, db, source, task, event, message, put, run, children };
}
async function ready(h: Handoff, task: string, source: string) {
  for (let n = 0; n < 200; n++) {
    const s = h.status(task, source);
    if (s.state !== "running" && s.state !== "cancelling") return s;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw Error("timeout");
}

test("来源日志压缩后可复用同一份摘要，连续打开独立草稿，来源更新后重新生成", { skip: !zlib.zstdCompressSync }, async (t) => {
  const f = fixture(t);
  const parent = randomUUID();
  const parentPath = f.put(parent, [
    f.message(1, "保留父会话约束"),
    f.message(2, "分叉后追加的父会话消息"),
  ]);
  const history = [
    f.event(2, "session_meta", {
      id: f.source,
      forked_from_id: parent,
      forked_from_ordinal_exclusive: 2,
    }),
    f.message(3, "保留原始约束"),
  ];
  const path = f.put(f.source, history);
  const opened: string[] = [];
  const prompts: string[] = [];
  const h = new Handoff(f.store, f.home, async (prompt) => {
    prompts.push(prompt);
    return { summary: "交接摘要" };
  }, collectHandoff, f.run, async (url) => { opened.push(url); });

  await h.start(f.task.id, f.source);
  const original = await ready(h, f.task.id, f.source);
  if (original.state !== "ready") throw Error(JSON.stringify(original));
  assert.match(prompts[0], /保留父会话约束/);
  assert.doesNotMatch(prompts[0], /分叉后追加/);

  for (const rollout of [path, parentPath]) {
    writeFileSync(rollout + ".zst", zlib.zstdCompressSync(readFileSync(rollout)));
    unlinkSync(rollout);
  }
  f.db.prepare("UPDATE threads SET rollout_path=? WHERE id=?").run(parentPath + ".zst", parent);
  await h.start(f.task.id, f.source);
  const compressed = await ready(h, f.task.id, f.source);
  if (compressed.state !== "ready") throw Error(JSON.stringify(compressed));
  assert.equal(compressed.fingerprint, original.fingerprint);
  assert.equal(prompts.length, 1);

  const draft = {
    id: f.task.id,
    source: f.source,
    fingerprint: compressed.fingerprint,
    summary: "交接摘要",
    message: "第一项",
    name: "第一份草稿",
    workspace: "shared" as const,
    request: randomUUID(),
  };
  await h.draft(draft);
  await h.draft(draft);
  await h.draft({ ...draft, request: randomUUID(), name: "第二份草稿", message: "第二项" });
  assert.equal(opened.length, 2);
  assert.equal(f.children.size, 2);
  assert.deepEqual(opened.map((url) => new URL(url).pathname.slice(1)), [...f.children.keys()]);
  assert.deepEqual([...f.children.values()].map((child) => child.name), ["第一份草稿", "第二份草稿"]);
  const draftPrompts = opened.map((url) => new URL(url).searchParams.get("prompt")!);
  assert.match(draftPrompts[0], /第一项/);
  assert.match(draftPrompts[1], /第二项/);
  const tokens = draftPrompts.map((prompt) => prompt.match(/\[Task Desk:([a-f0-9]+)\]/)?.[1]);
  assert.ok(tokens.every(Boolean));
  assert.notEqual(tokens[0], tokens[1]);

  f.put(f.source, [...history, f.message(4, "来源后续追加的验证")]);
  await assert.rejects(h.draft({ ...draft, request: randomUUID() }), /来源或任务已更新/);
  await h.start(f.task.id, f.source);
  const updated = await ready(h, f.task.id, f.source);
  if (updated.state !== "ready") throw Error(JSON.stringify(updated));
  assert.notEqual(updated.fingerprint, original.fingerprint);
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /来源后续追加的验证/);
});

test("当前工作空间按已保存的会话 ID 打开，切换项目后只关联原目录的目标会话", async (t) => {
  const f = fixture(t);
  const other = join(f.home, "other-project");
  mkdirSync(other);
  const opened: URL[] = [];
  const h = new Handoff(f.store, f.home, async () => ({ summary: "交接" }),
    collectHandoff, f.run, async (url) => { opened.push(new URL(url)); });
  await h.start(f.task.id, f.source);
  const s = await ready(h, f.task.id, f.source);
  if (s.state !== "ready") throw Error("生成失败");
  const input = {
    id: f.task.id, source: f.source, fingerprint: s.fingerprint, summary: s.summary!,
    message: "继续核对", workspace: "shared" as const, request: randomUUID(),
  };
  await h.draft(input);
  const id = opened[0].pathname.slice(1);
  assert.ok(f.children.get(id)?.name);
  const token = opened[0].searchParams.get("prompt")!.match(/\[Task Desk:([a-f0-9]+)\]/)![1];
  const event = {
    id, project: "test", title: "摘要续聊", cwd: f.home, created: Date.now() + 1,
    at: Date.now() + 1, token,
  };
  const reopened = new Store(f.home);
  t.after(() => reopened.db.close());
  reopened.ingest([{ ...event, empty: true, token: undefined }]);
  assert.equal(reopened.tasks().length, 1);
  reopened.ingest([{ ...event, id: randomUUID() }]);
  reopened.ingest([{ ...event, cwd: other, at: event.at + 10 }]);
  assert.equal(reopened.get(f.task.id)!.links.length, 1);
});

test("创建或回读时目录不匹配则拒绝打开摘要草稿", async (t) => {
  for (const stage of ["thread/start", "thread/read", "index"]) {
    const f = fixture(t);
    const other = join(f.home, "another-project");
    mkdirSync(other);
    const run = <T>(_home: string, work: (rpc: Rpc) => Promise<T>) =>
      f.run(f.home, (rpc) => work(async (method, params) => {
        const result = await rpc(method, params);
        if (method === "thread/read" && stage === "index") {
          const { threadId } = params as { threadId: string };
          f.db.prepare("UPDATE threads SET cwd=? WHERE id=?").run(other, threadId);
        }
        if (method !== stage) return result;
        const response = result as { thread: object };
        return { ...response, thread: { ...response.thread, cwd: other } };
      }));
    const h = new Handoff(f.store, f.home, async () => ({ summary: "交接" }),
      collectHandoff, run, async () => assert.fail("目录不符时不能打开草稿"));
    await h.start(f.task.id, f.source);
    const s = await ready(h, f.task.id, f.source);
    if (s.state !== "ready") throw Error("生成失败");
    const input = {
      id: f.task.id, source: f.source, fingerprint: s.fingerprint, summary: s.summary!,
      message: "", workspace: "shared" as const, request: randomUUID(),
    };
    await assert.rejects(h.draft(input), /目录不匹配/);
    if (stage !== "thread/start") {
      await assert.rejects(h.draft(input), /未核验通过/);
      assert.equal(f.children.size, 1);
    }
    assert.equal(f.store.db.prepare("SELECT count(*) AS n FROM chat_drafts").get()!.n, 0);
    assert.equal(f.store.db.prepare("SELECT count(*) AS n FROM fork_leases").get()!.n, 0);
  }
});

test("旧版已经打开的摘要草稿升级后仍按原标记关联", (t) => {
  const f = fixture(t);
  const now = Date.now();
  const token = randomUUID().replaceAll("-", "").slice(0, 20);
  const child = randomUUID();
  f.store.db.prepare("INSERT INTO chat_drafts VALUES(?,?,?,?)")
    .run(token, f.task.id, f.home, now);
  f.store.db.prepare("INSERT INTO handoff_drafts VALUES(?,?,?,?,?,?,?,?,'opened')")
    .run(randomUUID(), f.task.id, f.source, "legacy", token,
      "codex://threads/new?path=old&prompt=legacy", f.home, now);
  f.store.ingest([{
    id: child, title: "旧草稿", project: "test", created: now + 1, at: now + 2,
    cwd: join(f.home, "desktop-fallback"), token,
  }]);
  assert.equal(f.store.get(f.task.id)!.links.at(-1)?.id, child);
});

test("损坏的压缩日志拒绝生成摘要，压缩文件也必须在 sessions 内", async (t) => {
  const f = fixture(t);
  const path = f.put(f.source, [f.message(1, "原始内容")]);
  unlinkSync(path);
  const outside = join(f.home, "outside.jsonl.zst");
  writeFileSync(outside, "invalid zstd frame");
  symlinkSync(outside, path + ".zst");
  await assert.rejects(collectHandoff(f.home, f.source), /sessions/);
  unlinkSync(path + ".zst");
  writeFileSync(path + ".zst", readFileSync(outside));
  await assert.rejects(collectHandoff(f.home, f.source));
});

test("历史按 fork ordinal 读取父前缀，保留重复用户约束，排除隐藏分析、系统、工具和镜像", async (t) => {
  const f = fixture(t),
    parent = randomUUID();
  f.put(parent, [
    f.event(0, "session_meta", { id: parent }),
    f.message(1, "父约束"),
    f.message(2, "父分叉后不应带入"),
  ]);
  f.put(f.source, [
    f.event(2, "session_meta", {
      id: f.source,
      forked_from_id: parent,
      forked_from_ordinal_exclusive: 2,
    }),
    f.message(3, "可见"),
    f.message(4, "hidden secret", "assistant", "analysis"),
    f.message(5, "system secret", "system"),
    f.event(6, "response_item", {
      type: "function_call_output",
      output: "tool secret",
    }),
    f.event(7, "event_msg", { type: "user_message", message: "mirror secret" }),
    f.message(8, "可见"),
  ]);
  const s = await collectHandoff(f.home, f.source),
    text = s.chunks.join("");
  assert.equal(s.files, 2);
  assert.equal(s.messages, 3);
  assert.match(text, /父约束/);
  assert.doesNotMatch(
    text,
    /父分叉后|hidden secret|system secret|tool secret|mirror secret/,
  );
  assert.equal((text.match(/可见/g) || []).length, 2);
});

test("历史缺失、越界日志和超预算明确拒绝，执行中的来源可读", async (t) => {
  const f = fixture(t);
  const outside = join(f.home, "outside.jsonl");
  writeFileSync(outside, "{}");
  symlinkSync(outside, join(f.home, "sessions", "link.jsonl"));
  f.db
    .prepare("UPDATE threads SET rollout_path=? WHERE id=?")
    .run(join(f.home, "sessions", "link.jsonl"), f.source);
  await assert.rejects(collectHandoff(f.home, f.source), /sessions/);
  f.put(f.source, [
    f.event(0, "session_meta", { id: f.source }),
    f.event(1, "event_msg", { type: "task_started" }),
    f.message(2, "正在跑"),
  ]);
  const running = await collectHandoff(f.home, f.source);
  assert.equal(running.inProgress, true);
  assert.equal(running.records[0].text, "正在跑");
  f.put(f.source, [
    f.event(0, "session_meta", {
      id: f.source,
      forked_from_id: randomUUID(),
      forked_from_ordinal_exclusive: 2,
    }),
  ]);
  await assert.rejects(collectHandoff(f.home, f.source), /不完整/);
  f.put(f.source, [
    f.event(0, "session_meta", { id: f.source }),
    f.message(1, "x".repeat(1500001)),
  ]);
  await assert.rejects(collectHandoff(f.home, f.source), /预算/);
});

test("执行中只忽略末尾尚未写完的一条，完整行损坏或没有公开记录时拒绝生成", async (t) => {
  const f = fixture(t);
  const started = f.event(1, "event_msg", { type: "task_started" });
  f.put(f.source, [started]);
  await assert.rejects(collectHandoff(f.home, f.source), /没有可读/);
  const path = f.put(f.source, [started, f.message(2, "已保存")]);
  appendFileSync(path, '{"type":\n');
  await assert.rejects(collectHandoff(f.home, f.source), /不完整/);
  appendFileSync(path, JSON.stringify(f.message(3, "后续内容")));
  await assert.rejects(collectHandoff(f.home, f.source), /不完整/);
});

test("长消息分段完整保留，公开压缩摘要进入交接，图片只计数", async (t) => {
  const f = fixture(t),
    text = "a".repeat(70000) + "末尾约束";
  f.put(f.source, [
    f.event(0, "session_meta", { id: f.source }),
    f.message(1, text),
    f.event(2, "compacted", { message: "公开压缩内容" }),
    f.event(3, "response_item", {
      type: "message",
      role: "user",
      content: [{ type: "input_image", image_url: "secret image" }],
    }),
  ]);
  const s = await collectHandoff(f.home, f.source);
  assert.ok(s.chunks.length >= 3);
  assert.match(s.chunks.join(""), /末尾约束/);
  assert.match(s.chunks.join(""), /公开压缩内容/);
  assert.equal(s.images, 1);
  assert.doesNotMatch(s.chunks.join(""), /secret image/);
});

test("显式生成、持久化恢复、缓存复用和重新生成用量，发送草稿不调用 fork 或模型轮次", async (t) => {
  const f = fixture(t);
  let calls = 0,
    opens = 0,
    url = "";
  const provider: HandoffProvider = async (prompt, _s, meter) => {
    calls++;
    assert.match(prompt, /保留约束/);
    meter({ input: 10, output: 5, cached: 0 });
    return { summary: "目标：保留约束，禁止生产写入。验证：历史报告待核实。" };
  };
  let h = new Handoff(
    f.store,
    f.home,
    provider,
    collectHandoff,
    f.run,
    async (value) => {
      url = value;
      opens++;
    },
  );
  assert.equal(calls, 0);
  await h.start(f.task.id, f.source);
  let s = await ready(h, f.task.id, f.source);
  assert.equal(s.state, "ready");
  assert.equal(calls, 1);
  h = new Handoff(
    f.store,
    f.home,
    provider,
    collectHandoff,
    f.run,
    async (value) => {
      url = value;
      opens++;
    },
  );
  await h.start(f.task.id, f.source);
  await ready(h, f.task.id, f.source);
  assert.equal(calls, 1);
  await h.start(f.task.id, f.source, true);
  s = await ready(h, f.task.id, f.source);
  assert.equal(calls, 2);
  if (s.state !== "ready") throw Error("not ready");
  const input = {
    id: f.task.id,
    source: f.source,
    fingerprint: s.fingerprint,
    summary: [
      "## 目标与硬性约束",
      "- 保留只读验证范围。",
      "## 验证证据与失败",
      "- 基础验证已通过。",
      "## 未完成事项与下一步",
      "- 核对剩余用例。" + "详细验证记录。".repeat(240),
      "## 附录",
      "附录标记只应出现在文件中。",
    ].join("\n"),
    message: "先核查",
    name: "下一轮代码 CR",
    workspace: "shared" as const,
    request: randomUUID(),
  };
  await h.draft(input);
  await h.draft(input);
  assert.equal(opens, 1);
  assert.equal(calls, 2);
  const parsed = new URL(url);
  const child = parsed.pathname.slice(1);
  assert.notEqual(child, "new");
  assert.equal(f.children.get(child)?.cwd, f.home);
  assert.equal(parsed.searchParams.has("path"), false);
  assert.match(parsed.searchParams.get("prompt")!, /Task Desk:/);
  assert.match(parsed.searchParams.get("prompt")!, /先核查/);
  assert.doesNotMatch(parsed.searchParams.get("prompt")!, /下一轮代码 CR/);
  const prompt = parsed.searchParams.get("prompt")!;
  assert.match(prompt, /保留只读验证范围/);
  assert.match(prompt, /基础验证已通过/);
  assert.match(prompt, /核对剩余用例/);
  assert.doesNotMatch(prompt, /附录标记/);
  assert.ok(prompt.length < 700);
  const file = prompt.match(/^> `([^`\n]+)`$/m)?.[1];
  assert.ok(file);
  assert.ok(prompt.startsWith("> **完整交接摘要**\n"));
  assert.ok(prompt.indexOf(file) < prompt.indexOf("先核查"));
  assert.match(file.split("/").at(-1)!, /^\d{4}-\d{2}-\d{2} 交接 [a-f0-9]{20}\.md$/);
  assert.ok(readFileSync(file, "utf8").includes(input.summary));
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const dir = join(f.home, "task-desk", "handoffs");
  assert.deepEqual(readdirSync(dir), [file.split("/").at(-1)]);
  const dated = new Date(Date.now() - 31 * 86400000);
  const expired = join(dir, "0".repeat(20) + ".md");
  const expiredNamed = join(dir, `2026-01-01 交接 ${"1".repeat(20)}.md`);
  const other = join(dir, "manual.md");
  for (const path of [expired, expiredNamed, other]) {
    writeFileSync(path, "示例");
    utimesSync(path, dated, dated);
  }
  new Handoff(f.store, f.home);
  assert.deepEqual(readdirSync(dir).sort(), [file.split("/").at(-1), "manual.md"].sort());
  assert.equal(f.store.get(f.task.id)!.links.length, 1); // only associate after send
  const renamed: [string, string][] = [];
  const sync = async (home: string, names: Map<string, string>) => {
    assert.equal(home, f.home);
    renamed.push(...names);
  };
  await syncDraftName(f.store, f.home, sync);
  assert.deepEqual(renamed, []);
  const token = parsed.searchParams
    .get("prompt")!
    .match(/\[Task Desk:([a-f0-9]+)\]/)![1];
  f.store.ingest([
    {
      id: child,
      title: "摘要续聊",
      project: "test",
      at: Date.now() + 20,
      created: Date.now() + 20,
      cwd: f.home,
      token,
    },
  ]);
  assert.deepEqual(f.store.get(f.task.id)!.links.at(-1), {
    id: child, alias: input.name,
  });
  assert.equal(f.store.tasks().length, 1);
  const reopened = new Store(f.home);
  t.after(() => reopened.db.close());
  let attempts = 0;
  await Promise.all([
    syncDraftName(f.store, f.home, async () => {
      attempts++;
      throw Error("桌面会话仍在加载");
    }),
    syncDraftName(reopened, f.home, sync),
  ]);
  assert.equal(attempts, 1);
  assert.deepEqual(renamed, []);
  reopened.db.prepare("UPDATE chat_draft_names SET retry=0 WHERE thread=?").run(child);
  await syncDraftName(reopened, f.home, sync);
  await syncDraftName(f.store, f.home, sync);
  assert.deepEqual(renamed, [[child, input.name]]);
  assert.equal(
    f.store.db
      .prepare("SELECT count(*) AS n FROM desk_usage WHERE outcome='success'")
      .get()!.n,
    2,
  );
});

test("失败记录用量，重试仅复用成功分段，输入和输出凭据脱敏", async (t) => {
  const f = fixture(t);
  f.put(f.source, [
    f.event(0, "session_meta", { id: f.source }),
    f.message(1, "开头约束 password=supersecretvalue " + "x".repeat(40000)),
  ]);
  let calls = 0,
    fail = true;
  const provider: HandoffProvider = async (prompt, _s, meter) => {
    calls++;
    assert.doesNotMatch(prompt, /supersecretvalue/);
    meter({ input: 10, output: 1, cached: 0 });
    const input = JSON.parse(prompt.slice(prompt.indexOf("\n") + 1));
    if (input.total === 1) throw new SummaryContextLimitError("模拟上下文不足");
    if (input.part === 2 && fail) throw Error("模拟分段失败");
    return { summary: "保留约束。api_key=outputsecretvalue，验证待核实。" };
  };
  const h = new Handoff(f.store, f.home, provider, collectHandoff, f.run);
  await h.start(f.task.id, f.source);
  assert.equal((await ready(h, f.task.id, f.source)).state, "failed");
  assert.equal(calls, 3);
  fail = false;
  await h.start(f.task.id, f.source);
  const s = await ready(h, f.task.id, f.source);
  assert.equal(s.state, "ready");
  assert.equal(calls, 6);
  if (s.state === "ready") assert.doesNotMatch(s.summary!, /outputsecretvalue/);
  assert.equal(
    f.store.db
      .prepare("SELECT count(*) AS n FROM desk_usage WHERE outcome='failed'")
      .get()!.n,
    3,
  );
});

test("预算内的历史只调用一次 AI 并包含所有分段", async (t) => {
  const f = fixture(t);
  f.put(f.source, [
    f.event(0, "session_meta", { id: f.source }),
    f.message(1, "首段约束 " + "x".repeat(35_000) + " 末段待办"),
  ]);
  let calls = 0;
  const h = new Handoff(f.store, f.home, async (prompt) => {
    calls++;
    assert.match(prompt, /首段约束/);
    assert.match(prompt, /末段待办/);
    assert.match(prompt, /1200–1800 字/);
    return { summary: "整段摘要" };
  }, collectHandoff, f.run);
  await h.start(f.task.id, f.source);
  const result = await ready(h, f.task.id, f.source);
  assert.equal(result.state, "ready");
  assert.equal(calls, 1);
});

test("有旧分段缓存的失败任务重试时优先单次摘要", async (t) => {
  const f = fixture(t);
  f.put(f.source, [
    f.event(0, "session_meta", { id: f.source }),
    f.message(1, "交接约束 " + "x".repeat(40_000)),
  ]);
  let retry = false;
  const calls: string[] = [];
  const provider: HandoffProvider = async (prompt) => {
    const input = JSON.parse(prompt.slice(prompt.indexOf("\n") + 1));
    calls.push(input.fast ? "fast" : String(input.part));
    if (!retry && input.fast) throw new SummaryContextLimitError("模拟旧任务上下文不足");
    if (!retry && input.part === 2) throw Error("模拟旧分段失败");
    return { summary: "交接摘要" };
  };
  const h = new Handoff(f.store, f.home, provider, collectHandoff, f.run);
  await h.start(f.task.id, f.source);
  assert.equal((await ready(h, f.task.id, f.source)).state, "failed");
  retry = true;
  calls.length = 0;
  await h.start(f.task.id, f.source);
  const result = await ready(h, f.task.id, f.source);
  if (result.state !== "ready") throw Error("重试没有生成摘要");
  assert.equal(result.total, 1);
  assert.deepEqual(calls, ["fast"]);
});

test("长历史一次生成，保留早期用户约束和最近验证，报告压缩范围", async (t) => {
  const f = fixture(t);
  f.put(f.source, [
    f.event(0, "session_meta", { id: f.source }),
    f.message(1, "早期硬性约束"),
    ...Array.from({ length: 80 }, (_, i) =>
      f.message(i + 2, "旧进展" + i + "甲".repeat(1000), "assistant", "commentary"),
    ),
    f.message(82, "最近用户指令"),
    f.message(83, "最终验证证据", "assistant", "final"),
  ]);
  let calls = 0;
  const h = new Handoff(f.store, f.home, async (prompt, settings) => {
    calls++;
    assert.ok(Buffer.byteLength(prompt) < 64 * 1024);
    assert.equal(settings.effort, "low");
    assert.match(prompt, /早期硬性约束/);
    assert.match(prompt, /最近用户指令/);
    assert.match(prompt, /最终验证证据/);
    return { summary: "可核验的交接摘要" };
  }, collectHandoff, f.run);
  await h.start(f.task.id, f.source);
  const result = await ready(h, f.task.id, f.source);
  assert.equal(result.state, "ready");
  if (result.state === "ready") {
    assert.equal(result.total, 1);
    assert.ok((result.omitted ?? 0) > 0);
  }
  assert.equal(calls, 1);
});

test("已结束的来源发生更新时拒绝旧草稿且不创建工作树", async (t) => {
  const f = fixture(t);
  let trees = 0;
  const h = new Handoff(
    f.store,
    f.home,
    async () => ({ summary: "交接摘要" }),
    collectHandoff,
    f.run,
    async () => {},
    () => {
      trees++;
      return { cwd: f.home, branch: "test" };
    },
  );
  await h.start(f.task.id, f.source);
  const s = await ready(h, f.task.id, f.source);
  if (s.state !== "ready") throw Error("not ready");
  f.put(f.source, [
    f.event(0, "session_meta", { id: f.source }),
    f.message(1, "新目标"),
  ]);
  await assert.rejects(
    h.draft({
      id: f.task.id,
      source: f.source,
      fingerprint: s.fingerprint,
      summary: s.summary!,
      message: "",
      workspace: "worktree",
      request: randomUUID(),
    }),
    /已更新/,
  );
  assert.equal(trees, 0);
});

test("执行中的摘要只覆盖开始时的公开记录，后续追加及本轮结束不影响打开草稿", async (t) => {
  const f = fixture(t);
  const events = [
    f.event(0, "session_meta", { id: f.source }),
    f.message(1, "前一轮要求"),
    f.event(2, "event_msg", { type: "task_started" }),
    f.message(3, "本轮已保存"),
    f.message(4, "检查进行中", "assistant", "commentary"),
  ];
  const path = f.put(f.source, events);
  const later = f.message(5, "生成期间的新进展", "assistant");
  const line = JSON.stringify(later);
  appendFileSync(path, line.slice(0, 35));
  const prompts: string[] = [];
  const urls: URL[] = [];
  const h = new Handoff(f.store, f.home, async (prompt) => {
    prompts.push(prompt);
    if (prompts.length === 1) appendFileSync(path, line.slice(35) + "\n");
    return { summary: "已保存的工作进展" };
  }, collectHandoff, f.run, async url => { urls.push(new URL(url)); });
  await h.start(f.task.id, f.source);
  const first = await ready(h, f.task.id, f.source);
  if (first.state !== "ready") throw Error(JSON.stringify(first));
  assert.ok(first.snapshotAt);
  assert.equal(first.messages, 3);
  assert.match(prompts[0], /前一轮要求/);
  assert.match(prompts[0], /本轮已保存/);
  assert.match(prompts[0], /检查进行中/);
  assert.doesNotMatch(prompts[0], /生成期间的新进展/);
  const draft = {
    id: f.task.id, source: f.source, fingerprint: first.fingerprint, summary: first.summary!,
    message: "接着核对", workspace: "shared" as const, request: randomUUID(),
  };
  await h.draft(draft);
  assert.equal(urls.length, 1);
  assert.match(urls[0].searchParams.get("prompt")!, /截至/);
  appendFileSync(path, JSON.stringify(f.event(6, "event_msg", { type: "task_complete" })) + "\n");
  await h.draft({ ...draft, request: randomUUID() });
  assert.equal(urls.length, 2);
  await h.start(f.task.id, f.source);
  const latest = await ready(h, f.task.id, f.source);
  if (latest.state !== "ready") throw Error(JSON.stringify(latest));
  assert.equal(latest.snapshotAt, undefined);
  assert.notEqual(latest.fingerprint, first.fingerprint);
  assert.match(prompts[1], /生成期间的新进展/);
});

test("来源服务报告执行中时可以生成摘要，已引用的消息被改写则拒绝旧草稿", async (t) => {
  const f = fixture(t);
  const running = async <T>(_home: string, work: (rpc: Rpc) => Promise<T>) =>
    work(async () => ({ data: [{ status: "inProgress" }] }));
  const h = new Handoff(
    f.store,
    f.home,
    async () => ({ summary: "执行中的摘要" }),
    collectHandoff,
    running,
  );
  await h.start(f.task.id, f.source);
  const s = await ready(h, f.task.id, f.source);
  if (s.state !== "ready") throw Error(JSON.stringify(s));
  assert.ok(s.snapshotAt);
  f.put(f.source, [f.message(1, "替换了原来的要求")]);
  await assert.rejects(h.draft({
    id: f.task.id, source: f.source, fingerprint: s.fingerprint, summary: s.summary!,
    message: "", workspace: "shared", request: randomUUID(),
  }), /已更新/);
});

test("打开不确定时复用持久请求，不重复建工作树或打开新草稿", async (t) => {
  const f = fixture(t);
  const workdir = join(f.home, "new-worktree");
  let trees = 0,
    opens = 0;
  const h = new Handoff(
    f.store,
    f.home,
    async () => ({ summary: "交接摘要" }),
    collectHandoff,
    f.run,
    async (url) => {
      opens++;
      const params = new URL(url).searchParams;
      assert.equal(params.get("path"), workdir);
      const file = params.get("prompt")?.match(/^> `([^`\n]+)`$/m)?.[1];
      assert.ok(file);
      assert.match(readFileSync(file, "utf8"), /交接摘要/);
      throw Error("打开超时");
    },
    () => {
      trees++;
      mkdirSync(workdir);
      return { cwd: workdir, branch: "test" };
    },
  );
  await h.start(f.task.id, f.source);
  const s = await ready(h, f.task.id, f.source);
  if (s.state !== "ready") throw Error("not ready");
  const input = {
    id: f.task.id,
    source: f.source,
    fingerprint: s.fingerprint,
    summary: s.summary!,
    message: "",
    workspace: "worktree" as const,
    request: randomUUID(),
  };
  await assert.rejects(h.draft(input), /不确定/);
  await assert.rejects(h.draft(input), /不确定/);
  assert.equal(trees, 1);
  assert.equal(opens, 1);
  assert.equal(readdirSync(join(f.home, "task-desk", "handoffs")).length, 1);
  await assert.rejects(h.draft({ ...input, message: "改变" }), /另一份/);
});

test("跨窗口单飞保护，另一实例不重置生成任务，失效租约可恢复", async (t) => {
  const f = fixture(t);
  let finish!: (value: { summary: string }) => void;
  const provider: HandoffProvider = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  const first = new Handoff(f.store, f.home, provider, collectHandoff, f.run);
  await first.start(f.task.id, f.source);
  const second = new Handoff(f.store, f.home, provider, collectHandoff, f.run);
  assert.equal(second.status(f.task.id, f.source).state, "running");
  await assert.rejects(second.start(f.task.id, f.source), /另一窗口/);
  for (let i = 0; i < 200 && !finish; i++)
    await new Promise((r) => setTimeout(r, 5));
  finish({ summary: "跨窗口测试摘要" });
  assert.equal((await ready(first, f.task.id, f.source)).state, "ready");
  const row = f.store.db.prepare("SELECT key,body FROM handoff_jobs").get()!;
  const job = JSON.parse(String(row.body));
  job.state = "running";
  f.store.db
    .prepare("UPDATE handoff_jobs SET body=? WHERE key=?")
    .run(JSON.stringify(job), row.key);
  assert.equal(second.status(f.task.id, f.source).state, "failed");
});

test("摘要 API 限制参数，不允许将任意长文本混入普通创建路径", () => {
  const ids = { id: randomUUID(), source: randomUUID() };
  assert.equal(
    inputs.desk_handoff.safeParse({ ...ids, action: "start" }).success,
    true,
  );
  assert.equal(
    inputs.desk_handoff.safeParse({
      ...ids,
      action: "draft",
      summary: "x".repeat(6001),
    }).success,
    false,
  );
  assert.equal(
    inputs.desk_chat.safeParse({
      id: ids.id,
      draft: { cwd: "/tmp", message: "x".repeat(2001) },
    }).success,
    false,
  );
});

test("读取历史前立刻返回准备进度，另一窗口可以取消同一次生成", async (t) => {
  const f = fixture(t);
  let enteredRead!: () => void;
  const entered = new Promise<void>((resolve) => { enteredRead = resolve; });
  let finishRead!: () => void;
  const reading = new Promise<void>((resolve) => { finishRead = resolve; });
  let calls = 0;
  const h = new Handoff(f.store, f.home, async () => {
    calls++;
    return { summary: "不应生成" };
  }, async (home, source, signal) => {
    enteredRead();
    let abort: (() => void) | undefined;
    try {
      await Promise.race([reading, new Promise<void>((_resolve, reject) => {
        abort = () => reject(signal?.reason);
        signal?.addEventListener("abort", abort, { once: true });
      })]);
      return await collectHandoff(home, source, signal);
    } finally {
      if (abort) signal?.removeEventListener("abort", abort);
    }
  }, f.run);
  const finished = Date.now() - 60_000;
  const insertJob = f.store.db.prepare("INSERT INTO handoff_jobs VALUES(?,?)");
  for (const [index, seconds] of [2, 23, 35, 60, 72].entries()) {
    insertJob.run(`past-${index}`, JSON.stringify({
      state: "ready", total: seconds === 72 ? 3 : 1,
      startedAt: finished - seconds * 1000,
      generatedAt: new Date(finished).toISOString(),
    }));
  }
  const start = await h.start(f.task.id, f.source);
  const second = new Handoff(f.store, f.home);
  try {
    const status = second.status(f.task.id, f.source);
    assert.equal(status.state, "running");
    if (status.state !== "running") throw Error("缺少准备阶段");
    assert.equal(start.phase, "checking");
    assert.deepEqual(status.timing, { typical: 35, upper: 60 });
    assert.ok(status.runId);
    await entered;
    const readingStatus = second.status(f.task.id, f.source);
    assert.equal(readingStatus.state, "running");
    if (readingStatus.state === "running") assert.equal(readingStatus.phase, "reading");
    assert.equal(second.cancel(f.task.id, f.source, status.runId!).state, "cancelling");
    assert.equal((await ready(h, f.task.id, f.source)).state, "cancelled");
  } finally {
    finishRead();
    await ready(h, f.task.id, f.source);
  }
  assert.equal(h.status(f.task.id, f.source).state, "cancelled");
  assert.equal(calls, 0);
});

test("长历史最多同时处理两个分段，按原序合并并可停止在途模型", async (t) => {
  const f = fixture(t);
  const snapshot = {
    chunks: ["first", "second", "third"].map((part) => part + "字".repeat(23_000)),
    records: [{ source: f.source, role: "user", text: "fixture" }],
    messages: 3, images: 0, files: 1,
    cwd: f.home, fingerprint: "fixture",
  };
  const pending = new Map<number, (value: { summary: string }) => void>();
  let stopped = 0;
  let merge: string[] | undefined;
  const provider: HandoffProvider = async (prompt, _settings, _meter, signal) => {
    const input = JSON.parse(prompt.slice(prompt.indexOf("\n") + 1));
    if (input.fast) throw new SummaryContextLimitError("模拟上下文不足");
    if (input.parts) {
      merge = input.parts;
      return { summary: "合并摘要" };
    }
    return new Promise((resolve, reject) => {
      const abort = () => {
        pending.delete(input.part);
        stopped++;
        reject(signal.reason);
      };
      signal?.addEventListener("abort", abort, { once: true });
      pending.set(input.part, (result) => {
        signal?.removeEventListener("abort", abort);
        resolve(result);
      });
    });
  };
  const h = new Handoff(f.store, f.home, provider, async () => snapshot, f.run);
  const started = await h.start(f.task.id, f.source);
  try {
    await new Promise((r) => setImmediate(r));
    assert.deepEqual([...pending.keys()], [1, 2]);
    pending.get(2)!({ summary: "第二段" });
    pending.delete(2);
    await new Promise((r) => setImmediate(r));
    assert.deepEqual([...pending.keys()], [1, 3]);
    const partial = h.status(f.task.id, f.source);
    assert.equal(partial.state, "running");
    if (partial.state === "running") assert.equal(partial.done, 1);
    h.cancel(f.task.id, f.source, started.runId!);
    const cancelled = await ready(h, f.task.id, f.source);
    assert.equal(cancelled.state, "cancelled");
    assert.equal(stopped, 2);
    assert.equal(merge, undefined);
    await h.start(f.task.id, f.source);
    await new Promise((r) => setImmediate(r));
    assert.deepEqual([...pending.keys()], [1, 3]);
    assert.equal(h.cancel(f.task.id, f.source, started.runId!).state, "running");
    pending.get(3)!({ summary: "第三段" });
    pending.get(1)!({ summary: "第一段" });
    assert.equal((await ready(h, f.task.id, f.source)).state, "ready");
    assert.deepEqual(merge, ["第一段", "第二段", "第三段"]);
  } finally {
    // Unblock the baseline even if it starts the chunks serially.
    for (let i = 0; i < 4; i++) {
      for (const finish of pending.values()) finish({ summary: "cleanup" });
      await new Promise((r) => setImmediate(r));
    }
    await ready(h, f.task.id, f.source);
  }
});
