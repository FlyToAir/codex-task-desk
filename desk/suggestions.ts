import type { Task, CachedAnswer } from "./model.js";

function key(text: string) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s。！？!?,，；;]+/gu, "");
}

export function suggestionsFor(task: Task, answer?: CachedAnswer) {
  const seen = new Set(
    [
      ...(task.todos ?? []).map((t) => t.text),
      ...(task.ignoredSuggestions ?? []),
    ].map(key),
  );
  const legacy = [answer?.next, answer?.remaining].map((text) => ({
    text: text ?? "",
    threadId: "",
  }));
  return (answer?.suggestions ?? legacy).flatMap(({ text, threadId }) => {
    const value = text.trim();
    const normalized = key(value);
    if (
      !normalized ||
      value.length > 500 ||
      seen.has(normalized) ||
      /^(无|暂无|未知|无遗留问题|暂无建议|无需处理|无下一步|无建议|无待办)$/.test(
        normalized,
      )
    )
      return [];
    if (answer?.suggestions && !task.links.some((l) => l.id === threadId))
      return [];
    seen.add(normalized);
    return [{ text: value, threadId }];
  });
}

export function completionsFor(task: Task, answer?: CachedAnswer) {
  return (answer?.completions ?? []).filter(
    (c) =>
      task.links.some((l) => l.id === c.threadId) &&
      task.todos?.some(
        (t) => t.id === c.todoId && !t.done && t.text === c.todoText,
      ) &&
      !task.keptOpen?.some(
        (k) =>
          k.todoId === c.todoId &&
          k.threadId === c.threadId &&
          k.turn === c.turn,
      ),
  );
}
