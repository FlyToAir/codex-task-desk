import { execFileSync } from "node:child_process";
import { verify } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  mkdtempSync,
} from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { z } from "zod";
import {
  describe,
  hash,
  launcherId,
  readRelease,
  updateDirectory,
  type Release,
} from "./release.js";
import { updateKey } from "./update-key.js";

const digest = z.string().regex(/^[0-9a-f]{64}$/);
export const version = z
  .string()
  .regex(/^(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})$/);
export function newer(a: string, b: string) {
  const left = version.parse(a).split(".").map(Number),
    right = version.parse(b).split(".").map(Number);
  for (let i = 0; i < 3; i++)
    if (left[i] !== right[i]) return left[i] > right[i];
  return false;
}
export const manifestSchema = z
  .object({
    product: z.literal("codex-task-desk"),
    source: z.enum(["GitHub", "GitLab"]),
    version,
    host: digest,
    sha256: digest,
    type: z.enum(["hot", "full"]),
    notes: z.array(z.string().max(600)).max(30),
  })
  .strict();
export type Manifest = z.infer<typeof manifestSchema>;
export function signedManifest(raw: string, source: string, key = updateKey) {
  const { payload, signature } = JSON.parse(raw);
  if (
    typeof payload !== "string" ||
    typeof signature !== "string" ||
    !verify(null, Buffer.from(payload), key, Buffer.from(signature, "base64"))
  )
    throw Error("更新清单签名无效");
  const item = manifestSchema.parse(JSON.parse(payload));
  if (item.source !== source) throw Error("更新来源不匹配");
  return item;
}
export function running(root: string, home: string) {
  const id = root.split("/").at(-1)!;
  if (join(home, updateDirectory, id) === root) {
    const { host } = JSON.parse(
      readFileSync(join(root, "release.json"), "utf8"),
    );
    return readRelease(join(home, updateDirectory), id, host);
  }
  return describe(
    root,
    JSON.parse(readFileSync(join(root, ".codex-plugin/plugin.json"), "utf8"))
      .version,
    launcherId(root),
  );
}
export function activate(
  home: string,
  current: Release,
  manifest: Manifest,
  bytes: Buffer,
  root: string,
) {
  if (
    manifest.type !== "hot" ||
    current.host !== manifest.host ||
    !newer(manifest.version, current.version)
  )
    throw Error("需要完整升级或当前版本已变化");
  if (hash(bytes) !== manifest.sha256)
    throw Error("更新包校验失败，已保留原版本");
  const files = z
    .object({ html: z.string(), worker: z.string() })
    .strict()
    .parse(
      JSON.parse(gunzipSync(bytes, { maxOutputLength: 16000000 }).toString()),
    );
  if (
    !files.html.includes("__TASK_DESK_UI__") ||
    !files.html.includes('id="root"') ||
    !files.worker
  )
    throw Error("更新包不完整");
  const script = files.html.match(
    /<script type="module"[^>]*>([\s\S]*?)<\/script>/,
  )?.[1];
  if (!script) throw Error("更新包缺少看板模块");
  try {
    for (const input of [script, files.worker])
      execFileSync(process.execPath, ["--input-type=module", "--check"], {
        input,
        timeout: 5000,
        stdio: ["pipe", "ignore", "ignore"],
      });
  } catch {
    throw Error("更新包语法检查失败，已保留原版本");
  }
  const dir = join(home, updateDirectory),
    ptr = join(dir, current.host + ".current"),
    lock = ptr + ".lock";
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  mkdirSync(lock);
  try {
    if (
      (existsSync(ptr) ? readFileSync(ptr, "utf8").trim() : current.id) !==
      current.id
    )
      throw Error("工作台运行版本已变化，请刷新后重试");
    function stage(html: string, worker: string, v: string) {
      const tmp = mkdtempSync(join(lock, "stage-"));
      for (const sub of ["ui", "server"])
        mkdirSync(join(tmp, "runtime", sub), { recursive: true });
      writeFileSync(join(tmp, "runtime/ui/index.html"), html);
      writeFileSync(join(tmp, "runtime/server/worker.mjs"), worker);
      const release = describe(tmp, v, current.host);
      writeFileSync(join(tmp, "release.json"), JSON.stringify(release));
      const dest = join(dir, release.id);
      if (!existsSync(dest)) renameSync(tmp, dest);
      return readRelease(dir, release.id, current.host);
    }
    if (!existsSync(join(dir, current.id))) {
      const base = stage(
        readFileSync(join(root, "runtime/ui/index.html"), "utf8"),
        readFileSync(join(root, "runtime/server/worker.mjs"), "utf8"),
        current.version,
      );
      if (base.id !== current.id) throw Error("无法备份当前版本");
    }
    readRelease(dir, current.id, current.host);
    const next = stage(files.html, files.worker, manifest.version);
    for (const [suffix, id] of [
      [".previous", current.id],
      ["", next.id],
    ]) {
      const file = join(lock, "pointer");
      writeFileSync(file, id);
      renameSync(file, ptr + suffix);
    }
    return next.id;
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}
