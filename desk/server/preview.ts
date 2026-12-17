import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { deskUserScope } from "../../server/local-data.js";
import { TurnUsageReader } from "../../server/turn-usage.js";
import {
  appendProgress,
  publicMessage,
  type ProgressEntry,
} from "../../server/turn-progress.js";
import { hash } from "./release.js";

export type PreviewData = {
  turn: string;
  input: string;
  entries: ProgressEntry[];
  reply: string;
  finished: boolean;
  interrupted: boolean;
};
export type PreviewResult = { version: string; data?: PreviewData };

// Live state can arrive before the corresponding line is flushed to disk.
// Never splice in another turn's tail, or resend old history after truncation.
export function addLiveTail(data: PreviewData, live: any) {
  if (
    !live ||
    (live.turnId ?? live.id) !== data.turn ||
    !Array.isArray(live.items) ||
    data.finished
  )
    return;
  const last = live.items.findLast(
    (item: any) =>
      item?.type === "agentMessage" &&
      typeof item.text === "string" &&
      item.text.trim() &&
      (item.phase === "commentary" || item.phase === "final_answer"),
  );
  if (!last) return;
  if (last.phase === "final_answer") {
    if (!data.reply || last.text.length > data.reply.length)
      data.reply = last.text.slice(0, 2400);
    return;
  }
  if (data.reply) return;
  const entry = publicMessage(last.id, "", last.text);
  if (
    entry &&
    !data.entries.some((e) => e.kind === "message" && e.text === entry.text)
  )
    appendProgress(data.entries, entry);
}

export class PreviewReader {
  private reader = new TurnUsageReader(true, true);
  constructor(private home: string) {}

  async read(
    id: string,
    since: string | undefined,
    observed: () => unknown,
    parent?: string,
  ): Promise<PreviewResult> {
    const db = new DatabaseSync(join(this.home, "state_5.sqlite"), {
      readOnly: true,
    });
    let path;
    try {
      path = db
        .prepare(
          `SELECT rollout_path FROM threads WHERE id=? AND archived=0${deskUserScope} AND attached_thread_parent_id IS ?`,
        )
        .get(id, parent ?? null)?.rollout_path;
    } finally {
      db.close();
    }
    if (typeof path !== "string" || !path) throw Error("暂时无法读取本轮记录");
    const log = await this.reader.read(path, true);
    const turn = log.turnUsage;
    if (!turn) throw Error("本轮记录尚未同步");
    const data: PreviewData = {
      turn: turn.id,
      input: log.latestInput ?? turn.userInput?.slice(0, 1800) ?? "",
      entries: log.progress ?? [],
      reply: log.latestReply ?? "",
      finished: turn.status !== "inProgress",
      interrupted: turn.status === "interrupted",
    };
    addLiveTail(data, observed());
    const version = hash(JSON.stringify(data));
    return version === since ? { version } : { version, data };
  }
}
