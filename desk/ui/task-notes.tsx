import React, { useState } from "react";
import {
  MessageSquarePlus,
  Settings2,
  Sparkles,
  ArrowUpRight,
  Plus,
  StickyNote,
  Trash2,
} from "lucide-react";
import { suggestionsFor, completionsFor } from "../suggestions";
import type { CachedAnswer, Conversation, Task, Todo } from "../model";

type Edit = { id: string; value: string; original: Task };
export function TaskNotes({
  tools,
  meta,
  progress,
  onNewChat,
  onSettings,
  onSummarize,
  summarizing,
  task,
  answer,
  chats,
  jump,
  busy,
  save,
}: {
  tools: React.ReactNode;
  meta: React.ReactNode;
  progress: React.ReactNode;
  onNewChat?: (seed: string) => void;
  onSettings: () => void;
  onSummarize?: () => void;
  summarizing: boolean;
  task: Task;
  answer?: CachedAnswer;
  chats: Map<string, Conversation>;
  jump: (id: string) => void;
  busy: boolean;
  save: (value: Task, after?: () => void) => void;
}) {
  const [editor, edit] = useState<Edit>();

  const todos = task.todos ?? [];
  const pending = todos.filter((t) => !t.done);
  const completed = todos.filter((t) => t.done);
  const suggestions = suggestionsFor(task, answer);
  const completions = completionsFor(task, answer).filter(
    (c) => chats.get(c.threadId)?.turn === c.turn,
  );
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
    save({ ...task, todos: [...todos, ...added] });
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
  function submit(after?: () => void) {
    if (!editor || busy) return;
    const text = editor.value.trim();
    const original = editor.original;
    const previous = note
      ? original.note
      : original.todos?.find((t) => t.id === editor.id)?.text;
    if (text === (previous ?? "").trim() || (!note && !text)) {
      edit(undefined);
      after?.();
      return;
    }
    if (note) {
      save({ ...original, note: text }, () => edit(undefined));
    } else {
      const list = original.todos ?? [];
      const next =
        editor.id === "new"
          ? [...list, { id: crypto.randomUUID(), done: false, text }]
          : list.map((t) => (t.id === editor.id ? { ...t, text } : t));
      save({ ...original, todos: next }, () => {
        edit(undefined);
        after?.();
      });
    }
  }
  function form() {
    if (!editor) return null;
    const props = {
      autoFocus: true,
      readOnly: busy,
      value: editor.value,
      onChange: (
        e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>,
      ) => edit({ ...editor, value: e.target.value }),
    };
    return (
      <form
        className="note-editor"
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) submit();
        }}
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
          />
        )}
        {editor.id !== "new" &&
          !note &&
          todoTools(editor.id, editor.value, editor.original, true)}
      </form>
    );
  }
  function todoTools(
    id: string,
    text: string,
    original: Task,
    editing = false,
  ) {
    const disabled = busy || (!!editor && !editing);
    return (
      <span className="todo-tools">
        <button
          type="button"
          className="todo-remove"
          disabled={disabled}
          aria-label="删除待办"
          title="删除待办"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() =>
            save(
              {
                ...original,
                todos: original.todos?.filter((t) => t.id !== id),
              },
              () => edit(undefined),
            )
          }
        >
          <Trash2 size={14} />
        </button>
        {onNewChat && (
          <button
            type="button"
            className="todo-chat"
            disabled={disabled || !text.trim()}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() =>
              editing ? submit(() => onNewChat(text.trim())) : onNewChat(text)
            }
          >
            <MessageSquarePlus size={14} />
            新会话
          </button>
        )}
      </span>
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
              {todoTools(t.id, t.text, task)}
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
    <div className="task-notes">
      <div className="pending-list">
        {pending.map(item)}
        {completed.map(item)}
      </div>
      {editor?.id === "new" && form()}
      {suggestionList()}
      {note
        ? form()
        : task.note && (
            <button
              className="flat note-text"
              title="编辑备注"
              disabled={busy || !!editor}
              onClick={() => begin("note", task.note)}
            >
              <span className="note-label">
                <StickyNote size={13} />
              </span>
              <span>{task.note}</span>
            </button>
          )}
      <div className="row meta">
        {meta}
        <div className="row note-actions">
          {" "}
          {!editor && todos.length < 200 && (
            <button
              className="flat"
              title="添加待办"
              aria-label="添加待办"
              disabled={busy}
              onClick={() => begin("new")}
            >
              <Plus size={13} />
            </button>
          )}
          {tools}
        </div>
        <div className="row primary-tools">
          {onNewChat && (
            <button
              className="flat new-task-chat"
              disabled={busy || !!editor}
              onClick={() => onNewChat("")}
            >
              <MessageSquarePlus size={14} />
              新会话
            </button>
          )}
          {onSummarize && (
            <button
              className="flat"
              disabled={busy || !!editor || summarizing}
              onClick={onSummarize}
            >
              <Sparkles size={14} />
              AI 整理
            </button>
          )}
          {!task.note && !note && (
            <button
              className="flat"
              disabled={busy || !!editor}
              onClick={() => begin("note")}
            >
              <StickyNote size={14} />
              备注
            </button>
          )}
          <button
            className="flat task-edit"
            disabled={busy || !!editor}
            onClick={onSettings}
          >
            <Settings2 size={14} />
            设置
          </button>
        </div>
        {progress}
      </div>
    </div>
  );
}
