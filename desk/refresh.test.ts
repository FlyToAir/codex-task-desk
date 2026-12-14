import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { StatusBridge } from "../server/status-bridge";

test("第一份看板快照接收桌面刚返回的会话状态", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "desk-ipc-"));
  const thread = randomUUID();
  const ipcDir = join(home, "ipc");
  await mkdir(ipcDir);
  const db = new DatabaseSync(join(home, "state_5.sqlite"));
  db.exec("CREATE TABLE threads(id TEXT, title TEXT, cwd TEXT, updated_at INTEGER, source TEXT, archived INTEGER, thread_source TEXT, agent_role TEXT, attached_thread_parent_id TEXT)");
  db.prepare("INSERT INTO threads VALUES(?, '示例会话', ?, 1000, 'vscode', 0, NULL, NULL, NULL)").run(thread, home);
  db.close();

  let followed = 0;
  const router = createServer((socket) => {
    function send(message: object) {
      const body = Buffer.from(JSON.stringify(message));
      const size = Buffer.alloc(4);
      size.writeUInt32LE(body.length);
      socket.write(Buffer.concat([size, body]));
    }
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 4) {
        const length = buffer.readUInt32LE();
        if (buffer.length < length + 4) break;
        const message = JSON.parse(buffer.subarray(4, length + 4).toString());
        buffer = buffer.subarray(length + 4);
        if (message.method === "initialize") {
          send({ type: "response", requestId: message.requestId, resultType: "success", result: { clientId: "desk" } });
        }
        if (message.method === "thread-stream-following-changed" && message.params?.following && message.params.conversationId === thread) {
          followed++;
          setTimeout(() => send({
            type: "broadcast",
            method: "thread-stream-state-changed",
            version: 11,
            sourceClientId: "desktop",
            params: {
              conversationId: thread,
              hostId: "local",
              change: {
                type: "snapshot",
                revision: 1,
                conversationState: { threadRuntimeStatus: { type: "active" }, turns: [] },
              },
            },
          }), 60);
        }
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    router.once("error", reject);
    router.listen(join(ipcDir, "ipc.sock"), resolve);
  });
  const bridge = new StatusBridge({ home, primaryIds: () => [thread] });
  t.after(async () => {
    bridge.stop();
    await new Promise<void>((resolve) => router.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
  });
  bridge.start();
  const board = await bridge.snapshot(null, [thread]);
  assert.equal(board.threads[0].runtime?.type, "active");
  assert.equal(board.threads[0].fresh, true);
  await bridge.snapshot(null, [thread]);
  assert.equal(followed, 1);
});
