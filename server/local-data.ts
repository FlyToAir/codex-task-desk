import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename, join, normalize } from "node:path";
import type { Thread, ThreadLink } from "../shared/types.js";
import type { WorkItemThread } from "../shared/work-items.js";
import { TurnUsageReader } from "./turn-usage.js";

const turnUsageReader = new TurnUsageReader();
const deskReader = new TurnUsageReader(true);
// 普通启动没有 WebSocket 地址，按客户端算法计算它的未读记录标识。
const normalLocalHost = `local:${createHash("sha256")
  .update(JSON.stringify(["local", "local", null]))
  .digest("hex")}`;
const goalStatuses: Record<string, Thread["goalStatus"]> = {
  active: "active",
  paused: "paused",
  blocked: "blocked",
  usage_limited: "usageLimited",
  budget_limited: "budgetLimited",
  complete: "complete",
};
function readGoals(home: string): Map<string, Thread["goalStatus"]> | null {
  let database: DatabaseSync | undefined;
  try {
    database = new DatabaseSync(join(home, "goals_1.sqlite"), {
      readOnly: true,
    });
    return new Map(
      (
        database
          .prepare("SELECT thread_id, status FROM thread_goals")
          .all() as any[]
      ).map((row) => [row.thread_id, goalStatuses[row.status] ?? null]),
    );
  } catch {
    return null;
  } finally {
    database?.close();
  }
}

type ReadState = {
  ids: Set<string> | null;
  reason: string;
  options: { key: string; label: string; count: number }[];
};
export type LocalData = {
  threads: Thread[];
  metadata: boolean;
  metadataError: string | null;
  unread: boolean;
  unreadReason: string;
  unreadOptions: ReadState["options"];
};

/** 卡片、关联摘要和监听引用使用相同的对话类型规则，排除内部子 Agent。 */
function threadKind(row: {
  agent_role?: unknown;
  source?: unknown;
  thread_source?: unknown;
}): Thread["kind"] {
  return row.agent_role ||
    (typeof row.source === "string" && row.source.includes("subagent")) ||
    row.thread_source === "agent" ||
    row.thread_source === "subagent" ||
    row.thread_source === "guardian_review"
    ? "agent"
    : row.thread_source === "user" || row.source === "vscode"
      ? "user"
      : "unknown";
}

const draftMarker = /\[Task Desk:([0-9a-f]{20})\]/g;

