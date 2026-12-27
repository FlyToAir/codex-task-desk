import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  rmSync,
  writeFileSync,
  renameSync,
  cpSync,
  realpathSync,
  readFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
const root = fileURLToPath(new URL("../../", import.meta.url));
process.chdir(root);
if (process.platform !== "darwin")
  throw Error("菜单栏助手需要 macOS 13 或以上和 Xcode Command Line Tools");
const name = "Task Desk Menu.app",
  bundle = resolve("releases", name),
  contents = join(bundle, "Contents"),
  assets = join(contents, "Resources"),
  program = join(contents, "MacOS/TaskDeskMenu");
const home = homedir(),
  app = join(home, "Applications", name),
  id = "local.taskdesk.menubar";
const run = (cmd, args) => execFileSync(cmd, args, { stdio: "inherit" });
const xml = (s) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
rmSync(bundle, { recursive: true, force: true });
mkdirSync(join(contents, "MacOS"), { recursive: true });
mkdirSync(assets, { recursive: true });
const version = JSON.parse(readFileSync("package.json", "utf8")).version;
const fields = {
  CFBundleExecutable: "TaskDeskMenu",
  CFBundleName: "Task Desk",
  CFBundleDisplayName: "Task Desk",
  CFBundleIdentifier: id,
  CFBundlePackageType: "APPL",
  CFBundleIconFile: "TaskDesk.icns",
  LSMinimumSystemVersion: "13.0",
  CFBundleVersion: version,
  CFBundleShortVersionString: version,
  DeskMarket: process.argv.includes("--github") ? "codex-task-desk" : "task-desk-local",
};
writeFileSync(
  join(contents, "Info.plist"),
  '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>' +
    Object.entries(fields)
      .map(
        ([key, value]) =>
          "<key>" + key + "</key><string>" + xml(value) + "</string>",
      )
      .join("") +
    "<key>LSUIElement</key><true/><key>NSHighResolutionCapable</key><true/></dict></plist>",
);
await build({
  entryPoints: ["desk/menu/monitor.ts"],
  platform: "node",
  target: "node22",
  format: "cjs",
  bundle: true,
  outfile: join(assets, "monitor.cjs"),
});
run("xcrun", [
  "swiftc",
  "-parse-as-library",
  "-swift-version",
  "5",
  "-target",
  (process.arch === "arm64" ? "arm64" : "x86_64") + "-apple-macosx13.0",
  "-O",
  "-o",
  program,
  "desk/menu/Menu.swift",
  "desk/menu/BoardShortcut.swift",
]);
run(program, ["--self-test"]);
const iconset = resolve("releases/TaskDesk.iconset"),
  png = resolve("releases/desk.png");
mkdirSync(iconset, { recursive: true });
run(program, ["--icon", png]);
for (const size of [16, 32, 128, 256, 512])
  for (const scale of [1, 2]) {
    execFileSync("/usr/bin/sips", [
      "-z",
      String(size * scale),
      String(size * scale),
      png,
      "--out",
      join(
        iconset,
        "icon_" + size + "x" + size + (scale === 2 ? "@2x" : "") + ".png",
      ),
    ]);
  }
run("/usr/bin/iconutil", [
  "-c",
  "icns",
  iconset,
  "-o",
  join(assets, "TaskDesk.icns"),
]);
run("/usr/bin/codesign", [
  "--force",
  "--sign",
  "-",
  "--identifier",
  id,
  bundle,
]);
run("/usr/bin/codesign", ["--verify", "--strict", bundle]);
if (process.argv.includes("--install")) {
  mkdirSync(join(home, "Applications"), { recursive: true });
  if (existsSync(app)) {
    const existing = execFileSync(
      "/usr/libexec/PlistBuddy",
      ["-c", "Print CFBundleIdentifier", join(app, "Contents/Info.plist")],
      { encoding: "utf8" },
    ).trim();
    if (existing !== id) throw Error("安装目录中已有其他同名应用");
    const ps = execFileSync("/bin/ps", ["-axo", "comm="], { encoding: "utf8" });
    if (ps.includes(join(app, "Contents/MacOS/TaskDeskMenu")))
      throw Error("请先在菜单中退出旧版助手，再安装");
    renameSync(app, app + ".backup-" + Date.now());
  }
  cpSync(bundle, app, { recursive: true });
  // Local installation preferences stay outside the distributable bundle.
  const support = join(home, "Library/Application Support/Task Desk Menu");
  mkdirSync(support, { recursive: true, mode: 0o700 });
  const cfg = join(support, "runtime.json");
  const tmp = cfg + "." + process.pid;
  writeFileSync(
    tmp,
    JSON.stringify({
      node: realpathSync(process.execPath),
      home: resolve(process.env.CODEX_HOME || join(home, ".codex")),
    }),
    { flag: "wx", mode: 0o600 },
  );
  renameSync(tmp, cfg);
  run("/usr/bin/open", [
    "-g",
    app,
    ...(process.argv.includes("--test-notification")
      ? ["--args", "--test-notification"]
      : []),
  ]);
  console.log("已安装，申请通知权限中：" + app);
}
