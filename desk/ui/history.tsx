import React, { useEffect, useRef, useState } from "react";
import {
  Pin,
  History,
  ArrowRight,
  Sparkles,
  FolderOpen,
  ChevronLeft,
} from "lucide-react";
import { call } from "./client";
import { Modal } from "./forms";
import { stages, type DeskData } from "../model";
import {
  suggestTarget,
  localGroups,
  type Candidate,
  type Proposal,
  type HistoryRequest,
} from "../history";
import "./history.css";
const request = <T,>(input: HistoryRequest) => call<T>("history", input);
export function Welcome({
  start,
  skip,
}: {
  start: () => void;
  skip: () => void;
}) {
  return (
    <section className="welcome">
      <div>
        <h2>欢迎使用任务工作台</h2>
        <p>
          把近期主会话整理成任务卡，或从空白看板开始。历史会话只在确认后导入。
        </p>
        <div className="row">
          <button className="primary" onClick={start}>
            <History size={16} />
            选择近期会话 <ArrowRight size={15} />
          </button>
          <button onClick={skip}>跳过导入</button>
        </div>
      </div>
      <div className="pin-tip">
        <span>侧边栏 · 更多应用</span>
        <div className="row">
          <FolderOpen size={16} />
          任务工作台
          <Pin className="end" size={15} />
        </div>
        <small>在侧边栏「…」中点击右侧图钉，下次直接打开。</small>
      </div>
    </section>
  );
}
type Group = Proposal & { key: string; checked: boolean };
const key = () => crypto.randomUUID();
export function ImportHistory({
  data,
  close,
  done,
}: {
  data: DeskData;
  close: () => void;
  done: (result: { tasks: number; chats: number }) => void;
}) {
  const [days, range] = useState(7),
    [custom, customize] = useState(false),
    [rows, load] = useState<Candidate[]>([]),
    [project, filter] = useState(""),
    [ids, select] = useState<string[]>([]),
    [groups, setGroups] = useState<Group[]>([]),
    [step, view] = useState<"pick" | "confirm" | "run" | "review">("pick"),
    [error, warn] = useState(""),
    [busy, lock] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    let valid = true;
    select([]);
    filter("");
    load([]);
    warn("");
    if (!Number.isInteger(days) || days < 1 || days > 365) {
      warn("请输入 1 至 365 天");
      lock(false);
      return;
    }
    lock(true);
    request<{ rows: Candidate[] }>({ action: "scan", days })
      .then((r) => {
        if (valid) load(r.rows);
      })
      .catch((e) => {
        if (valid) warn(e.message);
      })
      .finally(() => {
        if (valid) lock(false);
      });
    return () => {
      valid = false;
    };
  }, [days]);
  const candidates = rows.filter((r) => !project || r.project === project);
  const picked = candidates.filter((r) => ids.includes(r.id));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const existing = data.tasks.filter((t) => t.stage !== "done");
  const selected = groups.filter((g) => g.checked);
  const count = selected.reduce((n, g) => n + g.ids.length, 0);
  function review(list: Proposal[]) {
    setGroups(
      list
        .map((g) => suggestTarget(g, byId, existing))
        .map((g) => ({
          ...g,
          key: key(),
          checked: g.decision === "include",
        })),
    );
    view("review");
    warn("");
  }
  function patch(k: string, p: Partial<Group>) {
    setGroups((all) => all.map((g) => (g.key === k ? { ...g, ...p } : g)));
  }
  function move(from: string, id: string, to: string) {
    if (to === from) return;
    const item = byId.get(id)!;
    let next = groups
      .map((g) =>
        g.key === from
          ? { ...g, ids: g.ids.filter((v) => v !== id) }
          : g.key === to
            ? { ...g, ids: [...g.ids, id] }
            : g,
      )
      .filter((g) => g.ids.length);
    if (to === "split")
      next.push({
        ...localGroups([item], data.kinds)[0],
        key: key(),
        checked: true,
      });
    setGroups(next);
  }
  async function analyze() {
    lock(true);
    warn("");
    view("run");
    try {
      const { job } = await request<{ job: string }>({
        action: "analyze",
        ids: picked.map((r) => r.id),
        consent: true,
      });
      while (alive.current) {
        const r = await request<{ groups?: Proposal[]; error?: string }>({
          action: "poll",
          job,
        });
        if (r.error) throw Error(r.error);
        if (r.groups) {
          review(r.groups);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 1100));
      }
    } catch (e) {
      warn(String(e));
      view("pick");
    } finally {
      lock(false);
    }
  }
  async function commit() {
    lock(true);
    warn("");
    try {
      done(
        await request<{ tasks: number; chats: number }>({
          action: "import",
          groups: selected.map(({ title, kind, stage, ids, target }) => ({
            title,
            kind,
            stage,
            ids,
            target,
          })),
        }),
      );
    } catch (e) {
      warn(String(e));
      lock(false);
    }
  }
  const pin = (
    <small className="row">
      <Pin size={13} />
      从侧边栏「…」找到任务工作台，点右侧图钉固定。
    </small>
  );
  return (
    <Modal
      title="导入历史会话"
      close={() => {
        if (!busy || step === "pick") close();
      }}
    >
      <div className="history-flow">
        {step === "pick" && (
          <>
            <div className="row history-filters">
              {[3, 7, 30].map((d) => (
                <button
                  key={d}
                  aria-pressed={!custom && days === d}
                  onClick={() => {
                    customize(false);
                    range(d);
                  }}
                >
                  近 {d} 天
                </button>
              ))}
              <button aria-pressed={custom} onClick={() => customize(true)}>
                自定义
              </button>
              {custom && (
                <label className="row">
                  近
                  <input
                    type="number"
                    aria-label="自定义天数"
                    min="1"
                    max="365"
                    value={days || ""}
                    onChange={(e) => range(Number(e.target.value))}
                  />
                  天
                </label>
              )}
              <select
                aria-label="筛选历史项目"
                className="end"
                value={project}
                onChange={(e) => {
                  filter(e.target.value);
                  select([]);
                }}
              >
                <option value="">全部项目</option>
                {[...new Set(rows.map((c) => c.project))].map((p) => (
                  <option key={p}>{p}</option>
                ))}
              </select>
            </div>
            <div className="row">
              <strong>可导入 {candidates.length} 条</strong>
              <small>按本地更新时间 · 已排除已关联会话</small>
              <button
                className="end flat"
                disabled={!candidates.length}
                onClick={() =>
                  select(
                    ids.length
                      ? []
                      : candidates
                          .slice(0, Math.min(40, candidates.length))
                          .map((r) => r.id),
                  )
                }
              >
                {ids.length
                  ? "清空选择"
                  : candidates.length > 40
                    ? "选择最近 40 条"
                    : "全选"}
              </button>
            </div>
            <div className="history-list">
              {busy ? (
                <p>读取本地索引…</p>
              ) : !candidates.length ? (
                <p>此范围内没有未关联的主会话，试试扩大时间范围。</p>
              ) : (
                candidates.map((r) => (
                  <label key={r.id} className="history-item">
                    <input
                      type="checkbox"
                      checked={ids.includes(r.id)}
                      disabled={!ids.includes(r.id) && ids.length >= 100}
                      onChange={(e) =>
                        select(
                          e.target.checked
                            ? [...ids, r.id]
                            : ids.filter((id) => id !== r.id),
                        )
                      }
                    />
                    <span>
                      {r.title}
                      <small>{r.project}</small>
                    </span>
                    <small>{new Date(r.at).toLocaleDateString("zh-CN")}</small>
                  </label>
                ))
              )}
            </div>
            <small>
              手动预览按相同工单或需求编号分组，不消耗 Token。每次手动最多 100
              条，AI 最多 40 条。
            </small>
            {pin}
            <footer>
              <small>已选 {picked.length} 条</small>
              <button
                className="end"
                disabled={!picked.length || busy}
                onClick={() => review(localGroups(picked, data.kinds))}
              >
                手动预览
              </button>
              <button
                className="primary"
                title={data.guard?.reason||(!data.settings.ai?.history&&data.settings.ai?"历史会话整理已关闭":"")}
                disabled={!picked.length || busy || picked.length > 40||!!data.guard?.reason||data.settings.ai?.history===false}
                onClick={() => {
                  warn("");
                  view("confirm");
                }}
              >
                <Sparkles size={15} />
                智能整理
              </button>
            </footer>
          </>
        )}
        {step === "confirm" && (
          <>
            <h3>用 AI 整理 {picked.length} 条会话？</h3>
            <p>
              将所选会话的标题、项目名、首条消息与最近问答节选、任务类型名称发送给{" "}
              {data.settings.model || "Codex CLI 默认模型"}
              ，消耗当前账号额度。请确认内容可以发送。
            </p>
            <p>
              AI
              会识别共同目标、建议任务阶段，并把不确定和建议忽略的内容单列。预览不会写入看板。
            </p>
            <footer>
              <button onClick={() => view("pick")}>返回</button>
              <button className="primary" onClick={analyze}>
                确认调用 AI
              </button>
            </footer>
          </>
        )}
        {step === "run" && (
          <p role="status">
            正在分析 {picked.length} 条会话，请稍候。完成后可逐项确认。
          </p>
        )}
        {step === "review" && (
          <>
            <div className="row">
              <strong>确认导入范围</strong>
              <small>
                已选 {count} / {picked.length} 条会话
              </small>
            </div>
            <div className="history-list">
              {(["include", "check", "ignore"] as const).map((decision) => {
                const items = groups.filter((g) => g.decision === decision);
                if (!items.length) return null;
                return (
                  <section key={decision}>
                    <h3>
                      {
                        {
                          include: "建议导入",
                          check: "待确认",
                          ignore: "建议忽略",
                        }[decision]
                      }{" "}
                      · {items.length}
                    </h3>
                    {items.map((g) => (
                      <div className="history-group" key={g.key}>
                        <div className="row">
                          <label className="row">
                            <input
                              type="checkbox"
                              checked={g.checked}
                              onChange={(e) =>
                                patch(g.key, { checked: e.target.checked })
                              }
                            />
                            导入
                          </label>
                          <small>{g.reason}</small>
                        </div>
                        <select
                          aria-label="任务归属"
                          value={g.target || ""}
                          onChange={(e) =>
                            patch(g.key, {
                              target: e.target.value || undefined,
                            })
                          }
                        >
                          <option value="">创建新任务</option>
                          {existing.map((t) => (
                            <option key={t.id} value={t.id}>
                              关联到 {t.project} · {t.title}
                            </option>
                          ))}
                        </select>
                        {!g.target && (
                          <div className="row">
                            <input
                              aria-label="任务名"
                              maxLength={120}
                              value={g.title}
                              onChange={(e) =>
                                patch(g.key, { title: e.target.value })
                              }
                            />
                            <select
                              aria-label="类型"
                              value={g.kind}
                              onChange={(e) =>
                                patch(g.key, { kind: e.target.value })
                              }
                            >
                              {data.kinds.items.map((k) => (
                                <option key={k.id} value={k.id}>
                                  {k.name}
                                </option>
                              ))}
                            </select>
                            <select
                              aria-label="看板列表"
                              value={g.stage}
                              onChange={(e) =>
                                patch(g.key, {
                                  stage: e.target.value as Group["stage"],
                                })
                              }
                            >
                              {(
                                [
                                  "active",
                                  "review",
                                  "follow",
                                  "planned",
                                ] as const
                              ).map((s) => (
                                <option key={s} value={s}>
                                  {stages[s]}
                                </option>
                              ))}
                            </select>
                          </div>
                        )}
                        {g.ids.map((id) => (
                          <div className="history-member" key={id}>
                            <span>
                              {byId.get(id)?.title}
                              <small>{byId.get(id)?.project}</small>
                            </span>
                            <select
                              aria-label="移动会话"
                              value={g.key}
                              onChange={(e) => move(g.key, id, e.target.value)}
                            >
                              <option value={g.key}>移动至…</option>
                              {g.ids.length > 1 && (
                                <option value="split">拆为独立任务</option>
                              )}
                              {groups
                                .filter((other) => other !== g)
                                .map((other) => (
                                  <option key={other.key} value={other.key}>
                                    {existing.find((t) => t.id === other.target)
                                      ?.title || other.title}
                                  </option>
                                ))}
                            </select>
                          </div>
                        ))}
                      </div>
                    ))}
                  </section>
                );
              })}
            </div>
            <footer>
              <button
                onClick={() => {
                  view("pick");
                  warn("");
                }}
                disabled={busy}
              >
                <ChevronLeft size={14} />
                返回选择
              </button>
              <button
                className="primary"
                disabled={
                  !count ||
                  busy ||
                  selected.some((g) => !g.target && !g.title.trim())
                }
                onClick={commit}
              >
                确认导入 {count} 条会话
              </button>
            </footer>
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </Modal>
  );
}
