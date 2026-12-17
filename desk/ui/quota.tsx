import React, {
  useState,
  useEffect,
  useMemo,
  useRef,
  useLayoutEffect,
} from "react";
import {
  ChartColumn,
  Gauge,
  ChevronDown,
  ChevronRight,
  Pin,
  X,
  RefreshCw,
  Info,
  MessageSquare,
} from "lucide-react";
import { call } from "./client";
import { usePreview } from "./use-preview";
import { rows, type Item } from "./quota-data";
import type { Task } from "../model";
import {
  advice,
  idleText,
  hit,
  sum,
  total,
  week,
  type QuotaReport,
  type SessionUsage,
  type Snapshot,
} from "../quota";
import "./quota.css";

const exact = (n: number | null) =>
  n === null ? "—" : n.toLocaleString("en-US");
const fmt = (n: number | null) =>
  n === null
    ? "—"
    : n >= 1e9
      ? +(n / 1e9).toFixed(2) + "B"
      : n >= 1e6
        ? +(n / 1e6).toFixed(2) + "M"
        : n >= 1000
          ? +(n / 1000).toFixed(1) + "K"
          : String(n);
const pct = (n: number | null) =>
  n === null ? "—" : +(n * 100).toFixed(1) + "%";
const date = (ms: number) =>
  new Date(ms).toLocaleDateString("zh-CN", {
    month: "numeric",
    day: "numeric",
  });
const time = (ms: number) =>
  date(ms) +
  " " +
  new Date(ms).toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
const label = (minutes: number) =>
  minutes === 10080
    ? "周额度"
    : minutes === 1440
      ? "日额度"
      : minutes % 60 === 0
        ? minutes / 60 + " 小时额度"
        : minutes + " 分钟额度";
const recommendation = (member: SessionUsage, data: QuotaReport) =>
  advice(member, data).action;
const caption = (a: ReturnType<typeof recommendation>) =>
  a === "summary"
    ? "建议摘要续聊"
    : a === "continue"
      ? "建议原会话继续"
      : "数据不足";
