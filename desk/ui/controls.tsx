import React from "react";
import {
  defaults,
  features,
  type Controls,
  type Feature,
  type Guard,
} from "../controls";
import "./controls.css";
const hint: Record<Feature, string> = {
  morning: "每天首次打开，有新增内容才展示。",
  away: "短暂切回仅突出新增确认与异常。",
  daily: "发送前总结任务名、状态与统计。失败时使用基础日报。",
  organize: "沿用任务卡的手动和自动整理规则。",
  handoff: "关闭后仍可打开空白会话和完整历史。",
  history: "关闭后仍可按编号在本地分组。",
};
export function Meter({
  config: c = defaults,
  guard: g,
}: {
  config?: Controls;
  guard?: Guard;
}) {
  if (!g) return null;
  const ratio = c.budget ? g.used / c.budget : 0;
  return (
    <div className="td-meter">
      <div className="row">
        <strong>今日工作台用量</strong>
        <span className="end">
          {g.used.toLocaleString()}{" "}
          {c.budget ? "/ " + c.budget.toLocaleString() : ""} Token
        </span>
      </div>
      {c.budget > 0 && (
        <progress
          aria-label="每日预算使用率"
          value={Math.min(1, ratio)}
          max={1}
        />
      )}
      {g.reason ? (
        <p className="warn">新调用已暂停 · {g.reason}</p>
      ) : ratio >= 0.8 ? (
        <p className="warn">已使用 {Math.floor(ratio * 100)}% 的今日预算</p>
      ) : null}
      {c.reserve > 0 && (
        <small>
          {g.windows || "等待实时额度"}{" "}
          {g.checked ? " · " + new Date(g.checked).toLocaleTimeString() : ""}
        </small>
      )}
      {g.missing > 0 && (
        <small>今日 {g.missing} 次未返回用量，实际消耗可能更高。</small>
      )}
    </div>
  );
}
export function ControlPanel({
  value: c = defaults,
  guard,
  change,
}: {
  value?: Controls;
  guard?: Guard;
  change: (v: Controls) => void;
}) {
  const patch = (v: Partial<Controls>) => change({ ...c, ...v });
  const toggle = (
    name: string,
    on: boolean,
    fn: (checked: boolean) => void,
    disabled = false,
  ) => (
    <label className="check">
      <input
        role="switch"
        type="checkbox"
        checked={on}
        disabled={disabled}
        onChange={(e) => fn(e.target.checked)}
      />
      {name}
    </label>
  );
  return (
    <>
      <details className="td-controls" open>
        <summary>AI 功能与预算</summary>
        <div className="td-fields">
          {toggle("允许工作台调用模型", c.enabled, (enabled) =>
            patch({ enabled }),
          )}
          <small>
            关闭总开关会暂停全部新调用，保留各项配置。不影响正常 Codex 聊天。
          </small>
          <Meter config={c} guard={guard} />
          <div className="td-grid">
            <label>
              每日预算（Token）
              <input
                type="number"
                min="0"
                max="10000000000"
                value={c.budget || ""}
                placeholder="0 · 不限制"
                onChange={(e) => patch({ budget: Number(e.target.value) })}
              />
            </label>
            <label>
              周期剩余低于（%）
              <input
                type="number"
                min="0"
                max="100"
                value={c.reserve || ""}
                placeholder="0 · 不限制"
                onChange={(e) => patch({ reserve: Number(e.target.value) })}
              />
            </label>
          </div>
          <small>
            0
            表示不限制。达到每日预算，或任一周期剩余低于阈值时，暂停手动和自动调用。启用额度保护且无法核实时也暂停。每日零点重新计数，单次调用结算后可能超出预算。
          </small>
          {(Object.keys(features) as Feature[]).map((k) => {
            const mode = c[k],
              on = typeof mode === "boolean" ? mode : mode !== "off";
            return (
              <div className="td-option" key={k}>
                <div className="row">
                  {toggle(
                    features[k],
                    on,
                    (checked) =>
                      patch({
                        [k]:
                          typeof mode === "boolean"
                            ? checked
                            : checked
                              ? "manual"
                              : "off",
                      }),
                    !c.enabled,
                  )}
                  {typeof mode === "string" && on && (
                    <select
                      className="end"
                      aria-label={features[k] + "触发方式"}
                      disabled={!c.enabled}
                      value={mode}
                      onChange={(e) => patch({ [k]: e.target.value })}
                    >
                      <option value="manual">手动生成</option>
                      <option value="auto">
                        {k === "morning" ? "首开自动" : "返回自动"}
                      </option>
                    </select>
                  )}
                </div>
                <small>{hint[k]}</small>
              </div>
            );
          })}
          <small>
            回顾自动生成会提交任务名、状态及新增的公开回复片段，最多 40
            条。关闭后保留本地状态与原文。
          </small>
          <label>
            离开多久展开回顾
            <select
              value={c.minutes}
              onChange={(e) =>
                patch({
                  minutes: Number(e.target.value) as Controls["minutes"],
                })
              }
            >
              {[15, 30, 60].map((n) => (
                <option key={n} value={n}>
                  {n} 分钟
                </option>
              ))}
            </select>
          </label>
        </div>
      </details>
      <details className="td-controls" open={c.send || undefined}>
        <summary>机器人日报 · {c.send ? c.time : "未启用"}</summary>
        <div className="td-fields">
          {toggle("允许机器人定时私信本人", c.send, (send) =>
            patch({ send }),
          )}
          {c.send && (
            <>
              <label>
                本人 Open ID
                <input
                  required
                  pattern={"ou_[a-zA-Z0-9_\\-]{8,80}"}
                  value={c.recipient}
                  onChange={(e) => patch({ recipient: e.target.value.trim() })}
                  placeholder="ou_…"
                />
              </label>
              <div className="td-grid">
                <label>
                  本地发送时间
                  <input
                    type="time"
                    required
                    value={c.time}
                    onChange={(e) => patch({ time: e.target.value })}
                  />
                </label>
                <label>
                  发送日期
                  <select
                    value={+c.weekdays}
                    onChange={(e) =>
                      patch({ weekdays: e.target.value === "1" })
                    }
                  >
                    <option value="1">周一至周五</option>
                    <option value="0">每天</option>
                  </select>
                </label>
              </div>
              {toggle("包含任务名与状态", c.details, (details) =>
                patch({ details }),
              )}
              <div className="td-meter">
                <b>发送预览 · {c.time}</b>
                <small>关闭、重开、归并、推进及待跟进数量</small>
                <small>
                  {c.details
                    ? c.daily && c.enabled
                      ? "含任务名与 AI 回顾，暂停时回退基础日报"
                      : "含任务名与状态"
                    : "仅发统计数字，跳过模型调用"}
                </small>
              </div>
              <small>
                保存后生效。请确认接收 ID 属于本人。需已配置 lark-cli
                并运行新版菜单栏助手或看板。无新增不发送，离线超过一小时不补发。
              </small>
            </>
          )}
        </div>
      </details>
    </>
  );
}
