import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const github =
  "https://raw.githubusercontent.com/FlyToAir/codex-task-desk/main/";
export type Source = {
  name: "GitHub" | "GitLab";
  read: (path: string, limit: number) => Promise<Buffer | null>;
};

export function updateSource(home: string): Source {
  let repo: string | undefined;
  try {
    const settings = JSON.parse(
      readFileSync(join(home, "task-desk", "update-source.json"), "utf8"),
    );
    if (
      settings.source === "GitLab" &&
      /^git@[a-zA-Z0-9.-]+:[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*\/codex-task-desk\.git$/.test(
        settings.repo,
      )
    )
      repo = settings.repo;
    else if (settings.source !== "GitHub") throw Error();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      throw Error("更新来源配置无效，请核对安装来源");
  }
  return {
    name: repo ? "GitLab" : "GitHub",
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
