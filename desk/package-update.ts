// Offline release step. Never uploads files or changes an installed plugin.
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { sign } from "node:crypto";
import { gzipSync } from "node:zlib";
import { hash, launcherId } from "./server/release.js";
import { manifestSchema, signedManifest } from "./server/update-package.js";

const [source, type] = process.argv.slice(2);
if (!["GitHub", "GitLab"].includes(source) || !["hot", "full"].includes(type))
  throw Error("请指定 GitHub 或 GitLab，以及 hot 或 full");
const root = resolve("releases/task-desk/plugins/codex-task-desk");
const worker = readFileSync(join(root, "runtime/server/worker.mjs"), "utf8");
if (!worker.includes("task-desk-distribution:" + source))
  throw Error("打包来源与构建不符，请使用对应渠道的源码");
const { version } = JSON.parse(
  readFileSync(join(root, ".codex-plugin/plugin.json"), "utf8"),
);
if (version !== JSON.parse(readFileSync("package.json", "utf8")).version)
  throw Error("请先构建当前版本");
const notes = readFileSync("CHANGELOG.md", "utf8")
  .split("## v" + version + "\n")[1]
  ?.split("\n## ")[0]
  .trim()
  .split("\n")
  .filter((s) => s.startsWith("- "))
  .map((s) => s.slice(2));
if (!notes?.length) throw Error("缺少本版本更新说明");
const bytes = gzipSync(
  JSON.stringify({
    html: readFileSync(join(root, "runtime/ui/index.html"), "utf8"),
    worker,
  }),
);
if (bytes.length > 8000000) throw Error("更新包过大");
const payload = JSON.stringify(
  manifestSchema.parse({
    product: "codex-task-desk",
    source,
    type,
    version,
    host: launcherId(root),
    sha256: hash(bytes),
    notes,
  }),
);
const key = readFileSync(
  process.env.TASK_DESK_SIGNING_KEY ||
    join(homedir(), ".local/share/task-desk/release-ed25519.pem"),
);
const signature = sign(null, Buffer.from(payload), key).toString("base64");
const raw = JSON.stringify({ payload, signature });
signedManifest(raw, source);
const out = resolve("releases/updates", source, version);
mkdirSync(join(out, "updates"), { recursive: true });
if (type === "hot")
  writeFileSync(join(out, "updates", hash(bytes) + ".json.gz"), bytes);
writeFileSync(join(out, "latest.json"), raw);
console.log("仅生成本地签名文件", out);
