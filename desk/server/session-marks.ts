import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Thread } from "../../shared/types.js";
import type { SessionMark, SessionState } from "../model.js";
import { sessionStates } from "../model.js";

type Member = Pick<Thread, "id" | "lastUserMessageAt" | "turnUsage" | "unread">;
type Source = Member & { sides?: Member[] };
type Row = SessionMark & { id: string; scope: string; native_unread: number };

// A steering message can resume work without changing the turn ID. Never
// use updatedAt: streaming output, a rename or a read can change it.
export function scopeOf(t: Source) {
  const turnKey = (item: Member) => [
    item.turnUsage?.id || "",
    item.lastUserMessageAt || "",
  ];
  // Opening a blank side chat is not a new turn.
  const started = t.sides?.filter(
    (side) => side.turnUsage?.id || side.lastUserMessageAt,
  );
  if (!started?.length) return JSON.stringify(turnKey(t));
  const keys = [t, ...started]
    .map((item) => [item.id, ...turnKey(item)])
    .sort((a, b) => a[0].localeCompare(b[0]));
  return (
    "group:" + createHash("sha256").update(JSON.stringify(keys)).digest("hex")
  );
}

function groupUnread(t: Source) {
  const members = [t, ...(t.sides ?? [])];
  if (members.some((m) => m.unread === true)) return true;
  return members.every((m) => m.unread === false) ? false : null;
}

export function markRead(db: DatabaseSync, id: string, revision: string) {
  return db
    .prepare(
      `UPDATE session_marks SET state='结束已读', revision=?, native_unread=0
    WHERE id=? AND revision=? AND state='结束未读'`,
    )
    .run(randomUUID(), id, revision).changes;
}

export function readMarks(db: DatabaseSync, threads: Source[]) {
  const marks = new Map<string, SessionMark>();
  // The helper can start before the upgraded board creates its table.
  if (
    !db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='session_marks'",
      )
      .get()
  )
    return marks;
  const index = new Map(threads.map((t) => [t.id, t]));
  for (const row of db.prepare("SELECT * FROM session_marks").all() as Row[]) {
    const t = index.get(row.id);
    if (!t || !sessionStates.includes(row.state) || row.scope !== scopeOf(t))
      continue;
    if (
      row.state === "结束未读" &&
      row.native_unread &&
      groupUnread(t) === false
    ) {
      // Only a real unread → read edge counts. A refresh of an already read
      // or interrupted thread must not clear a freshly applied unread mark.
      markRead(db, row.id, row.revision);
      const next = db
        .prepare(
          "SELECT state, revision FROM session_marks WHERE id=? AND scope=?",
        )
        .get(t.id, row.scope) as SessionMark | undefined;
      if (next) marks.set(t.id, next);
    } else marks.set(t.id, { state: row.state, revision: row.revision });
  }
  return marks;
}

export function setMark(
  db: DatabaseSync,
  t: Source,
  change: {
    scope: string;
    revision: string | null;
    state: SessionState | null;
  },
) {
  if (scopeOf(t) !== change.scope)
    throw Error("会话已进入新一轮，请刷新后重试");
  db.exec("BEGIN IMMEDIATE");
  try {
    const current = db
      .prepare("SELECT revision FROM session_marks WHERE id=? AND scope=?")
      .get(t.id, change.scope);
    if ((current?.revision ?? null) !== change.revision)
      throw Error("会话标记已变化，请刷新后重试");
    const mark = change.state && {
      state: change.state,
      revision: randomUUID(),
    };
    if (mark) {
      db.prepare(
        "INSERT OR REPLACE INTO session_marks (id,scope,state,revision,native_unread) VALUES(?,?,?,?,?)",
      ).run(
        t.id,
        change.scope,
        mark.state,
        mark.revision,
        Number(groupUnread(t) === true),
      );
    } else db.prepare("DELETE FROM session_marks WHERE id=?").run(t.id);
    db.exec("COMMIT");
    return { mark };
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
