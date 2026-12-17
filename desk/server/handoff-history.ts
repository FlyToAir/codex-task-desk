import { createHash } from "node:crypto";
import { createReadStream, realpathSync, statSync } from "node:fs";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { join, resolve, relative, isAbsolute } from "node:path";
import { pipeline, Transform } from "node:stream";
import * as zlib from "node:zlib";
import { Decompress } from "fzstd";

export type HistoryRecord = {
  source: string;
  ordinal?: number;
  at?: string;
  role: string;
  text: string;
  channel?: string;
};
export type HistorySnapshot = {
  fingerprint: string;
  cwd: string;
  chunks: string[];
  records: HistoryRecord[];
  messages: number;
  files: number;
  images: number;
  inProgress?: boolean;
};
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const maxLogBytes = 180 * 1024 * 1024;
const logBudgetError = "来源日志超过 180MB 读取预算，尚未调用 AI";

function resolveRollout(path: string) {
  try {
    return { path: realpathSync(path), compressed: path.endsWith(".jsonl.zst") };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || !path.endsWith(".jsonl"))
      throw error;
    // Codex may compress a closed rollout without updating threads.rollout_path.
    return { path: realpathSync(path + ".zst"), compressed: true };
  }
}

function zstdDecoder() {
  if (zlib.createZstdDecompress) return zlib.createZstdDecompress();

  // Node 22.13 and 22.14 are supported but do not expose a native Zstd decoder.
  const decoder = new Decompress((chunk) => stream.push(chunk));
  const stream = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      try {
        decoder.push(chunk);
        callback();
      } catch (error) {
        callback(error as Error);
      }
    },
    flush(callback) {
      try {
        decoder.push(Buffer.alloc(0), true);
        callback();
      } catch (error) {
        callback(error as Error);
      }
    },
  });
  return stream;
}

function limitDecodedLog() {
  let decoded = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      decoded += chunk.length;
      if (decoded > maxLogBytes) callback(Error(logBudgetError));
      else callback(null, chunk);
    },
  });
}

/** Only saved user messages, public assistant replies and public compaction summaries.
 * Never ingest reasoning, system/developer instructions, tool arguments or tool output.
 * Native fork history is resolved up to the recorded parent ordinal, not its live tip.
 */
