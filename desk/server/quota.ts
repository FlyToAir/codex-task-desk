import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { join, relative, isAbsolute } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { deskUserScope } from "../../server/local-data.js";
import { readArchive } from "../../server/rollout-archive.js";
import { withServer } from "./app-server.js";
import {
  gapIndex,
  hit,
  sum,
  type GapHistory,
  add,
  emptySpend,
  median,
  week,
  type SessionUsage,
  type QuotaReport,
  type Snapshot,
  type Spend,
  type Limit,
} from "../quota.js";

const valid = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
function snapshot(raw: any, at: number): Snapshot | null {
  if (!raw || (raw.limit_id ?? raw.limitId ?? "codex") !== "codex") return null;
  const windows: Limit[] = [];
  for (const part of [raw.primary, raw.secondary]) {
    const used = part?.used_percent ?? part?.usedPercent,
      minutes = part?.window_minutes ?? part?.windowDurationMins,
      reset = part?.resets_at ?? part?.resetsAt;
    if (
      !valid(minutes) ||
      !minutes ||
      !Number.isFinite(used) ||
      used < 0 ||
      used > 100
    )
      continue;
    windows.push({
      used,
      minutes,
      reset: valid(reset) && reset > 0 ? reset * 1000 : null,
    });
  }
  const plan = raw.plan_type ?? raw.planType;
  return windows.length
    ? { at, windows, plan: typeof plan === "string" ? plan : undefined }
    : null;
}
function newest(list: (Snapshot | null)[], i: number, x: Snapshot | null) {
  if (x && i >= 0 && (list[i]?.at ?? 0) < x.at) list[i] = x;
}
// Store only counts. A token_count can repeat the preceding call when a rate
// window changes. The very first cumulative count may include a parent fork.
export class Ledger {
  days = Array.from({ length: 7 }, emptySpend);
  snapshots: (Snapshot | null)[] = Array(7).fill(null);
  turns = 0;
  recent: Spend[] = [];
  window: number | null = null;
  incomplete = false;
  first: number | null = null;
  starts: Spend[] = [];
  lastAt?: number;
  model?: string;
  samples: { model: string; bucket: number; cold: boolean }[] = [];
  private pendingTurn?: number;
  private user = false;
  private currentModel?: string;
  private lastKey = "";
  private lastTurn = "";
  constructor(private dates: number[]) {}
  accept = (line: string) => {
    if (
      !line.includes("token_count") &&
      !line.includes("task_started") &&
      !line.includes('"compacted"') &&
      !line.includes('"turn_context"') &&
      !line.includes('"context_compacted"') &&
      !(this.pendingTurn && line.includes('"user"'))
    )
      return;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      return;
    }
    if (e?.type === "turn_context") {
      this.currentModel =
        typeof e.payload?.model === "string" ? e.payload.model : undefined;
      return;
    }
    if (e?.type === "response_item" && e.payload?.role === "user") {
      this.user = true;
      return;
    }
    if (
      e?.type === "compacted" ||
      (e?.type === "event_msg" && e.payload?.type === "context_compacted")
    ) {
      this.starts = [];
      this.lastAt = undefined;
      this.recent = [];
      this.window = null;
      return;
    }
    if (e?.type !== "event_msg") return;
    const p = e.payload;
    if (p?.type === "task_started") {
      if (!p.turn_id || p.turn_id !== this.lastTurn) this.turns++;
      this.lastTurn = p.turn_id;
      this.pendingTurn = Date.parse(e.timestamp);
      this.user = false;
      return;
    }
    if (p?.type !== "token_count") return;
    const at = Date.parse(e.timestamp);
    if (!Number.isFinite(at)) return;
    let day = this.dates.length - 1;
    while (day >= 0 && this.dates[day] > at) day--;
    if (day >= 0) newest(this.snapshots, day, snapshot(p.rate_limits, at));
    if (!p.info) return;
    const {
      total_token_usage: t,
      last_token_usage: last,
      model_context_window: window,
    } = p.info;
    const key = valid(t?.total_tokens)
      ? String(t.total_tokens)
      : valid(t?.input_tokens) && valid(t?.output_tokens)
        ? t.input_tokens + ":" + t.output_tokens
        : "";
    if (!key || !valid(last?.input_tokens) || !valid(last?.output_tokens)) {
      this.incomplete = true;
      return;
    }
    if (this.lastKey === key) return;
    this.lastKey = key;
    if (!last.input_tokens && !last.output_tokens) return;
    const cached = last.cached_input_tokens;
    const spend = {
      input: last.input_tokens,
      output: last.output_tokens,
      cached: valid(cached) && cached <= last.input_tokens ? cached : null,
    };
    // Only the first distinct call following a user turn is a resumption.
    // Capture the *prior* context and gap, not the time taken to generate a reply.
    if (this.pendingTurn && this.user && at >= this.pendingTurn) {
      const prior = this.recent.at(-1),
        rate = hit(spend);
      if (
        this.lastAt &&
        prior &&
        this.pendingTurn >= this.lastAt &&
        this.model &&
        this.model === this.currentModel &&
        this.recent.length === 3 &&
        prior.input >= 64000 &&
        (hit(prior) ?? 0) >= 0.95 &&
        (hit(sum(this.recent)) ?? 0) >= 0.95 &&
        rate !== null
      )
        this.samples.push({
          model: this.model,
          bucket: gapIndex(this.pendingTurn - this.lastAt),
          cold: rate < 0.1,
        });
      this.starts.push(spend);
      if (this.starts.length > 5) this.starts.shift();
    }
    this.pendingTurn = undefined;
    this.lastAt = at;
    this.model = this.currentModel;
    this.first ??= spend.input;
    if (day >= 0) add(this.days[day], spend);
    this.window = valid(window) ? window : null;
    this.recent.push(spend);
    if (this.recent.length > 3) this.recent.shift();
  };
}

