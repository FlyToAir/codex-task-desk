import { installTaskTimes } from "./task-times.js";
import { installDaily } from "./daily.js";
import { Guardrail } from "./guard.js";
import { UsageLog } from "./usage.js";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import {
  settingsSchema,
  kindChange,
  type Change,
  type Kinds,
  type Settings,
  taskSchema,
  type Task,
  type CachedAnswer,
  type Result,
} from "../model.js";

const defaultStatuses = [
  "方案中",
  "开发中",
  "测试中",
  "待发布",
  "待切流",
  "切流中",
  "已发布",
  "已完成",
];

export class Store {
  readonly db: DatabaseSync;
  readonly guard: Guardrail;
  readonly usage: UsageLog;
  constructor(home: string, private fingerprint?: (task: Task) => string) {
    const dir = join(home, "task-desk");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(join(dir, "desk.sqlite"));
    this.db.exec(`PRAGMA busy_timeout=4000;
 CREATE TABLE IF NOT EXISTS fork_leases(task TEXT NOT NULL,source TEXT NOT NULL,lease TEXT PRIMARY KEY,expires INTEGER NOT NULL,UNIQUE(task,source));
 CREATE TABLE IF NOT EXISTS chat_drafts(token TEXT PRIMARY KEY,task TEXT NOT NULL,cwd TEXT NOT NULL,created INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS handoff_drafts(request TEXT PRIMARY KEY,task TEXT NOT NULL,source TEXT NOT NULL,payload TEXT NOT NULL,token TEXT NOT NULL,url TEXT,cwd TEXT,created INTEGER NOT NULL,state TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS chat_draft_names(token TEXT PRIMARY KEY,name TEXT NOT NULL,thread TEXT UNIQUE,expires INTEGER NOT NULL,retry INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS session_marks(
   id TEXT PRIMARY KEY, scope TEXT NOT NULL, state TEXT NOT NULL, revision TEXT NOT NULL, native_unread INTEGER NOT NULL
 );
 CREATE TABLE IF NOT EXISTS activity(id TEXT PRIMARY KEY, seen INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS preferences(key TEXT PRIMARY KEY, body TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY, body TEXT NOT NULL, updated INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS summaries(id TEXT PRIMARY KEY, fingerprint TEXT, result TEXT, updated TEXT, error TEXT, attempted TEXT, lease TEXT, expires INTEGER);`);
    this.db
      .prepare("DELETE FROM chat_drafts WHERE created<?")
      .run(Date.now() - 86400000);
    installTaskTimes(this.db, home);
    installDaily(this.db);
    this.usage = new UsageLog(this.db);
    this.guard = new Guardrail(this, home);
  }
  recordDraftName(token: string, name: string, now: number) {
    this.db.prepare("DELETE FROM chat_draft_names WHERE expires<=?").run(now);
    this.db.prepare("INSERT INTO chat_draft_names(token,name,expires) VALUES(?,?,?)")
      .run(token, name, now + 86400000);
  }
  claimDraftName(now: number) {
    return this.db.prepare(
      `UPDATE chat_draft_names SET retry=?
       WHERE token=(SELECT token FROM chat_draft_names
                    WHERE thread IS NOT NULL AND retry<=? AND expires>?
                    ORDER BY retry LIMIT 1)
       RETURNING thread,name`,
    ).get(now + 60000, now, now) as { thread: string; name: string } | undefined;
  }
  finishDraftName(thread: string) {
    this.db.prepare("DELETE FROM chat_draft_names WHERE thread=?").run(thread);
  }
  baseline(installation: number) {
    this.db
      .prepare("INSERT OR IGNORE INTO preferences VALUES('installed',?)")
      .run(String(installation));
    return Number(
      this.db
        .prepare("SELECT body FROM preferences WHERE key='installed'")
        .get()!.body,
    );
  }
  reserveFork(task: string, source: string, lease: string) {
    this.db.prepare("DELETE FROM fork_leases WHERE expires<=?").run(Date.now());
    if (
      !this.db
        .prepare("INSERT OR IGNORE INTO fork_leases VALUES(?,?,?,?)")
        .run(task, source, lease, Date.now() + 55000).changes
    )
      throw Error("此会话正在创建分支，请勿重复点击");
  }
  attachFork(
    task: string,
    source: string,
    child: string,
    alias: string,
    lease: string,
  ) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const t = this.get(task);
      if (
        !t ||
        t.stage === "done" ||
        !t.links.some((l) => l.id === source) ||
        !this.db
          .prepare(
            "SELECT 1 FROM fork_leases WHERE task=? AND source=? AND lease=?",
          )
          .get(task, source, lease)
      )
        throw Error("原任务已变化，无法关联");
      if (this.tasks().some((x) => x.links.some((l) => l.id === child)))
        throw Error("分支已被关联，请刷新");
      const next = taskSchema.parse({
        ...t,
        version: t.version + 1,
        links: [...t.links, { id: child, alias }],
      });
      this.db
        .prepare("UPDATE tasks SET body=?,updated=? WHERE id=?")
        .run(JSON.stringify(next), Date.now(), task);
      this.db.prepare("DELETE FROM fork_leases WHERE lease=?").run(lease);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  ingest(
    events: {
      id: string;
      title: string;
      project: string;
      at: number;
      token?: string;
      cwd?: string;
      created?: number;
      empty?: boolean;
    }[],
  ) {
    if (!events.length) return;
    const seen = this.db.prepare("SELECT seen FROM activity WHERE id=?");
    if (events.every((e) => Number(seen.get(e.id)?.seen) >= e.at)) return;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      // A native fork may appear in the desktop index before its RPC reply.
      // Defer this scan across all windows and retain the scan cursor.
      if (
        this.db
          .prepare("SELECT 1 FROM fork_leases WHERE expires>? LIMIT 1")
          .get(Date.now())
      ) {
        this.db.exec("COMMIT");
        return false;
      }
      const tasks = this.tasks();
      const automatic = this.kinds().automatic;
      const mark = this.db.prepare(
        "INSERT INTO activity VALUES(?,?) ON CONFLICT(id) DO UPDATE SET seen=excluded.seen WHERE seen<excluded.seen",
      );
      // Only legacy and worktree /new links can lack a fixed target thread.
      const findDraft = this.db.prepare(`
        SELECT draft.task FROM chat_drafts AS draft
        LEFT JOIN handoff_drafts AS handoff
          ON handoff.token=draft.token AND handoff.task=draft.task
          AND handoff.cwd=draft.cwd AND handoff.created=draft.created
        WHERE draft.token=? AND draft.created BETWEEN ? AND ? AND (
          (draft.cwd=? AND (handoff.request IS NULL OR
            instr(handoff.url, 'codex://threads/' || ? || '?')=1))
          OR (handoff.state IN ('opening', 'opened')
            AND instr(handoff.url, 'codex://threads/new?')=1)
        )`);
      for (const e of [...events].sort((a, b) => a.at - b.at)) {
        // The desktop can index an empty draft before its first message arrives.
        if (
          e.empty &&
          this.db
            .prepare(
              "SELECT 1 FROM chat_drafts WHERE cwd=? AND created BETWEEN ? AND ?",
            )
            .get(e.cwd ?? "", Date.now() - 86400000, e.created ?? 0)
        )
          continue;
        if (!mark.run(e.id, e.at).changes) continue;
        if (e.token && e.cwd && e.created) {
          const draft = findDraft.get(e.token, e.created - 86400000, e.created, e.cwd, e.id);
          const target = tasks.find((t) => t.id === draft?.task);
          if (
            target &&
            target.links.length < 100 &&
            !tasks.some((t) => t.links.some((l) => l.id === e.id))
          ) {
            const named = this.db.prepare(
              "UPDATE chat_draft_names SET thread=?,expires=? WHERE token=? RETURNING name",
            ).get(e.id, Date.now() + 86400000, e.token);
            target.links.push({ id: e.id, alias: String(named?.name ?? "") });
            target.version++;
            this.db
              .prepare("DELETE FROM chat_drafts WHERE token=?")
              .run(e.token);
          }
        }
        const owners = tasks.filter((t) => t.links.some((l) => l.id === e.id));
        if (owners.length) {
          const anyOpen = owners.some((t) => t.stage !== "done");
          for (const t of owners) {
            if (anyOpen && t.stage === "done") continue;
            // 新发言重新带回已关闭任务，同时保持用户手动指定的跟进列。
            if (t.stage === "done") {
              t.stage = "active";
              t.version++;
            }
            this.db
              .prepare("UPDATE tasks SET body=?,updated=? WHERE id=?")
              .run(JSON.stringify(t), e.at, t.id);
          }
          continue;
        }
        const t = taskSchema.parse({
          id: randomUUID(),
          version: 1,
          title: [...e.title.trim()].slice(0, 60).join("") || "未命名任务",
          project: e.project.trim().slice(0, 80) || "个人",
          kind: automatic,
          goal: "",
          stage: "active",
          block: "",
          note: "",
          due: "",
          auto: false,
          links: [{ id: e.id, alias: "" }],
        });
        this.db
          .prepare("INSERT INTO tasks VALUES(?,?,?)")
          .run(t.id, JSON.stringify(t), e.at);
        tasks.push(t);
      }
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  merge(source: string, target: string, version: number) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const from = this.get(source),
        to = this.get(target);
      if (
        !from ||
        !to ||
        from.id === to.id ||
        from.version !== version ||
        to.stage === "done"
      )
        throw Error("任务已变化，请刷新后重试");
      for (const l of from.links)
        if (!to.links.some((v) => v.id === l.id)) to.links.push(l);
      to.version++;
      this.db
        .prepare("UPDATE tasks SET body=?,updated=? WHERE id=?")
        .run(JSON.stringify(taskSchema.parse(to)), Date.now(), target);
      const wasClosed = from.stage === "done";
      from.links = [];
      from.stage = "done";
      from.version++;
      this.db
        .prepare("UPDATE tasks SET body=?,updated=? WHERE id=?")
        .run(JSON.stringify(from), Date.now(), source);
      if (wasClosed)
        this.db
          .prepare("INSERT INTO desk_changes VALUES(?,?,'merged')")
          .run(source, Date.now());
      else
        this.db
          .prepare(
            "UPDATE desk_changes SET kind='merged' WHERE rowid=(SELECT max(rowid) FROM desk_changes WHERE task=? AND kind='closed')",
          )
          .run(source);
      this.db.prepare("DELETE FROM summaries WHERE id=?").run(source);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  kinds(field: "kind" | "progress" = "kind"): Kinds {
    const row = this.db
      .prepare("SELECT body FROM preferences WHERE key=?")
      .get(field === "progress" ? "progress" : "kinds");
    if (field === "progress") {
      const saved = row
        ? (JSON.parse(String(row.body)) as Kinds & { statusCatalog?: number })
        : undefined;
      if (saved?.statusCatalog === 2) return saved;
      const defaults = defaultStatuses.map((name) => ({ id: name, name }));
      if (saved) {
        const missing = defaults.filter(({ id, name }) =>
          !saved.items.some((item) => item.id === id || item.name === name),
        );
        return { ...saved, items: [...saved.items, ...missing] };
      }
      // Before the status list was customized, tasks could store names from
      // the old defaults directly. Keep any still assigned to a task.
      const legacy = this.db
        .prepare("SELECT DISTINCT json_extract(body, '$.progress') AS id FROM tasks")
        .all()
        .flatMap(({ id }) =>
          typeof id === "string" && id && !defaultStatuses.includes(id)
            ? [{ id, name: id }]
            : [],
        );
      return { version: 0, automatic: "", items: [...defaults, ...legacy] };
    }
    // 旧版任务的类型名称直接作为稳定 ID，改名时无需重写任务。
    return row
      ? JSON.parse(String(row.body))
      : {
          version: 0,
          automatic: "其他",
          items: ["项目需求", "线上问题", "Bug 修复", "告警处理", "其他"].map(
            (name) => ({ id: name, name }),
          ),
        };
  }
  changeKind(input: Change) {
    const {
      version,
      action,
      id,
      name,
      target,
      color,
      assign,
      field = "kind",
    } = kindChange.parse(input);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const kinds = this.kinds(field);
      const label = field === "progress" ? "状态" : "类型";
      if (field === "progress" && action === "default")
        throw Error("任务状态由用户选择");
      if (version !== kinds.version)
        throw Error(`${label}列表已更新，请重新操作`);
      const current = kinds.items.find((k) => k.id === id);
      if (action === "color") {
        if (field !== "progress" || !current || color === undefined)
          throw Error("请选择任务状态和颜色");
        if (color === null) delete current.color;
        else current.color = color.toLowerCase();
      } else if (action === "add" || action === "rename") {
        if (!name) throw Error(`请填写${label}名称`);
        if (
          kinds.items.some(
            (k) =>
              k.id !== current?.id &&
              k.name.normalize("NFKC").toLowerCase() ===
                name.normalize("NFKC").toLowerCase(),
          )
        )
          throw Error(`${label}名称已存在`);
        if (action === "add") {
          if (id !== undefined) throw Error(`新增${label}无需指定 ID`);
          const kind = { id: randomUUID(), name };
          kinds.items.push(kind);
          // 从卡片创建时，类型和任务归属一起提交，版本冲突时两者一起回滚。
          if (assign) {
            const task = this.get(assign.id);
            if (!task || task.version !== assign.version)
              throw Error("任务已更新，请重试");
            task[field] = kind.id;
            task.version++;
            this.db
              .prepare("UPDATE tasks SET body=? WHERE id=?")
              .run(JSON.stringify(task), task.id);
          }
        } else {
          if (!current) throw Error(`${label}不存在`);
          current.name = name;
        }
      } else {
        if (!current) throw Error(`${label}不存在`);
        if (action === "default") kinds.automatic = current.id;
        else {
          if (kinds.items.length === 1) throw Error(`至少保留一种任务${label}`);
          const replacement = kinds.items.find(
            (k) => k.id === target && k.id !== id,
          );
          const affected = this.tasks().filter((t) => t[field] === id);
          if (!replacement && (affected.length || kinds.automatic === id))
            throw Error(`请先选择替代${label}`);
          if (replacement) {
            if (kinds.automatic === id) kinds.automatic = replacement.id;
            const update = this.db.prepare(
              "UPDATE tasks SET body=? WHERE id=?",
            );
            for (const task of affected) {
              task[field] = replacement.id;
              task.version++;
              update.run(JSON.stringify(task), task.id);
            }
          }
          kinds.items = kinds.items.filter((k) => k.id !== id);
        }
      }
      kinds.version++;
      this.db
        .prepare("INSERT OR REPLACE INTO preferences VALUES(?,?)")
        .run(
          field === "progress" ? "progress" : "kinds",
          JSON.stringify(field === "progress" ? { ...kinds, statusCatalog: 2 } : kinds),
        );
      this.db.exec("COMMIT");
      return kinds;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  settings(): Settings {
    const row = this.db
      .prepare("SELECT body FROM preferences WHERE key='options'")
      .get();
    return row
      ? settingsSchema.parse(JSON.parse(String(row.body)))
      : { model: "", effort: "low", limit: 4 };
  }
  configure(options: Settings) {
    this.db
      .prepare("INSERT OR REPLACE INTO preferences VALUES('options',?)")
      .run(JSON.stringify(settingsSchema.parse({ ...this.settings(), ...options })));
  }
  snapshotTasks(): Task[] {
    return this.db.prepare(`
      SELECT body, created_at, closed_at, created_estimated, closed_estimated
      FROM tasks JOIN task_times USING(id) ORDER BY tasks.rowid DESC
    `).all().map(row => ({
      ...taskSchema.parse(JSON.parse(String(row.body))),
      createdAt: Number(row.created_at),
      closedAt: row.closed_at == null ? undefined : Number(row.closed_at),
      createdEstimated: !!row.created_estimated,
      closedEstimated: !!row.closed_estimated,
    }));
  }
  tasks(): Task[] {
    return (
      this.db
        // 旧版只有更新时间。按插入序号排列，更新和 UPSERT 都保留原 rowid。
        .prepare("SELECT body FROM tasks ORDER BY rowid DESC")
        .all()
        .map((row) => taskSchema.parse(JSON.parse(String(row.body))))
    );
  }
  get(id: string): Task | undefined {
    const row = this.db.prepare("SELECT body FROM tasks WHERE id=?").get(id);
    return row ? taskSchema.parse(JSON.parse(String(row.body))) : undefined;
  }
  quickClose(id: string, version: number) {
    const task = this.get(id);
    if (!task || task.version !== version || task.stage === "done")
      throw Error("任务已更新，请刷新后重试");
    return this.persist({ ...task, stage: "done" }, "close");
  }
  save(input: Task, accepted = false) {
    return this.persist(input, accepted ? "accept" : "save");
  }
  validateSave(input: Task, accepted = false) {
    this.persist(input, accepted ? "accept" : "save", undefined, true);
  }
  saveRenamed(input: Task, accepted: boolean, names: Map<string, string>) {
    return this.persist(input, accepted ? "accept" : "save", names);
  }
  private persist(
    input: Task,
    action: "save" | "accept" | "close",
    names?: Map<string, string>,
    validateOnly = false,
  ) {
    const value = taskSchema.parse(input);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (!this.kinds().items.some((k) => k.id === value.kind))
        throw Error("类型已删除，请重新选择任务类型");
      const old = this.get(value.id);
      if ((old?.version ?? 0) !== value.version)
        throw Error("任务已被其他窗口修改，请重新打开任务再保存");
      if (
        value.stage === "done" &&
        old?.stage !== "done" &&
        action !== "close" &&
        (action !== "accept" || old?.stage !== "review" || value.block.trim())
      )
        throw Error("请先解除阻塞，再从待验收确认关闭");
      if (value.source === undefined && old?.source !== undefined)
        value.source = old.source;
      if (value.progress === undefined && old?.progress)
        value.progress = old.progress;
      if (
        value.progress &&
        !this.kinds("progress").items.some((k) => k.id === value.progress)
      )
        throw Error("任务状态已删除，请重新选择");
      value.ignoredSuggestions ??= old?.ignoredSuggestions;
      value.keptOpen ??= old?.keptOpen;
      if (old?.todos) {
        const previous = new Map(old.todos.map((todo) => [todo.id, todo]));
        value.todos = value.todos?.map((todo) => ({
          ...todo,
          priority: todo.priority ?? previous.get(todo.id)?.priority,
          due: todo.due ?? previous.get(todo.id)?.due,
        })) ?? old.todos;
      }
      if (validateOnly) {
        this.db.exec("ROLLBACK");
        return value;
      }
      if (names?.size) {
        const update = this.db.prepare("UPDATE tasks SET body=? WHERE id=?");
        for (const peer of this.tasks()) {
          if (peer.id === value.id) continue;
          let changed = false;
          for (const link of peer.links) {
            const name = names.get(link.id);
            if (name && name !== link.alias) {
              link.alias = name;
              changed = true;
            }
          }
          if (changed) {
            peer.version++;
            update.run(JSON.stringify(peer), peer.id);
          }
        }
      }
      const next = { ...value, version: value.version + 1 };
      this.db
        .prepare(
          "INSERT INTO tasks VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body,updated=excluded.updated",
        )
        .run(value.id, JSON.stringify(next), Date.now());
      if (
        old &&
        (old.title !== value.title ||
          old.goal !== value.goal ||
          old.links.some((l) => !value.links.some((v) => v.id === l.id)))
      ) {
        // 采纳或编辑建议名称时保留刚生成的摘要，不因改名重复计费。
        const hash = this.fingerprint?.(value);
        const keep = hash && this.fingerprint && old.goal === value.goal &&
          old.links.length === value.links.length &&
          old.links.every((l, i) => l.id === value.links[i].id) &&
          this.db.prepare(`UPDATE summaries SET fingerprint=?, attempted=?
            WHERE id=? AND lease IS NULL AND fingerprint=? AND error IS NULL
            AND json_extract(result, '$.proposal.request') IS NOT NULL`)
            .run(hash, hash, value.id, this.fingerprint(old)).changes;
        if (!keep) this.db.prepare("DELETE FROM summaries WHERE id=?").run(value.id);
      }
      this.db.exec("COMMIT");
      return next;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  result(id: string, hash: string): Result | undefined {
    const row = this.db.prepare("SELECT * FROM summaries WHERE id=?").get(id);
    if (!row) return;
    const cached = row.result
      ? {
          answer: JSON.parse(String(row.result)),
          updated: String(row.updated),
          stale: hash !== row.fingerprint,
        }
      : {};
    if (row.lease && Number(row.expires) > Date.now())
      return { ...cached, state: "整理中" };
    if (row.attempted === hash && row.error)
      return { ...cached, state: "失败", error: String(row.error) };
    if (row.result) return { ...cached, state: "已整理" };
  }
  claim(id: string, hash: string, force: boolean) {
    const lease = randomUUID();
    const r = this.db
      .prepare(
        `INSERT INTO summaries(id,attempted,lease,expires) VALUES(?,?,?,?)
 ON CONFLICT(id) DO UPDATE SET attempted=excluded.attempted,lease=excluded.lease,expires=excluded.expires,error=NULL
 WHERE (lease IS NULL OR expires<?) AND (? OR fingerprint IS NOT excluded.attempted)
 AND (? OR error IS NULL OR attempted IS NOT excluded.attempted)`,
      )
      .run(id, hash, lease, Date.now() + 150000, Date.now(), +force, +force);
    return r.changes ? lease : null;
  }
  finish(id: string, lease: string, data: CachedAnswer | string) {
    if (typeof data === "string")
      this.db
        .prepare(
          "UPDATE summaries SET error=?,lease=NULL WHERE id=? AND lease=?",
        )
        .run(data, id, lease);
    else
      this.db
        .prepare(
          "UPDATE summaries SET result=?,fingerprint=attempted,updated=?,error=NULL,lease=NULL WHERE id=? AND lease=?",
        )
        .run(JSON.stringify(data), new Date().toISOString(), id, lease);
  }
}