export async function collectHandoff(
  home: string,
  source: string,
  signal?: AbortSignal,
  recordLimit = Infinity,
): Promise<HistorySnapshot> {
  signal?.throwIfAborted();
  const db = new DatabaseSync(join(home, "state_5.sqlite"), { readOnly: true });
  const records: HistoryRecord[] = [],
    serialized: string[] = [],
    seen = new Set<string>(),
    visiting = new Set<string>();
  let files = 0,
    images = 0,
    inProgress = false,
    cwd = "",
    chars = 0;
  async function visit(id: string, cutoff = Infinity) {
    if (visiting.has(id) || visiting.size >= 20)
      throw Error("来源继承链异常，未生成摘要");
    visiting.add(id);
    const row = db
      .prepare("SELECT rollout_path,cwd FROM threads WHERE id=?")
      .get(id);
    if (!row || typeof row.rollout_path !== "string")
      throw Error(
        "来源历史不完整或父会话不可读，未截断历史；请恢复来源记录后重试",
      );
    const { path, compressed } = resolveRollout(resolve(row.rollout_path));
    const rel = relative(realpathSync(resolve(home, "sessions")), path);
    if (rel.startsWith("..") || isAbsolute(rel))
      throw Error("来源日志不在本地 sessions 目录");
    const before = statSync(path);
    if (before.size > maxLogBytes) throw Error(logBudgetError);
    let active = false;
    if (id === source) cwd = String(row.cwd);
    files++;
    // Bound each read to the file as it existed when we started. The writer
    // may keep appending messages while we read or generate the summary.
    if (!before.size) throw Error("来源日志为空，请等待首条消息保存后重试");
    const input = createReadStream(path, { signal, end: before.size - 1 });
    const stream = compressed
      ? pipeline(input, zstdDecoder(), limitDecodedLog(), () => {})
      : input;
    const lines = createInterface({ input: stream, crlfDelay: Infinity });
    let partialTail = false, endsWithNewline = false;
    if (!compressed && id === source) {
      input.on("data", (chunk) => {
        endsWithNewline = chunk.at(-1) === 10 || chunk.at(-1) === 13;
      });
    }
    try {
      for await (const line of lines) {
        signal?.throwIfAborted();
        if (records.length >= recordLimit) break;
        if (partialTail) throw Error("来源日志包含不完整记录，请检查来源历史");
        if (!line.trim()) continue;
        let event;
        try {
          event = JSON.parse(line);
        } catch {
          // Only an unfinished last line of a live log can be skipped.
          if (id === source && active && !compressed && !endsWithNewline) {
            partialTail = true;
            continue;
          }
          throw Error("来源日志包含不完整记录，请等待写入结束后重试");
        }
        if (typeof event.ordinal === "number" && event.ordinal >= cutoff) break;
        const p = event.payload;
        if (!p) continue;
        if (event.type === "event_msg") {
          if (p.type === "task_started") active = true;
          if (["task_complete", "turn_aborted"].includes(p.type))
            active = false;
        }
        if (event.type === "session_meta" && p.forked_from_id) {
          if (!Number.isSafeInteger(p.forked_from_ordinal_exclusive))
            throw Error("无法确认父会话继承边界，未生成摘要");
          await visit(p.forked_from_id, p.forked_from_ordinal_exclusive);
        }
        let text = "",
          role = "";
        if (
          event.type === "response_item" &&
          p.type === "message" &&
          (p.role === "user" ||
            (p.role === "assistant" && p.channel !== "analysis"))
        ) {
          role = p.role;
          const content = Array.isArray(p.content) ? p.content : [];
          images += content.filter(
            (c: any) => c.type === "input_image" || c.type === "image",
          ).length;
          text = content
            .filter(
              (c: any) => c.type === "input_text" || c.type === "output_text",
            )
            .map((c: any) => c.text ?? "")
            .join("\n");
        } else if (
          event.type === "compacted" &&
          typeof p.message === "string"
        ) {
          role = "公开压缩摘要";
          text = p.message;
        }
        if (!text.trim()) continue;
        // Only deduplicate identical persisted records, not repeated user instructions.
        const key = p.id
          ? String(p.id)
          : hash(
              JSON.stringify([id, event.ordinal, event.timestamp, role, text]),
            );
        if (seen.has(key)) continue;
        seen.add(key);
        const record: HistoryRecord = {
          source: id,
          ordinal: event.ordinal,
          at: event.timestamp,
          role,
          text,
        };
        const entry = JSON.stringify(record);
        chars += entry.length;
        if (chars > 1500000)
          throw Error(
            "来源公开文本超过 150 万字符预算，未截断或调用 AI；请先选择较短的来源会话",
          );
        serialized.push(entry);
        records.push({ ...record, channel: p.channel });
      }
      const after = statSync(path);
      const appended = !compressed && after.size > before.size;
      if (id === source) inProgress = active || appended;
      if (before.ino !== after.ino ||
          (!appended && (before.size !== after.size || before.mtimeMs !== after.mtimeMs)))
        throw Error("读取期间来源更新，请稍后重试");
    } finally {
      lines.close();
      stream.destroy();
      visiting.delete(id);
    }
  }
  try {
    await visit(source);
  } finally {
    db.close();
  }
  if (!records.length) throw Error("来源没有可读的公开问答");
  const chunks: string[] = [];
  let chunk = "";
  for (const record of serialized) {
    // Split long messages explicitly into contiguous parts; preserve every character.
    for (let i = 0; i < record.length; i += 32000) {
      const part = record.slice(i, i + 32000);
      if (chunk.length + part.length + 1 > 32000 && chunk) {
        chunks.push(chunk);
        chunk = "";
      }
      chunk += part + "\n";
    }
  }
  if (chunk) chunks.push(chunk);
  if (chunks.length > 24)
    throw Error(
      "来源超过 24 段调用预算，未调用 AI、未截断；请选择较短来源会话",
    );
  return {
    fingerprint: hash(serialized.join("\n")),
    cwd,
    chunks,
    records,
    messages: records.length,
    files,
    images,
    inProgress,
  };
}
