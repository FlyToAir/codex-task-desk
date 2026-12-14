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
import {
  todoPriorities,
  type CachedAnswer,
  type Conversation,
  type Task,
  type Todo,
} from "../model";

type Edit = { id: string; value: string; original: Task };
type TodoProperties = {
  id: string;
  priority: NonNullable<Todo["priority"]>;
  due: string;
  original: Task;
};

function deadline(todo: Todo, today: string) {
  if (!todo.due) return {};
  if (!todo.done) {
    if (todo.due === today) return { label: "今天到期", tone: "soon" };
    if (todo.due < today) {
      const days = (Date.parse(today) - Date.parse(todo.due)) / 86_400_000;
      return { label: `逾期 ${days} 天`, tone: "urgent" };
    }
  }
  const date = todo.due.startsWith(today.slice(0, 4))
    ? todo.due.slice(5)
    : todo.due;
  return { label: date.replaceAll("-", "/") };
}

export function TaskNotes({
  tools,
  meta,
  onNewChat,
  onSettings,
  onSummarize,
  summarizing,
  task,
  today,
  answer,
  chats,
  jump,
  busy,
  save,
}: {
  tools: React.ReactNode;
  meta: React.ReactNode;
  onNewChat?: (seed: string) => void;
  onSettings: () => void;
  onSummarize?: () => void;
  summarizing: boolean;
  task: Task;
  today: string;
  answer?: CachedAnswer;
  chats: Map<string, Conversation>;
  jump: (id: string) => void;
  busy: boolean;
  save: (value: Task, after?: () => void) => void;
}) {
  const [editor, edit] = useState<Edit>();
  const [properties, setProperties] = useState<TodoProperties>();

  const todos = task.todos ?? [];
  const pending = todos.filter((t) => !t.done);
  const completed = todos.filter((t) => t.done);
  const suggestions = suggestionsFor(task, answer);
  const completions = completionsFor(task, answer).filter(
    (c) => chats.get(c.threadId)?.turn === c.turn,
  );
  const editable = !editor && !properties && !busy;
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
    const disabled = busy || !!properties || (!!editor && !editing);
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
  function propertiesForm(todo: Todo) {
    if (!properties || properties.id !== todo.id) return null;
    return (
      <form
        className="todo-properties"
        aria-label={`设置待办属性：${todo.text}`}
        onSubmit={(event) => {
          event.preventDefault();
          if (busy) return;
          const { original, priority, due } = properties;
          if (
            priority === (todo.priority ?? "normal") &&
            due === (todo.due ?? "")
          ) {
            setProperties(undefined);
            return;
          }
          save(
            {
              ...original,
              todos: original.todos?.map((item) =>
                item.id === todo.id ? { ...item, priority, due } : item,
              ),
            },
            () => setProperties(undefined),
          );
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !busy) {
            event.stopPropagation();
            setProperties(undefined);
          }
        }}
      >
        <label>
          优先级
          <select
            autoFocus
            aria-label="优先级"
            disabled={busy}
            value={properties.priority}
            onChange={(event) =>
              setProperties({
                ...properties,
                priority: event.target.value as TodoProperties["priority"],
              })
            }
          >
            {Object.entries(todoPriorities).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          截止日期
          <input
            type="date"
            aria-label="截止日期"
            disabled={busy}
            value={properties.due}
            onChange={(event) =>
              setProperties({ ...properties, due: event.target.value })
            }
          />
        </label>
        <div className="todo-properties-actions">
          {properties.due && (
            <button
              type="button"
              className="flat"
              disabled={busy}
              onClick={() => setProperties({ ...properties, due: "" })}
            >
              清除日期
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => setProperties(undefined)}
          >
            取消
          </button>
          <button className="primary" disabled={busy}>
            保存
          </button>
        </div>
      </form>
    );
  }
  function item(t: Todo) {
    const proposal = completions.find((c) => c.todoId === t.id);
    const date = deadline(t, today);
    const priority = t.priority ?? "normal";
    const unset = priority === "normal" && !date.label;
    const priorityTone = t.done
      ? undefined
      : { urgent: "urgent", high: "soon", normal: undefined }[priority];
    const tone = priorityTone === "urgent" ? priorityTone : date.tone ?? priorityTone;
    const expanded = properties?.id === t.id;
    return (
      <React.Fragment key={t.id}>
        <div className="todo-line" data-tone={tone}>
          {editor?.id === t.id ? (
            form()
          ) : (
            <>
              <input
                type="checkbox"
                aria-label={t.text}
                checked={t.done}
                disabled={!editable}
                onChange={() => toggle(t)}
              />
              <button
                className="flat todo-text"
                disabled={!editable}
                onClick={() => begin(t.id, t.text)}
              >
                {t.text}
              </button>
              <button
                type="button"
                className="flat todo-attributes"
                data-unset={unset}
                aria-label={`待办属性：${t.text}`}
                aria-expanded={expanded}
                title={t.due ? `截止日期 ${t.due}` : "待办属性"}
                disabled={busy || (!expanded && !editable)}
                onClick={() =>
                  setProperties(
                    expanded
                      ? undefined
                      : { id: t.id, priority, due: t.due ?? "", original: task },
                  )
                }
              >
                {priority !== "normal" && (
                  <span data-tone={priorityTone}>
                    {todoPriorities[priority]}
                  </span>
                )}
                {date.label && <span data-tone={date.tone}>{date.label}</span>}
                {unset && "属性"}
              </button>
              {todoTools(t.id, t.text, task)}
            </>
          )}
        </div>
        {propertiesForm(t)}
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
              disabled={!editable}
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
          {!editor && !properties && todos.length < 200 && (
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
              disabled={!editable}
              onClick={() => onNewChat("")}
            >
              <MessageSquarePlus size={14} />
              新会话
            </button>
          )}
          {onSummarize && (
            <button
              className="flat"
              disabled={!editable || summarizing}
              onClick={onSummarize}
            >
              <Sparkles size={14} />
              AI 整理
            </button>
          )}
          {!task.note && !note && (
            <button
              className="flat"
              disabled={!editable}
              onClick={() => begin("note")}
            >
              <StickyNote size={14} />
              备注
            </button>
          )}
          <button
            className="flat task-edit"
            disabled={!editable}
            onClick={onSettings}
          >
            <Settings2 size={14} />
            设置
          </button>
        </div>
      </div>
    </div>
  );
}
