import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";

// Keep times outside the editable payload. Every writer (including older
// windows, history imports, merges and automatic reopen) shares these rules.
export function installTaskTimes(db: DatabaseSync, home: string) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS task_times(
      id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, closed_at INTEGER,
      created_estimated INTEGER NOT NULL DEFAULT 0,
      closed_estimated INTEGER NOT NULL DEFAULT 0
    );
    CREATE TRIGGER IF NOT EXISTS task_created AFTER INSERT ON tasks BEGIN
      INSERT INTO task_times(id, created_at, closed_at)
      VALUES(NEW.id, round(unixepoch('subsec')*1000),
        CASE WHEN NEW.body->>'stage'='done' THEN round(unixepoch('subsec')*1000) END);
    END;
    CREATE TRIGGER IF NOT EXISTS task_stage_changed AFTER UPDATE OF body ON tasks
    WHEN (OLD.body->>'stage'='done') <> (NEW.body->>'stage'='done') BEGIN
      UPDATE task_times SET closed_estimated=0,
        closed_at=CASE WHEN NEW.body->>'stage'='done' THEN round(unixepoch('subsec')*1000) END
        WHERE id=NEW.id;
    END;
    CREATE TRIGGER IF NOT EXISTS task_removed AFTER DELETE ON tasks BEGIN
      DELETE FROM task_times WHERE id=OLD.id;
    END;
  `);
  const missing =
    "SELECT id,body,updated FROM tasks WHERE id NOT IN (SELECT id FROM task_times)";
  if (!db.prepare(missing + " LIMIT 1").get()) return;
  let index: DatabaseSync | undefined;
  db.exec("BEGIN IMMEDIATE");
  try {
    const rows = db.prepare(missing).all();
    const created = new Map<string, number>();
    try {
      index = new DatabaseSync(join(home, "state_5.sqlite"), {
        readOnly: true,
      });
      const find = index.prepare(
        "SELECT created_at_ms FROM threads WHERE id=?",
      );
      for (const row of rows) {
        for (const link of JSON.parse(String(row.body)).links ?? []) {
          const at = Number(find.get(link.id)?.created_at_ms);
          if (Number.isSafeInteger(at) && at > 0) created.set(link.id, at);
        }
      }
    } catch {
      // A missing or incompatible Codex index must not block the board.
    }
    const insert = db.prepare(
      "INSERT INTO task_times(id,created_at,closed_at,created_estimated,closed_estimated) VALUES(?,?,?,1,?)",
    );
    for (const row of rows) {
      const task = JSON.parse(String(row.body));
      const updated = Number(row.updated);
      const closed = task.stage === "done";
      let first = Infinity;
      for (const link of task.links ?? [])
        first = Math.min(first, created.get(link.id) ?? Infinity);
      insert.run(
        row.id,
        Math.min(first, updated),
        closed ? updated : null,
        Number(closed),
      );
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  } finally {
    index?.close();
  }
}
