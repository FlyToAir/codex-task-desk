import {rememberOrigin} from "./update-origin.mjs";
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../", import.meta.url));
const source = resolve(root, "releases/task-desk");
const market = "task-desk-local",
  plugin = "codex-task-desk@" + market;
const version = JSON.parse(
  readFileSync(resolve(root, "desk/plugin/.codex-plugin/plugin.json"), "utf8"),
).version;
const run = (bin, args) =>
  execFileSync(bin, args, { cwd: root, stdio: "inherit" });
const query = (...args) =>
  JSON.parse(
    execFileSync("codex", ["plugin", ...args, "--json"], {
      encoding: "utf8",
      cwd: root,
    }),
  );
if (!process.argv.includes("--open-only")) {
  const existing = query("marketplace", "list").marketplaces.find(
    (m) => m.name === market,
  );
  if (
    existing &&
    resolve(existing.root) !== source &&
    realpathSync(existing.root) !== realpathSync(source)
  )
    throw Error("已有同名市场，请在原安装目录更新：" + existing.root);
  run("npm", ["run", "desk:build"]);
  if (!existing) run("codex", ["plugin", "marketplace", "add", source]);
  run("codex", ["plugin", "add", plugin]);
  const installed = query("list", "-m", market).installed.find(
    (p) => p.pluginId === plugin,
  );
  if (
    !installed?.installed ||
    !installed.enabled ||
    installed.version !== version
  )
    throw Error("插件安装校验失败，请检查市场和启用状态");
  rememberOrigin();
  console.log("Task Desk v" + version + " 已安装并启用");
}
if (!process.argv.includes("--no-open")) {
  if (process.platform === "darwin") {
    try {
      run("/usr/bin/open", [
        "codex://mcp-app/" + encodeURIComponent(plugin) + "/desk_open",
      ]);
      console.log("已请求直接打开任务工作台。");
    } catch {
      console.warn("无法唤起桌面端。");
    }
  }
  console.log(
    "若未打开，请重启桌面端，从侧边栏「… → 任务工作台」进入，点击右侧图钉固定。",
  );
}
