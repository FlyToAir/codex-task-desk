import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, chmodSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { WebSocketServer } from "ws";
import { parentSocket, withDesktop } from "./server/desktop-title";

test(
  "共享服务改名使用父进程的私有连接，只接收匹配的 RPC 响应",
  { skip: process.platform === "win32" },
  async (t) => {
    const home = mkdtempSync(join(tmpdir(), "td-"));
    const path = join(home, "test.sock");
    const server = createServer();
    const ws = new WebSocketServer({ server });
    server.listen(path);
    await once(server, "listening");
    const child = spawn(process.execPath, [
      "-e",
      "setInterval(()=>{},5000)",
      "--",
      "app-server",
      "--listen",
      "unix://" + path,
    ]);
    t.after(() => {
      child.kill();
      ws.close();
      server.close();
      rmSync(home, { recursive: true, force: true });
    });
    chmodSync(path, 0o600);
    const socket = parentSocket(home, child.pid);
    assert.ok(socket);
    assert.equal(parentSocket(join(home, "different"), child.pid), undefined);
    const methods: string[] = [];
    ws.on("connection", (peer) =>
      peer.on("message", (raw) => {
        const req = JSON.parse(raw.toString());
        methods.push(req.method);
        if (!req.id) return;
        peer.send(
          JSON.stringify({
            method: "thread/name/updated",
            params: { threadId: "x", threadName: "已更新" },
          }),
        );
        peer.send(JSON.stringify({ id: req.id, result: { ok: true } }));
      }),
    );
    await withDesktop(socket, async (rpc) => {
      assert.deepEqual(
        await rpc("thread/name/set", { threadId: "x", name: "已更新" }),
        { ok: true },
      );
    });
    assert.deepEqual(methods, ["initialize", "initialized", "thread/name/set"]);
    chmodSync(path, 0o666);
    assert.throws(() => parentSocket(home, child.pid), /不安全/);
  },
);
