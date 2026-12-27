import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { homedir } from "node:os";

// Persist the trusted installation source, never take a URL from a task or release.
export function rememberOrigin() {
  const dir = join(
    process.env.CODEX_HOME || join(homedir(), ".codex"),
    "task-desk",
  );
  const path = join(dir, "update-source.json");
  if (existsSync(path)) return;
  let repo = process.env.TASK_DESK_UPDATE_REPO;
  if (!repo)
    try {
      repo = execFileSync("git", ["remote", "get-url", "origin"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    } catch {
      return;
    }
  const match = repo.match(
    /^(?:git@|https:\/\/)([a-zA-Z0-9.-]+)[:/]([a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*\/codex-task-desk)(?:\.git)?$/,
  );
  if (!match) return;
  const [, host, project] = match;
  const owner = project.split("/")[0];
  if (
    host === "github.com" &&
    (project !== owner + "/codex-task-desk" ||
      !/^[a-z0-9][a-z0-9-]{0,38}$/i.test(owner))
  )
    return;
  const config =
    host === "github.com"
      ? { source: "GitHub", githubOwner: owner }
      : { source: "GitLab", repo: "git@" + host + ":" + project + ".git" };
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(path, JSON.stringify(config), { flag: "wx", mode: 0o600 });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  rememberOrigin();
