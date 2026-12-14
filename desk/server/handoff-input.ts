import type { HistoryRecord } from "./handoff-history.js";
import { redact } from "./handoff-source.js";

const historyBudget = 52 * 1024;
const user = "user";
const compacted = "公开压缩摘要";
const evidence = /验证|失败|阻塞|待办|结论|回滚|约束|通过|通过率|test|failed|blocked|rollback|commit|worktree/i;

function excerpt(text: string, limit: number) {
  const bytes = Buffer.from(text);
  if (bytes.length <= limit) return text;
  const head = Math.floor(limit * 0.65);
  const tail = limit - head;
  return bytes.subarray(0, head).toString().replace(/\uFFFD$/, "") +
    "\n[中间内容省略]\n" +
    bytes.subarray(-tail).toString().replace(/^\uFFFD+/, "");
}

export function compactHandoffInput(records: HistoryRecord[]) {
  const sources = [...new Set(records.map((record) => record.source))];
  const rows = records.map((record) => [
    sources.indexOf(record.source) + 1,
    record.ordinal ?? null,
    record.at ?? null,
    record.role,
    redact(record.text),
  ] as const);
  if (Buffer.byteLength(JSON.stringify({ sources, rows })) <= historyBudget) {
    return { history: { sources, rows }, omitted: 0, shortened: 0 };
  }
  const selected = new Map<number, (typeof rows)[number]>();
  let remaining = historyBudget - Buffer.byteLength(JSON.stringify(sources)) - 64;
  let shortened = 0;
  const add = (index: number, limit: number, minRemaining: number) => {
    if (selected.has(index)) return;
    const [source, ordinal, at, role, text] = rows[index];
    const shortenedText = excerpt(text, limit);
    const row = [source, ordinal, at, role, shortenedText] as const;
    const bytes = Buffer.byteLength(JSON.stringify(row)) + 1;
    if (remaining - bytes < minRemaining) return;
    selected.set(index, row);
    remaining -= bytes;
    if (shortenedText !== text) shortened++;
  };
  const latest = rows.map((_, index) => index).reverse();
  // Reserve space for early user constraints and older evidence before filling recent detail.
  for (const i of latest.slice(0, 12)) add(i, 1400, 35 * 1024);
  for (const i of latest.filter((i) => records[i].role === compacted).slice(0, 3))
    add(i, 2000, 29 * 1024);
  const users = latest.filter((i) => records[i].role === user);
  const userLimit = Math.max(120, Math.min(900, Math.floor(22 * 1024 / Math.max(1, users.length)) - 90));
  for (const i of [...users.slice(-3).reverse(), ...users]) add(i, userLimit, 9 * 1024);
  for (const i of latest) {
    const record = records[i];
    if (record.channel === "final" || (record.role === "assistant" && evidence.test(record.text)))
      add(i, 950, 2500);
  }
  for (const i of latest) add(i, 550, 0);
  return {
    history: { sources, rows: [...selected].sort(([a], [b]) => a - b).map(([, row]) => row) },
    omitted: rows.length - selected.size,
    shortened,
  };
}