function Switch({
  names,
  active,
  set,
}: {
  names: string[];
  active: number;
  set: (i: number) => void;
}) {
  return (
    <div className="qs">
      {names.map((name, i) => (
        <button
          type="button"
          key={name}
          aria-pressed={active === i}
          onClick={() => set(i)}
        >
          {name}
        </button>
      ))}
    </div>
  );
}
function amounts(sessions: SessionUsage[], day: number) {
  const count = (side: boolean) =>
    sessions
      .filter((m) => !!m.parent === side)
      .reduce((n, m) => n + total(day < 0 ? sum(m.days) : m.days[day]), 0);
  const main = count(false),
    side = count(true);
  return { main, side, n: main + side };
}
function windows(snapshot: Snapshot | null) {
  return (
    snapshot?.windows.map((w) => ({
      ...w,
      remaining: Math.max(0, 100 - w.used),
    })) ?? []
  );
}
function Overview({
  data,
  day,
  choose,
}: {
  data: QuotaReport;
  day: number;
  choose: (i: number) => void;
}) {
  const [metric, set] = useState(0);
  const last = data.live ?? data.snapshots.filter(Boolean).at(-1) ?? null;
  const limits = windows(last);
  const days = data.dates.map((_, i) => amounts(data.sessions, i));
  const peak = Math.max(1, ...days.map((x) => x.n));
  const a = amounts(data.sessions, day);
  const durations = [
    ...new Set(data.snapshots.flatMap((x) => windows(x).map((w) => w.minutes))),
  ].sort((a, b) => a - b);
  const dates = data.dates.map((d, i) => (i === 6 ? "今天" : date(d)));
  const snap = day < 0 ? last : data.snapshots[day];
  return (
    <div className="q-overview">
      <div className="q-card q-account">
        <h2>
          <Gauge size={17} />
          账号剩余额度{" "}
          {last?.plan && (
            <small className="q-plan">{last.plan.toUpperCase()}</small>
          )}
        </h2>
        {!limits.length ? (
          <p className="hint">暂未取得账号额度</p>
        ) : (
          limits.map((w, i) => {
            const expired = w.reset !== null && w.reset <= Date.now();
            return (
              <div key={w.minutes} className={"q-limit tone" + i}>
                <div>
                  {label(w.minutes)}
                  <strong>{expired ? "待同步" : pct(w.remaining / 100)}</strong>
                </div>
                {!expired && (
                  <div className="q-meter">
                    <i style={{ width: w.remaining + "%" }} />
                  </div>
                )}
                <small>
                  {expired
                    ? "上次记录已过期"
                    : "已用 " +
                      pct(w.used / 100) +
                      (w.reset ? " · " + time(w.reset) + " 重置" : "")}
                </small>
              </div>
            );
          })
        )}
        {last && (
          <small>
            {data.live ? "账号同步" : "最近日志快照"} · {time(last.at)}
          </small>
        )}
      </div>
      <div className="q-card q-trend">
        <div className="q-line">
          <h2>
            <ChartColumn size={16} />近 7 天
          </h2>
          <Switch
            names={["Token 用量", "额度快照"]}
            active={metric}
            set={set}
          />
        </div>
        <div className="q-line q-summary">
          {metric === 0 ? (
            <>
              <b>
                {fmt(a.n)} <small>Token</small>
              </b>
              <span className="tone0">主会话 {fmt(a.main)}</span>
              <span className="tone1">侧聊 {fmt(a.side)}</span>
            </>
          ) : (
            <>
              <small>{day < 0 ? "最新" : dates[day]}剩余</small>
              {!snap && <small>无快照</small>}
              {windows(snap).map((w) => (
                <span
                  key={w.minutes}
                  className={"tone" + durations.indexOf(w.minutes)}
                >
                  {label(w.minutes)} {pct(w.remaining / 100)}
                </span>
              ))}
            </>
          )}
        </div>
        <div className="q-plot">
          {days.map((d, i) => {
            const values = windows(data.snapshots[i]);
            const hint = metric
              ? values
                  .map(
                    (w) => label(w.minutes) + "剩余 " + pct(w.remaining / 100),
                  )
                  .join("，") || "无快照"
              : "主会话 " + exact(d.main) + "，侧聊 " + exact(d.side);
            return (
              <button
                key={i}
                title={hint}
                aria-label={dates[i] + " " + hint}
                aria-pressed={day === i}
                onClick={() => choose(day === i ? -1 : i)}
              >
                {!metric && <span>{fmt(d.n)}</span>}
                <span className="q-pole">
                  {metric ? (
                    values.length ? (
                      values.map((w) => (
                        <i
                          className={"tone" + durations.indexOf(w.minutes)}
                          key={w.minutes}
                          style={{ height: w.remaining + "%" }}
                        />
                      ))
                    ) : (
                      "—"
                    )
                  ) : (
                    <span style={{ height: (d.n / peak) * 100 + "%" }}>
                      <i className="tone0" style={{ flex: d.main }} />
                      <i className="tone1" style={{ flex: d.side }} />
                    </span>
                  )}
                </span>
                <span>{dates[i]}</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
function Value({ name, value }: { name: string; value: React.ReactNode }) {
  return (
    <div className="q-kv">
      <span>{name}</span>
      <b>{value}</b>
    </div>
  );
}
function Reasons({
  member,
  data,
}: {
  member: SessionUsage;
  data: QuotaReport;
}) {
  const r = advice(member, data);
  return (
    <>
      <strong className="q-verdict">{caption(r.action)}</strong>
      <p>{r.reason}</p>
      {r.risk && (
        <>
          <Value name="距上次调用" value={idleText(r.risk.idle)} />
          <small>
            {r.risk.bucket}间隔 ·{" "}
            {r.risk.sample && r.risk.sample.count >= 8 ? (
              <>
                {r.risk.matched ? "同模型" : "跨模型"}历史样本中，
                {r.risk.sample.count} 次续聊有 {r.risk.sample.cold}{" "}
                次首次调用的缓存命中低于 10%。历史频率仅供参考。
              </>
            ) : (
              "同类样本不足 8 条，未按历史失效频率判断。"
            )}
          </small>
        </>
      )}
      <Value name="当前轮数" value={member.turns} />
      {!!member.starts?.length && (
        <Value
          name={"近 " + member.starts.length + " 轮首次调用命中"}
          value={pct(r.firstHit)}
        />
      )}
      <Value name="近 3 次加权缓存命中" value={pct(r.weighted)} />
      <Value name="最近一次缓存命中" value={pct(r.latest)} />
      <Value name="原会话参考输入" value={exact(r.baseline)} />
      <Value
        name="生成摘要 + 首次输入"
        value={exact(data.summary) + " + " + exact(data.first)}
      />
      <Value name="摘要方案预计合计" value={exact(r.candidate)} />
      <small>
        按最新调用估算，不含下次回复。
        {member.parent ? "侧聊仅作分析，当前仅主会话支持摘要续聊。" : ""}
      </small>
    </>
  );
}
function Numbers({ item, day }: { item: Item; day: number }) {
  const a = amounts(item.members, day),
    x = item.spend;
  return (
    <>
      {!item.member && (
        <>
          <Value name="主会话" value={exact(a.main)} />
          <Value name="侧聊" value={exact(a.side)} />
        </>
      )}
      <Value
        name="未缓存输入"
        value={exact(x.cached === null ? null : x.input - x.cached)}
      />
      <Value name="缓存输入" value={exact(x.cached)} />
      <Value name="输出" value={exact(x.output)} />
      <Value name="Token 合计" value={exact(total(x))} />
      <Value name="缓存命中率" value={pct(hit(x))} />
    </>
  );
}
type Preview = ReturnType<typeof usePreview>;
function Pop({
  preview,
  item,
  data,
  day,
}: {
  preview: Preview;
  item: Item;
  data: QuotaReport;
  day: number;
}) {
  const { panel, peek, cancel, leave, dismissPreview, togglePin } = preview;
  const isAdvice = peek?.name === "advice";
  useLayoutEffect(() => {
    const node = panel.current;
    if (!node || !peek) return;
    const pos = peek.anchor,
      w = node.offsetWidth,
      h = node.offsetHeight;
    node.style.left =
      Math.max(
        7,
        Math.min(innerWidth - w - 8, pos.left + (pos.width - w) / 2),
      ) + "px";
    node.style.top =
      Math.max(
        7,
        pos.top >= h + 12
          ? pos.top - h - 5
          : Math.min(innerHeight - h - 8, pos.bottom + 5),
      ) + "px";
  }, [peek, panel, item]);
  const count = (a: "summary" | "continue" | null) =>
    item.members.filter((m) => recommendation(m, data) === a).length;
  return (
    <div
      ref={panel}
      role="dialog"
      aria-label={item.name}
      className="q-pop"
      onPointerEnter={cancel}
      onPointerLeave={leave}
    >
      <div className="q-line">
        <strong>{item.name}</strong>
        <button
          className="flat"
          onClick={togglePin}
          aria-pressed={peek?.pinned}
        >
          <Pin size={14} />
          {peek?.pinned ? "已固定" : "固定"}
        </button>
        <button className="flat" aria-label="关闭浮窗" onClick={dismissPreview}>
          <X size={15} />
        </button>
      </div>
      <small>
        {item.context} ·{" "}
        {isAdvice ? "本地规则" : day < 0 ? "近 7 天" : date(data.dates[day])}
      </small>
      {!isAdvice ? (
        <Numbers item={item} day={day} />
      ) : item.member ? (
        <Reasons member={item.member} data={data} />
      ) : (
        <>
          {(["summary", "continue", null] as const).map((a) => (
            <Value key={String(a)} name={caption(a)} value={count(a) + " 条"} />
          ))}
          <small>展开后查看每条会话的判断依据。</small>
        </>
      )}
    </div>
  );
}

function Details({
  tasks,
  data,
  day,
  reset,
}: {
  tasks: Task[];
  data: QuotaReport;
  day: number;
  reset: () => void;
}) {
  const [mode, setMode] = useState(0);
  const tree = useMemo(
    () => rows(tasks, data.sessions, day),
    [tasks, data, day],
  );
  const list = mode ? tree.groups : tree.taskRows;
  const first = list[0];
  const [expanded, setExpanded] = useState(
    () =>
      new Set(
        [
          first?.key,
          first?.children.find((g) => g.children.length)?.key,
        ].filter((k): k is string => !!k),
      ),
  );
  const preview = usePreview();
  const { peek, dismissPreview, hover, leave, pin } = preview;
  useEffect(() => {
    dismissPreview();
  }, [day]);
  const visible: Item[] = [];
  const visit = (item: Item) => {
    visible.push(item);
    if (expanded.has(item.key)) item.children.forEach(visit);
  };
  list.forEach(visit);
  const current = visible.find((r) => r.key === peek?.id);
  const opened = visible.some((r) => r.children.length && expanded.has(r.key));
  function trigger(r: Item, name: "numbers" | "advice") {
    const target = (row: HTMLElement) => ({ id: r.key, name, row });
    return {
      "aria-label":
        r.name +
        " · " +
        (name === "numbers" ? exact(total(r.spend)) + " Token" : "续聊建议"),
      "aria-haspopup": "dialog" as const,
      onPointerEnter: (e: React.PointerEvent<HTMLButtonElement>) =>
        hover(target(e.currentTarget), e),
      onPointerLeave: leave,
      onClick: (e: React.MouseEvent<HTMLButtonElement>) =>
        pin(target(e.currentTarget)),
    };
  }
  function itemRow(r: Item) {
    const x = r.spend,
      m = r.member,
      open = expanded.has(r.key),
      foldable = !!r.children.length;
    const action = m ? recommendation(m, data) : null;
    const n = m
      ? 0
      : r.members.filter((c) => recommendation(c, data) === "summary").length;
    const known = m
      ? 0
      : r.members.filter((c) => recommendation(c, data)).length;
    return (
      <div
        key={r.key}
        className={"q-entry q-" + r.level + (current === r ? " highlight" : "")}
      >
        {foldable ? (
          <button
            className="q-name"
            aria-expanded={open}
            onClick={() => {
              dismissPreview();
              const next = new Set(expanded);
              if (open) next.delete(r.key);
              else next.add(r.key);
              setExpanded(next);
            }}
          >
            {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            <span>{r.name}</span>
            <small>
              {r.level === "task"
                ? r.children.length + " 组"
                : r.members.filter((c) => c.parent).length + " 条侧聊"}
            </small>
          </button>
        ) : (
          <button className="q-name" {...trigger(r, "numbers")}>
            {r.role ? (
              <small className={m?.parent ? "side" : ""}>{r.role}</small>
            ) : (
              <MessageSquare size={14} />
            )}
            <span>{r.name}</span>
          </button>
        )}
        <button className="q-nums" {...trigger(r, "numbers")}>
          <b>
            <em>合计 </em>
            {fmt(total(x))}
          </b>
          <span className="q-normal">
            {fmt(x.cached === null ? null : x.input - x.cached)}
          </span>
          <span className="q-cache">{fmt(x.cached)}</span>
          <span className="q-output">
            <em>输出 </em>
            {fmt(x.output)}
          </span>
          <span>
            <em>命中 </em>
            {pct(hit(x))}
          </span>
          <span className="q-round">
            {m ? m.turns : "—"}
            {m && <em> 轮</em>}
          </span>
        </button>
        <button className="q-rec" {...trigger(r, "advice")}>
          {m ? (
            <span className={"pill-" + action}>{caption(action)}</span>
          ) : (
            <small>
              {n
                ? n + " 条建议摘要续聊"
                : known === r.members.length
                  ? "建议原会话继续"
                  : "查看建议"}
            </small>
          )}
        </button>
      </div>
    );
  }
  const counts = amounts(data.sessions, day);
  return (
    <div className="q-card q-list">
      <div className="q-line q-tools">
        <h2>用量明细</h2>
        {day < 0 ? (
          <small>近 7 天</small>
        ) : (
          <button className="flat" onClick={reset}>
            {date(data.dates[day])}
            <X size={12} />
          </button>
        )}
        <small className="q-tip">悬浮查看细节 · 点击固定</small>
        <button
          className="flat q-all"
          onClick={() => {
            dismissPreview();
            setExpanded(
              new Set(
                opened
                  ? []
                  : list.flatMap((t) => [
                      t.key,
                      ...t.children.map((g) => g.key),
                    ]),
              ),
            );
          }}
        >
          {opened ? "全部收起" : "全部展开"}
        </button>
        <Switch
          names={["按任务", "按会话"]}
          active={mode}
          set={(i) => {
            dismissPreview();
            setMode(i);
            setExpanded(new Set());
          }}
        />
      </div>
      <div className="q-entry q-head">
        <span>{mode ? "会话" : "任务 / 会话"}</span>
        <div className="q-nums">
          <span>Token 合计</span>
          <span className="q-normal">未缓存输入</span>
          <span className="q-cache">缓存输入</span>
          <span className="q-output">输出</span>
          <span>缓存命中</span>
          <span className="q-round">轮数</span>
        </div>
        <span>续聊建议</span>
      </div>
      {visible.map(itemRow)}
      {!visible.length && (
        <p className="hint">所选时段没有可统计的会话记录。</p>
      )}
      <div className="q-line q-foot">
        <span className="tone0">主会话 {exact(counts.main)}</span>
        <span className="tone1">侧聊 {exact(counts.side)}</span>
        <b>去重合计 {exact(counts.n)} Token</b>
      </div>
      {current && (
        <Pop item={current} day={day} data={data} preview={preview} />
      )}
    </div>
  );
}
export function QuotaView({ tasks }: { tasks: Task[] }) {
  const [data, set] = useState<QuotaReport>(),
    [error, warn] = useState(""),
    [day, choose] = useState(-1),
    [help, show] = useState(false),
    [loading, load] = useState(true);
  const [revision, refresh] = useState(0);
  useEffect(() => {
    let active = true,
      running = false;
    async function read() {
      if (running) return;
      running = true;
      load(true);
      try {
        const result = await call<{ quota?: QuotaReport; quotaError?: string }>(
          "usage",
          { from: week()[0], mode: "all" },
        );
        if (!active) return;
        if (!result.quota)
          throw Error(result.quotaError || "统计版本已变化，请刷新工作台。");
        set(result.quota);
        warn("");
      } catch (e) {
        if (active) warn(e instanceof Error ? e.message : "无法读取用量");
      } finally {
        running = false;
        if (active) load(false);
      }
    }
    void read();
    const refreshVisible = () => {
      if (!document.hidden) void read();
    };
    const timer = setInterval(refreshVisible, 60000);
    document.addEventListener("visibilitychange", refreshVisible);
    return () => {
      active = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshVisible);
    };
  }, [revision]);
  const first = useRef<number>(0);
  useEffect(() => {
    if (data && data.dates[0] !== first.current) {
      first.current = data.dates[0];
      choose(-1);
    }
  }, [data]);
  return (
    <div className="quota">
      <div className="q-line q-controls">
        <span>
          {data?.missing
            ? data.missing + " 条日志不完整，合计仅含可读记录"
            : loading
              ? "正在读取本机会话用量…"
              : ""}
        </span>
        <button
          className="flat"
          aria-expanded={help}
          onClick={() => show(!help)}
        >
          <Info size={14} />
          统计口径
        </button>
        <button
          className="flat"
          disabled={loading}
          onClick={() => refresh((x) => x + 1)}
        >
          <RefreshCw size={14} />
          刷新用量
        </button>
      </div>
      {help && (
        <div className="q-card q-info">
          <p>
            账号额度按 Codex
            返回的窗口展示。历史快照取当日本机任务会话日志中的最后记录，缺失的日期显示为
            —。Token 不能直接换算为订阅额度。
          </p>
          <p>
            统计本地近七个自然日内任务关联的主会话和侧聊。输入包含缓存，输出包含推理。同一会话关联多个任务时各任务均展示，全局和按会话统计按
            ID 去重。
          </p>
          <p>
            轮数和建议不随日期变化。本地规则按最近三次输入中位数与末次输入中较小值估算，长会话结合空闲时长、近五轮首次调用命中、相似间隔的历史失效频率和上下文占用判断。同模型样本不足
            8
            条时参考跨模型记录。摘要成本始终计入本机快速摘要总量和摘要续聊首次输入的历史中位数，各需至少三条样本。仅作建议，不调用模型。
          </p>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {data && (
        <>
          <Overview data={data} day={day} choose={choose} />
          <Details
            tasks={tasks}
            data={data}
            day={day}
            reset={() => choose(-1)}
          />
        </>
      )}
    </div>
  );
}
