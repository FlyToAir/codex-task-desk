import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Columns3,
  ChartColumn,
  MoreHorizontal,
  Check,
  X,
  Settings2,
  ArrowUpRight,
  MessageSquare,
  Plus,
  ChevronDown,
  ChevronRight,
  GripVertical,
  CalendarClock,
  Layers,
  ClipboardCheck,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import {
  type Task,
  type DeskData,
  type Kinds,
  type Change,
  type Stage,
  type Conversation,
  stages,
  signals,
} from "../model";
import { Usage } from "./usage";
import { TaskNotes } from "./task-notes";
import { Editor, Options, Modal } from "./forms";
import { call, jump } from "./client";
import { Peek, Preview } from "./preview";
import "./style.css";

const tabs = {
  board: "任务看板",
  inbox: "待我处理",
  threads: "关联会话",
  planned: "待开始",
  done: "已关闭",
};
type Tab = keyof typeof tabs;
const dateKey = () => new Date().toLocaleDateString("sv-SE");
function App() {
  const [data, setData] = useState<DeskData>(),
    [tab, view] = useState<Tab>("board"),
    [text, search] = useState(""),
    [project, scope] = useState(""),
    [selected, select] = useState(""),
    [thread, choose] = useState(""),
    [addingKind, addKind] = useState(""),
    [kindText, setKindText] = useState(""),
    [draft, edit] = useState<Task>(),
    [rename, setRename] = useState<{ original: Task; value: string }>(),
    [modal, show] = useState(""),
    [error, warn] = useState(""),
    [busy, lock] = useState(false),
    [undo, setUndo] = useState<Task[]>([]),
    [fold, collapse] = useState<string[]>([]),
    [over, highlight] = useState(""),
    [peek, preview] = useState<{
      c: Conversation;
      anchor: DOMRect;
      summary?: string;
    }>();
  const hoverTimer = useRef<number | undefined>(undefined);
  const lastScroll = useRef(-Infinity);
  function dismissPreview() {
    window.clearTimeout(hoverTimer.current);
    preview(undefined);
  }
  useEffect(() => {
    function scrolling(event: Event) {
      if (event.target instanceof Element && event.target.closest(".kind-menu"))
        return;
      document
        .querySelectorAll<HTMLElement>(".task-actions:popover-open")
        .forEach((menu) => menu.hidePopover());
      lastScroll.current = performance.now();
      dismissPreview();
    }
    window.addEventListener("scroll", scrolling, true);
    window.addEventListener("wheel", scrolling, { passive: true });
    window.addEventListener("blur", dismissPreview);
    window.addEventListener("resize", dismissPreview);
    return () => {
      window.clearTimeout(hoverTimer.current);
      window.removeEventListener("scroll", scrolling, true);
      window.removeEventListener("wheel", scrolling);
      window.removeEventListener("blur", dismissPreview);
      window.removeEventListener("resize", dismissPreview);
    };
  }, []);
  const sequence = useRef(0),
    writing = useRef(false),
    reading = useRef(false);
  async function refresh() {
    reading.current = true;
    const request = ++sequence.current;
    try {
      const d = await call<DeskData>("snapshot");
      if (!d.progress)
        throw Error("工作台后台仍为旧版本，请完全退出并重新打开 Codex。");
      if (request === sequence.current) {
        setData(d);
        warn((prev) => (prev.startsWith("同步失败") ? "" : prev));
      }
    } catch (e) {
      if (request === sequence.current) warn("同步失败，" + String(e));
    } finally {
      if (request === sequence.current) reading.current = false;
    }
  }
  useEffect(() => {
    void refresh();
    const poll = setInterval(() => {
      if (!document.hidden && !writing.current && !reading.current)
        void refresh();
    }, 5000);
    return () => clearInterval(poll);
  }, []);
  useEffect(() => {
    if (!undo.length) return;
    const timer = setTimeout(() => setUndo([]), 10000);
    return () => clearTimeout(timer);
  }, [undo]);
  function close() {
    show("");
    edit(undefined);
    warn("");
  }
  async function mutate(
    name: string,
    args: Record<string, unknown>,
    after?: () => void,
    inline = false,
  ) {
    if (writing.current) return;
    writing.current = true;
    lock(true);
    warn("");
    try {
      await call(name, args);
      if (!inline) close();
      after?.();
      await refresh();
    } catch (e) {
      warn(e instanceof Error ? e.message : String(e));
    } finally {
      lock(false);
      writing.current = false;
    }
  }
  async function changeKinds(change: Change) {
    const next = await call<Kinds>("kind", change);
    if (change.action === "remove")
      setUndo((prev) =>
        prev.filter((t) => t[change.field ?? "kind"] !== change.id),
      );
    await refresh();
    return next;
  }
  if (!data)
    return (
      <main>
        {error || "正在同步任务…"}
        <button onClick={refresh}>重试</button>
      </main>
    );
  const { tasks, chats, results, settings } = data;
  const kinds = data.kinds;
  const progress = data.progress;
  const progressName = (id?: string | null) =>
    progress.items.find((p) => p.id === id)?.name;
  const kindName = (id: string) =>
    kinds.items.find((k) => k.id === id)?.name ?? id;
  const byId = new Map(chats.map((c) => [c.id, c])),
    today = dateKey();
  const matches = (s: string) =>
    s.toLowerCase().includes(text.trim().toLowerCase());
  const visible = tasks.filter(
    (t) =>
      (!project || project === t.project) &&
      matches(
        [
          t.title,
          t.project,
          kindName(t.kind),
          progressName(t.progress ?? results[t.id]?.answer?.progress),
          t.note,
          ...(t.todos ?? []).map((todo) => todo.text),
          ...t.links.map((l) => l.alias + " " + byId.get(l.id)?.title),
        ].join(" "),
      ),
  );
  const reasons = (t: Task) => signals(t, byId, today);
  const active = visible.filter((t) =>
    ["active", "review", "follow"].includes(t.stage),
  );
  const pending = visible.filter((t) => reasons(t).length);
  const wip = tasks.filter((t) =>
    ["active", "review"].includes(t.stage),
  ).length;
  const belongs = (t: Task) =>
    tab === "board"
      ? active.includes(t)
      : tab === "threads"
        ? t.links.length > 0
        : tab === "inbox"
          ? pending.includes(t)
          : t.stage === tab;
  const task = visible.find(
    (t) => t.id === selected && (belongs(t) || !!modal),
  );
  const chat = task?.links.some((l) => l.id === thread)
    ? byId.get(thread)
    : undefined;

  const counts = {
    board: active.length,
    inbox: pending.length,
    threads: new Set(visible.flatMap((t) => t.links.map((l) => l.id))).size,
    planned: visible.filter((t) => t.stage === "planned").length,
    done: visible.filter((t) => t.stage === "done").length,
  };
  function open(t: Task, id = "") {
    select(selected === t.id && thread === id ? "" : t.id);
    choose(id);
    dismissPreview();
    warn("");
  }
  function save(t: Task, accepted = false) {
    void mutate("save", { task: t, accepted }, () => {
      view(
        t.stage === "done"
          ? "done"
          : t.stage === "planned"
            ? "planned"
            : "board",
      );
      if (project && project !== t.project) scope("");
      search("");
      select("");
    });
  }
  function commitTitle() {
    if (!rename || writing.current) return;
    const { original, value } = rename;
    const title = value.trim();
    if (!title || title === original.title) {
      setRename(undefined);
      return;
    }
    void mutate(
      "save",
      { task: { ...original, title } },
      () => setRename(undefined),
      true,
    );
  }
  function quickClose(t: Task) {
    void mutate("close", { id: t.id, version: t.version }, () => {
      if (selected === t.id) select("");
      dismissPreview();
      setUndo((prev) => [
        ...prev.filter((v) => v.id !== t.id),
        { ...t, version: t.version + 1 },
      ]);
    });
  }
  const previous = undo.at(-1);
  function create() {
    edit({
      id: crypto.randomUUID(),
      title: "",
      version: 0,
      project: project || "个人",
      stage: "active",
      kind: kinds.items[0].id,
      goal: "",
      links: [],
      block: "",
      due: "",
      note: "",
      auto: false,
    });
  }
  function move(t: Task, stage: Stage) {
    if (t.stage === stage) return;
    save({ ...t, stage });
  }
  function hover(
    e: React.PointerEvent<HTMLButtonElement>,
    c: Conversation,
    summary?: string,
  ) {
    if (
      e.pointerType !== "mouse" ||
      e.buttons ||
      window.innerWidth < 650 ||
      window.innerHeight < 360 ||
      performance.now() - lastScroll.current < 300
    )
      return;
    const el = e.currentTarget;
    window.clearTimeout(hoverTimer.current);
    hoverTimer.current = window.setTimeout(() => {
      if (!el.isConnected || !el.matches(":hover")) return;
      preview({ c, summary, anchor: el.getBoundingClientRect() });
    }, 500);
  }
  function link(t: Task, l: Task["links"][number]) {
    const c = byId.get(l.id),
      ai = results[t.id]?.answer?.threads.find((x) => x.id === l.id);
    return (
      <div
        key={l.id}
        className={
          "thread " + (selected === t.id && thread === l.id ? "selected" : "")
        }
        onPointerLeave={dismissPreview}
      >
        <button
          className="flat"
          onClick={() => open(t, l.id)}
          aria-expanded={selected === t.id && thread === l.id}
          onPointerMove={(e) =>
            c &&
            !(selected === t.id && thread === l.id) &&
            hover(
              e,
              c,
              ai?.summary
                ? (results[t.id]?.stale ? "上次进展 · " : "进展 · ") +
                    ai.summary
                : undefined,
            )
          }
          onPointerLeave={dismissPreview}
          onPointerDown={dismissPreview}
        >
          <MessageSquare size={13} />
          <span>
            {l.alias || ai?.title || c?.title || "未同步会话"}
            {ai?.summary && (t.links.length > 1 || tab === "threads") && (
              <small className="chat-progress">
                {results[t.id]?.stale ? "上次 · " : ""}
                {ai.summary}
              </small>
            )}
          </span>
          <small data-state={c?.state}>{c?.state || "状态未知"}</small>
        </button>
        <button
          className="flat"
          aria-label="打开原会话"
          onClick={() => jump(l.id).catch((e) => warn(e.message))}
        >
          <ArrowUpRight size={15} />
        </button>
      </div>
    );
  }
  function details(t: Task) {
    if (!task || t.id !== task.id || !chat) return null;
    const summary = results[t.id]?.answer?.threads.find(
      (v) => v.id === chat.id,
    )?.summary;
    return (
      <div className="inline-detail">
        <Preview
          c={chat}
          summary={
            summary
              ? (results[t.id]?.stale ? "上次进展 · " : "进展 · ") + summary
              : undefined
          }
        />
        <div className="row">
          <button
            className="flat accent"
            onClick={() => jump(chat.id).catch((e) => warn(e.message))}
          >
            打开原会话 <ArrowUpRight size={15} />
          </button>
          <button className="flat end" onClick={() => select("")}>
            收起
          </button>
        </div>
      </div>
    );
  }
  function actions(t: Task) {
    const id = "actions-" + t.id;
    const status = results[t.id]?.state;
    const canMerge =
      t.links.length > 0 &&
      tasks.some((other) => other.id !== t.id && other.stage !== "done");
    if (t.stage === "done" || (!t.links.length && t.stage !== "review"))
      return null;
    function prompt(action: "accept" | "merge" | "ai") {
      select(t.id);
      choose("");
      show(action);
    }
    return (
      <>
        <button
          className="flat more-task"
          aria-label="更多操作"
          popoverTarget={id}
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            const menu = document.getElementById(id)!;
            menu.style.left = Math.max(8, rect.right - 180) + "px";
            const below = window.innerHeight - rect.bottom > 220;
            menu.style.top = below ? rect.bottom + 4 + "px" : "auto";
            menu.style.bottom = below
              ? "auto"
              : window.innerHeight - rect.top + 4 + "px";
          }}
        >
          <MoreHorizontal size={17} />
        </button>
        <div
          id={id}
          popover="auto"
          className="task-actions"
          onClick={(e) => e.currentTarget.hidePopover()}
        >
          {t.stage === "review" && (
            <button onClick={() => prompt("accept")}>验收并关闭</button>
          )}
          {canMerge && (
            <button onClick={() => prompt("merge")}>归并到其他任务</button>
          )}
          <button
            disabled={
              busy ||
              !t.links.length ||
              status === "整理中" ||
              status === "等待中"
            }
            onClick={() => prompt("ai")}
          >
            <Sparkles size={14} />
            AI 整理
          </button>
        </div>
      </>
    );
  }
  function picker(t: Task, field: "kind" | "progress") {
    const isProgress = field === "progress";
    const label = isProgress ? "进展" : "类型";
    const key = field + "-" + t.id;
    const pool = isProgress ? progress : kinds;
    const aiName = progressName(results[t.id]?.answer?.progress);
    const selectedId = t[field] ?? "";
    const manualName = progressName(t.progress);
    const unset = isProgress && !manualName && !aiName;
    const display = isProgress
      ? manualName || aiName || "设置进展"
      : kindName(t.kind);
    const items = isProgress
      ? [
          { id: "", name: aiName ? "跟随 AI · " + aiName : "跟随 AI" },
          ...pool.items,
        ]
      : pool.items;
    return (
      <>
        {" "}
        <button
          type="button"
          className={isProgress ? "flat quick-progress" : "flat quick-kind"}
          data-unset={unset}
          disabled={busy}
          aria-label={"修改" + label + " " + t.title}
          aria-haspopup="listbox"
          popoverTarget={key}
          onClick={(event) => {
            addKind("");
            setKindText("");
            warn("");
            const rect = event.currentTarget.getBoundingClientRect();
            const menu = document.getElementById(key)!;
            const below = window.innerHeight - rect.bottom - 12;
            const above = rect.top - 12;
            const down =
              below >= Math.min(310, items.length * 37 + 62) || below >= above;
            menu.style.maxHeight = Math.min(310, down ? below : above) + "px";
            menu.style.left =
              Math.max(8, Math.min(rect.left, window.innerWidth - 210)) + "px";
            menu.style.top = down ? rect.bottom + 4 + "px" : "auto";
            menu.style.bottom = down
              ? "auto"
              : window.innerHeight - rect.top + 4 + "px";
          }}
        >
          {isProgress && !unset && (
            <span className="progress-origin">
              {manualName ? "手动" : results[t.id]?.stale ? "上次 AI" : "AI"}
            </span>
          )}
          <span>{display}</span>
          <ChevronDown size={12} />
        </button>
        <div
          id={key}
          className="task-actions kind-menu"
          popover="auto"
          aria-label={"任务" + label}
          onToggle={(event) => {
            if (event.currentTarget.matches(":popover-open")) {
              const active = event.currentTarget.querySelector<HTMLElement>(
                '[aria-selected="true"]',
              );
              active?.focus({ preventScroll: true });
              if (active)
                event.currentTarget.scrollTop =
                  active.offsetTop - event.currentTarget.clientHeight / 2;
            }
          }}
          onKeyDown={(event) => {
            if (event.target instanceof HTMLInputElement) return;
            const options = Array.from(
              event.currentTarget.querySelectorAll<HTMLButtonElement>(
                'button[role="option"]',
              ),
            );
            const index = options.indexOf(
              document.activeElement as HTMLButtonElement,
            );
            const keys: Record<string, number> = {
              ArrowUp: (index + options.length - 1) % options.length,
              ArrowDown: (index + 1) % options.length,
              Home: 0,
              End: options.length - 1,
            };
            if (Object.hasOwn(keys, event.key)) {
              event.preventDefault();
              options[keys[event.key]].focus();
            }
          }}
        >
          <div role="listbox" aria-label={"已有" + label}>
            {items.map((k) => (
              <button
                key={k.id}
                role="option"
                aria-selected={selectedId === k.id}
                onClick={(event) => {
                  event.currentTarget
                    .closest<HTMLElement>(".kind-menu")
                    ?.hidePopover();
                  if (k.id !== selectedId)
                    void mutate(
                      "save",
                      { task: { ...t, [field]: k.id || null } },
                      undefined,
                      true,
                    );
                }}
              >
                <span>{k.name}</span>
                {selectedId === k.id && <Check size={15} />}
              </button>
            ))}
          </div>
          <div className="kind-add">
            {addingKind === key ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const menu =
                    e.currentTarget.closest<HTMLElement>(".kind-menu");
                  if (!kindText.trim()) return;
                  void mutate(
                    "kind",
                    {
                      action: "add",
                      field,
                      version: pool.version,
                      name: kindText.trim(),
                      assign: { id: t.id, version: t.version },
                    },
                    () => {
                      menu?.hidePopover();
                      addKind("");
                      setKindText("");
                    },
                    true,
                  );
                }}
              >
                <input
                  autoFocus
                  maxLength={32}
                  required
                  aria-label={"新" + label + "名称"}
                  placeholder={"输入新" + label}
                  value={kindText}
                  onChange={(e) => setKindText(e.target.value)}
                />
                <button
                  type="submit"
                  aria-label="新增并选用"
                  disabled={busy || !kindText.trim()}
                >
                  <Check size={15} />
                </button>
                {error && <small role="alert">{error}</small>}
              </form>
            ) : (
              <button
                disabled={busy}
                onClick={() => {
                  setKindText("");
                  addKind(key);
                  warn("");
                }}
              >
                <Plus size={14} />
                新增{label}
              </button>
            )}
          </div>
        </div>
      </>
    );
  }
  function card(t: Task) {
    const folded = fold.includes(t.id);
    const result = results[t.id];
    const editing = rename?.original.id === t.id;
    return (
      <article
        key={t.id}
        draggable={tab === "board" && !editing}
        onDragStart={(e) => {
          dismissPreview();
          e.dataTransfer.setData("text/plain", t.id);
        }}
        onDragEnd={() => highlight("")}
        className={selected === t.id ? "current" : ""}
      >
        <div className="row meta">
          <GripVertical size={14} />
          {picker(t, "kind")}
          <span className="end">{t.project}</span>
          <button
            className="flat task-edit"
            aria-label="编辑任务"
            onClick={() => edit(t)}
          >
            编辑
          </button>
          {t.stage === "done" ? (
            <button
              className="flat quick-close"
              onClick={() => move(t, "active")}
            >
              重新打开
            </button>
          ) : (
            <button
              className="flat quick-close"
              disabled={busy}
              aria-label={"关闭任务 " + t.title}
              onClick={() => quickClose(t)}
            >
              关闭
            </button>
          )}
        </div>
        <div className="task-heading">
          {editing && rename ? (
            <div
              className="rename"
              onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget)) commitTitle();
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229)
                  return;
                if (e.key === "Escape") {
                  e.preventDefault();
                  setRename(undefined);
                } else if (
                  e.key === "Enter" &&
                  e.target instanceof HTMLInputElement
                ) {
                  e.preventDefault();
                  commitTitle();
                }
              }}
            >
              <input
                autoFocus
                aria-label="修改任务名"
                maxLength={120}
                value={rename.value}
                onFocus={(e) => e.currentTarget.select()}
                readOnly={busy}
                onChange={(e) =>
                  setRename({ ...rename, value: e.target.value })
                }
              />
              <button
                className="flat"
                aria-label="保存任务名"
                disabled={busy || !rename.value.trim()}
                onMouseDown={(e) => e.preventDefault()}
                onClick={commitTitle}
              >
                <Check size={16} />
              </button>
              <button
                className="flat"
                aria-label="取消改名"
                disabled={busy}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setRename(undefined)}
              >
                <X size={16} />
              </button>
            </div>
          ) : (
            <>
              <button
                className="flat title"
                aria-label={"修改任务名 " + t.title}
                disabled={busy}
                onClick={() => {
                  dismissPreview();
                  setRename({ original: t, value: t.title });
                }}
              >
                <span>{t.title}</span>
              </button>
              {actions(t)}
            </>
          )}
        </div>
        <div className="badges">
          {picker(t, "progress")}
          {tab === "inbox" && reasons(t).map((s) => <small key={s}>{s}</small>)}
          {tab === "board" &&
            t.stage === "follow" &&
            t.due &&
            t.due <= today && (
              <small>{t.due === today ? "今天回看" : "回看逾期"}</small>
            )}
        </div>
        {result?.answer && (
          <details className="summary">
            <summary>
              {result.stale ? "上次整理" : "AI"} · {result.answer.summary}
            </summary>
          </details>
        )}
        {t.block && (
          <p className="warn">
            {tab === "board" ? "受阻 · " : ""}
            {t.block}
          </p>
        )}
        <TaskNotes
          task={t}
          answer={
            result?.stale || t.stage === "done" ? undefined : result?.answer
          }
          chats={byId}
          jump={(id) => jump(id).catch((e) => warn(e.message))}
          busy={busy}
          save={(value, after) =>
            void mutate("save", { task: value }, after, true)
          }
        />
        {t.stage === "planned" && (
          <button onClick={() => move(t, "active")}>开始推进</button>
        )}
        {(result?.state === "等待中" ||
          result?.state === "整理中" ||
          t.auto) && (
          <small>
            {result?.state} {t.auto ? "自动整理" : ""}
          </small>
        )}
        {result?.error && <p role="alert">{result.error}</p>}
        <div className="subhead row">
          <button
            className="flat"
            aria-expanded={!folded}
            onClick={() =>
              collapse(
                folded ? fold.filter((i) => i !== t.id) : [...fold, t.id],
              )
            }
          >
            {folded ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
            关联会话 {t.links.length}
          </button>
          <button
            className="flat end"
            onClick={() => {
              show("links");
              edit(t);
            }}
          >
            ＋ 关联
          </button>
        </div>
        {!folded && t.links.map((l) => link(t, l))}
        {!folded && details(t)}
      </article>
    );
  }
  const queueOrder = [
    "待用户输入",
    "待操作确认",
    "执行失败",
    "已中断",
    "受阻",
    "回看逾期",
    "今天回看",
    "结束未读",
    "待验收",
    "待定下一步",
  ];
  const priority = (t: Task) =>
    Math.min(...reasons(t).map((s) => queueOrder.indexOf(s)));
  return (
    <main>
      <header>
        <div className="row">
          <Columns3 size={21} />
          <h1>任务工作台</h1>
          <small>
            {data.live ? "实时同步" : chats.length ? "本地记录" : "本地工作区"}
          </small>
        </div>
        <div className="row">
          <button onClick={() => show("usage")}>
            <ChartColumn size={15} />
            AI 用量
          </button>
          <button aria-label="刷新" onClick={refresh}>
            <RefreshCw size={15} />
          </button>
          <button aria-label="工作台设置" onClick={() => show("options")}>
            <Settings2 size={16} />
          </button>
          <button className="primary" onClick={create}>
            <Plus size={15} />
            新建任务
          </button>
        </div>
      </header>
      {previous && (
        <div className="undo" role="status">
          <span>已关闭「{previous.title}」</span>
          <button
            disabled={busy}
            onClick={() =>
              void mutate("save", { task: previous }, () =>
                setUndo((prev) => prev.slice(0, -1)),
              )
            }
          >
            撤销
          </button>
        </div>
      )}
      <nav>
        {(Object.keys(tabs) as Tab[]).map((k) => (
          <button
            key={k}
            className="flat"
            aria-pressed={tab === k}
            onClick={() => {
              view(k);
              select("");
            }}
          >
            {tabs[k]} <small>{counts[k]}</small>
          </button>
        ))}
      </nav>
      <div className="filters row">
        <select
          aria-label="项目筛选"
          value={project}
          onChange={(e) => {
            select("");
            scope(e.target.value);
          }}
        >
          <option value="">全部项目</option>
          {[...new Set(tasks.map((t) => t.project))].map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
        <input
          type="search"
          placeholder="搜索任务或会话"
          value={text}
          onChange={(e) => {
            select("");
            search(e.target.value);
          }}
        />
        <small className={"end " + (wip > settings.limit ? "warn" : "")}>
          全局推进与验收 {wip} / {settings.limit}
        </small>
      </div>
      {(data.error || error) && !draft && !modal && (
        <p role="alert">{error || data.error}</p>
      )}
      {!tasks.length ? (
        <section className="empty">
          <Layers size={32} />
          <h2>从一个任务开始</h2>
          <p>新建主会话或在历史主会话中再次发言后，任务会自动出现在这里。</p>
          <button onClick={create}>创建任务并关联会话</button>
        </section>
      ) : tab === "board" ? (
        <div className="lanes">
          {(["active", "review", "follow"] as const).map((s, i) => {
            const items = active.filter((t) => t.stage === s);
            const Icon = [Layers, ClipboardCheck, CalendarClock][i];
            return (
              <section
                key={s}
                className={over === s ? "over" : ""}
                onDragOver={(e) => {
                  e.preventDefault();
                  highlight(s);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  highlight("");
                  const t = active.find(
                    (x) => x.id === e.dataTransfer.getData("text/plain"),
                  );
                  if (t) move(t, s);
                }}
              >
                <h2>
                  <Icon size={16} />
                  {stages[s]} <small>{items.length}</small>
                </h2>
                {items.map(card)}
                {!items.length && <p className="hint">拖入任务</p>}
              </section>
            );
          })}
        </div>
      ) : (
        <div className="list">
          {tab === "threads"
            ? chats
                .filter((c) =>
                  visible.some((t) => t.links.some((l) => l.id === c.id)),
                )
                .map((c) => {
                  const owners = visible.filter((t) =>
                    t.links.some((l) => l.id === c.id),
                  );
                  const t = owners[0];
                  return (
                    <article key={c.id}>
                      {link(
                        t,
                        t.links.find((l) => l.id === c.id)!,
                      )}
                      <div className="row">
                        {owners.map((o) => (
                          <button
                            key={o.id}
                            className="flat muted"
                            onClick={() => open(o, c.id)}
                          >
                            {o.title}
                          </button>
                        ))}
                      </div>
                      {task && thread === c.id && details(task)}
                    </article>
                  );
                })
            : (tab === "inbox"
                ? pending.sort((a, b) => priority(a) - priority(b))
                : visible.filter(belongs)
              ).map(card)}
          {!counts[tab] && <p className="hint">当前视图暂无内容</p>}
        </div>
      )}
      {peek && <Peek {...peek} />}
      {draft && (
        <Editor
          initial={draft}
          linksOnly={modal === "links"}
          data={data}
          changeKinds={changeKinds}
          close={close}
          busy={busy}
          error={error}
          save={
            modal === "links" ? (t) => void mutate("save", { task: t }) : save
          }
        />
      )}
      {modal === "usage" && <Usage close={close} />}
      {modal === "options" && (
        <Options
          data={data}
          changeKinds={changeKinds}
          save={(s) => mutate("settings", s)}
          close={close}
          busy={busy}
          error={error}
        />
      )}
      {task && ["merge", "accept", "ai"].includes(modal) && (
        <Modal title={task.title} close={close}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (modal === "accept") save({ ...task, stage: "done" }, true);
              else if (modal === "ai")
                void mutate("summarize", { id: task.id });
              else {
                const target = String(
                  new FormData(e.currentTarget).get("target"),
                );
                void mutate(
                  "merge",
                  { source: task.id, target, version: task.version },
                  () => {
                    view(
                      tasks.find((t) => t.id === target)?.stage === "planned"
                        ? "planned"
                        : "board",
                    );
                    select("");
                    scope("");
                    search("");
                  },
                );
              }
            }}
          >
            {modal === "merge" ? (
              <>
                <p>
                  将全部关联会话转到所选任务。当前任务会移至已关闭，保留原备注。
                </p>
                <select name="target" required>
                  <option value="">选择目标任务</option>
                  {tasks
                    .filter((t) => t.id !== task.id && t.stage !== "done")
                    .map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.project} / {t.title}
                      </option>
                    ))}
                </select>
              </>
            ) : modal === "accept" ? (
              <>
                <p>{task.goal || "请核对本次交付结果。"}</p>
                {task.todos
                  ?.filter((v) => !v.done)
                  .map((v) => (
                    <small className="warn" key={v.id}>
                      未完成 · {v.text}
                    </small>
                  ))}
                {task.block && <p role="alert">请先编辑任务，解除阻塞。</p>}
                {task.links.map((l) => (
                  <small key={l.id}>
                    {byId.get(l.id)?.title} ·{" "}
                    {byId.get(l.id)?.state || "状态未知"}
                  </small>
                ))}
                <label className="check">
                  <input type="checkbox" required />
                  我已核对交付和关联会话，确认关闭任务
                </label>
              </>
            ) : (
              <p>
                使用 {settings.model || "CLI 默认模型"}（{settings.effort}
                ）整理任务目标、备注、待办及处理记录、最近问答和已有摘要，消耗
                Codex 额度。仅在所有关联会话本轮结束后可用。
              </p>
            )}
            {error && <p role="alert">{error}</p>}
            <footer>
              <button type="button" onClick={close}>
                取消
              </button>
              <button
                className="primary"
                disabled={busy || (modal === "accept" && !!task.block)}
              >
                {modal === "merge"
                  ? "确认归并"
                  : modal === "accept"
                    ? "确认关闭"
                    : "开始整理"}
              </button>
            </footer>
          </form>
        </Modal>
      )}
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
