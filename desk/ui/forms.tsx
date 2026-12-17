import { timeLabel } from "../closed";
import React, { useEffect, useRef, useState } from "react";
import { sourceOf, sourceNumber, ticketTitle, sourceLabels } from "../ticket";
import { call } from "./client";
import { X } from "lucide-react";
import { hexColor, statusColor, statusColorStyle, statusPalette } from "./status-color";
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
  linksOnly = false,
  data,
  changeKinds,
  save,
  close,
  error,
  busy,
}: {
  initial: Task;
  linksOnly?: boolean;
  data: DeskData;
  changeKinds: ChangeKinds;
  save: (t: Task) => void;
  close: () => void;
  error: string;
  busy: boolean;
}) {
  const [managing, manage] = useState(false);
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
  return (
    <Modal
      title={linksOnly ? "关联会话" : t.version ? "编辑任务" : "新建任务"}
      close={close}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (linksOnly || platform === "auto") {
            save(t);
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
            save({ ...t, title: initial.title });
            return;
          }
          save({ ...t, title, source });
        }}
      >
        {!linksOnly && t.createdAt && <small>
          创建于 {timeLabel(t.createdAt, t.createdEstimated)}
          {t.closedAt && " · 关闭于 " + timeLabel(t.closedAt, t.closedEstimated)}
        </small>}
        {linksOnly ? (
          <strong>{t.title}</strong>
        ) : (
          <>
            <label>
              任务名
              <input
                autoFocus
                required
                maxLength={120}
                value={t.title}
                onChange={(e) => patch({ title: e.target.value })}
              />
            </label>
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
                    onClick={() => manage(true)}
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
                需求来源
                <select
                  value={platform}
                  onChange={(e) => {
                    const value = e.target.value as typeof platform;
                    setPlatform(value);
                    setNumber(value === detected?.platform ? detected.id : "");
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
            <label>
              目标与验收条件
              <textarea
                value={t.goal}
                maxLength={3000}
                onChange={(e) => patch({ goal: e.target.value })}
              />
            </label>
            <div className="pair">
              <label>
                所在列表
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
            <div className="pair">
              <label>
                任务备注
                <textarea
                  maxLength={2000}
                  value={t.note}
                  onChange={(e) => patch({ note: e.target.value })}
                />
              </label>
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
            </div>
          </>
        )}
        <h3>关联主会话 · {t.links.length}</h3>
        {!!t.links.length && (
          <small>修改名称会同步到 Codex 原会话和所有关联任务。</small>
        )}
        {t.links.map((l) => (
          <div className="linked" key={l.id}>
            <span>{byId.get(l.id)?.title ?? "暂未同步"}</span>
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
                              initial.links.find((i) => i.id === l.id)?.alias ??
                              "",
                          }
                        : v,
                    ),
                  });
              }}
              onChange={(e) =>
                patch({
                  links: t.links.map((v) =>
                    v.id === l.id ? { ...v, alias: e.target.value } : v,
                  ),
                })
              }
            />
            <button
              type="button"
              onClick={() =>
                patch({ links: t.links.filter((v) => v.id !== l.id) })
              }
            >
              移除
            </button>
          </div>
        ))}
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
                    patch({ links: [...t.links, { id: c.id, alias: "" }] });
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
        {error && <p role="alert">{error}</p>}
        <footer>
          <button type="button" onClick={close}>
            取消
          </button>
          <button
            className="primary"
            disabled={busy || !t.title.trim() || !t.project.trim()}
          >
            {linksOnly ? "保存关联" : "保存任务"}
          </button>
        </footer>
      </form>
      {managing && (
        <KindManager
          data={data}
          close={() => manage(false)}
          changeKinds={async (change) => {
            const next = await changeKinds(change);
            const old = data.tasks.find((item) => item.id === t.id);
            const migrated =
              change.action === "remove" &&
              old?.kind === change.id &&
              old?.version === t.version;
            const kind =
              change.action === "add"
                ? next.items.at(-1)!.id
                : change.action === "remove" && change.id === t.kind
                  ? change.target || next.items[0].id
                  : t.kind;
            patch({ kind, version: t.version + (migrated ? 1 : 0) });
            return next;
          }}
        />
      )}
    </Modal>
  );
}

export function Options({
  onHistory,
  data,
  changeKinds,
  save,
  close,
  error,
  busy,
}: {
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
            <div className="row" role="group" aria-labelledby="desk-shortcut-heading">
              <select
                aria-label="快捷键修饰键"
                value={shortcut.modifiers}
                onChange={(e) =>
                  setShortcut({ modifiers: e.target.value as keyof typeof shortcutModifiers })
                }
              >
                {Object.entries(shortcutModifiers).map(([modifier, label]) => (
                  <option key={modifier} value={modifier}>{label}</option>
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
                disabled={shortcut.modifiers === defaultShortcut.modifiers && shortcut.key === defaultShortcut.key}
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
                    shortcut.key === (data.settings.shortcut ?? defaultShortcut).key &&
                    shortcut.modifiers === (data.settings.shortcut ?? defaultShortcut).modifiers
                    ? "此快捷键注册失败，可能已被占用。请换一个组合。"
                    : "仅在 GPT 位于前台时生效，再按一次返回会话。"}
            </small>
          )}
        </div>
        <label>
          AI 整理模型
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
