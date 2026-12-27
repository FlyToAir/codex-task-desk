import type { DatabaseSync } from "node:sqlite";
import { aggregate, type Tokens, type UsageEvent } from "../usage.js";

export function parseUsage(stdout: string): Tokens | null {
  let totals: Tokens | null = null;
  for (const line of stdout.split("\n")) {
    if (!line.trim()) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (event?.type !== "turn.completed" || !event.usage) continue;
    const {
      input_tokens: input,
      output_tokens: output,
      cached_input_tokens: cached = 0,
    } = event.usage;
    if (
      ![input, output, cached].every(
        (n) => Number.isSafeInteger(n) && n >= 0,
      ) ||
      cached > input
    )
      continue;
    totals ??= { input: 0, output: 0, cached: 0 };
    totals.input += input;
    totals.output += output;
    totals.cached += cached;
  }
  return totals;
}

export class UsageLog {
  readonly since: number;
  constructor(private db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS desk_usage(
 id TEXT PRIMARY KEY, at INTEGER NOT NULL, task_id TEXT NOT NULL,
 title TEXT NOT NULL, project TEXT NOT NULL, manual INTEGER NOT NULL,
 participants TEXT NOT NULL, outcome TEXT NOT NULL, tokens TEXT);
 CREATE TABLE IF NOT EXISTS desk_usage_features(id TEXT PRIMARY KEY,feature TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS desk_usage_at ON desk_usage(at);`);
    db.prepare("INSERT OR IGNORE INTO preferences VALUES('usage_since',?)").run(
      String(Date.now()),
    );
    this.since = Number(
      db.prepare("SELECT body FROM preferences WHERE key='usage_since'").get()!
        .body,
    );
  }
  start(id: string, event: Omit<UsageEvent, "outcome" | "tokens">) {
    this.db
      .prepare("INSERT INTO desk_usage VALUES(?,?,?,?,?,?,?,'running',NULL)")
      .run(
        id,
        event.at,
        event.taskId,
        event.title,
        event.project,
        +event.manual,
        JSON.stringify(event.participants),
      );
  }
  finish(id: string, success: boolean, tokens: Tokens | null) {
    this.db
      .prepare(
        "UPDATE desk_usage SET outcome=?,tokens=? WHERE id=? AND outcome='running'",
      )
      .run(
        success ? "success" : "failed",
        tokens ? JSON.stringify(tokens) : null,
        id,
      );
  }
  private *events(
    from: number,
    mode: string,
    taskId?: string,
  ): Generator<UsageEvent> {
    const query = this.db.prepare(
      `SELECT * FROM desk_usage LEFT JOIN desk_usage_features USING(id) WHERE at>=? AND (? IS NULL OR manual=?) AND (? IS NULL OR task_id=?) ORDER BY at DESC`,
    );
    const manual = mode === "all" ? null : Number(mode === "manual");
    for (const r of query.iterate(
      from,
      manual,
      manual,
      taskId ?? null,
      taskId ?? null,
    )) {
      const at = Number(r.at);
      const status = r.outcome as UsageEvent["outcome"];
      yield {
        at,
        feature: (r.feature as UsageEvent["feature"]) ?? undefined,
        taskId: String(r.task_id),
        title: String(r.title),
        project: String(r.project),
        manual: !!r.manual,
        participants: JSON.parse(String(r.participants)),
        tokens: r.tokens ? JSON.parse(String(r.tokens)) : null,
        outcome:
          status === "running" && Date.now() - at > 150000 ? "failed" : status,
      };
    }
  }
  report(from = 0, mode: "all" | "auto" | "manual" = "all", taskId?: string) {
    return aggregate(this.events(from, mode, taskId), this.since);
  }
}
