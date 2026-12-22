import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { Store } from "./server/store";
import { newChat } from "./server/new-chat";
import { addFolder, blankWorkspaces, folderScript } from "./server/workspaces";
import { folderRequest, workspaceOptions } from "./workspaces";
import { inputs } from "./server/api";

test("Codex 当前目录与同名工作空间按完整路径去重，来源范围保持独立", (t) => {
  const home = mkdtempSync(join(tmpdir(), "desk-spaces-"));
  const store = new Store(home);
  t.after(() => {
    store.db.close();
    rmSync(home, { recursive: true, force: true });
  });
  const a = join(home, "a", "repo"),
    b = join(home, "b", "repo");
  for (const dir of [a, b]) mkdirSync(dir, { recursive: true });
  const file = join(home, ".codex-global-state.json");
  writeFileSync(
    file,
    JSON.stringify({
      "electron-owner-value:active-workspace-roots:one": [b],
      "electron-owner-value:electron-saved-workspace-roots:one": [
        a,
        b,
        b + "/",
        file,
        join(home, "missing"),
        null,
      ],
    }),
  );
  const spaces = blankWorkspaces(store, home, [a]);
  assert.deepEqual(spaces, { dirs: [a], current: b, saved: [a, b] });
  assert.deepEqual(
    workspaceOptions(spaces).map((o) => o.path),
    [a, b],
  );
  assert.equal(workspaceOptions(blankWorkspaces(store, home, []))[0].path, b);
  writeFileSync(file, "{");
  assert.deepEqual(blankWorkspaces(store, home, [a]), { dirs: [a] });
});

test("取消选择不写入，系统选择的文件夹可跨重启使用，允许切换单一任务目录", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "desk-blank-"));
  let store = new Store(home);
  const db = new DatabaseSync(join(home, "state_5.sqlite"));
  t.after(() => {
    db.close();
    store.db.close();
    rmSync(home, { recursive: true, force: true });
  });
  db.exec(
    "CREATE TABLE threads(id TEXT PRIMARY KEY,cwd TEXT,first_user_message TEXT,archived INTEGER,source TEXT,thread_source TEXT,agent_role TEXT,attached_thread_parent_id TEXT)",
  );
  const id = randomUUID(),
    other = join(home, "目录 + space #1");
  mkdirSync(other);
  db.prepare(
    "INSERT INTO threads VALUES(?,?,'test',0,'vscode','user',NULL,NULL)",
  ).run(id, home);
  store.ingest([{ id, title: "task", at: Date.now(), project: "repo" }]);
  const [task] = store.tasks();
  assert.ok(
    inputs.desk_chat.safeParse({ id: task.id, draft: folderRequest }).success,
  );
  assert.equal((await addFolder(store, async () => "")).selected, null);
  assert.deepEqual(await newChat(store, home, task.id), { dirs: [home] });
  await assert.rejects(
    addFolder(store, async () => join(home, "missing")),
    /不可用/,
  );
  await addFolder(store, async () => other + "/");
  await addFolder(store, async () => other);
  assert.equal(
    store.db.prepare("select count(*) n from chat_drafts").get()!.n,
    0,
  );
  store.db.close();
  store = new Store(home);
  assert.deepEqual(await newChat(store, home, task.id), {
    dirs: [home],
    added: [other],
  });
  const launch = () =>
    newChat(
      store,
      home,
      task.id,
      { cwd: other, message: "测试" },
      async (url) => {
        assert.equal(new URL(url).searchParams.get("path"), other);
      },
    );
  await launch();
  assert.equal(
    store.db.prepare("select cwd from chat_drafts").get()!.cwd,
    other,
  );
  rmSync(other, { recursive: true });
  await assert.rejects(launch(), /不可用/);
});

test(
  "macOS 系统选择器脚本可编译",
  { skip: process.platform !== "darwin" },
  (t) => {
    const home = mkdtempSync(join(tmpdir(), "desk-dialog-"));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    execFileSync("/usr/bin/osacompile", [
      "-o",
      join(home, "picker.scpt"),
      "-e",
      folderScript,
    ]);
  },
);

test("无关联会话也可以直接选用已保存的 Codex 目录，不向来源会话列表添加候选", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "desk-no-links-"));
  const store = new Store(home);
  t.after(() => {
    store.db.close();
    rmSync(home, { recursive: true, force: true });
  });
  const id = randomUUID();
  store.save({
    id,
    version: 0,
    kind: store.kinds().automatic,
    title: "新任务",
    project: "个人",
    stage: "active",
    goal: "",
    note: "",
    block: "",
    due: "",
    auto: false,
    links: [],
  });
  writeFileSync(
    join(home, ".codex-global-state.json"),
    JSON.stringify({
      "active-workspace-roots": [home],
      "electron-saved-workspace-roots": [home],
    }),
  );
  assert.deepEqual(await newChat(store, home, id), {
    dirs: [],
    current: home,
    saved: [home],
  });
  let path = "";
  await newChat(
    store,
    home,
    id,
    { cwd: home, message: "开始" },
    async (url) => {
      path = new URL(url).searchParams.get("path") ?? "";
    },
  );
  assert.equal(path, home);
});

test("优先按 Codex 项目表和项目映射解析当前工作空间，不混入旧目录", (t) => {
  const home = mkdtempSync(join(tmpdir(), "desk-projects-"));
  const store = new Store(home);
  t.after(() => {
    store.db.close();
    rmSync(home, { recursive: true, force: true });
  });
  const db = new DatabaseSync(join(home, "state_5.sqlite"));
  db.exec(
    "CREATE TABLE projects(id TEXT,name TEXT,position INTEGER); CREATE TABLE project_roots(project_id TEXT,path TEXT,position INTEGER); INSERT INTO projects VALUES('new','当前项目',0)",
  );
  const root = join(home, "repo");
  mkdirSync(root);
  db.prepare("INSERT INTO project_roots VALUES('new',?,0)").run(root);
  db.close();
  writeFileSync(
    join(home, ".codex-global-state.json"),
    JSON.stringify({
      "electron-owner-value:selected-project:one": {
        type: "local",
        projectId: "old",
      },
      "app-server-project-id-by-legacy-project-id-by-host": {
        ["local:" + home]: { old: "new" },
      },
      "electron-owner-value:active-workspace-roots:one": [home],
      "electron-owner-value:electron-saved-workspace-roots:one": [home],
    }),
  );
  assert.deepEqual(blankWorkspaces(store, home, []), {
    dirs: [],
    saved: [root],
    current: root,
    names: { [root]: "当前项目" },
  });
});