export function displayTitle(name: unknown, fallback: unknown): string {
  let value =
    typeof name === "string" && name.trim()
      ? name
      : String(fallback || "未命名对话");
  if (value.includes("## My request:"))
    value = value.split("## My request:").at(-1)!;
  value = value.replace(draftMarker, " ");
  value = value.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  const lines = value
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const useful = lines.filter((line) => !/^https?:\/\/\S+$/.test(line));
  value = (useful.length ? useful : lines)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  value = value
    .replace(
      /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,
      "[已隐藏凭据]",
    )
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, "[已隐藏凭据]")
    .replace(
      /((?:api[_-]?key|token|password|secret)\s*[:=]\s*["']?)[^\s"']{8,}/gi,
      "$1[已隐藏凭据]",
    );
  return [...value].length > 120
    ? [...value].slice(0, 120).join("") + "…"
    : value || "未命名对话";
}

/** 按绑定 ID 读取当前标题，包含已归档和最近 500 条以外的对话。 */
export function readLinkedThreads(
  home: string,
  threadIds: string[],
): WorkItemThread[] {
  if (!threadIds.length) return [];
  let database: DatabaseSync | undefined;
  try {
    database = new DatabaseSync(join(home, "state_5.sqlite"), {
      readOnly: true,
    });
    const columns = new Set(
      database
        .prepare("PRAGMA table_info(threads)")
        .all()
        .map((column) => column.name),
    );
    const fields = ["name", "source", "thread_source", "agent_role"]
      .map((name) => (columns.has(name) ? name : `NULL AS ${name}`))
      .join(", ");
    // 只按明确绑定的 ID 查索引，不扫描对话正文或加载运行态。
    const find = database.prepare(
      `SELECT id, title, ${fields}, cwd FROM threads WHERE id = ?`,
    );
    const threads: WorkItemThread[] = [];
    for (const id of new Set(threadIds)) {
      const row = find.get(id);
      // 已有关联也必须排除内部子 Agent，避免从摘要重新混入选择列表。
      if (row && threadKind(row) !== "agent")
        threads.push({
          id: String(row.id),
          title: displayTitle(row.name, row.title),
          project: basename(String(row.cwd || "")) || "未归属项目",
        });
    }
    return threads;
  } catch {
    // 索引缺失时仍可读取、编辑事项，界面保留原来的缺失对话提示。
    return [];
  } finally {
    database?.close();
  }
}

/** 读取客户端未读状态，自动模式优先复用普通启动记录。 */
export function parseUnread(
  state: unknown,
  selection: string | null = null,
  visibleThreadIds?: ReadonlySet<string>,
): ReadState {
  const missing = (reason: string): ReadState => ({
    ids: null,
    reason,
    options: [],
  });
  try {
    const accounts = (state as any)["electron-thread-read-state-v1"]
      ?.unreadByIdentity;
    if (
      !accounts ||
      typeof accounts !== "object" ||
      Object.keys(accounts).length !== 1
    )
      return missing("账号信息缺失或存在多个账号");
    const [account, hosts] = Object.entries(accounts)[0] as [
      string,
      Record<string, unknown>,
    ];
    if (!hosts || typeof hosts !== "object")
      return missing("本地主机数据不可用");
    const local = Object.entries(hosts).filter(
      ([host, ids]) =>
        host.startsWith("local:") &&
        Array.isArray(ids) &&
        ids.every((id) => typeof id === "string"),
    ) as [string, string[]][];
    const options = local.map(([host, ids]) => ({
      key: JSON.stringify([account, host]),
      label:
        host === normalLocalHost
          ? "普通启动记录"
          : `本地记录 ${host.slice(6, 14)}…`,
      count: visibleThreadIds
        ? new Set(ids.filter((id) => visibleThreadIds.has(id))).size
        : ids.length,
    }));
    // 来源由主机标识确定，不按未读数量选择，也不合并不同来源。
    const normal = local.find(([host]) => host === normalLocalHost);
    const chosen = selection
      ? local.find(([host]) => JSON.stringify([account, host]) === selection)
      : (normal ??
        (Object.keys(hosts).length === 1 && local.length === 1
          ? local[0]
          : undefined));
    if (!chosen)
      return {
        ids: null,
        reason: selection
          ? "所选记录已失效或账号已变化，请重新选择"
          : "本地主机记录不唯一，请在连接设置中明确选择；不会自动合并",
        options,
      };
    return {
      ids: new Set(chosen[1]),
      reason: selection
        ? "使用你明确选择的本地记录；当前登录身份未经独立确认"
        : chosen[0] === normalLocalHost
          ? "复用普通启动的未读记录；当前登录身份未经独立确认"
          : "本机唯一持久化账号与主机；当前登录身份未经独立确认",
      options,
    };
  } catch {
    return missing("未读信息不可用");
  }
}

/** 读取最近的普通对话，并补齐所选来源中尚未归档的未读对话。 */
export async function readLocalData(
  home: string,
  selection: string | null = null,
  mainThreadIds?: string[],
  withSides = false,
): Promise<LocalData> {
  let unread: ReadState = { ids: null, reason: "未读信息不可用", options: [] };
  let readState: unknown;
  try {
    readState = JSON.parse(
      await readFile(join(home, ".codex-global-state.json"), "utf8"),
    );
    unread = parseUnread(readState, selection, new Set());
  } catch {
    /* Missing data stays unknown. */
  }
  let database: DatabaseSync | undefined;
  try {
    database = new DatabaseSync(join(home, "state_5.sqlite"), {
      readOnly: true,
    });
    const columns = new Set(
      (database.prepare("PRAGMA table_info(threads)").all() as any[]).map(
        (row) => row.name,
      ),
    );
    const kind = columns.has("thread_source")
      ? "thread_source"
      : "NULL AS thread_source";
    const role = columns.has("agent_role")
      ? "agent_role"
      : "NULL AS agent_role";
    const name = columns.has("name") ? "name" : "NULL AS name";
    const model = columns.has("model") ? "model" : "NULL AS model";
    const effort = columns.has("reasoning_effort")
      ? "reasoning_effort"
      : "NULL AS reasoning_effort";
    const rollout = columns.has("rollout_path")
      ? "rollout_path"
      : "NULL AS rollout_path";
    const fields = `id, title, ${name}, ${model}, ${effort}, ${rollout}, cwd, updated_at, source, ${kind}, ${role}`;
    // 先限制到关联主会话，再按需读取其直接侧聊。旧版索引无法识别归属时停止采集。
    if (mainThreadIds && !columns.has("attached_thread_parent_id"))
      throw new Error("当前索引无法区分侧边会话");
    const scope = mainThreadIds ? deskScope : "";
    const rows: any[] = [];
    if (!mainThreadIds)
      // 先按既有规则排除内部子 Agent，再计算最近 500 条，避免挤掉用户对话。
      for (const row of database
        .prepare(
          `SELECT ${fields} FROM threads WHERE archived=0${scope} ORDER BY updated_at DESC`,
        )
        .iterate()) {
        if (threadKind(row) !== "user") continue;
        rows.push(row);
        if (rows.length === 500) break;
      }
    // 手动标为未读不会更新对话时间；按 ID 补齐，不扩大正文扫描范围。
    const recentIds = new Set(rows.map((row) => row.id));
    const findUnread = database.prepare(
      `SELECT ${fields} FROM threads WHERE id = ? AND archived=0${scope}`,
    );
    for (const id of new Set(mainThreadIds ?? unread.ids ?? [])) {
      if (recentIds.has(id)) continue;
      const row = findUnread.get(id);
      if (row && threadKind(row) === "user") rows.push(row);
    }
    const sideCounts = new Map<string, number>();
    if (withSides && mainThreadIds && rows.length) {
      const created = columns.has("created_at_ms")
        ? "created_at_ms"
        : columns.has("created_at")
          ? "created_at"
          : "id";
      const children = database
        .prepare(
          `SELECT ${fields}, attached_thread_parent_id AS attachedTo
             FROM threads WHERE archived=0${deskUserScope}
               AND attached_thread_parent_id IN (SELECT value FROM json_each(?))
             ORDER BY attached_thread_parent_id, ${created}, id`,
        )
        .all(JSON.stringify(rows.map((row) => row.id)));
      for (const child of children) {
        const parent = String(child.attachedTo);
        const sideNumber = (sideCounts.get(parent) ?? 0) + 1;
        sideCounts.set(parent, sideNumber);
        rows.push({ ...child, sideNumber });
      }
    }
    const threads: Thread[] = rows.map((row) => ({
      ...(row.attachedTo
        ? { attachedTo: row.attachedTo, sideNumber: row.sideNumber }
        : {}),
      id: String(row.id),
      title: displayTitle(row.name, row.title),
      cwd: String(row.cwd || ""),
      project: basename(String(row.cwd || "")) || "未归属项目",
      updatedAt: new Date(Number(row.updated_at) * 1000).toISOString(),
      lastUserMessageAt: null,
      kind: threadKind(row),
      unread: unread.ids ? unread.ids.has(row.id) : null,
      model: typeof row.model === "string" && row.model.trim() ? row.model : null,
      reasoningEffort:
        typeof row.reasoning_effort === "string" && row.reasoning_effort.trim()
          ? row.reasoning_effort
          : null,
      collaborationMode: null,
      goalStatus: null,
      turnUsage: null,
      monitoring: [],
      monitoredBy: [],
      runtime: null,
      runtimeAt: null,
      fresh: false,
      error: null,
    }));
    // 客户端未读集合也包含子 Agent，来源计数只统计看板中的普通对话。
    unread = parseUnread(
      readState,
      selection,
      new Set(
        threads
          .filter((thread) => thread.kind === "user")
          .map((thread) => thread.id),
      ),
    );
    const goals = readGoals(home);
    const monitoring = new Map<string, string[]>();
    for (let offset = 0; offset < threads.length; offset += 8)
      await Promise.all(
        threads.slice(offset, offset + 8).map(async (thread, index) => {
          thread.goalStatus = goals
            ? goals.has(thread.id)
              ? goals.get(thread.id)!
              : "none"
            : null;
          const path = rows[offset + index].rollout_path;
          if (typeof path === "string" && path) {
            const { monitoringThreadIds, ...metadata } = await (
              mainThreadIds ? deskReader : turnUsageReader
            ).read(path, !!thread.attachedTo || sideCounts.has(thread.id));
            Object.assign(thread, metadata);
            if (thread.kind === "user")
              monitoring.set(thread.id, monitoringThreadIds);
          }
        }),
      );
    if (mainThreadIds) {
      // 同一用户可能存在多份桌面未读列表，优先采用对应当前回合的本地回执。
      const fields = new Set(
        database
          .prepare("PRAGMA table_info(thread_read_receipts)")
          .all()
          .map((r) => r.name),
      );
      if (
        ["thread_id", "first_unread_turn", "last_published_turn"].every(
          (name) => fields.has(name),
        )
      ) {
        const receipt = database.prepare(
          "SELECT first_unread_turn,last_published_turn FROM thread_read_receipts WHERE thread_id=?",
        );
        for (const t of threads) {
          if (t.turnUsage?.status !== "completed") continue;
          const read = receipt.get(t.id);
          if (read?.last_published_turn === t.turnUsage.id)
            t.unread = read.first_unread_turn != null;
          else if (read) t.unread = null;
        }
      }
    }
    const byId = new Map(threads.map((thread) => [thread.id, thread]));
    const references = new Map<string, ThreadLink | null>();
    const findReference = database.prepare(
      `SELECT id, title, ${name}, source, ${kind}, ${role} FROM threads WHERE id = ?`,
    );
    for (const thread of threads) {
      for (const id of monitoring.get(thread.id) ?? []) {
        if (id === thread.id) continue;
        if (!references.has(id)) {
          const target = byId.get(id);
          // 目标不在最近 500 条中或已归档时，仍读取当前标题供回查。
          const row = target ? null : (findReference.get(id) as any);
          references.set(
            id,
            target?.kind === "user"
              ? { id, title: target.title }
              : row && threadKind(row) === "user"
                ? { id, title: displayTitle(row.name, row.title) }
                : null,
          );
        }
        const reference = references.get(id);
        if (!reference) continue;
        thread.monitoring!.push(reference);
        byId.get(id)?.monitoredBy!.push({
          id: thread.id,
          title: thread.title,
        });
      }
    }
    return {
      threads,
      metadata: true,
      metadataError: null,
      unread: unread.ids !== null,
      unreadReason: unread.reason,
      unreadOptions: unread.options,
    };
  } catch {
    return {
      threads: [],
      metadata: false,
      metadataError:
        "无法读取本机 Codex 对话索引，请检查 CODEX_HOME 或客户端版本。",
      unread: unread.ids !== null,
      unreadReason: unread.reason,
      unreadOptions: unread.options,
    };
  } finally {
    database?.close();
  }
}

export const deskUserScope =
  " AND source='vscode' AND (thread_source IS NULL OR thread_source='user') AND agent_role IS NULL";
export const deskScope = " AND attached_thread_parent_id IS NULL" + deskUserScope;

export function searchPrimary(home: string, query: string) {
  const db = new DatabaseSync(join(home, "state_5.sqlite"), { readOnly: true });
  try {
    const needle = query.trim().toLowerCase();
    const hits: WorkItemThread[] = [];
    for (const row of db
      .prepare(
        `SELECT id,name,title,cwd FROM threads WHERE archived=0${deskScope} ORDER BY updated_at DESC`,
      )
      .iterate()) {
      const title = displayTitle(row.name, row.title),
        project = basename(String(row.cwd ?? ""));
      if ((title + " " + project).toLowerCase().includes(needle))
        hits.push({ id: String(row.id), title, project });
      if (hits.length >= 60) break;
    }
    return hits;
  } finally {
    db.close();
  }
}

export function primaryDirectories(home: string, ids: string[]) {
  const db = new DatabaseSync(join(home, "state_5.sqlite"), { readOnly: true });
  try {
    if (
      !db
        .prepare("PRAGMA table_info(threads)")
        .all()
        .some((r) => r.name === "first_user_message")
    )
      throw Error("当前 Codex 索引不支持自动关联，请更新桌面端。");
    const lookup = db.prepare(
      `SELECT cwd FROM threads WHERE id=? AND archived=0${deskScope}`,
    );
    return [
      ...new Set(
        ids.flatMap((id) => {
          const cwd = lookup.get(id)?.cwd;
          return typeof cwd === "string" && cwd ? [normalize(cwd)] : [];
        }),
      ),
    ];
  } finally {
    db.close();
  }
}

export function validPrimary(home: string, ids: string[]) {
  const db = new DatabaseSync(join(home, "state_5.sqlite"), { readOnly: true });
  try {
    const lookup = db.prepare(
      `SELECT id FROM threads WHERE id=? AND archived=0${deskScope}`,
    );
    return ids.every((id) => !!lookup.get(id));
  } finally {
    db.close();
  }
}

// Only a new desktop chat or a genuine user message can surface an old thread.
// Index updates are candidates, never the event itself.
export async function recentPrimary(
  home: string,
  since: number,
  lastScan = since,
) {
  const db = new DatabaseSync(join(home, "state_5.sqlite"), { readOnly: true });
  let rows;
  try {
    const first = db
      .prepare("PRAGMA table_info(threads)")
      .all()
      .some((r) => r.name === "first_user_message")
      ? "first_user_message"
      : "NULL";
    rows = db
      .prepare(
        `SELECT id,title,name,cwd,rollout_path,created_at_ms,${first} AS firstMessage FROM threads
 WHERE archived=0${deskScope} AND (updated_at_ms>=? OR created_at_ms>=?)`,
      )
      .all(lastScan - 2000, lastScan);
  } finally {
    db.close();
  }
  const events = [];
  for (const row of rows) {
    const last =
      typeof row.rollout_path === "string"
        ? (await deskReader.read(row.rollout_path)).lastUserMessageAt
        : null;
    const at = Math.max(
      Number(row.created_at_ms) || 0,
      last ? Date.parse(last) : 0,
    );
    if (at > since) {
      // Users may append context after opening the prefilled desktop draft.
      // Never choose between conflicting task references.
      const markers = new Set(
        Array.from(
          String(row.firstMessage ?? "").matchAll(draftMarker),
          (match) => match[1],
        ),
      );
      const token =
        markers.size === 1 ? markers.values().next().value : undefined;
      events.push({
        cwd: normalize(String(row.cwd || "")),
        token,
        created: Number(row.created_at_ms),
        empty: !row.firstMessage && !last,
        id: String(row.id),
        title: displayTitle(row.name, row.title),
        project: basename(String(row.cwd || "")) || "未归属项目",
        at,
      });
    }
  }
  return events;
}
