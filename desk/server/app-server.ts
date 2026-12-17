import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
export type Rpc = (method: string, params: object) => Promise<unknown>;
// Each operation has a dedicated stdio connection. Never start a model turn here.
export async function withServer<T>(
  home: string,
  work: (rpc: Rpc) => Promise<T>,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const bin =
    [
      "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex",
      "/Applications/Codex.app/Contents/Resources/codex",
      "/opt/homebrew/bin/codex",
      "/usr/local/bin/codex",
    ].find(existsSync) ?? "codex";
  const child = spawn(bin, ["app-server", "--listen", "stdio://"], {
    cwd: home,
    env: { ...process.env, CODEX_HOME: home },
    stdio: ["pipe", "pipe", "ignore"],
  });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  let serial = 0,
    closed = false,
    ownsThread = false;
  const pending = new Map<
    number,
    { resolve: (r: unknown) => void; reject: (err: Error) => void }
  >();
  const stop = (message: string) => {
    closed = true;
    for (const p of pending.values()) p.reject(Error(message));
    pending.clear();
  };
  const abort = () => {
    stop("已停止检查来源会话");
    child.kill();
  };
  signal?.addEventListener("abort", abort, { once: true });
  child.on("error", () => stop("无法启动 Codex App Server，请检查桌面端版本"));
  child.stdin.on("error", () => stop("Codex 管道已关闭"));
  lines.on("close", () => stop("Codex 服务已退出，请先刷新看板核对结果"));
  const timer = setTimeout(() => {
    stop("Codex 请求超时，请先刷新核对操作结果");
    child.kill();
  }, 38000);
  const send = (payload: object) =>
    child.stdin.write(JSON.stringify(payload) + "\n");
  lines.on("line", (line) => {
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      return;
    }
    if (!event || event.id == null) return;
    if (event.method) {
      send({
        id: event.id,
        error: { code: -32601, message: "Unsupported request" },
      });
      return;
    }
    const p = pending.get(event.id);
    if (!p) return;
    pending.delete(event.id);
    if (event.error)
      p.reject(Error("Codex 无法完成会话操作，请检查会话和桌面端版本。"));
    else p.resolve(event.result);
  });
  const rpc: Rpc = (method, params) =>
    new Promise((resolve, reject) => {
      if (closed) return reject(Error("Codex 服务不可用"));
      if (method === "thread/start" || method === "thread/resume") ownsThread = true;
      const id = ++serial;
      pending.set(id, { resolve, reject });
      send({ id, method, params });
    });
  try {
    await rpc("initialize", {
      clientInfo: { name: "task_desk", version: "0.5.0", title: "Task Desk" },
      capabilities: { experimentalApi: true },
    });
    send({ method: "initialized", params: {} });
    return await work(rpc);
  } finally {
    signal?.removeEventListener("abort", abort);
    clearTimeout(timer);
    if (child.exitCode === null && child.signalCode === null) {
      const kill = setTimeout(() => child.kill(), 2000);
      kill.unref();
      const exited = new Promise<void>((resolve) => child.once("close", () => {
        clearTimeout(kill);
        resolve();
      }));
      child.stdin.end();
      // The desktop cannot resume a newly saved thread while this writer is alive.
      if (ownsThread) await exited;
    }
  }
}
