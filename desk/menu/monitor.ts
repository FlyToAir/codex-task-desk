import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { homedir } from "node:os";
import { existsSync } from "node:fs";
import { readLocalData } from "../../server/local-data.js";
import { privateSocket, withDesktop } from "../server/desktop-title.js";
import { Alerts, collect, priority } from "./events.js";
import { defaultShortcut, shortcutSchema, taskSchema } from "../model.js";
import type { Thread } from "../../shared/types.js";
import { z } from "zod";
const home = process.env.CODEX_HOME || join(homedir(), ".codex");
const board = join(home, "task-desk/desk.sqlite");
const alerts = new Alerts();
const runtime = z.object({
  thread: z.object({
    id: z.string(),
    status: z.object({
      type: z.enum(["active", "idle", "systemError", "notLoaded"]),
      activeFlags: z.array(z.string()).optional(),
    }),
  }),
});
async function live(threads: Thread[]) {
  if (!threads.length) return false;
  for (const file of [
    "phone-desktop.sock",
    "app-server-control/app-server-control.sock",
  ]) {
    const path = join(home, file);
    if (!existsSync(path)) continue;
    try {
      const target = privateSocket(path);
      await withDesktop(target, async (rpc) => {
        const loaded = z
          .object({ data: z.array(z.string()) })
          .parse(await rpc("thread/loaded/list", {}));
        const ids = new Set(loaded.data);
        const active = threads.filter((t) => ids.has(t.id));
        for (let i = 0; i < active.length; i += 6)
          await Promise.all(
            active.slice(i, i + 6).map(async (t) => {
              try {
                const { thread } = runtime.parse(
                  await rpc("thread/read", {
                    threadId: t.id,
                    includeTurns: false,
                  }),
                );
                if (thread.id === t.id && thread.status.type !== "notLoaded") {
                  t.runtime = thread.status;
                  t.fresh = true;
                }
              } catch {}
            }),
          );
      });
      return true;
    } catch {}
  }
  return false;
}
function records() {
  const db = new DatabaseSync(board, { readOnly: true });
  try {
    const tasks = db
      .prepare("SELECT body FROM tasks ORDER BY rowid DESC")
      .all()
      .map((r) => taskSchema.parse(JSON.parse(String(r.body))))
      .filter((t) => t.stage !== "done");
    const titles = new Map<string, string>();
    const get = db.prepare("SELECT result FROM summaries WHERE id=?");
    for (const task of tasks) {
      const result = get.get(task.id)?.result;
      if (typeof result !== "string") continue;
      try {
        for (const c of JSON.parse(result).threads ?? [])
          if (typeof c.title === "string")
            titles.set(task.id + "/" + c.id, c.title);
      } catch {}
    }
    const body = db.prepare("SELECT body FROM preferences WHERE key='options'").get()?.body;
    let shortcut = defaultShortcut as z.infer<typeof shortcutSchema>;
    try {
      if (typeof body === "string")
        shortcut = shortcutSchema.parse(JSON.parse(body).shortcut);
    } catch {
      // Installations created before shortcut settings use the default.
    }
    return { tasks, titles, shortcut };
  } finally {
    db.close();
  }
}
async function sample() {
  const { tasks, titles, shortcut } = records();
  const ids = [...new Set(tasks.flatMap((t) => t.links.map((l) => l.id)))];
  const data = await readLocalData(home, null, ids);
  if (data.metadataError) throw Error("index");
  const connected = await live(data.threads);
  const all = collect(tasks, data.threads, titles);
  const items = all.filter((t) => priority.includes(t.state));
  return {
    items,
    shortcut,
    alerts: alerts.tick(all, Date.now()),
    connected,
    error: false,
  };
}
let polling = false;
async function poll() {
  if (polling) return;
  polling = true;
  try {
    const data = await sample();
    if (process.argv.includes("--check"))
      console.log(
        JSON.stringify({
          connected: data.connected,
          counts: data.items.map((t) => t.state),
          alerts: data.alerts.length,
        }),
      );
    else process.stdout.write(JSON.stringify(data) + "\n");
  } catch {
    console.log(
      JSON.stringify({ items: [], alerts: [], connected: false, error: true }),
    );
    if (process.argv.includes("--check")) process.exitCode = 1;
  } finally {
    polling = false;
  }
}
process.stdout.on("error", () => process.exit());
void poll();
if (!process.argv.includes("--check")) {
  const parent = process.ppid;
  setInterval(() => {
    if (process.ppid !== parent) process.exit();
    void poll();
  }, 5000);
  process.stdin.resume();
  process.stdin.on("end", () => process.exit());
}
