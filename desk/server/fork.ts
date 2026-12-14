import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, relative, resolve } from "node:path";
import { withServer } from "./app-server.js";
import { syncNames } from "./rename.js";
import { z } from "zod";
import { primaryDirectories } from "../../server/local-data.js";
import type { Store } from "./store.js";

type Request = {
  id: string;
  source: string;
  workspace: "shared" | "worktree";
  message: string;
  name?: string;
};

const identifier = z.string().uuid();
const turnPage = z.object({
  data: z.array(z.object({ id: z.string(), status: z.string() })),
});
const forkResult = z.object({
  thread: z.object({
    id: identifier,
    forkedFromId: identifier,
    cwd: z.string(),
    ephemeral: z.literal(false),
  }),
});

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    timeout: 10000,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}
export function worktree(cwd: string) {
  let root, common, head;
  try {
    root = git(cwd, "rev-parse", "--show-toplevel");
    common = resolve(cwd, git(cwd, "rev-parse", "--git-common-dir"));
    head = git(cwd, "rev-parse", "--verify", "HEAD");
  } catch {
    throw Error("来源目录不是已有提交的 Git 仓库，请选择当前工作空间");
  }
  const repo =
    basename(common) === ".git"
      ? basename(resolve(common, ".."))
      : basename(root);
  const base = join(homedir(), ".codex", "worktrees");
  const slug = "task-chat-" + randomUUID().slice(0, 12);
  const path = join(base, slug, repo),
    branch = "codex/" + slug;
  const nested = relative(root, cwd);
  if (nested) {
    try {
      git(cwd, "cat-file", "-e", head + ":" + nested);
    } catch {
      throw Error("来源子目录不在当前提交中，请选择当前工作空间");
    }
  }
  mkdirSync(join(base, slug), { recursive: true });
  const registered = git(root, "worktree", "list", "--porcelain");
  if (existsSync(path) || registered.split("\n").includes("worktree " + path))
    throw Error("目标工作树已存在");
  try {
    git(root, "worktree", "add", "-b", branch, path, head);
  } catch {
    throw Error("创建 Git 工作树失败，请检查仓库权限和可用空间");
  }
  return { cwd: join(path, nested), branch };
}

export async function forkChat(
  store: Store,
  home: string,
  input: Request,
  run = withServer,
) {
  const { id, source, workspace, message } = input;
  const name = input.name?.trim();
  const task = store.get(id);
  if (
    !task ||
    task.stage === "done" ||
    !task.links.some((l) => l.id === source)
  )
    throw Error("来源会话已移除或任务已关闭，请刷新");
  if (task.links.length >= 100) throw Error("此任务已关联 100 条会话");
  const [cwd] = primaryDirectories(home, [source]);
  if (!cwd || !statSync(cwd, { throwIfNoEntry: false })?.isDirectory())
    throw Error("来源主会话或工作目录已不可用");
  const lease = randomUUID();
  store.reserveFork(id, source, lease);
  let createdDir = "",
    createdId = "";
  try {
    return await run(home, async (rpc) => {
      const { data } = turnPage.parse(
        await rpc("thread/turns/list", {
          threadId: source,
          sortDirection: "desc",
          limit: 1,
          itemsView: "notLoaded",
        }),
      );
      const last = data[0];
      if (!last || last.status === "inProgress")
        throw Error("请等待来源会话本轮结束后再创建分支");
      const dest =
        workspace === "worktree" ? worktree(cwd) : { cwd, branch: "" };
      if (dest.branch) createdDir = dest.cwd;
      const { thread } = forkResult.parse(
        await rpc("thread/fork", {
          threadId: source,
          lastTurnId: last.id,
          cwd: dest.cwd,
          threadSource: "user",
          excludeTurns: true,
          ephemeral: false,
        }),
      );
      createdId = thread.id;
      if (
        thread.id === source ||
        thread.forkedFromId !== source ||
        realpathSync(thread.cwd) !== realpathSync(dest.cwd)
      )
        throw Error("Codex 返回的分支来源或目录不匹配");
      const alias =
        name ||
        (
          message.trim().split("\n")[0] ||
          (task.links.find((l) => l.id === source)?.alias || task.title).slice(0, 90) +
            " · 分支 " +
            (task.links.length + 1)
        ).slice(0, 110);
      store.attachFork(id, source, thread.id, alias, lease);
      let nameSync: "desktop" | "local" | "unverified" | undefined;
      if (name) {
        try {
          const mode = await syncNames(home, new Map([[thread.id, name]]), rpc);
          nameSync = mode === "local" ? "local" : "desktop";
        } catch {
          // The fork is already linked. Report the naming failure separately
          // so the client can open the existing chat without forking again.
          nameSync = "unverified";
        }
      } else {
        await rpc("thread/name/set", { threadId: thread.id, name: alias }).catch(
          () => {},
        );
      }
      return {
        threadId: thread.id,
        parentId: source,
        turnId: last.id,
        cwd: thread.cwd,
        branch: dest.branch,
        nameSync,
      };
    });
  } catch (e) {
    const detail = createdId ? " 已生成会话 " + createdId + "，请先核对。" : "";
    throw Error(
      (e instanceof Error ? e.message : "创建分支失败") +
        detail +
        (createdDir ? " 已保留工作树 " + createdDir : ""),
    );
  } finally {
    store.db.prepare("DELETE FROM fork_leases WHERE lease=?").run(lease);
  }
}
