import { Store } from "../server/store.js";
import { deliver, recordActivity } from "../server/daily.js";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { homedir } from "node:os";
import { existsSync, watch } from "node:fs";
import { createInterface } from "node:readline";
import { groupThreads } from "../server/status.js";
import { readMarks, markRead } from "../server/session-marks.js";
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
    const body = db
      .prepare("SELECT body FROM preferences WHERE key='options'")
      .get()?.body;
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
  const data = await readLocalData(home, null, ids, true);
  if (data.metadataError) throw Error("index");
  const connected = await live(data.threads);
  const db = new DatabaseSync(board);
  let all;
  try {
    db.exec("PRAGMA busy_timeout=1500");
    const groups = groupThreads(data.threads);
    all = collect(tasks, groups, titles, readMarks(db, groups));
  } finally {
    db.close();
  }
  if (!process.argv.includes("--check") && reportStore) {
    recordActivity(
      reportStore.db,
      tasks,
      new Map(all.map((t) => [t.id, t.at])),
    );
  }
  const items = all.filter((t) => priority.includes(t.state));
  return {
    items,
    shortcut,
    alerts: alerts.tick(all, Date.now()),
    connected,
    error: false,
  };
}
let reportStore: Store | undefined;
let sending = false;
async function report() {
  if (sending || !existsSync(board)) return;
  sending = true;
  try {
    reportStore ??= new Store(home);
    await deliver(reportStore);
  } catch {
    /* menu notifications remain independent */
  } finally {
    sending = false;
  }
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
  setInterval(() => void report(), 30000);
  void report();
  setInterval(() => {
    if (process.ppid !== parent) process.exit();
    void poll();
  }, 5000);
  // Keep the 5s poll as a fallback. Board writes also wake the helper.
  let wake: NodeJS.Timeout | undefined;
  function changed() {
    clearTimeout(wake);
    wake = setTimeout(() => (polling ? changed() : void poll()), 250);
  }
  try {
    const watcher = watch(board, changed);
    watcher.on("error", () => watcher.close());
  } catch {
    /* Not installed yet. */
  }
  createInterface({ input: process.stdin }).on("line", (line) => {
    try {
      const { id, revision } = z
        .object({ id: z.uuid(), revision: z.uuid() })
        .parse(JSON.parse(line));
      if (!existsSync(board)) return;
      const db = new DatabaseSync(board);
      try {
        db.exec("PRAGMA busy_timeout=1500");
        if (markRead(db, id, revision)) changed();
      } finally {
        db.close();
      }
    } catch {
      /* Ignore stale opens or legacy clients. */
    }
  });
  process.stdin.on("end", () => process.exit());
}