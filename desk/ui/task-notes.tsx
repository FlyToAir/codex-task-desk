import React, { useState } from "react";
import {
  Sparkles,
  ArrowUpRight,
  Check,
  Plus,
  ListTodo,
  StickyNote,
  Trash2,
  X,
} from "lucide-react";
import { suggestionsFor, completionsFor } from "../suggestions";
import type { CachedAnswer, Conversation, Task, Todo } from "../model";

type Edit = { id: string; value: string; original: Task };
export function TaskNotes({
  task,
  answer,
  chats,
  jump,
  busy,
  save,
}: {
  task: Task;
  answer?: CachedAnswer;
  chats: Map<string, Conversation>;
  jump: (id: string) => void;
  busy: boolean;
  save: (value: Task, after?: () => void) => void;
}) {
  const [editor, edit] = useState<Edit>();
  const [expanded, expand] = useState(false);
  const todos = task.todos ?? [];
  const pending = todos.filter((t) => !t.done);
  const completed = todos.filter((t) => t.done);
  const suggestions = suggestionsFor(task, answer);
  const completions = completionsFor(task, answer).filter(
    (c) => chats.get(c.threadId)?.turn === c.turn,
  );
  const hiddenCount = pending
    .slice(3)
    .filter((t) => !completions.some((c) => c.todoId === t.id)).length;
  const editable = !editor && !busy;
  function source(id: string) {
    if (!id) return <small>来自历史整理</small>;
    const name =
      task.links.find((l) => l.id === id)?.alias ||
      chats.get(id)?.title ||
      "查看原会话";
    return (
      <button className="flat suggestion-source" onClick={() => jump(id)}>
        <span>{name}</span>
        <ArrowUpRight size={12} />
      </button>
    );
  }
  function accept(items: typeof suggestions) {
    const added = items.map(({ text }) => ({
      id: crypto.randomUUID(),
      text,
      done: false,
    }));
    save({ ...task, todos: [...todos, ...added] }, () => expand(true));
  }
  function toggle(t: Todo) {
    save({
      ...task,
      todos: todos.map((v) => (v.id === t.id ? { ...v, done: !v.done } : v)),
    });
  }
  function suggestionList() {
    if (!suggestions.length) return null;
    return (
      <details className="ai-suggestions">
        <summary>
          <Sparkles size={13} /> AI 建议新增 {suggestions.length} 项待办
        </summary>
        {suggestions.map((s) => (
          <div className="suggested-item" key={s.text}>
            <p>{s.text}</p>
            {source(s.threadId)}
            <div className="row">
              <button
                disabled={!editable || todos.length >= 200}
                onClick={() => accept([s])}
              >
                采纳
              </button>
              <button
                className="flat"
                disabled={!editable}
                onClick={() =>
                  save({
                    ...task,
                    ignoredSuggestions: [
                      ...(task.ignoredSuggestions ?? []),
                      s.text,
                    ],
                  })
                }
              >
                忽略
              </button>
            </div>
          </div>
        ))}
        {suggestions.length > 1 && (
          <button
            disabled={!editable || todos.length + suggestions.length > 200}
            onClick={() => accept(suggestions)}
          >
            全部采纳
          </button>
        )}
        {todos.length + suggestions.length > 200 && (
          <small>待办上限 200 项，请先清理或逐条采纳。</small>
        )}
      </details>
    );
  }
  const note = editor?.id === "note";
  function begin(id: string, value = "") {
    edit({ id, value, original: task });
  }
  function submit() {
    if (!editor || busy) return;
    const text = editor.value.trim();
    const original = editor.original;
    if (note) {
      save({ ...original, note: text }, () => edit(undefined));
    } else if (text) {
      const list = original.todos ?? [];
      const next =
        editor.id === "new"
          ? [...list, { id: crypto.randomUUID(), done: false, text }]
          : list.map((t) => (t.id === editor.id ? { ...t, text } : t));
      save({ ...original, todos: next }, () => edit(undefined));
    }
  }
  function form() {
    if (!editor) return null;
    const props = {
      autoFocus: true,
      value: editor.value,
      onChange: (
        e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>,
      ) => edit({ ...editor, value: e.target.value }),
    };
    return (
      <form
        className="note-editor"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229)
            return;
          if (e.key === "Escape") edit(undefined);
          if (note && e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            submit();
          }
        }}
      >
        {note ? (
          <textarea
            {...props}
            aria-label="任务备注"
            placeholder="记录背景、约定或注意事项"
            maxLength={2000}
            rows={3}
          />
        ) : (
          <input
            {...props}
            aria-label="待办内容"
            placeholder="接下来要做什么？"
            maxLength={500}
            required
          />
        )}
        <button
          type="submit"
          disabled={busy || (!note && !editor.value.trim())}
          aria-label={note ? "保存备注" : "保存待办"}
        >
          <Check size={15} />
        </button>
        <button
          type="button"
          disabled={busy}
          aria-label="取消输入"
          onClick={() => edit(undefined)}
        >
          <X size={15} />
        </button>
        {editor.id !== "new" && !note && (
          <button
            type="button"
            disabled={busy}
            aria-label="删除待办"
            onClick={() =>
              save(
                {
                  ...editor.original,
                  todos: editor.original.todos?.filter(
                    (t) => t.id !== editor.id,
                  ),
                },
                () => edit(undefined),
              )
            }
          >
            <Trash2 size={14} />
          </button>
        )}
      </form>
    );
  }
  function item(t: Todo) {
    const proposal = completions.find((c) => c.todoId === t.id);
    return (
      <React.Fragment key={t.id}>
        <div className="todo-line">
          {editor?.id === t.id ? (
            form()
          ) : (
            <>
              <input
                type="checkbox"
                aria-label={t.text}
                checked={t.done}
                disabled={busy || !!editor}
                onChange={() => toggle(t)}
              />
              <button
                className="flat"
                disabled={busy || !!editor}
                onClick={() => begin(t.id, t.text)}
              >
                {t.text}
              </button>
            </>
          )}
        </div>
        {proposal && (
          <div className="completion-hint">
            <div className="row">
              <Sparkles size={13} />
              AI 提示可能已完成
            </div>
            <details>
              <summary>查看依据</summary>
              <p>“{proposal.evidence}”</p>
              {source(proposal.threadId)}
            </details>
            <div className="row">
              <button disabled={!editable} onClick={() => toggle(t)}>
                确认完成
              </button>
              <button
                className="flat"
                disabled={!editable}
                onClick={() => {
                  const { todoId, threadId, turn } = proposal;
                  save({
                    ...task,
                    keptOpen: [
                      ...(task.keptOpen ?? []).filter(
                        (k) => k.todoId !== todoId || k.threadId !== threadId,
                      ),
                      { todoId, threadId, turn },
                    ],
                  });
                }}
              >
                继续保留
              </button>
            </div>
          </div>
        )}
      </React.Fragment>
    );
  }
  return (
    <div className="task-notes" onDragStart={(e) => e.stopPropagation()}>
      <div className="row">
        {todos.length > 0 && (
          <button
            className="flat todo-count"
            disabled={!!editor}
            aria-expanded={expanded}
            onClick={() => expand(!expanded)}
          >
            <ListTodo size={14} />
            {pending.length ? "待办 " + pending.length : "全部完成"} ·{" "}
            {completed.length}/{todos.length}
            {expanded ? " 收起" : ""}
          </button>
        )}
        {!editor && todos.length < 200 && (
          <button className="flat" disabled={busy} onClick={() => begin("new")}>
            <Plus size={13} />
            添加待办
          </button>
        )}
        {!task.note && !editor && (
          <button
            className="flat"
            disabled={busy}
            onClick={() => begin("note")}
          >
            <StickyNote size={13} />
            添加备注
          </button>
        )}
      </div>
      {(expanded
        ? pending
        : pending.filter(
            (t, i) => i < 3 || completions.some((c) => c.todoId === t.id),
          )
      ).map(item)}
      {!expanded && hiddenCount > 0 && (
        <button className="flat" onClick={() => expand(true)}>
          还有 {hiddenCount} 项待办
        </button>
      )}
      {editor?.id === "new" && form()}
      {completed.length > 0 &&
        (expanded ? (
          <>{completed.map(item)}</>
        ) : (
          <button
            className="flat completed-toggle"
            onClick={() => expand(true)}
          >
            查看已完成 {completed.length} 项
          </button>
        ))}
      {suggestionList()}
      {note
        ? form()
        : task.note && (
            <button
              className="flat note-text"
              disabled={busy || !!editor}
              onClick={() => begin("note", task.note)}
            >
              <StickyNote size={13} />
              <span>{task.note}</span>
            </button>
          )}
    </div>
  );
}
