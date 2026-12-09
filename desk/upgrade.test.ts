import test from "node:test";
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { cp, mkdir, mkdtemp, rm, writeFile, rename } from "node:fs/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { describe, launcherId, updateDirectory } from "./server/release";
import { Store } from "./server/store";
import type { Task } from "./model";

test("热更新等待请求与队列，拒绝损坏构建，冷启动可回退", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "desk-hot-"));
  const root = join(home, "cache", "old");
  await cp(resolve("releases/task-desk/plugins/codex-task-desk"), root, {
    recursive: true,
  });
  const dir = join(home, updateDirectory);
  const host = launcherId(root);
  const pointer = join(dir, host + ".current");
  // 启动器和所有 Worker 都从隔离进程继承同一个临时目录。
  const marker = crypto.randomUUID();
  const store = new Store(home);
  store.changeKind({ action: "add", name: marker.slice(0, 24), version: 0 });
  store.db.close();
  async function connect() {
    const client = new Client({ name: "task-desk-upgrade-test", version: "1" });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ["runtime/server/index.mjs"],
        cwd: root,
        env: { CODEX_HOME: home, HOME: home, PATH: process.env.PATH ?? "" },
        stderr: "pipe",
      }),
    );
    return client;
  }
  let client = await connect();
  t.after(async () => {
    await client.close();
    await rm(home, { recursive: true, force: true });
  });
  async function call(name: string, args: Record<string, unknown> = {}) {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, JSON.stringify(result.content));
    return result.structuredContent as Record<string, unknown>;
  }
  async function snapshot() {
    return (await call("desk_snapshot")) as {
      tasks: Task[];
      kinds: { items: { name: string }[] };
      release: { id: string; failed: boolean };
    };
  }
  const initial = await snapshot();
  assert.ok(
    initial.kinds.items.some((k) => k.name === marker.slice(0, 24)),
    "后台未使用测试专用数据库，停止写入",
  );
  assert.equal(initial.tasks.length, 0);
  const uri = (
    (await client.listTools()).tools.find((t) => t.name === "desk_open")!._meta
      ?.ui as { resourceUri: string }
  ).resourceUri;
  const page = (await client.readResource({ uri })).contents[0];
  assert.ok("text" in page);
  const html = page.text;
  const original = await call("desk_save", {
    task: {
      id: crypto.randomUUID(),
      title: "保留任务",
      version: 0,
      kind: "其他",
      project: "例子",
      goal: "",
      note: "",
      stage: "active",
      auto: false,
      due: "",
      block: "",
      links: [],
    },
  });
  const check = new Store(home);
  try {
    assert.equal(check.tasks()[0]?.id, original.id);
  } finally {
    check.db.close();
  }
  async function stage(version: string, source: string) {
    const tmp = join(home, version);
    await mkdir(join(tmp, "runtime/server"), { recursive: true });
    await mkdir(join(tmp, "runtime/ui"), { recursive: true });
    await writeFile(join(tmp, "runtime/ui/index.html"), html);
    await writeFile(join(tmp, "runtime/server/worker.mjs"), source);
    const build = describe(tmp, version, host);
    await writeFile(join(tmp, "release.json"), JSON.stringify(build));
    await mkdir(dir, { recursive: true });
    await rename(tmp, join(dir, build.id));
    return build.id;
  }
  const worker = `import {parentPort} from 'node:worker_threads'
 parentPort.on("message",({id,name,pause})=>{
   if(pause)return
   const slow=name==="desk_usage"
   setTimeout(()=>parentPort.postMessage({id,value:{test:name},busy:slow}),slow?250:0)
 })
 parentPort.postMessage({ready:true,protocol:1})`;
  const first = await stage("test-one", worker);
  const second = await stage("test-two", worker);
  // 模拟宿主清除旧版插件缓存。已启动的进程仍须能加载独立目录中的 Worker。
  await rm(root, { recursive: true });
  await writeFile(pointer, first);
  assert.equal((await snapshot()).release.id, first);
  const slow = call("desk_usage", { from: 0, mode: "all" });
  // 同一 stdio 连接按序接收，两次请求交错时不能替换仍在工作的 Worker。
  assert.equal((await snapshot()).release.id, first);
  await writeFile(pointer, second);
  assert.equal((await snapshot()).release.id, first);
  assert.deepEqual(await slow, { test: "desk_usage" });
  assert.equal((await snapshot()).release.id, first);
  assert.equal((await snapshot()).release.id, second);
  const broken = await stage("broken", 'throw Error("fixture")');
  await writeFile(pointer + ".previous", second);
  await writeFile(pointer, broken);
  const fallback = await snapshot();
  assert.equal(fallback.release.id, second);
  assert.ok(fallback.release.failed);
  await cp(resolve("releases/task-desk/plugins/codex-task-desk"), root, {
    recursive: true,
  });
  await client.close();
  client = await connect();
  assert.equal((await snapshot()).release.id, second);
  await writeFile(join(dir, first, "runtime/ui/index.html"), "corrupt");
  await writeFile(pointer, first);
  assert.equal((await snapshot()).release.id, second);
  await rm(pointer);
  await client.close();
  client = await connect();
  const restored = await snapshot();
  assert.equal(restored.tasks.length, 1);
  assert.equal(restored.tasks[0].id, original.id);
});
