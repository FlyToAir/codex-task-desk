import { z } from "zod";
import type { Task } from "../model.js";
import type { Store } from "./store.js";
import { validPrimary } from "../../server/local-data.js";
import { parentSocket, withDesktop } from "./desktop-title.js";
import { withServer, type Rpc } from "./app-server.js";

const readResult = z.object({
  thread: z.object({ id: z.string(), name: z.string().nullable() }),
});
export async function syncNames(
  home: string,
  names: Map<string, string>,
  localRpc?: Rpc,
): Promise<void | "local"> {
  const socket = parentSocket(home);
  const rename = async (rpc: Rpc) => {
    for (const [threadId, name] of names) {
      await rpc("thread/name/set", { threadId, name });
      const { thread } = readResult.parse(
        await rpc("thread/read", { threadId, includeTurns: false }),
      );
      if (thread.id !== threadId || thread.name !== name)
        throw Error("Codex 会话名称回读不一致");
    }
  };
  if (socket) {
    try {
      return await withDesktop(socket, rename);
    } catch (error) {
      // A newly forked chat can still be loading in the desktop process.
      if (!localRpc) throw error;
    }
  }
  if (localRpc) await rename(localRpc);
  else await withServer(home, rename);
  return "local";
}

// Only explicitly edited names are written. Task changes, AI summaries and
// old aliases must never trigger a bulk rename on upgrade.
export async function saveWithNames(
  store: Store,
  home: string,
  task: Task,
  accepted = false,
  sync = syncNames,
) {
  const previous = store.get(task.id);
  const names = new Map<string, string>();
  for (const link of task.links) {
    const prior = previous?.links.find((l) => l.id === link.id)?.alias ?? "";
    if (!link.alias.trim()) link.alias = prior;
    if (link.alias !== prior) names.set(link.id, link.alias);
  }
  if (!names.size) return store.save(task, accepted);
  store.validateSave(task, accepted);
  if (!validPrimary(home, [...names.keys()]))
    throw Error("会话已归档或不可用，无法同步改名");
  let mode;
  try {
    mode = await sync(home, names);
  } catch {
    throw Error("未能确认 Codex 改名结果，看板尚未保存。请核对原会话后重试。");
  }
  try {
    const saved = store.saveRenamed(task, accepted, names);
    return mode === "local" ? { ...saved, sidebarRefreshPending: true } : saved;
  } catch {
    throw Error("Codex 已改名，但任务发生变化。请刷新看板后重新保存。");
  }
}

export async function syncDraftName(
  store: Store,
  home: string,
  sync = syncNames,
) {
  const pending = store.claimDraftName(Date.now());
  if (!pending) return;
  const { thread, name } = pending;
  if (store.tasks().some((task) => task.links.some((link) =>
    link.id === thread && link.alias === name,
  ))) {
    try {
      await sync(home, new Map([[thread, name]]));
    } catch {
      return; // The newly sent thread may still be loading. Retry on a later scan.
    }
  }
  store.finishDraftName(thread);
}
