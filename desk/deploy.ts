import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  readdirSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import {
  describe,
  launcherId,
  readRelease,
  updateDirectory,
} from "./server/release.js";

const home = process.env.CODEX_HOME || join(homedir(), ".codex");
const root = resolve("releases/task-desk/plugins/codex-task-desk");
const installs = join(home, "plugins/cache/task-desk-local/codex-task-desk");
const versions = existsSync(installs)
  ? readdirSync(installs).filter((v) => /^\d+\.\d+\.\d+$/.test(v))
  : [];
if (versions.length !== 1) throw Error("需要唯一的 Task Desk 本地安装目录");
const base = join(installs, versions[0]);
const location = join(home, updateDirectory);
if (!existsSync(join(base, "runtime/server/worker.mjs")))
  throw Error("请先安装 Task Desk 0.2.0 本地启动器");
const host = launcherId(base);
const pointer = join(location, host + ".current");
mkdirSync(location, { recursive: true, mode: 0o700 });

function stage(source: string) {
  if (launcherId(source) !== host)
    throw Error("启动器或协议发生变化，请完整安装插件");
  const { version } = JSON.parse(
    readFileSync(join(source, ".codex-plugin/plugin.json"), "utf8"),
  );
  const release = describe(source, version, host);
  const dir = join(location, release.id);
  if (!existsSync(dir)) {
    const tmp = join(location, ".stage-" + randomUUID());
    try {
      for (const file of [
        "runtime/server/worker.mjs",
        "runtime/ui/index.html",
      ]) {
        const dest = join(tmp, file);
        mkdirSync(dirname(dest), { recursive: true });
        copyFileSync(join(source, file), dest);
      }
      execFileSync(process.execPath, [
        "--check",
        join(tmp, "runtime/server/worker.mjs"),
      ]);
      const html = readFileSync(join(tmp, "runtime/ui/index.html"), "utf8");
      if (!html.includes("__TASK_DESK_UI__") || !html.includes('id="root"'))
        throw Error("页面构建不完整");
      const module = html.match(
        /<script type="module"[^>]*>([\s\S]*?)<\/script>/,
      )?.[1];
      if (!module) throw Error("缺少工作台模块");
      execFileSync(process.execPath, ["--input-type=module", "--check"], {
        input: module,
        stdio: ["pipe", "ignore", "ignore"],
      });
      if (describe(tmp, version, host).id !== release.id)
        throw Error("构建内容发生变化，请重新发布");
      writeFileSync(join(tmp, "release.json"), JSON.stringify(release));
      renameSync(tmp, dir);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
  return readRelease(location, release.id, host);
}

const lock = pointer + ".lock";
mkdirSync(lock);
try {
  const previous = pointer + ".previous";
  const current = existsSync(pointer)
    ? readFileSync(pointer, "utf8").trim()
    : stage(base).id;
  if (process.argv.includes("--rollback") && !existsSync(previous))
    throw Error("尚无可回退的本地版本");
  const next = process.argv.includes("--rollback")
    ? readRelease(location, readFileSync(previous, "utf8").trim(), host)
    : stage(root);
  if (current !== next.id) {
    writeFileSync(join(lock, "previous"), current);
    renameSync(join(lock, "previous"), previous);
    writeFileSync(join(lock, "current"), next.id);
    renameSync(join(lock, "current"), pointer);
  }
  console.log("Task Desk 本地热更新目标", next.version, next.id.slice(0, 8));
  console.log("工作台空闲时自动加载。也可在工作台点击「刷新」。");
} finally {
  rmSync(lock, { recursive: true, force: true });
}
