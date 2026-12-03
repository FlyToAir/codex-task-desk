import React, { useEffect, useState } from "react";
import { ArrowLeft, ChevronRight, RefreshCw } from "lucide-react";
import type { UsageReport, UsageRow, Totals } from "../usage";
import { Modal } from "./forms";
import { call } from "./client";
import "./usage.css";

const number = new Intl.NumberFormat("zh-CN");
function amount(row: Totals, key: "total" | "input" | "output" | "cached") {
  return row.calls && row.calls === row.missing + row.running
    ? "—"
    : number.format(row[key]);
}
function start(days: number) {
  if (!days) return 0;
  const date = new Date();
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() - days + 1);
  return date.getTime();
}
export function Usage({ close }: { close: () => void }) {
  const [days, period] = useState(0),
    [mode, source] = useState("all");
  const [scope, filter] = useState<UsageRow>(),
    [threads, showThreads] = useState(false);
  const [data, set] = useState<UsageReport>(),
    [error, warn] = useState(""),
    [revision, refresh] = useState(0);
  useEffect(() => {
    let live = true;
    set(undefined);
    warn("");
    async function load() {
      try {
        const result = await call<UsageReport>("usage", {
          from: start(days),
          mode,
          ...(scope ? { taskId: scope.id } : {}),
        });
        if (live) {
          set(result);
          warn("");
        }
      } catch (e) {
        if (live) warn(e instanceof Error ? e.message : String(e));
      }
    }
    void load();
    const timer = setInterval(() => {
      if (!document.hidden) void load();
    }, 15000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [days, mode, scope, revision]);
  const total = data?.total;
  const rows = threads ? data?.threads : data?.tasks;
  return (
    <Modal title="AI 整理用量" close={close}>
      <div className="usage-panel">
        <div className="row">
          {scope ? (
            <button
              className="flat"
              onClick={() => {
                filter(undefined);
                showThreads(false);
              }}
            >
              <ArrowLeft size={15} />
              全部任务
            </button>
          ) : (
            <small>仅统计工作台发起的 AI 整理</small>
          )}
          <select
            className="end"
            value={mode}
            aria-label="触发方式"
            onChange={(e) => source(e.target.value)}
          >
            <option value="all">全部调用</option>
            <option value="auto">自动整理</option>
            <option value="manual">手动整理</option>
          </select>
          <select
            aria-label="统计周期"
            value={days}
            onChange={(e) => period(Number(e.target.value))}
          >
            <option value={0}>全部时间</option>
            <option value={1}>今天</option>
            <option value={7}>近 7 天</option>
            <option value={30}>近 30 天</option>
          </select>
          <button aria-label="刷新用量" onClick={() => refresh((v) => v + 1)}>
            <RefreshCw size={14} />
          </button>
        </div>
        {scope && <h3>{scope.name}</h3>}
        {error && <p role="alert">{error}</p>}
        {!data && !error && <p>正在读取用量…</p>}
        {data && total && (
          <>
            <div className="usage-metrics">
              <div>
                <small>已记录 Token</small>
                <strong>{amount(total, "total")}</strong>
                <small>其中缓存输入 {amount(total, "cached")}</small>
              </div>
              <div>
                <small>调用次数</small>
                <strong>{number.format(total.calls)}</strong>
                <small>
                  自动 {total.calls - total.manual} · 手动 {total.manual}
                </small>
              </div>
              <div>
                <small>输入 Token</small>
                <strong>{amount(total, "input")}</strong>
                <small>含缓存命中</small>
              </div>
              <div>
                <small>输出 Token</small>
                <strong>{amount(total, "output")}</strong>
                <small>含推理输出</small>
              </div>
            </div>
            {(total.missing > 0 || total.running > 0 || total.failed > 0) && (
              <p className="warn">
                失败 {total.failed} 次 · 进行中 {total.running} 次 · 用量缺失{" "}
                {total.missing} 次。合计仅包含已返回的用量。
              </p>
            )}
            {!scope ? (
              <nav aria-label="用量维度">
                <button
                  className="flat"
                  aria-pressed={!threads}
                  onClick={() => showThreads(false)}
                >
                  按任务 <small>{data.tasks.length}</small>
                </button>
                <button
                  className="flat"
                  aria-pressed={threads}
                  onClick={() => showThreads(true)}
                >
                  按会话 <small>{data.threads.length}</small>
                </button>
              </nav>
            ) : (
              <h3>任务内会话分摊</h3>
            )}
            {rows?.length ? (
              <div className="usage-table">
                <table>
                  <thead>
                    <tr>
                      <th>{threads ? "会话" : "任务"}</th>
                      <th>{threads ? "参与次数" : "调用次数"}</th>
                      <th>输入</th>
                      <th>输出</th>
                      <th>{threads ? "分摊 Token" : "总 Token"}</th>
                      <th>占比</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => {
                      const share = total.total ? row.total / total.total : 0;
                      const name = (
                        <>
                          <span>{row.name}</span>
                          <small>
                            {row.subtitle}
                            {row.missing > 0
                              ? " · 缺失 " + row.missing + " 次"
                              : ""}
                            {row.running ? " · 进行中" : ""}
                          </small>
                        </>
                      );
                      return (
                        <tr key={row.id}>
                          <td>
                            {threads ? (
                              name
                            ) : (
                              <button
                                className="flat"
                                onClick={() => {
                                  filter(row);
                                  showThreads(true);
                                }}
                              >
                                <div>{name}</div>
                                <ChevronRight size={14} />
                              </button>
                            )}
                          </td>
                          <td>{number.format(row.calls)}</td>
                          <td>{amount(row, "input")}</td>
                          <td>{amount(row, "output")}</td>
                          <td>
                            <strong>{amount(row, "total")}</strong>
                          </td>
                          <td>
                            {total.total && amount(row, "total") !== "—"
                              ? (share * 100).toFixed(1) + "%"
                              : "—"}
                            <div className="usage-bar">
                              <div style={{ width: share * 100 + "%" }} />
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="usage-empty">
                {days || mode !== "all"
                  ? "当前筛选范围内暂无整理调用"
                  : "暂无整理调用"}
                <small>首次调用后，这里会显示任务和会话明细。</small>
              </div>
            )}
            <div className="usage-note">
              <small>
                {threads
                  ? "会话按每次提交给模型的内容字节数比例估算分摊。同一批次的每条会话各记一次参与，参与次数不能相加作为总调用次数。"
                  : "每次整理请求按所属任务计一次，点击任务查看会话分摊。直接复用工作台摘要缓存不计调用。"}
              </small>
              <small>
                自{" "}
                {new Date(data.since).toLocaleString("zh-CN", {
                  hour12: false,
                })}{" "}
                开始记录。Token 合计为输入加输出，缓存和推理部分已包含在内。
              </small>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