type Row = {
  id: string;
  parent: string | null;
  title: string;
  path: string;
  handoff: boolean;
};
function index(home: string, ids: string[], tokens: Set<string>) {
  const db = new DatabaseSync(join(home, "state_5.sqlite"), { readOnly: true });
  try {
    const rows = db
      .prepare(
        `SELECT id,attached_thread_parent_id AS parent,coalesce(nullif(name,''),title,'') AS title,rollout_path AS path,
   CASE WHEN instr(first_user_message,'[Task Desk:') > 0
     THEN substr(first_user_message,instr(first_user_message,'[Task Desk:')+11,20) END AS marker
   FROM threads WHERE (id IN (SELECT value FROM json_each(?1)) OR attached_thread_parent_id IN (SELECT value FROM json_each(?1)))${deskUserScope}
   ORDER BY created_at_ms,id`,
      )
      .all({ "1": JSON.stringify(ids) });
    return rows.map((r) => ({
      id: String(r.id),
      parent: r.parent ? String(r.parent) : null,
      title: String(r.title).slice(0, 140),
      path: String(r.path),
      handoff: tokens.has(String(r.marker)),
    }));
  } finally {
    db.close();
  }
}
export async function liveQuota(home: string) {
  try {
    return await withServer(
      home,
      async (rpc) => {
        const result = (await rpc("account/rateLimits/read", {})) as any;
        return snapshot(
          result.rateLimitsByLimitId?.codex ?? result.rateLimits,
          Date.now(),
        );
      },
      AbortSignal.timeout(5000),
    );
  } catch {
    return null;
  }
}
export class QuotaReader {
  private cache = new Map<string, { key: string; data: Ledger }>();
  private pending?: Promise<QuotaReport>;
  private account?: { at: number; value: Promise<Snapshot | null> };
  private base?: Promise<string[]>;
  constructor(
    private home: string,
    private db: DatabaseSync,
    private readLive = liveQuota,
  ) {}
  private async ledger(row: Row, dates: number[]) {
    let path;
    try {
      path = await realpath(row.path);
    } catch {
      if (!row.path.endsWith(".jsonl")) throw Error();
      path = await realpath(row.path + ".zst");
    }
    this.base ??= Promise.all(
      ["sessions", "archived_sessions"].map((d) =>
        realpath(join(this.home, d)).catch(() => ""),
      ),
    );
    if (
      !/\.jsonl(\.zst)?$/.test(path) ||
      !(await this.base).some((root) => {
        const rel = relative(root, path);
        return root && !rel.startsWith("..") && !isAbsolute(rel);
      })
    )
      throw Error();
    const meta = await stat(path);
    if (!meta.isFile() || !meta.size) throw Error();
    const key = [path, meta.size, meta.mtimeMs, dates[0]].join(":");
    const old = this.cache.get(row.id);
    if (old?.key === key) return old.data;
    const data = new Ledger(dates);
    if (path.endsWith(".zst")) await readArchive(path, data.accept);
    else {
      const input = createReadStream(path, { end: meta.size - 1 });
      const lines = createInterface({ input, crlfDelay: Infinity });
      try {
        for await (const line of lines) data.accept(line);
      } finally {
        lines.close();
        input.destroy();
      }
    }
    this.cache.set(row.id, { key, data });
    return data;
  }
  read(ids: string[]) {
    this.pending ??= this.collect([...new Set(ids)]).finally(() => {
      this.pending = undefined;
    });
    return this.pending;
  }
  private async collect(ids: string[]): Promise<QuotaReport> {
    const dates = week(),
      sessions: SessionUsage[] = [],
      snapshots: (Snapshot | null)[] = Array(7).fill(null);
    const generated = this.db
      .prepare(
        `SELECT json_extract(tokens,'$.input')+json_extract(tokens,'$.output') AS cost FROM desk_usage WHERE outcome='success' AND json_extract(participants,'$[0].name')='交接摘要 · 快速摘要' AND tokens IS NOT NULL ORDER BY at DESC LIMIT 50`,
      )
      .all()
      .map((r) => Number(r.cost));
    const tokens = new Set(
      this.db
        .prepare("SELECT token FROM handoff_drafts WHERE state='opened'")
        .all()
        .map((r) => String(r.token)),
    );
    const rows = index(this.home, ids, tokens);
    if (!this.account || Date.now() - this.account.at > 60000)
      this.account = {
        at: Date.now(),
        value: this.readLive(this.home).catch(() => null),
      };
    const first: number[] = [];
    const bins = () => Array.from({ length: 4 }, () => ({ count: 0, cold: 0 }));
    const history: GapHistory = { all: bins(), models: Object.create(null) };
    const seen = new Set(rows.map((r) => r.id));
    for (const id of this.cache.keys())
      if (!seen.has(id)) this.cache.delete(id);
    let missing = ids.filter((id) => !seen.has(id)).length;
    for (const row of rows) {
      try {
        const data = await this.ledger(row, dates);
        if (row.handoff && data.first) first.push(data.first);
        data.snapshots.forEach((p, i) => newest(snapshots, i, p));
        if (data.incomplete) missing++;
        const { id, parent, title } = row,
          { turns, recent, days, window, incomplete } = data;
        if (!parent && !incomplete)
          for (const sample of data.samples) {
            const byModel = (history.models[sample.model] ??= bins());
            for (const bin of [
              byModel[sample.bucket],
              history.all[sample.bucket],
            ]) {
              bin.count++;
              if (sample.cold) bin.cold++;
            }
          }
        sessions.push({
          starts: data.starts,
          model: data.model,
          lastAt: data.lastAt,
          id,
          parent,
          title,
          turns,
          recent,
          days,
          window,
          incomplete,
        });
      } catch {
        missing++;
      }
    }
    const live = await this.account.value;
    if (live && live.at >= dates[6]) newest(snapshots, 6, live);
    return {
      history,
      dates,
      sessions,
      snapshots,
      live,
      missing,
      summary: median(generated),
      first: median(first),
    };
  }
}
