import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export const updateDirectory = "task-desk/updates/v1";
export const hash = (data: string | Buffer) =>
  createHash("sha256").update(data).digest("hex");
export type Release = {
  version: string;
  id: string;
  ui: string;
  worker: string;
  host: string;
};
export function describe(root: string, version: string, host: string): Release {
  const ui = hash(readFileSync(join(root, "runtime/ui/index.html")));
  const worker = hash(readFileSync(join(root, "runtime/server/worker.mjs")));
  const id = hash(JSON.stringify([version, host, ui, worker]));
  return { version, id, ui, worker, host };
}
export function launcherId(root: string) {
  return hash(
    ["runtime/server/index.mjs", "scripts/start-mcp.sh", ".mcp.json"]
      .map((f) => hash(readFileSync(join(root, f))))
      .join(":"),
  );
}
export function readRelease(root: string, id: string, host: string) {
  if (!/^[a-f0-9]{64}$/.test(id)) throw Error("版本标识无效");
  const path = join(root, id);
  const meta = JSON.parse(readFileSync(join(path, "release.json"), "utf8"));
  if (meta.host !== host || typeof meta.version !== "string")
    throw Error("启动器接口变化，需要升级插件");
  const release = describe(path, meta.version, host);
  if (release.id !== id || meta.id !== id) throw Error("构建校验失败");
  return release;
}
export function installedAt(root: string) {
  const at = statSync(root).birthtimeMs;
  return at > 0 ? Math.min(Date.now(), Math.ceil(at)) : Date.now();
}
