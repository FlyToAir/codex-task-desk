// Only these public display fields can cross the local preview boundary.
// Neither reasoning items nor tool arguments, paths or results are included.
export type ProgressEntry = {
  id: string;
  at: string;
  kind: "message" | "command" | "file" | "tool";
  text: string;
  count?: number;
};

export const maxProgressEntries = 60;
export function publicMessage(
  id: unknown,
  at: string,
  text: unknown,
): ProgressEntry | undefined {
  if (typeof text !== "string" || !text.trim()) return;
  return {
    id: typeof id === "string" && id ? id : "message-" + at,
    at,
    kind: "message",
    text: text.length > 1200 ? text.slice(0, 1200) + "…" : text,
  };
}

export function progressEvent(record: any): ProgressEntry | undefined {
  const p = record.payload;
  const at = record.timestamp;
  if (
    record.type === "response_item" &&
    p.type === "message" &&
    p.role === "assistant" &&
    p.phase === "commentary" &&
    Array.isArray(p.content)
  ) {
    return publicMessage(
      p.id,
      at,
      p.content
        .filter(
          (c: any) => c?.type === "output_text" && typeof c.text === "string",
        )
        .map((c: any) => c.text)
        .join(""),
    );
  }
  if (record.type !== "event_msg") return;
  if (p.type === "agent_message" && p.phase === "commentary")
    return publicMessage(p.id, at, p.message);
  if (p.type !== "item_completed" || !p.item) return;
  const item = p.item;
  if (
    item.type === "AgentMessage" &&
    item.phase === "commentary" &&
    Array.isArray(item.content)
  ) {
    return publicMessage(
      item.id,
      at,
      item.content
        .filter((c: any) => c?.type === "Text" && typeof c.text === "string")
        .map((c: any) => c.text)
        .join(""),
    );
  }
  const id = typeof item.id === "string" ? item.id : "action-" + at;
  const failed =
    item.status === "failed" ||
    item.status === "declined" ||
    item.result?.isError === true;
  if (!failed && item.status !== "completed") return;
  if (item.type === "CommandExecution")
    return {
      id,
      at,
      kind: "command",
      text: failed ? "命令未成功执行" : "命令执行完成",
    };
  if (item.type === "FileChange")
    return {
      id,
      at,
      kind: "file",
      text: failed ? "文件修改未完成" : "文件修改完成",
    };
  if (item.type === "McpToolCall")
    return {
      id,
      at,
      kind: "tool",
      text: failed ? "工具调用未成功" : "工具调用完成",
    };
}

// The local log often contains both an item_completed and a response_item
// for the same message. Keep one stable row, including while it streams.
export function appendProgress(rows: ProgressEntry[], entry: ProgressEntry) {
  const index = rows.findIndex((row) => row.id === entry.id);
  if (index >= 0) {
    const prev = rows[index];
    if (entry.kind === "message" && entry.text.length > prev.text.length)
      rows[index] = { ...entry, at: prev.at };
    return;
  }
  const last = rows.at(-1);
  if (last && last.kind === entry.kind && last.text === entry.text) {
    if (entry.kind !== "message")
      rows[rows.length - 1] = {
        ...last,
        at: entry.at,
        count: (last.count ?? 1) + 1,
      };
    return;
  }
  rows.push(entry);
  if (rows.length > maxProgressEntries) rows.shift();
}
