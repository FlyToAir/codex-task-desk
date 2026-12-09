import { execFileSync } from "node:child_process";
import { lstatSync, realpathSync, statSync } from "node:fs";
import { createConnection } from "node:net";
import { dirname, resolve, sep } from "node:path";
import WebSocket from "ws";
import type { Rpc } from "./app-server.js";

// Only use the local App Server that actually launched this MCP process.
// A socket belonging to another running daemon would notify the wrong UI.
export function parentSocket(home: string, pid = process.ppid) {
  if (!process.getuid || process.platform === "win32") return;
  let command: string;
  try {
    command = execFileSync(
      "/bin/ps",
      ["-ww", "-p", String(pid), "-o", "command="],
      { encoding: "utf8", timeout: 1500 },
    ).trim();
  } catch {
    return;
  }
  const path = command.match(
    /\bapp-server\b.*?\s--listen(?:=|\s+)unix:\/\/(\/.*?\.sock)(?=\s|$)/,
  )?.[1];
  if (!path || !resolve(path).startsWith(resolve(home) + sep)) return;
  return privateSocket(path);
}

export function privateSocket(path: string) {
  const target = realpathSync(path),
    socket = statSync(target),
    dir = statSync(dirname(target)),
    uid = process.getuid?.();
  if (
    lstatSync(path).uid !== uid ||
    !socket.isSocket() ||
    socket.uid !== uid ||
    socket.mode & 0o077 ||
    dir.uid !== uid ||
    dir.mode & 0o022
  )
    throw Error("Codex 共享连接权限不安全");
  return target;
}

export async function withDesktop<T>(
  path: string,
  work: (rpc: Rpc) => Promise<T>,
) {
  const ws = new WebSocket("ws://localhost/rpc", {
    createConnection: () => createConnection(path),
    perMessageDeflate: false,
    handshakeTimeout: 3500,
    maxPayload: 64 * 1024 * 1024,
  });
  const pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (e: Error) => void }
  >();
  let n = 0;
  const fail = () => {
    for (const p of pending.values()) p.reject(Error("Codex 桌面连接已断开"));
    pending.clear();
  };
  ws.on("error", fail);
  ws.on("close", fail);
  const timer = setTimeout(() => {
    fail();
    ws.terminate();
  }, 25000);
  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (!msg || msg.method || typeof msg.id !== "number") return;
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    if (msg.error) p.reject(Error("桌面端未能完成改名"));
    else p.resolve(msg.result);
  });
  const rpc: Rpc = (method, params) =>
    new Promise((resolve, reject) => {
      if (ws.readyState !== WebSocket.OPEN)
        return reject(Error("桌面端未连接"));
      const id = ++n;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  try {
    await new Promise<void>((ok, bad) => {
      ws.once("open", ok);
      ws.once("error", bad);
      ws.once("close", () => bad(Error("无法连接桌面端")));
    });
    await rpc("initialize", {
      clientInfo: { name: "task_desk", title: "Task Desk", version: "0.5.4" },
      capabilities: { experimentalApi: true },
    });
    ws.send(JSON.stringify({ method: "initialized", params: {} }));
    return await work(rpc);
  } finally {
    clearTimeout(timer);
    ws.close();
  }
}
