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
await cp("LICENSE", out + "/LICENSE");
await cp("desk/README.md", out + "/README.md");
await vite({
  root: "desk/ui",
  configFile: false,
  plugins: [react(), viteSingleFile()],
  build: { outDir: out + "/runtime/ui", emptyOutDir: true },
});
await bundle({
  config: false,
  entry: { index: "desk/server/index.ts" },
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
// 安装路径相对不变。将构建指纹纳入服务配置，让宿主在升级时刷新常驻 MCP 进程。
const configPath = resolve(out, ".mcp.json");
const config = JSON.parse(await readFile(configPath, "utf8"));
const server = config.mcpServers[name];
const fingerprint = createHash("sha256");
for (const file of [
  "runtime/server/index.mjs",
  "runtime/ui/index.html",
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
if (process.argv.includes("--publish-bundle")) {
  const published = resolve("plugins", name);
  await cp(out, published, { recursive: true });
}
