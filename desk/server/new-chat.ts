import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { addFolder, available, blankWorkspaces } from "./workspaces.js";
import { folderRequest, workspaceOptions } from "../workspaces.js";
import { normalize } from "node:path";
import { promisify } from "node:util";
import { primaryDirectories } from "../../server/local-data.js";
import type { Store } from "./store.js";

export async function openDraft(url: string) {
  if (process.platform !== "darwin") throw Error("当前仅支持 macOS 桌面端。");
  try {
    await promisify(execFile)("/usr/bin/open", [url], { timeout: 10000 });
  } catch {
    throw Error("无法打开 Codex，请检查桌面端是否已安装。");
  }
}

export async function newChat(
  store: Store,
  home: string,
  id: string,
  draft?: { cwd: string; message: string },
  open = openDraft,
) {
  const task = store.get(id);
  if (!task || task.stage === "done") throw Error("请先重新打开任务");
  if (task.links.length >= 100) throw Error("此任务已关联 100 条会话");
  if (
    draft?.cwd === folderRequest.cwd &&
    draft.message === folderRequest.message
  )
    return addFolder(store);
  const dirs = task.links.length
    ? primaryDirectories(
        home,
        task.links.map((l) => l.id),
      ).filter(available)
    : [];
  const workspaces = blankWorkspaces(store, home, dirs);
  if (!draft) return workspaces;
  const cwd = normalize(draft.cwd.trim());
  if (!available(cwd)) throw Error("工作目录不可用，请重新选择文件夹。");
  if (!workspaceOptions(workspaces).some((option) => option.path === cwd))
    throw Error("工作空间目录已变化，请重新选择。");
  const token = randomBytes(10).toString("hex");
  const url = new URL("codex://threads/new");
  url.searchParams.set("path", cwd);
  url.searchParams.set(
    "prompt",
    draft.message.trim() + "\n\n[Task Desk:" + token + "]",
  );
  const now = Date.now();
  store.db
    .prepare("DELETE FROM chat_drafts WHERE created<?")
    .run(now - 86400000);
  store.db
    .prepare("INSERT INTO chat_drafts VALUES(?,?,?,?)")
    .run(token, id, cwd, now);
  try {
    await open(url.href);
  } catch (error) {
    store.db.prepare("DELETE FROM chat_drafts WHERE token=?").run(token);
    throw error;
  }
  return { opened: true };
}
