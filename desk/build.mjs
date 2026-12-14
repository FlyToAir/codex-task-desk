import { createHash } from "node:crypto";
import { build as vite } from "vite";
import { build as bundle } from "tsup";
import { viteSingleFile } from "vite-plugin-singlefile";
import react from "@vitejs/plugin-react";
import { mkdir, cp, readFile, writeFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";
const root = resolve("releases/task-desk");
const name = "codex-task-desk";
const out = resolve(root, "plugins", name);
await mkdir(root, { recursive: true });
await cp("desk/plugin", out, { recursive: true });
await cp("scripts/start-mcp.sh", out + "/scripts/start-mcp.sh");
await cp("licenses", out + "/licenses", {
  recursive: true,
});
await mkdir(out + "/licenses/fzstd", { recursive: true });
await cp("node_modules/fzstd/LICENSE", out + "/licenses/fzstd/LICENSE");
await cp("LICENSE", out + "/LICENSE");
await cp("desk/README.md", out + "/README.md");
await vite({
  root: "desk/ui",
  configFile: false,
  plugins: [react(), viteSingleFile()],
  build: { outDir: out + "/runtime/ui", emptyOutDir: true },
});
// 标记本插件样式，热更时只替换应用自己的样式表。
const viewPath = resolve(out, "runtime/ui/index.html");
const view = await readFile(viewPath, "utf8");
await writeFile(
  viewPath,
  view.replace(
    /<style rel="stylesheet"/,
    '<style data-task-desk-style="true" rel="stylesheet"',
  ),
);
await bundle({
  config: false,
  entry: { index: "desk/server/index.ts", worker: "desk/server/worker.ts" },
  outDir: out + "/runtime/server",
  format: ["esm"],
  outExtension: () => ({ js: ".mjs" }),
  target: "node22",
  platform: "node",
  clean: true,
  removeNodeProtocol: false,
  noExternal: [/.*/],
  splitting: false,
  banner: {
    js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
  },
});
// 只有宿主入口和协议变化才换启动器标识；业务包走独立更新通道。
const configPath = resolve(out, ".mcp.json");
const config = JSON.parse(await readFile(configPath, "utf8"));
const server = config.mcpServers[name];
const fingerprint = createHash("sha256");
for (const file of [
  "runtime/server/index.mjs",

  "scripts/start-mcp.sh",
  "assets/task-desk-mono.svg",
]) {
  fingerprint.update(await readFile(resolve(out, file)));
}
server.env = { ...server.env, TASK_DESK_BUILD_ID: fingerprint.digest("hex") };
await writeFile(configPath, JSON.stringify(config, null, 2) + "\n");
await mkdir(root + "/.agents/plugins", { recursive: true });
await writeFile(
  root + "/.agents/plugins/marketplace.json",
  JSON.stringify(
    {
      name: "task-desk-local",
      interface: { displayName: "Task Desk" },
      plugins: [
        {
          name,
          source: { source: "local", path: "./plugins/" + name },
          policy: { installation: "AVAILABLE", authentication: "ON_USE" },
          category: "Developer Tools",
        },
      ],
    },
    null,
    2,
  ),
);
const pkg = JSON.parse(
  await readFile(out + "/.codex-plugin/plugin.json", "utf8"),
);
const zip = resolve("releases/" + name + "-" + pkg.version + ".zip");
await rm(zip, { force: true });
execFileSync("/usr/bin/zip", ["-Xqr", zip, "."], { cwd: root });
console.log(zip);
