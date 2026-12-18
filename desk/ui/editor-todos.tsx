import { Plus, Trash2 } from "lucide-react";
import { todoPriorities, type Todo } from "../model";

export function EditorTodos({
  items,
  change,
  text,
  type,
  add,
}: {
  items: Todo[];
  change: (items: Todo[]) => void;
  text: string;
  type: (v: string) => void;
  add: () => void;
}) {
  const completed = items.filter((item) => item.done).length;
  function update(id: string, fields: Partial<Todo>) {
    change(
      items.map((item) => (item.id === id ? { ...item, ...fields } : item)),
    );
  }
  return (
    <>
      <div className="row">
        <strong>任务待办</strong>
        <small>
          {completed} / {items.length} 已完成
        </small>
      </div>
      <progress
        aria-label="待办完成进度"
        max={items.length || 1}
        value={completed}
      />
      <div className="row">
        <input
          placeholder="添加一条待办"
          maxLength={500}
          disabled={items.length >= 200}
          value={text}
          onChange={(e) => type(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              add();
            }
          }}
        />
        <button
          type="button"
          disabled={!text.trim() || items.length >= 200}
          onClick={add}
        >
          <Plus size={14} />
          添加
        </button>
      </div>
      {items.length >= 200 && <small>已达到 200 条待办上限</small>}
      {items.map((item) => (
        <div className="editor-box" key={item.id}>
          <div className="row">
            <input
              type="checkbox"
              aria-label="完成待办"
              checked={item.done}
              onChange={() => update(item.id, { done: !item.done })}
            />
            <input
              aria-label="待办内容"
              maxLength={500}
              value={item.text}
              className={item.done ? "editor-done" : ""}
              onChange={(e) => update(item.id, { text: e.target.value })}
            />
            <button
              className="flat"
              type="button"
              aria-label="移除待办"
              onClick={() => change(items.filter((t) => t.id !== item.id))}
            >
              <Trash2 size={15} />
            </button>
          </div>
          <div className="row">
            <select
              aria-label="待办优先级"
              value={item.priority ?? "normal"}
              onChange={(e) =>
                update(item.id, {
                  priority: e.target.value as Todo["priority"],
                })
              }
            >
              {Object.entries(todoPriorities).map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
            <label className="editor-date">
              截止
              <input
                type="date"
                value={item.due ?? ""}
                onChange={(e) => update(item.id, { due: e.target.value })}
              />
            </label>
          </div>
        </div>
      ))}
      <small>待办截止日期和任务回看日期分别设置。</small>
    </>
  );
}
