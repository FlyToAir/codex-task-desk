import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { distribution } from "./distribution.js";
import type { Channel } from "../updates.js";
import {
  readFileSync,
  writeFileSync,
  renameSync,
  mkdirSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const validOwner = (owner: unknown): owner is string =>
  typeof owner === "string" && /^[a-z0-9][a-z0-9-]{0,38}$/i.test(owner);
export type Source = {
  name: "GitHub" | "GitLab";
  isCurrent?: () => boolean;
  read: (path: string, limit: number) => Promise<Buffer | null>;
};

const label = /^task-desk-distribution:(GitHub|GitLab)$/.exec(
  distribution,
)?.[1];
export const packageSource: Channel | undefined =
  label === "GitHub" || label === "GitLab" ? label : undefined;

const repoPattern =
  /^git@[a-zA-Z0-9][a-zA-Z0-9.-]*:[a-zA-Z0-9_-][a-zA-Z0-9_.-]*(?:\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*)*\/codex-task-desk\.git$/;
function validRepo(v: unknown): v is string {
  return typeof v === "string" && repoPattern.test(v);
}
export type Selection = {
  source: Channel | null;
  repo?: string;
  githubOwner?: string;
  manual: boolean;
};
export function resolveSelection(
  saved: unknown,
  channel?: Channel,
  bundledRepo?: string,
): Selection {
  const cfg = (saved && typeof saved === "object" ? saved : {}) as Record<
    string,
    unknown
  >;
  const remembered = validRepo(cfg.repo)
    ? cfg.repo
    : validRepo(cfg.gitlabRepo)
      ? cfg.gitlabRepo
      : undefined;
  const embedded = validRepo(bundledRepo) ? bundledRepo : undefined;
  const githubOwner = validOwner(cfg.githubOwner) ? cfg.githubOwner : undefined;
  const previous =
    cfg.source === "GitHub" || cfg.source === "GitLab" ? cfg.source : null;
  const manual = cfg.manual === true && !!previous;
  const repo = manual ? (remembered ?? embedded) : (embedded ?? remembered);
  const preferred = manual ? previous : (channel ?? previous);
  const available = preferred === "GitHub" ? !!githubOwner : !!repo;
  return { source: available ? preferred : null, repo, githubOwner, manual };
}
export function selection(home: string): Selection {
  let saved: unknown;
  try {
    saved = JSON.parse(
      readFileSync(join(home, "task-desk", "update-source.json"), "utf8"),
    );
  } catch (e) {
    if (
      !(e instanceof SyntaxError) &&
      (e as NodeJS.ErrnoException).code !== "ENOENT"
    )
      throw e;
  }
  return resolveSelection(saved, packageSource);
}

export function saveSelection(home: string, command: string) {
  const before = selection(home);
  let repo = before.repo,
    githubOwner = before.githubOwner;
  if (command.startsWith("GitHub.")) {
    githubOwner = command.slice(7);
    if (!validOwner(githubOwner)) throw Error("请填写有效的 GitHub 仓库所有者");
    command = "GitHub";
  }
  // Only accept the SSH repository format already supported by the installer.
  if (command.startsWith("GitLab.")) {
    const address = Buffer.from(command.slice(7), "base64url").toString();
    repo = "git@" + address + "/codex-task-desk.git";
    if (!validRepo(repo)) throw Error("请填写有效的 GitLab SSH 仓库地址");
    command = "GitLab";
  }
  const manual = command !== "auto";
  if (!manual) {
    if (!packageSource) throw Error("安装包未标明来源，请手动选择");
    command = packageSource;
  }
  if (command !== "GitHub" && command !== "GitLab")
    throw Error("未知的更新来源");
  if (command === "GitLab" && !repo) throw Error("请先提供 GitLab 仓库地址");
  if (command === "GitHub" && !githubOwner)
    throw Error("请先提供 GitHub 仓库所有者");
  const value = {
    source: command,
    githubOwner,
    manual,
    ...(command === "GitLab" ? { repo } : { gitlabRepo: repo }),
  };
  const dir = join(home, "task-desk");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = join(dir, ".source-" + randomUUID());
  try {
    writeFileSync(tmp, JSON.stringify(value), { mode: 0o600, flag: "wx" });
    renameSync(tmp, join(dir, "update-source.json"));
  } finally {
    rmSync(tmp, { force: true });
  }
}

export function updateSource(home: string, selected = selection(home)): Source {
  if (!selected.source) throw Error("请先选择更新来源");
  const repo = selected.source === "GitLab" ? selected.repo : undefined;
  const owner = selected.githubOwner;
  if (selected.source === "GitHub" && !validOwner(owner))
    throw Error("GitHub 来源不可用");
  if (selected.source === "GitLab" && !validRepo(repo))
    throw Error("GitLab 来源不可用");
  return {
    name: repo ? "GitLab" : "GitHub",
    isCurrent: () => {
      const latest = selection(home);
      return (
        selected.source === latest.source &&
        (repo ? latest.repo === repo : latest.githubOwner === owner)
      );
    },
    async read(file, limit) {
      const timeout = limit > 100000 ? 25000 : 8000;
      if (repo) {
        // Only read a single fixed path, using the user's existing SSH access.
        let archive: Buffer;
        try {
          archive = (
            await run(
              "/usr/bin/git",
              ["archive", "--format=tar", "--remote=" + repo, "main", file],
              {
                cwd: home,
                encoding: "buffer",
                timeout,
                maxBuffer: limit + 65536,
                env: {
                  ...process.env,
                  GIT_TERMINAL_PROMPT: "0",
                  GIT_SSH_COMMAND:
                    "ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=5",
                },
              },
            )
          ).stdout;
        } catch (e) {
          if (
            String((e as { stderr?: Buffer }).stderr).includes(
              "did not match any files",
            )
          )
            return null;
          throw Error("无法读取 GitLab，请检查网络和仓库读取权限");
        }
        const child = run("/usr/bin/tar", ["-xOf", "-", file], {
          encoding: "buffer",
          timeout,
          maxBuffer: limit,
        });
        child.child.stdin?.on("error", () => {}).end(archive);
        return (await child).stdout;
      }
      const github =
        "https://raw.githubusercontent.com/" + owner + "/codex-task-desk/main/";
      const response = await fetch(github + file, {
        signal: AbortSignal.timeout(timeout),
        redirect: "error",
        cache: "no-store",
      });
      if (response.status === 404) return null;
      if (!response.ok || !response.body)
        throw Error("无法读取 GitHub，请稍后重试");
      const reader = response.body.getReader(),
        chunks: Uint8Array[] = [];
      let size = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if ((size += value.length) > limit) {
          await reader.cancel();
          throw Error("更新文件过大");
        }
        chunks.push(value);
      }
      return Buffer.concat(chunks);
    },
  };
}
