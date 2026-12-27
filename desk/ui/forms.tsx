import {ControlPanel} from "./controls"
import { timeLabel } from "../closed";
import React, { useEffect, useRef, useState } from "react";
import { sourceOf, sourceNumber, ticketTitle, sourceLabels } from "../ticket";
import { call } from "./client";
import { EditorTodos } from "./editor-todos";
import { dimensions, groupOpenTasks, type Dimension } from "../grouping";
import { displayState, type Todo } from "../model";
import "./editor.css";
import {
  Columns3,
  SlidersHorizontal,
  ListChecks,
  MessagesSquare,
  Pencil,
  Check,
  X,
} from "lucide-react";
import {
  hexColor,
  statusColor,
  statusColorStyle,
  statusPalette,
} from "./status-color";
import {
  type Change,
  type Kinds,
  stages,
  type DeskData,
  type Settings,
  defaultShortcut,
  shortcutModifiers,
  type Task,
} from "../model";

export function Modal({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog
      aria-label={title}
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <header>
        <h2>{title}</h2>
        <button type="button" aria-label="关闭" onClick={close}>
          <X size={16} />
        </button>
      </header>
      {children}
    </dialog>
  );
}
export function Editor({
  initial,
  grouping,
  linksOnly = false,
  data,
  changeKinds,
  save,
  close,
  error,
  busy,
}: {
  initial: Task;
  grouping: Dimension;
  linksOnly?: boolean;
  data: DeskData;
  changeKinds: ChangeKinds;
  save: (t: Task) => void;
  close: () => void;
  error: string;
  busy: boolean;
}) {
  const [managing, manage] = useState<"kind" | "progress">();
  const detected = sourceOf(initial);
  const [platform, setPlatform] = useState<"jira" | "requirement" | "none" | "auto">(
    detected?.platform ?? (initial.source === null ? "none" : "auto"),
  );
  const [number, setNumber] = useState(detected?.id ?? "");
  const initialTitle =
    detected && !linksOnly
      ? (ticketTitle(initial.title)?.subject ?? initial.title)
      : initial.title;
  const [t, set] = useState({ ...initial, title: initialTitle }),
    [search, query] = useState("");
  const patch = (v: Partial<Task>) => set({ ...t, ...v });
  const linked = new Set(t.links.map((l) => l.id));
  type Hit = { id: string; title: string; project: string };
  const [picking, pick] = useState(linksOnly),
    [hits, show] = useState<Hit[]>([]),
    [problem, warn] = useState("");
  const picked = useRef(new Map<string, Hit>());
  useEffect(() => {
    if (!picking) return;
    let valid = true;
    const timer = setTimeout(() => {
      call<{ hits: Hit[] }>("search", { query: search })
        .then((r) => {
          if (valid) {
            show(r.hits);
            warn("");
          }
        })
        .catch(() => {
          if (valid) warn("无法查询主会话，请检查本地索引版本");
        });
    }, 180);
    return () => {
      valid = false;
      clearTimeout(timer);
    };
  }, [picking, search]);
  const available = hits.filter((c) => !linked.has(c.id));
  const byId = new Map<string, Hit>([
    ...picked.current,
    ...data.chats.map((c) => [c.id, c] as const),
  ]);
  const projects = [
    ...new Set([
      ...data.tasks.map((t) => t.project),
      ...data.chats.map((c) => c.project),
    ]),
  ];

  const [page, view] = useState(linksOnly ? 2 : 0);
  const [adding, type] = useState("");
  const [renaming, rename] = useState("");
  const [confirming, confirm] = useState(false);
  const [invalid, report] = useState("");
  const todos = t.todos ?? [];
  const dirty =
    JSON.stringify(t) !== JSON.stringify({ ...initial, title: initialTitle }) ||
    !!adding.trim() ||
    platform !==
      (detected?.platform ?? (initial.source === null ? "none" : "auto")) ||
    number !== (detected?.id ?? "");
  const renamed = t.links.some(
    (l) =>
      l.alias.trim() &&
      l.alias !== initial.links.find((x) => x.id === l.id)?.alias,
  );
  function cancel() {
    if (busy) return;
    if (dirty) confirm(true);
    else close();
  }
  function withNewTodo(): Todo[] {
    return adding.trim() && todos.length < 200
      ? [
          ...todos,
          {
            id: crypto.randomUUID(),
            text: adding.trim(),
            done: false,
            priority: "normal",
            due: "",
          },
        ]
      : todos;
  }
  const status = data.progress.items.find((item) => item.id === t.progress);
  const lane =
    t.stage === "done"
      ? "已关闭"
      : grouping === "stage"
        ? stages[t.stage]
        : grouping === "created" && !t.createdAt
          ? "今天"
          : groupOpenTasks(
              [t],
              grouping,
              grouping === "kind" ? data.kinds.items : data.progress.items,
            ).find((g) => g.items.length)?.label;
  const tabs = [
    { name: "任务信息", Icon: SlidersHorizontal },
    {
      name: "待办",
      Icon: ListChecks,
      count: todos.filter((item) => !item.done).length,
    },
    { name: "关联会话", Icon: MessagesSquare, count: t.links.length },
  ];
  function switchPage(index: number) {
    view(index);
    report("");
  }
  return (
    <Modal
      title={linksOnly ? "关联会话" : t.version ? "编辑任务" : "新建任务"}
      close={cancel}
    >
      <form
        className="task-editor"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();

          if (busy) return;
          if (!linksOnly) {
            if (!t.title.trim() || !t.project.trim()) {
              view(0);
              report("请填写任务名和项目");
              return;
            }
            if (
              (platform === "jira" || platform === "requirement") &&
              !(platform === "jira" ? /^[a-zA-Z][a-zA-Z0-9_]*-[0-9]+$/i : /^[0-9]+$/).test(
                number.trim(),
              )
            ) {
              view(0);
              report("请在需求来源中填写正确的需求编号");
              return;
            }
            if (todos.some((item) => !item.text.trim())) {
              view(1);
              report("请填写待办内容或移除空白待办");
              return;
            }
          }
          report("");
          const value = adding.trim() ? { ...t, todos: withNewTodo() } : t;
          if (linksOnly || platform === "auto") {
            save(value);
            return;
          }
          const source =
            platform === "none"
              ? null
              : { platform, id: sourceNumber(number) };
          const parsed = ticketTitle(t.title);
          const title =
            parsed &&
            (parsed.id.toUpperCase() === detected?.id ||
              parsed.id.toUpperCase() === source?.id)
              ? parsed.subject
              : t.title;
          if (
            initial.source === undefined &&
            detected &&
            source?.platform === detected.platform &&
            source.id === detected.id &&
            t.title === initialTitle
          ) {
            save({ ...value, title: initial.title });
            return;
          }
          save({ ...value, title, source });
        }}
      >
        {linksOnly ? (
          <strong>{t.title}</strong>
        ) : (
          <div className="editor-top">
            <input
              className="editor-title"
              aria-label="任务名"
              placeholder="输入任务名"
              autoFocus={!initial.version}
              maxLength={120}
              value={t.title}
              onChange={(e) => patch({ title: e.target.value })}
            />
            <nav>
              {tabs.map(({ Icon, name, count }, i) => (
                <button
                  type="button"
                  className="flat"
                  key={name}
                  aria-pressed={page === i}
                  onClick={() => switchPage(i)}
                >
                  <Icon size={15} />
                  {name}
                  {count !== undefined && <small>{count}</small>}
                </button>
              ))}
            </nav>
          </div>
        )}
        <div className="editor-scroll" key={page}>
          {page === 0 ? (
            <>
              <div className="pair">
                <label>
                  项目
                  <input
                    required
                    list="projects"
                    maxLength={80}
                    value={t.project}
                    onChange={(e) => patch({ project: e.target.value })}
                  />
                  <datalist id="projects">
                    {projects.map((p) => (
                      <option key={p}>{p}</option>
                    ))}
                  </datalist>
                </label>
                <div className="kind-field">
                  <div className="row">
                    <label htmlFor="task-kind">类型</label>
                    <button
                      type="button"
                      className="flat accent end"
                      onClick={() => manage("kind")}
                    >
                      管理类型
                    </button>
                  </div>
                  <select
                    id="task-kind"
                    required
                    value={t.kind}
                    onChange={(e) => patch({ kind: e.target.value })}
                  >
                    {!data.kinds.items.some((k) => k.id === t.kind) && (
                      <option value={t.kind} disabled>
                        类型已删除，请重新选择
                      </option>
                    )}
                    {data.kinds.items.map((k) => (
                      <option key={k.id} value={k.id}>
                        {k.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="pair">
                <label>
                  阶段
                  <select
                    value={t.stage}
                    onChange={(e) =>
                      patch({ stage: e.target.value as Task["stage"] })
                    }
                  >
                    {Object.entries(stages)
                      .filter(([k]) => k !== "done" || initial.stage === "done")
                      .map(([k, n]) => (
                        <option key={k} value={k}>
                          {n}
                        </option>
                      ))}
                  </select>
                </label>

                <div className="kind-field">
                  <div className="row">
                    <label htmlFor="task-progress">当前状态</label>
                    <button
                      type="button"
                      className="flat accent end"
                      onClick={() => manage("progress")}
                    >
                      管理状态
                    </button>
                  </div>
                  <select
                    id="task-progress"
                    style={{
                      borderLeftColor: status ? statusColor(status) : undefined,
                      borderLeftWidth: 4,
                    }}
                    value={t.progress ?? ""}
                    onChange={(e) =>
                      patch({ progress: e.target.value || null })
                    }
                  >
                    <option value="">未设置</option>
                    {data.progress.items.map((k) => (
                      <option key={k.id} value={k.id}>
                        {k.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <small className="row">
                <Columns3 size={14} />
                {t.stage === "done" ? (
                  "保存后仍在已关闭"
                ) : (
                  <>
                    按「{dimensions[grouping]}」分栏时，任务显示在{" "}
                    <strong className="accent">{lane}</strong>
                  </>
                )}
              </small>
              <div className={t.stage === "follow" ? "pair" : ""}>
                {t.stage === "follow" && (
                  <label>
                    回看日期
                    <input
                      type="date"
                      value={t.due}
                      onChange={(e) => patch({ due: e.target.value })}
                    />
                  </label>
                )}
                <label>
                  阻塞原因
                  <input
                    maxLength={300}
                    placeholder="留空表示无阻塞"
                    value={t.block}
                    onChange={(e) => patch({ block: e.target.value })}
                  />
                </label>
              </div>
              <label>
                任务备注
                <textarea
                  maxLength={2000}
                  value={t.note}
                  onChange={(e) => patch({ note: e.target.value })}
                />
              </label>

              <details>
                <summary>
                  目标与验收条件 <small>{t.goal || "未填写"}</small>
                </summary>
                <label>
                  目标与验收条件
                  <textarea
                    value={t.goal}
                    maxLength={3000}
                    onChange={(e) => patch({ goal: e.target.value })}
                  />
                </label>
              </details>
              <details open={invalid.includes("需求来源") || undefined}>
                <summary>
                  需求来源{" "}
                  <small>
                    {platform === "auto"
                      ? "从标题识别"
                      : platform === "none"
                        ? "无来源"
                        : sourceLabels[platform] + " " + number}
                  </small>
                </summary>
                <div className="pair">
                  <label>
                    需求来源
                    <select
                      value={platform}
                      onChange={(e) => {
                        const value = e.target.value as typeof platform;
                        setPlatform(value);
                        setNumber(
                          value === detected?.platform ? detected.id : "",
                        );
                      }}
                    >
                      {initial.source === undefined && !detected && (
                        <option value="auto">从标题识别</option>
                      )}
                      <option value="none">无来源</option>
                      <option value="jira">{sourceLabels.jira}</option>
                      <option value="requirement">{sourceLabels.requirement}</option>
                    </select>
                  </label>
                  {(platform === "jira" || platform === "requirement") && (
                    <label>
                      需求编号
                      <input
                        required
                        maxLength={64}
                        value={number}
                        onChange={(e) => setNumber(e.target.value)}
                        pattern={
                          platform === "jira"
                            ? "[a-zA-Z][a-zA-Z0-9_]*-[0-9]+"
                            : "[0-9]+"
                        }
                        placeholder={
                          platform === "jira"
                            ? "PROJECT-123"
                            : "纯数字需求编号"
                        }
                        title={
                          platform === "jira"
                            ? "请输入 Jira 项目键和编号，例如 PROJECT-123"
                            : "请输入纯数字编号"
                        }
                      />
                    </label>
                  )}
                </div>
              </details>
              <small>管理类型和管理状态中的更改会立即应用到整个工作台。</small>
            </>
          ) : page === 1 ? (
            <EditorTodos
              items={todos}
              text={adding}
              type={type}
              change={(todos) => patch({ todos })}
              add={() => {
                if (adding.trim()) {
                  patch({ todos: withNewTodo() });
                  type("");
                }
              }}
            />
          ) : (
            <>
              <div className="row">
                <strong>主会话 · {t.links.length}</strong>
                <small>侧聊跟随主会话，共用会话状态</small>
              </div>
              {t.links.map((l) => {
                const chat = data.chats.find((c) => c.id === l.id);
                return (
                  <div className="editor-box" key={l.id}>
                    <div className="row">
                      <strong>
                        {l.alias || byId.get(l.id)?.title || "暂未同步"}
                      </strong>
                      <small className="end">
                        {chat && displayState(chat)}
                      </small>
                    </div>
                    {!!chat?.sides?.length && (
                      <details>
                        <summary>{chat.sides.length} 条侧聊</summary>
                        {chat.sides.map((c) => (
                          <p key={c.id}>{c.title}</p>
                        ))}
                      </details>
                    )}
                    {renaming === l.id && (
                      <>
                        <input
                          aria-label="Codex 会话名称"
                          placeholder="同步改名"
                          maxLength={120}
                          value={l.alias}
                          onBlur={() => {
                            if (!l.alias.trim())
                              patch({
                                links: t.links.map((v) =>
                                  v.id === l.id
                                    ? {
                                        ...v,
                                        alias:
                                          initial.links.find(
                                            (i) => i.id === l.id,
                                          )?.alias ?? "",
                                      }
                                    : v,
                                ),
                              });
                          }}
                          onChange={(e) =>
                            patch({
                              links: t.links.map((v) =>
                                v.id === l.id
                                  ? { ...v, alias: e.target.value }
                                  : v,
                              ),
                            })
                          }
                        />

                        <small>
                          保存后将同步修改 Codex 原会话和所有关联任务中的名称。
                        </small>
                      </>
                    )}
                    <div className="row">
                      <button
                        type="button"
                        className="flat accent"
                        onClick={() => rename(renaming === l.id ? "" : l.id)}
                      >
                        <Pencil size={14} />
                        {renaming === l.id ? "收起" : "同步改名"}
                      </button>
                      <button
                        type="button"
                        className="flat"
                        onClick={() =>
                          patch({
                            links: t.links.filter((item) => item.id !== l.id),
                          })
                        }
                      >
                        解除关联
                      </button>
                    </div>
                  </div>
                );
              })}
              {!linksOnly && (
                <button type="button" onClick={() => pick(!picking)}>
                  {picking ? "收起选择器" : "＋ 关联已有主会话"}
                </button>
              )}
              {picking && (
                <>
                  <input
                    maxLength={200}
                    type="search"
                    autoFocus={linksOnly}
                    aria-label="查找会话"
                    placeholder="搜索标题或仓库 · 最多显示 60 条"
                    value={search}
                    onChange={(e) => query(e.target.value)}
                  />
                  <div className="picker">
                    {available.map((c) => (
                      <button
                        className="pick"
                        type="button"
                        key={c.id}
                        onClick={() => {
                          picked.current.set(c.id, c);
                          patch({
                            links: [...t.links, { id: c.id, alias: "" }],
                          });
                        }}
                      >
                        <span>＋ {c.title}</span>
                        <small>{c.project}</small>
                      </button>
                    ))}
                    {!available.length && (
                      <small>{problem || "没有其他匹配的主会话"}</small>
                    )}
                  </div>
                </>
              )}
              {!linksOnly && (
                <>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={t.auto}
                      onChange={(e) => patch({ auto: e.target.checked })}
                    />
                    看板打开时，关联会话本轮都结束后自动整理
                  </label>
                  <small>
                    整理会把任务目标、备注、待办及处理记录、最近问答和已有摘要交给
                    Codex CLI，消耗当前账户额度。手动命名优先。
                  </small>
                </>
              )}
            </>
          )}
        </div>
        <div className="editor-bottom">
          {(invalid || error) && <p role="alert">{invalid || error}</p>}
          <footer>
            {renamed ? (
              <small className="warn">保存将同步修改会话名称</small>
            ) : dirty ? (
              <small>有未保存的修改</small>
            ) : (
              <>
                {!linksOnly && t.createdAt && (
                  <small>
                    创建于 {timeLabel(t.createdAt, t.createdEstimated)}
                    {t.closedAt &&
                      " · 关闭于 " + timeLabel(t.closedAt, t.closedEstimated)}
                  </small>
                )}
              </>
            )}
            <button type="button" onClick={cancel} disabled={busy}>
              取消
            </button>
            <button type="submit" className="primary" disabled={busy}>
              <Check size={15} />
              {linksOnly ? "保存关联" : "保存任务"}
            </button>
          </footer>
        </div>
      </form>
      {confirming && (
        <Modal title="放弃未保存的修改？" close={() => confirm(false)}>
          <p>所有标签页的草稿都会丢失。</p>
          <footer>
            <button type="button" onClick={close}>
              放弃修改
            </button>
            <button
              type="button"
              className="primary"
              autoFocus
              onClick={() => confirm(false)}
            >
              继续编辑
            </button>
          </footer>
        </Modal>
      )}
      {managing && (
        <KindManager
          data={data}
          field={managing}
          close={() => manage(undefined)}
          changeKinds={async (change) => {
            const next = await changeKinds(change);
            const old = data.tasks.find((item) => item.id === t.id);
            const migrated =
              change.action === "remove" &&
              old?.[managing] === change.id &&
              old?.version === t.version;
            const kind =
              change.action === "add"
                ? next.items.at(-1)!.id
                : change.action === "remove" && change.id === t[managing]
                  ? change.target || next.items[0].id
                  : t[managing];
            patch({
              [managing]: kind,
              version: t.version + (migrated ? 1 : 0),
            });
            return next;
          }}
        />
      )}
    </Modal>
  );
}

export function Options({
  updates,
  onHistory,
  data,
  changeKinds,
  save,
  close,
  error,
  busy,
}: {
  updates: React.ReactNode;
  onHistory: () => void;
  data: DeskData;
  changeKinds: ChangeKinds;
  save: (s: Settings) => void;
  close: () => void;
  error: string;
  busy: boolean;
}) {
  const [managing, manage] = useState<"kind" | "progress">();
  const [s, set] = useState(data.settings);
  const shortcut = s.shortcut ?? defaultShortcut;
  const setShortcut = (updates: Partial<typeof shortcut>) =>
    set({ ...s, shortcut: { ...shortcut, ...updates } });
  const shortcutKeys = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  const levels = data.models.find((m) => m.slug === s.model)?.levels ?? [
    "low",
    "medium",
    "high",
  ];
  const names: Record<string, string> = {
    low: "低",
    medium: "中",
    high: "高",
    xhigh: "很高",
    max: "最高",
    ultra: "超高",
  };
  return (
    <Modal title="工作台设置" close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save(s);
        }}
      >
        <div className="row">
          <h3>历史会话</h3>
          <button type="button" className="end" onClick={onHistory}>
            导入历史会话
          </button>
        </div>
        <div className="row">
          <h3>任务类型 · {data.kinds.items.length}</h3>
          <button className="end" type="button" onClick={() => manage("kind")}>
            管理类型
          </button>
        </div>
        <div className="row">
          <h3>任务状态 · {data.progress.items.length}</h3>
          <button
            className="end"
            type="button"
            onClick={() => manage("progress")}
          >
            管理状态
          </button>
        </div>
        <ControlPanel value={s.ai} guard={data.guard} change={ai=>set({...s,ai})}/>
        <div className="shortcut-settings">
          <div className="row">
            <h3 id="desk-shortcut-heading">唤起工作台</h3>
            <label className="end shortcut-toggle">
              <input
                type="checkbox"
                checked={shortcut.enabled}
                onChange={(e) => setShortcut({ enabled: e.target.checked })}
              />
              启用快捷键
            </label>
          </div>
          {shortcut.enabled && (
            <div
              className="row"
              role="group"
              aria-labelledby="desk-shortcut-heading"
            >
              <select
                aria-label="快捷键修饰键"
                value={shortcut.modifiers}
                onChange={(e) =>
                  setShortcut({
                    modifiers: e.target.value as keyof typeof shortcutModifiers,
                  })
                }
              >
                {Object.entries(shortcutModifiers).map(([modifier, label]) => (
                  <option key={modifier} value={modifier}>
                    {label}
                  </option>
                ))}
              </select>
              <select
                aria-label="快捷键按键"
                value={shortcut.key}
                onChange={(e) => setShortcut({ key: e.target.value })}
              >
                {[...shortcutKeys].map((key) => (
                  <option key={key}>{key}</option>
                ))}
              </select>
              <button
                type="button"
                className="end"
                disabled={
                  shortcut.modifiers === defaultShortcut.modifiers &&
                  shortcut.key === defaultShortcut.key
                }
                onClick={() => set({ ...s, shortcut: defaultShortcut })}
              >
                恢复默认
              </button>
            </div>
          )}
          {shortcut.enabled && (
            <small>
              {data.shortcutStatus === "offline"
                ? "菜单栏助手未运行。启动 Task Desk Menu 后生效。"
                : data.shortcutStatus === "upgrade"
                  ? "请先更新菜单栏助手以应用自定义快捷键。"
                  : data.shortcutStatus === "conflict" &&
                      shortcut.key ===
                        (data.settings.shortcut ?? defaultShortcut).key &&
                      shortcut.modifiers ===
                        (data.settings.shortcut ?? defaultShortcut).modifiers
                    ? "此快捷键注册失败，可能已被占用。请换一个组合。"
                    : "仅在 GPT 位于前台时生效，再按一次返回会话。"}
            </small>
          )}
        </div>
        <label>
          工作台 AI 模型
          <select
            value={s.model}
            onChange={(e) => {
              const model = e.target.value;
              const levels = data.models.find((m) => m.slug === model)?.levels;
              set({
                ...s,
                model,
                effort: (levels?.includes(s.effort)
                  ? s.effort
                  : levels?.[0] || "low") as Settings["effort"],
              });
            }}
          >
            <option value="">Codex CLI 默认模型</option>
            {data.models.map((m) => (
              <option key={m.slug}>{m.slug}</option>
            ))}
          </select>
        </label>
        <label>
          思考深度
          <select
            value={s.effort}
            onChange={(e) =>
              set({ ...s, effort: e.target.value as Settings["effort"] })
            }
          >
            {levels
              .filter((l) => names[l])
              .map((l) => (
                <option key={l} value={l}>
                  {names[l]} · {l}
                </option>
              ))}
          </select>
        </label>
        <small>
          短标题、会话摘要和任务建议共用此配置。实时运行状态直接读取。修改设置可能触发已开启自动整理的任务重新计算。
        </small>
        <label>
          并发任务参考上限
          <input
            type="number"
            required
            min={1}
            max={50}
            value={s.limit || ""}
            onChange={(e) => set({ ...s, limit: Number(e.target.value) })}
          />
        </label>
        {updates}
        {error && <p role="alert">{error}</p>}
        <footer>
          <button type="button" onClick={close}>
            取消
          </button>
          <button className="primary" disabled={busy}>
            保存设置
          </button>
        </footer>
      </form>
      {managing && (
        <KindManager
          data={data}
          field={managing}
          changeKinds={changeKinds}
          close={() => manage(undefined)}
        />
      )}
    </Modal>
  );
}

type ChangeKinds = (change: Change) => Promise<Kinds>;
export function KindManager({
  data,
  field = "kind",
  colorsOnly = false,
  changeKinds,
  close,
}: {
  data: DeskData;
  field?: "kind" | "progress";
  colorsOnly?: boolean;
  changeKinds: ChangeKinds;
  close: () => void;
}) {
  const progress = field === "progress";
  const label = progress ? "状态" : "类型";
  const { items, version, automatic } = progress ? data.progress : data.kinds;
  const initialAction = colorsOnly ? "color" : "add";
  const [action, act] = useState<Change["action"]>(initialAction);
  const [id, pick] = useState<string>();
  const [name, type] = useState("");
  const [target, transfer] = useState("");
  const [color, setColor] = useState("");
  const [error, warn] = useState("");
  const [busy, lock] = useState(false);
  const current = items.find((k) => k.id === id);
  const count = (key: string) =>
    data.tasks.filter((t) => t[field] === key).length;
  function start(mode: Change["action"], key?: string) {
    act(mode);
    pick(key);
    const item = items.find((k) => k.id === key);
    type(item?.name ?? "");
    setColor(item ? statusColor(item) : "");
    transfer("");
    warn("");
  }
  async function apply(change: Change) {
    if (busy) return;
    lock(true);
    try {
      const next = await changeKinds({ ...change, field });
      if (colorsOnly) {
        const updated = next.items.find((item) => item.id === change.id);
        if (updated) setColor(statusColor(updated));
        warn("");
      } else {
        start(initialAction);
      }
    } catch (e) {
      warn(e instanceof Error ? e.message : String(e));
    } finally {
      lock(false);
    }
  }
  return (
    <Modal
      title={colorsOnly ? "任务状态配色" : "管理任务" + label}
      close={() => {
        if (!busy) close();
      }}
    >
      <small>
        {colorsOnly
          ? "选择一个任务状态，再选预设色或输入自定义色值。配色在所有项目中共用。"
          : progress
            ? "所有项目共用。状态由你在任务卡片上选择，独立于看板列和会话状态。"
            : "所有项目共用，修改立即生效。自动建卡使用标为默认的类型。"}
      </small>
      <div className="kind-list">
        {items.map((k) => (
          <div key={k.id} className="row">
            {progress ? (
              <>
                <span
                  className="status-tag"
                  style={statusColorStyle(statusColor(k))}
                >
                  {k.name}
                </span>
                <small>{count(k.id)} 项</small>
                <button
                  type="button"
                  className="end"
                  aria-label={`设置「${k.name}」的颜色`}
                  aria-pressed={action === "color" && id === k.id}
                  disabled={busy}
                  onClick={() => start("color", k.id)}
                >
                  颜色
                </button>
              </>
            ) : (
              <>
                <strong>{k.name}</strong>
                <small>{count(k.id)} 项</small>
              </>
            )}
            {!progress &&
              (automatic === k.id ? (
                <small className="end accent">自动建卡默认</small>
              ) : (
                <button
                  disabled={busy}
                  className="end flat"
                  onClick={() =>
                    apply({ action: "default", id: k.id, version })
                  }
                >
                  设为默认
                </button>
              ))}
            {!colorsOnly && (
              <>
                <button disabled={busy} onClick={() => start("rename", k.id)}>
                  改名
                </button>
                <button
                  disabled={busy || items.length === 1}
                  onClick={() => start("remove", k.id)}
                >
                  删除
                </button>
              </>
            )}
          </div>
        ))}
      </div>
      {colorsOnly && !current ? (
        <footer>
          <button type="button" onClick={close}>
            完成
          </button>
        </footer>
      ) : (
        <form
          key={action + id}
          onSubmit={(e) => {
            e.preventDefault();
            void apply({
              action,
              id,
              version,
              ...(action === "remove"
                ? { target: target || undefined }
                : action === "color"
                  ? { color }
                  : { name: name.trim() }),
            });
          }}
        >
          {action === "color" && current ? (
            <section className="status-color-editor" aria-label="状态颜色">
              <div className="row">
                <span
                  className="status-tag"
                  style={statusColorStyle(
                    hexColor.test(color) ? color : statusColor(current),
                  )}
                >
                  {current.name}
                </span>
                {current.color && (
                  <button
                    type="button"
                    className="flat end"
                    disabled={busy}
                    onClick={() =>
                      void apply({ action: "color", version, id, color: null })
                    }
                  >
                    恢复默认色
                  </button>
                )}
              </div>
              <div
                className="row status-palette"
                role="group"
                aria-label="预设颜色"
              >
                {statusPalette.map(({ hex, name: colorName }) => (
                  <button
                    key={hex}
                    type="button"
                    className="status-swatch"
                    aria-label={colorName}
                    aria-pressed={hex === color.toLowerCase()}
                    style={statusColorStyle(hex)}
                    disabled={busy}
                    onClick={() => setColor(hex)}
                  />
                ))}
              </div>
              <div className="row status-custom-color">
                <label>
                  自定义颜色
                  <input
                    aria-label="十六进制色值"
                    autoFocus
                    value={color}
                    placeholder="#6289EE"
                    maxLength={7}
                    aria-invalid={!!color && !hexColor.test(color)}
                    onChange={(e) => setColor(e.target.value)}
                    disabled={busy}
                  />
                </label>
                <input
                  aria-label="选取自定义颜色"
                  type="color"
                  value={hexColor.test(color) ? color : statusColor(current)}
                  onChange={(e) => setColor(e.target.value)}
                  disabled={busy}
                />
              </div>
              {color && !hexColor.test(color) && (
                <small>请输入 #RRGGBB 格式的色值。</small>
              )}
            </section>
          ) : action === "remove" && current ? (
            <>
              <p>
                删除「{current.name}」？共有 {count(current.id)} 个任务使用此
                {label}（含已关闭）。
              </p>
              {(count(current.id) > 0 || automatic === id) && (
                <label>
                  转移到{automatic === id ? "（同时设为自动建卡默认类型）" : ""}
                  <select
                    required
                    value={target}
                    onChange={(e) => transfer(e.target.value)}
                  >
                    <option value="">请选择替代{label}</option>
                    {items
                      .filter((k) => k.id !== id)
                      .map((k) => (
                        <option key={k.id} value={k.id}>
                          {k.name}
                        </option>
                      ))}
                  </select>
                </label>
              )}
            </>
          ) : (
            <label>
              {action === "rename" ? "修改" + label + "名称" : "新增" + label}
              <input
                autoFocus
                placeholder={progress ? "例如，等待产品确认" : "例如，技术调研"}
                maxLength={32}
                required
                value={name}
                onChange={(e) => type(e.target.value)}
              />
            </label>
          )}
          {error && <p role="alert">{error}</p>}
          <footer>
            {!colorsOnly && action !== "add" && (
              <button
                type="button"
                disabled={busy}
                onClick={() => start(initialAction)}
              >
                取消
              </button>
            )}
            <button
              className="primary"
              disabled={
                busy ||
                (action === "color"
                  ? !hexColor.test(color)
                  : action !== "remove" && !name.trim())
              }
            >
              {action === "remove"
                ? "确认删除"
                : action === "color"
                  ? "保存颜色"
                  : action === "rename"
                    ? "保存名称"
                    : "添加" + label}
            </button>
            <button type="button" disabled={busy} onClick={close}>
              完成
            </button>
          </footer>
        </form>
      )}
    </Modal>
  );
}
