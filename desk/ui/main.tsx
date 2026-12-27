import React, { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { registerView, retryViewUpdate, updateView } from "./upgrade";
import { createRoot } from "react-dom/client";
import {
  GitFork,
  MessageSquarePlus,
  Columns3,
  ChartColumn,
  MoreHorizontal,
  Check,
  Settings2,
  ArrowUpRight,
  MessageSquare,
  Plus,
  ChevronDown,
  ChevronRight,
  GripVertical,
  Layers,
  Palette,
  RefreshCw,
} from "lucide-react";
import {
  type Task,
  type DeskData,
  type Kinds,
  type Change,
  type Stage,
  type Conversation,
  type SessionMark,
  type SessionState,
  displayState,
  stages,
} from "../model";
import { Welcome, ImportHistory } from "./history";
import {Review} from "./recap"
import { Usage } from "./usage";
import { QuotaView } from "./quota";
import { NewChat } from "./new-chat";
import { useOrganize } from "./organize";
import { TaskNotes } from "./task-notes";
import { Editor, KindManager, Options, Modal } from "./forms";
import { call, jump, openTicket, observeInbox } from "./client";
import { ticketTitle, ticketLink, sourceOf, sourceLabels } from "../ticket";
import { Peek } from "./preview";
import { usePreview } from "./use-preview";
import { SideList } from "./side-chats";
import { SessionStatePicker } from "./session-state";
import { statusColor, statusColorStyle } from "./status-color";
import { useUpdates } from "./updates";
import { ClosedBoard } from "./closed";
import { timeLabel } from "../closed";
import type { Dimension } from "../grouping";
import { GroupedBoard, GroupSwitch, readGrouping } from "./grouping";
import "./style.css";

const tabs = {
  board: "任务看板",
  done: "已关闭",
  quota: "额度消耗",
};
type Tab = keyof typeof tabs;
const dateKey = () => new Date().toLocaleDateString("sv-SE");
type Resume = {
  data: DeskData;
  tab: Tab;
  grouping?: Dimension;
  text: string;
  project: string;
  kindFilter?: string;
  selected: string;
  fold: string[];
};
declare global {
  interface Window {
    taskDeskResume?: Resume;
  }
}
function App() {
  const initial = window.taskDeskResume;
  const [reviewSlot, setReviewSlot] = useState<HTMLDivElement | null>(null);
  const [data, setData] = useState<DeskData | undefined>(initial?.data),
    [tab, view] = useState<Tab>(initial?.tab === "done" || initial?.tab === "quota" ? initial.tab : "board"),
    [grouping, setGrouping] = useState<Dimension>(initial?.grouping ?? readGrouping),
    [text, search] = useState(initial?.text ?? ""),
    [project, scope] = useState(initial?.project ?? ""),
    [kindFilter, setKindFilter] = useState(initial?.kindFilter ?? ""),
    [selected, select] = useState(initial?.selected ?? ""),
    [addingKind, addKind] = useState(""),
    [kindText, setKindText] = useState(""),
    [draft, edit] = useState<Task>(),
    [rename, setRename] = useState<{ original: Task; value: string }>(),
    [aliasEdit, setAliasEdit] = useState<{
      task: Task;
      id: string;
      initial: string;
      value: string;
    }>(),
    [modal, show] = useState(""),
    [error, warn] = useState(""),
    [mutating, lock] = useState(false),
    [undo, setUndo] = useState<Task[]>([]),
    [expandedClosed, expandClosed] = useState<string[]>([]),
    [fold, collapse] = useState<string[]>(initial?.fold ?? []),
    [over, highlight] = useState(""),
    [undoState, setUndoState] = useState<{
      id: string;
      scope: string;
      revision: string | null;
      previous: SessionState | null;
      text: string;
    }>();
  const preview = usePreview();
  const { peek, dismissPreview } = preview;
  useEffect(() => {
    if (!undoState) return;
    const timer = setTimeout(() => setUndoState(undefined), 10000);
    return () => clearTimeout(timer);
  }, [undoState]);
  const [chatDraft, newChat] = useState<{
    id: string;
    title: string;
    seed: string;
    source?: string;
  }>();
  const organize = useOrganize(
    data,
    !!(mutating || draft || modal || aliasEdit || rename || chatDraft),
    refresh,
  );
  const busy = mutating || organize.saving;
  const [imported, notifyImport] = useState("");
  const [updateError, setUpdateError] = useState("");
  const viewState = useRef<Resume | undefined>(undefined);
  const locked = useRef(false);
  const mounted = useRef(false);
  const targetUi = data?.release?.ui;
  const targetUiRef = useRef(targetUi);
  targetUiRef.current = targetUi;
  const updates = useUpdates(data?.updates, (value) => {
    setData(prev => prev ? {...prev,updates:value} : prev);
  }, refresh);
  locked.current = !!(
    updates.open ||
    organize.locked ||
    chatDraft ||
    modal ||
    draft ||
    aliasEdit ||
    rename ||
    busy ||
    over ||
    undo.length ||
    undoState ||
    peek
  );
  if (data)
    viewState.current = {
      data,
      tab,
      grouping,
      text,
      project,
      kindFilter,
      selected,
      fold,
    };
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    if (!targetUi) return;
    const available = () => {
      if (
        !mounted.current ||
        targetUiRef.current !== targetUi ||
        locked.current ||
        writing.current ||
        reading.current ||
        document.hidden ||
        document.querySelector(
          "dialog[open],:popover-open,.note-editor,.todo-properties,.rename",
        ) ||
        document.activeElement?.matches(
          "input,textarea,select,[contenteditable]",
        )
      )
        return false;
      window.taskDeskResume = viewState.current;
      return true;
    };
    void updateView(targetUi, available).catch((e) => {
      if (mounted.current && targetUiRef.current === targetUi) setUpdateError(e.message);
    });
  }, [updates.open, targetUi, data, chatDraft, modal, draft, rename, aliasEdit, busy, over, undo, undoState, peek]);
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
        setKindFilter((prev) =>
          prev && !d.kinds.items.some((k) => k.id === prev) ? "" : prev,
        );
        warn((prev) => (prev.startsWith("同步失败") ? "" : prev));
      }
    } catch (e) {
      if (request === sequence.current) warn("同步失败，" + String(e));
    } finally {
      if (request === sequence.current) reading.current = false;
    }
  }
  useEffect(
    () =>
      observeInbox(() => {
        if (locked.current) return;
        view("board");
        scope("");
        setKindFilter("");
        search("");
        select("");
      }),
    [],
  );
  useEffect(() => {
    let visible = true;
    function refreshVisible() {
      if (visible && !document.hidden && !writing.current && !reading.current)
        void refresh();
    }
    // The desktop can keep the iframe mounted when leaving the board.
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry) return;
      const revealed = !visible && entry.isIntersecting;
      visible = entry.isIntersecting;
      if (revealed) refreshVisible();
    });
    observer.observe(document.documentElement);
    document.addEventListener("visibilitychange", refreshVisible);
    window.addEventListener("focus", refreshVisible);
    window.addEventListener("pageshow", refreshVisible);
    refreshVisible();
    const poll = setInterval(refreshVisible, 5000);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", refreshVisible);
      window.removeEventListener("focus", refreshVisible);
      window.removeEventListener("pageshow", refreshVisible);
      clearInterval(poll);
    };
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
      const result = await call<{ sidebarRefreshPending?: boolean }>(
        name,
        args,
      );
      if (result?.sidebarRefreshPending)
        notifyImport(
          "已保存到 Codex。当前未连接共享服务，若侧边栏仍显示旧名称，请重新打开桌面端。",
        );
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
  function sourceSearch(t: Task) {
    const source = sourceOf(t);
    return source
      ? [source.id, source.platform, sourceLabels[source.platform]].join(" ")
      : "";
  }
  const visible = tasks.filter(
    (t) =>
      (!project || project === t.project) &&
      (!kindFilter || kindFilter === t.kind) &&
      matches(
        [
          t.title,
          sourceSearch(t),
          t.project,
          kindName(t.kind),
          progressName(t.progress ?? results[t.id]?.answer?.progress),
          t.note,
          ...(t.todos ?? []).map((todo) => todo.text),
          ...t.links.map((l) => l.alias + " " + byId.get(l.id)?.title),
        ].join(" "),
      ),
  );
  const active = visible.filter(t => t.stage !== "done");
  const planned = active.filter(t => t.stage === "planned");
  const wip = tasks.filter((t) =>
    ["active", "review"].includes(t.stage),
  ).length;
  const belongs = (t: Task) => tab === "board" ? t.stage !== "done" : t.stage === tab;
  const task = visible.find(
    (t) => t.id === selected && (belongs(t) || !!modal),
  );
  const previewChat = peek && byId.get(peek.id);
  const undoChat = undoState && byId.get(undoState.id);
  const counts = {
    board: active.length,
    done: visible.filter((t) => t.stage === "done").length,
    quota: 0,
  };
  async function setSession(
    c: Conversation,
    state: SessionState | null,
    name: string,
    undoing = false,
  ) {
    if (!c.statusKey || writing.current) return;
    writing.current = true;
    lock(true);
    warn("");
    try {
      const result = await call<{ mark: SessionMark | null }>("session", {
        id: c.id,
        scope: c.statusKey,
        revision: c.mark?.revision ?? null,
        state,
      });
      if (!result || !("mark" in result))
        throw Error("状态未保存，请更新工作台");
      setUndoState(
        undoing
          ? undefined
          : {
              id: c.id,
              scope: c.statusKey,
              revision: result.mark?.revision ?? null,
              previous: c.mark?.state ?? null,
              text: name + " · " + (state ?? "已恢复自动识别"),
            },
      );
    } catch (e) {
      warn(e instanceof Error ? e.message : String(e));
    } finally {
      await refresh();
      lock(false);
      writing.current = false;
    }
  }
  async function openChat(id: string, target = id) {
    dismissPreview();
    warn("");
    const c = byId.get(id);
    try {
      await jump(target);
      if (c?.mark?.state === "结束未读" && c.statusKey) {
        await call("session", {
          id,
          scope: c.statusKey,
          revision: c.mark.revision,
          state: "结束已读",
          opened: true,
        });
        await refresh();
      }
    } catch (e) {
      warn(e instanceof Error ? e.message : String(e));
    }
  }
  function save(t: Task, accepted = false) {
    void mutate("save", { task: t, accepted }, () => {
      view(t.stage === "done" ? "done" : "board");
      if (project && project !== t.project) scope("");
      if (kindFilter && kindFilter !== t.kind) setKindFilter("");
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
      {
        task: {
          ...original,
          title,
          source:
            original.source === undefined && !ticketTitle(title)
              ? (sourceOf(original) ?? undefined)
              : original.source,
        },
      },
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
      kind: kindFilter || kinds.items[0].id,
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
  function commitAlias() {
    if (!aliasEdit || writing.current) return;
    const { task: original, id, initial, value } = aliasEdit;
    const alias = value.trim();
    if (
      !alias ||
      alias === initial.trim() ||
      alias === original.links.find((l) => l.id === id)?.alias
    ) {
      setAliasEdit(undefined);
      return;
    }
    const links = original.links.map((l) =>
      l.id === id ? { ...l, alias } : l,
    );
    void mutate(
      "save",
      { task: { ...original, links } },
      () => setAliasEdit(undefined),
      true,
    );
  }
  function link(t: Task, l: Task["links"][number]) {
    const c = byId.get(l.id),
      ai = results[t.id]?.answer?.threads.find((x) => x.id === l.id);
    const state = c ? displayState(c) : "状态未知";
    const display = l.alias || ai?.title || c?.title || "未同步会话";
    const editing = aliasEdit?.task.id === t.id && aliasEdit.id === l.id;
    function editAlias() {
      if (writing.current) return;
      dismissPreview();
      const initial = l.alias || ai?.title || c?.title || "";
      setAliasEdit({ task: t, id: l.id, initial, value: initial });
    }
    function startFork() {
      dismissPreview();
      newChat({ id: t.id, title: t.title, source: l.id, seed: "" });
    }
    const moreId = "thread-more-" + t.id + "-" + l.id;
    const summary = ai?.summary
      ? (results[t.id]?.stale ? "上次进展 · " : "进展 · ") + ai.summary
      : undefined;
    function target(el: HTMLElement) {
      return {
        id: l.id,
        row: el.closest<HTMLElement>(".thread")!,
        name: display,
        summary,
      };
    }
    return (
      <div
        key={l.id}
        className={"thread " + (peek?.id === l.id ? "selected" : "")}
        data-session-state={state}
        data-has-sides={!!c?.sides?.length}
        onPointerLeave={preview.leave}
      >
        {editing && aliasEdit ? (
          <input
            className="thread-alias"
            autoFocus
            aria-label="修改会话名称"
            placeholder="会话名称"
            title="保存时同步修改 Codex 原会话名称，留空取消"
            maxLength={120}
            value={aliasEdit.value}
            readOnly={busy}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) =>
              setAliasEdit({ ...aliasEdit, value: e.target.value })
            }
            onBlur={commitAlias}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229)
                return;
              if (e.key === "Escape") {
                e.preventDefault();
                setAliasEdit(undefined);
              }
              if (e.key === "Enter") {
                e.preventDefault();
                commitAlias();
              }
            }}
          />
        ) : (
          <>
            <button
              type="button"
              className="flat thread-pin"
              disabled={!c}
              aria-label={"固定预览 " + display}
              title="固定预览"
              aria-pressed={!!peek && peek.id === l.id && peek.pinned}
              onClick={(e) => preview.pin(target(e.currentTarget))}
              onPointerEnter={(e) =>
                c && preview.hover(target(e.currentTarget), e)
              }
            >
              <MessageSquare size={16} />
            </button>
            <button
              className="flat thread-name-button"
              aria-label={"打开原会话 " + display}
              onClick={() => void openChat(l.id)}
              aria-keyshortcuts="F2"
              onKeyDown={(e) => {
                if (e.key === "F2") {
                  e.preventDefault();
                  editAlias();
                }
              }}
              onPointerEnter={(e) =>
                c && preview.hover(target(e.currentTarget), e)
              }
            >
              <span className="thread-copy">
                <span className="thread-name">{display}</span>
                {ai?.summary && t.links.length > 1 && (
                  <small className="chat-progress">
                    {results[t.id]?.stale ? "上次 · " : ""}
                    {ai.summary}
                  </small>
                )}
              </span>
            </button>
            <button
              type="button"
              className="flat thread-rename"
              disabled={busy}
              aria-label={"改名 " + display}
              title="同步修改 Codex 原会话名称（F2）"
              onClick={editAlias}
            >
              改名
            </button>
          </>
        )}
        {!editing && t.stage !== "done" && (
          <button
            type="button"
            className="flat thread-fork"
            aria-label={"从此会话创建分支 " + display}
            onClick={startFork}
          >
            <GitFork size={14} />
            分支
          </button>
        )}
        {!editing && (
          <>
            <button
              type="button"
              className="flat thread-more"
              aria-label={"会话操作 " + display}
              disabled={busy}
              popoverTarget={moreId}
              onClick={(event) => {
                dismissPreview();
                const box = event.currentTarget.getBoundingClientRect();
                const menu = document.getElementById(moreId)!;
                menu.style.left = Math.max(8, box.right - 145) + "px";
                menu.style.top =
                  (box.bottom + 130 < innerHeight
                    ? box.bottom + 4
                    : Math.max(8, box.top - 130)) + "px";
              }}
            >
              <MoreHorizontal size={15} />
            </button>
            <div
              className="task-actions thread-tools"
              id={moreId}
              popover="auto"
              onClick={(e) => e.currentTarget.hidePopover()}
            >
              <button type="button" onClick={editAlias}>
                改名
              </button>
              {t.stage !== "done" && (
                <button type="button" onClick={startFork}>
                  分支
                </button>
              )}
              {c && (
                <button
                  type="button"
                  onClick={(e) => preview.pin(target(e.currentTarget))}
                >
                  固定预览
                </button>
              )}
            </div>
          </>
        )}
        {!editing && c?.sides?.length ? (
          <SideList
            chat={c}
            open={dismissPreview}
            choose={(memberId, el) => preview.pin({ ...target(el), memberId })}
          />
        ) : null}
        <SessionStatePicker
          key={JSON.stringify([c?.statusKey, c?.mark?.revision])}
          name={display}
          busy={busy || editing}
          chat={c}
          dismiss={dismissPreview}
          choose={(state) => {
            if (c) void setSession(c, state, display);
          }}
        />
      </div>
    );
  }
  function actions(t: Task, folded: boolean) {
    const id = "actions-" + t.id;

    const canMerge =
      t.stage !== "done" &&
      t.links.length > 0 &&
      tasks.some((other) => other.id !== t.id && other.stage !== "done");
    function prompt(action: "accept" | "merge") {
      select(t.id);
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
          <button
            onClick={() => {
              show("links");
              edit(t);
            }}
          >
            <MessageSquarePlus size={15} />
            关联会话
          </button>
          {t.links.length > 0 && (
            <button
              className="fold-control"
              aria-expanded={!folded}
              onClick={() => toggleLinks(t)}
            >
              {folded ? <ChevronRight size={15} /> : <ChevronDown size={15} />}
              {folded ? "展开会话" : "收起会话"}
            </button>
          )}
          {t.stage === "review" && (
            <button onClick={() => prompt("accept")}>验收并关闭</button>
          )}
          {canMerge && (
            <button onClick={() => prompt("merge")}>归并到其他任务</button>
          )}
        </div>
      </>
    );
  }
  function picker(t: Task, field: "kind" | "progress") {
    const isProgress = field === "progress";
    const label = isProgress ? "状态" : "类型";
    const key = field + "-" + t.id;
    const pool = isProgress ? progress : kinds;
    const selectedId = t[field] ?? "";
    const selectedStatus = isProgress ? pool.items.find((item) => item.id === selectedId) : undefined;
    const manualName = progressName(t.progress);
    const unset = isProgress && !manualName;
    const display = isProgress
      ? manualName || "状态"
      : kindName(t.kind);
    const items = isProgress
      ? [...pool.items, { id: "", name: "未设置" }]
      : pool.items;
    return (
      <>
        {" "}
        <button
          type="button"
          className={isProgress ? "flat quick-progress status-tag" : "flat quick-kind"}
          data-unset={unset}
          style={selectedStatus && statusColorStyle(statusColor(selectedStatus))}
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
            const maxHeight = isProgress ? 470 : 310;
            const required = Math.min(
              maxHeight,
              items.length * (isProgress ? 42 : 37) + (isProgress ? 86 : 62),
            );
            const down = below >= required || below >= above;
            menu.style.maxHeight =
              Math.max(0, Math.min(maxHeight, down ? below : above)) + "px";
            menu.style.left =
              Math.max(8, Math.min(rect.left, window.innerWidth - 210)) + "px";
            menu.style.top = down ? rect.bottom + 4 + "px" : "auto";
            menu.style.bottom = down
              ? "auto"
              : window.innerHeight - rect.top + 4 + "px";
          }}
        >
          <span title={display}>{display}</span>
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
            if (
              !(event.target instanceof Element) ||
              !event.target.closest('[role="option"]')
            ) return;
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
                <span className={isProgress ? "status-option-label" : undefined}>
                  {isProgress && k.id ? (
                    <span className="status-tag" style={statusColorStyle(statusColor(k))}>
                      {k.name}
                    </span>
                  ) : k.name}
                </span>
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
            {isProgress && (
              <button
                type="button"
                disabled={busy}
                onClick={(event) => {
                  event.currentTarget.closest<HTMLElement>(".kind-menu")?.hidePopover();
                  show("status-colors");
                }}
              >
                <Palette size={15} />
                管理状态配色
              </button>
            )}
          </div>
        </div>
      </>
    );
  }
  function toggleLinks(t: Task) {
    const toggle = (ids: string[]) => ids.includes(t.id)
      ? ids.filter(id => id !== t.id) : [...ids, t.id];
    if (t.stage === "done") expandClosed(toggle);
    else collapse(toggle);
  }
  function card(t: Task) {
    const folded = t.stage === "done" ? !expandedClosed.includes(t.id) : fold.includes(t.id);
    const source = sourceOf(t);
    const parsed = ticketTitle(t.title);
    const ticket = source
      ? {
          id: source.id,
          subject:
            parsed?.id.toUpperCase() === source.id ? parsed.subject : t.title,
        }
      : t.source === undefined
        ? parsed
        : undefined;
    const destination = ticket && ticketLink(ticket.id, data?.ticketRules);
    const result = results[t.id];
    const editing = rename?.original.id === t.id;
    return (
      <article
        key={t.id}
        draggable={
          tab === "board" && grouping === "stage" && organize.expanded !== t.id &&
          !editing && aliasEdit?.task.id !== t.id
        }
        onDragStart={(e) => {
          dismissPreview();
          e.dataTransfer.setData("text/plain", t.id);
        }}
        onDragEnd={() => highlight("")}
        className={selected === t.id ? "current" : ""}
      >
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
                <span>{ticket?.subject ?? t.title}</span>
              </button>
              {picker(t, "progress")}
              {ticket &&
                (destination ? (
                  <a
                    className="issue-id ticket-link"
                    href={destination.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    draggable={false}
                    title={"在" + destination.label + "中打开 " + ticket.id}
                    aria-label={"打开" + destination.label + " " + ticket.id}
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      void openTicket(destination.url).catch((e) =>
                        warn(e.message),
                      );
                    }}
                  >
                    {ticket.id}
                    <ArrowUpRight size={12} />
                  </a>
                ) : (
                  <span className="issue-id">{ticket.id}</span>
                ))}
            </>
          )}
        </div>
        {t.stage === "done" && (
          <div className="closed-info">
            <small>{t.closedAt ? timeLabel(t.closedAt, t.closedEstimated) + " 关闭" : "关闭时间未知"}</small>
            {t.links.length > 0 && <button className="flat" aria-expanded={!folded} onClick={() => toggleLinks(t)}>
              {folded ? <ChevronRight size={14}/> : <ChevronDown size={14}/>}
              {t.links.length} 个会话
            </button>}
          </div>
        )}
        {!folded && t.links.length > 0 && (
          <div className="conversation-group">
            {t.links.map((l) => link(t, l))}
          </div>
        )}
        <div className="badges">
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
              <span className="summary-label">
                {result.stale ? "上次整理" : "AI 进展"}
              </span>{" "}
              {result.answer.summary}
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
          meta={
            <>
              {" "}
              {tab === "board" && grouping !== "stage" ? (
                <span className="group-stage">{stages[t.stage]}</span>
              ) : <GripVertical size={14} />}
              {tab === "board" && grouping === "created" && !!t.createdAt &&
                <time title={timeLabel(t.createdAt, t.createdEstimated)}>
                  {new Date(t.createdAt).toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" })}{t.createdEstimated && "（估算）"}
                </time>}
              {picker(t, "kind")} {t.project && <span>·</span>}{" "}
              <span className="project-name" title={t.project}>
                {t.project}
              </span>
            </>
          }
          onNewChat={
            t.stage === "done"
              ? undefined
              : (seed) => {
                  dismissPreview();
                  newChat({ id: t.id, title: t.title, seed });
                }
          }
          onSettings={() => edit(t)}
          onSummarize={
            t.stage !== "done" && t.links.length && !data?.guard?.reason && settings.ai?.organize!==false
              ? () => {
                  dismissPreview();
                  organize.toggle(t.id);
                }
              : undefined
          }
          summarizing={
            organize.pending(t.id) ||
            result?.state === "整理中" || result?.state === "等待中"
          }
          tools={
            <>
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
              {actions(t, folded)}
            </>
          }
          task={t}
          today={today}
          answer={
            result?.stale || t.stage === "done" ? undefined : result?.answer
          }
          chats={byId}
          jump={(id) => void openChat(id)}
          busy={busy}
          save={(value, after) =>
            void mutate("save", { task: value }, after, true)
          }
        />
        {organize.panel(t)}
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
      </article>
    );
  }
  return (
    <main>
      <header>
        <div className="row">
          <Columns3 size={21} />
          <h1
            title={
              data.release
                ? "Task Desk v" +
                  data.release.version +
                  " · " +
                  data.release.id.slice(0, 8)
                : undefined
            }
          >
            任务工作台
          </h1>
          <small>
            {data.live ? "实时同步" : chats.length ? "本地记录" : "本地工作区"}
          </small>
          {updates.badge}
        </div>
        <div className="row">
          <button onClick={() => show("usage")}>
            <ChartColumn size={15} />
            AI 用量
          </button>
          <button aria-label="刷新" onClick={() => {
            retryViewUpdate();
            setUpdateError("");
            void refresh();
          }}>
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
      {(updateError || data.release?.failed) && (
        <p role="alert">
          {updateError || "更新校验失败，正在使用上一个可用版本。"}
        </p>
      )}
      {undoState && undoChat && undoChat.statusKey === undoState.scope &&
        (undoChat.mark?.revision ?? null) === undoState.revision && (
        <div role="status" className="undo session-undo">
          <span>{undoState.text}</span>
          <button disabled={busy}
            onClick={() => void setSession(undoChat, undoState.previous, "", true)}>
            撤销
          </button>
        </div>
      )}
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
      {data.welcome && (
        <Welcome
          start={() => show("history")}
          skip={() => void mutate("history", { action: "dismiss" })}
        />
      )}
      {imported && (
        <div role="status" className="row">
          {imported}
          <button className="flat" onClick={() => notifyImport("")}>
            关闭
          </button>
        </div>
      )}
      <nav className="td-board-nav">
        {(Object.keys(tabs) as Tab[]).map((k) => (
          <button
            key={k}
            className="flat"
            aria-pressed={tab === k}
            onClick={() => {
              dismissPreview();
              view(k);
              select("");
              if (
                k === "board" &&
                tab !== "board" &&
                !writing.current &&
                !reading.current
              )
                void refresh();
            }}
          >
            {k === "quota" && <ChartColumn size={15} />}
            {tabs[k]}
            {k !== "quota" && <small>{counts[k]}</small>}
          </button>
        ))}
        {tab === "board" && <div className="td-review-slot" ref={setReviewSlot} />}
      </nav>
      {tab === "board" && !!tasks.length && reviewSlot && (
        <Review
          slot={reviewSlot}
          config={settings.ai}
          paused={data.guard?.reason}
          open={openChat}
          usage={() => show("usage")}
        />
      )}
      {tab !== "quota" && <div className="filters row">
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
        <select
          aria-label="任务类型筛选"
          value={kindFilter}
          onChange={(e) => {
            select("");
            setKindFilter(e.target.value);
          }}
        >
          <option value="">全部类型</option>
          {kinds.items.map((k) => (
            <option key={k.id} value={k.id}>
              {k.name}
            </option>
          ))}
        </select>
        {tab === "board" && (
          <GroupSwitch grouping={grouping} onChange={(value) => {
            setGrouping(value);
            highlight("");
            dismissPreview();
          }} />
        )}
        {tab === "done" ? (
          <small className="end">按关闭时间倒序 · {counts.done} 项</small>
        ) : <small className={"end " + (wip > settings.limit ? "warn" : "")}>
          全局推进与验收 {wip} / {settings.limit}
        </small>}
      </div>}
      {data.guard?.reason&&<div className="td-alert row">工作台 AI 已暂停 · {data.guard.reason}<button className="flat end" onClick={()=>show("options")}>设置</button></div>}
      {!data.guard?.reason&&settings.ai?.budget&&data.guard&&data.guard.used>=.8*settings.ai.budget?<div className="td-alert">今日 AI 预算已使用 {Math.floor(data.guard.used/settings.ai.budget*100)}%</div>:null}
      {(data.error || error) && !draft && !modal && (
        <p role="alert">{error || data.error}</p>
      )}
      {tab === "quota" ? <QuotaView tasks={tasks} /> : !tasks.length && data.welcome ? null : !tasks.length ? (
        <section className="empty">
          <Layers size={32} />
          <h2>从一个任务开始</h2>
          <p>新建主会话或在历史主会话中再次发言后，任务会自动出现在这里。</p>
          <button onClick={() => show("history")}>导入历史会话</button>
          <button onClick={create}>创建任务并关联会话</button>
        </section>
      ) : tab === "board" ? (
        <>
          <GroupedBoard
            grouping={grouping}
            active={active}
            card={card}
            options={grouping === "kind" ? kinds.items : progress.items}
            over={over}
            highlight={highlight}
            move={move}
          />
          {grouping === "stage" && planned.length > 0 && <section className="planned-tasks">
            <h2>待开始 <small>{planned.length}</small></h2>
            <div className="list">{planned.map(card)}</div>
          </section>}
        </>
      ) : (
        <ClosedBoard tasks={visible} card={card} filtering={!!(text.trim() || project || kindFilter)} />
      )}
      {chatDraft && (
        <NewChat
          pause={data.guard?.reason||(settings.ai?.handoff===false?"摘要续聊已关闭":"")}
          {...chatDraft}
          sources={(tasks.find((t) => t.id === chatDraft.id)?.links ?? []).map(
            (l) => {
              const c = byId.get(l.id);
              return {
                id: l.id,
                name:
                  l.alias ||
                  results[chatDraft.id]?.answer?.threads.find(
                    (a) => a.id === l.id,
                  )?.title ||
                  c?.title ||
                  "未同步会话",
                state: c?.state,
                updated: c?.lastActivity ?? c?.updated,
                cwd: c?.cwd,
              };
            },
          )}
          onLinked={(notice) => {
            collapse((prev) => prev.filter((id) => id !== chatDraft.id));
            if (notice) notifyImport(notice);
            void refresh();
          }}
          close={() => newChat(undefined)}
        />
      )}
      {peek && previewChat && (
        <Peek
          key={JSON.stringify([peek.id, peek.memberId])}
          {...peek}
          {...preview}
          c={previewChat}
          jump={(target) => void openChat(peek.id, target)}
        />
      )}
      {draft && (
        <Editor
          initial={draft}
          grouping={grouping}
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
      {modal === "history" && (
        <ImportHistory
          data={data}
          close={close}
          done={(r) => {
            close();
            view("board");
            scope("");
            search("");
            setKindFilter("");
            select("");
            notifyImport(
              "已将 " + r.chats + " 条会话关联到 " + r.tasks + " 个任务",
            );
            void refresh();
          }}
        />
      )}
      {modal === "usage" && <Usage close={close} config={settings.ai} guard={data.guard} />}
      {modal === "status-colors" && (
        <KindManager
          data={data}
          field="progress"
          changeKinds={changeKinds}
          close={close}
          colorsOnly
        />
      )}
      {modal === "options" && (
        <Options
          updates={updates.settings}
          onHistory={() => show("history")}
          data={data}
          changeKinds={changeKinds}
          save={(s) => mutate("settings", s)}
          close={close}
          busy={busy}
          error={error}
        />
      )}
      {updates.dialog}
      {organize.dialog}
      {task && ["merge", "accept"].includes(modal) && (
        <Modal title={task.title} close={close}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (modal === "accept") save({ ...task, stage: "done" }, true);
              else {
                const target = String(
                  new FormData(e.currentTarget).get("target"),
                );
                void mutate(
                  "merge",
                  { source: task.id, target, version: task.version },
                  () => {
                    view("board");
                    select("");
                    scope("");
                    setKindFilter("");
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
            ) : (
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
                    {byId.has(l.id) ? displayState(byId.get(l.id)!) : "状态未知"}
                  </small>
                ))}
                <label className="check">
                  <input type="checkbox" required />
                  我已核对交付和关联会话，确认关闭任务
                </label>
              </>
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
                  : "确认关闭"}
              </button>
            </footer>
          </form>
        </Modal>
      )}
    </main>
  );
}
registerView((node) => {
  const root = createRoot(node);
  flushSync(() => root.render(<App />));
  return () => root.unmount();
});
