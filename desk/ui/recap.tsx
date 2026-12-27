import React, { useState, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import {
  Sparkles,
  Sunrise,
  History,
  ChevronDown,
  ChevronUp,
  CircleAlert,
} from "lucide-react";
import { call } from "./client";
import { briefText, urgent, type Recap, type RecapItem } from "../recap";
import { allows, defaults, type Controls } from "../controls";

export function Review({
  slot,
  config = defaults,
  paused,
  open,
  usage,
}: {
  slot: HTMLDivElement;
  config?: Controls;
  paused?: string;
  open: (root: string, id: string) => void;
  usage: () => void;
}) {
  const [v, set] = useState<Recap>(),
    [error, warn] = useState(""),
    [selected, pick] = useState<string[]>(),
    [ai, mode] = useState(false),
    [expanded, expand] = useState<boolean>(),
    [all, more] = useState(false),
    [source, preview] = useState(false);
  const serial = useRef(0);
  async function request(action: string) {
    const seq = ++serial.current;
    try {
      const next = await call<Recap>("recap", {
        action,
        at: v?.at,
        ...(action === "generate" ? { keys: selected } : {}),
      });
      if (seq !== serial.current) return;
      warn("");
      set(next);
      if (action === "visit") {
        pick(undefined);
        mode(next.items.some((x) => x.summary !== undefined));
        expand(undefined);
        more(false);
      }
      if (action === "poll" && !next.running && !next.error) mode(true);
      if (action === "generate") {
        pick(undefined);
        if (!next.running && !next.error) mode(true);
      }
    } catch (e) {
      if (seq === serial.current)
        warn(e instanceof Error ? e.message : "回顾加载失败");
    }
  }
  useEffect(() => {
    let visible = false,
      intersecting = false;
    const visit = () => {
      if (!document.hidden && intersecting && !visible) {
        visible = true;
        void request("visit");
      }
    };
    const leave = () => {
      if (visible) {
        visible = false;
        void call("recap", { action: "leave" }).catch(() => {});
      }
    };
    const change = () => (document.hidden || !intersecting ? leave() : visit());
    const observer = new IntersectionObserver(([entry]) => {
      intersecting = !!entry?.isIntersecting;
      change();
    });
    observer.observe(document.documentElement);
    document.addEventListener("visibilitychange", change);
    window.addEventListener("pagehide", leave);
    window.addEventListener("pageshow", visit);
    visit();
    return () => {
      observer.disconnect();
      leave();
      serial.current++;
      document.removeEventListener("visibilitychange", change);
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("pageshow", visit);
    };
  }, []);
  useEffect(() => {
    if (!v?.running) return;
    const timer = setTimeout(() => void request("poll"), 1200);
    return () => clearTimeout(timer);
  }, [v, error]);
  if (!v || (!v.items.length && !v.yesterday && !v.late))
    return error ? (
      <small>
        {error} <button onClick={() => void request("visit")}>重试</button>
      </small>
    ) : null;
  const groups = new Map<string, RecapItem[]>();
  for (const x of v.items) {
    const list = groups.get(x.task) ?? [];
    list.push(x);
    groups.set(x.task, list);
  }
  const important = v.items.filter(urgent);
  const isOpen = expanded ?? !(v.compact || v.seen);
  const attention = !v.seen && important.length > 0;
  const caption = groups.size ? "回看变化" : "昨日回顾";
  const trigger = createPortal(
    <button
      type="button"
      className="td-review-toggle"
      aria-expanded={isOpen}
      aria-controls="td-review-panel"
      onClick={() => expand(!isOpen)}
    >
      <History size={16} aria-hidden="true" />
      {caption}
      {groups.size > 0 && (
        <span className="td-review-count" aria-label={groups.size + " 项变化"}>
          {groups.size}
        </span>
      )}
      {attention && (
        <span className="td-review-urgent">
          <CircleAlert size={14} aria-hidden="true" />
          {important.length} 条待处理
        </span>
      )}
      {isOpen ? (
        <ChevronUp size={15} aria-hidden="true" />
      ) : (
        <ChevronDown size={15} aria-hidden="true" />
      )}
    </button>,
    slot,
  );
  if (!isOpen)
    return (
      <>
        {trigger}
        <div id="td-review-panel" hidden />
      </>
    );
  const can = allows(config, v.kind, true) && !paused;
  const pending = v.items.filter((x) => x.text && !x.summary);
  const generated = v.items.some((x) => x.summary);
  function entry(x: RecapItem) {
    return (
      <div className="td-item" key={x.key}>
        <div className="row">
          <strong>{x.title}</strong>
          <small>
            {x.state} · {x.name}
          </small>
          <button className="flat end" onClick={() => open(x.root, x.thread)}>
            回到会话 ›
          </button>
        </div>
        <p>
          {ai && x.summary
            ? "✧ " + x.summary
            : x.text
              ? (ai ? "原文 · " : "") +
                x.text.slice(0, 96) +
                (x.text.length > 96 ? "…" : "")
              : "暂无本轮公开回复"}
        </p>
        {x.text && (
          <details>
            <summary>核对原文 · {new Date(x.at).toLocaleString()}</summary>
            <p>{x.text}</p>
          </details>
        )}
      </div>
    );
  }
  const panel = (
    <section id="td-review-panel" className="td-recap" aria-label="工作回顾">
      <header>
        <div className="row">
          {v.kind === "morning" ? <Sunrise size={18} /> : <History size={18} />}
          <b>
            {v.kind === "morning" ? "今日首次打开" : "离开期间"} · {groups.size}{" "}
            项变化
          </b>
          <small>
            {important.length} 条确认或异常 · 截至{" "}
            {new Date(v.at).toLocaleTimeString()}
          </small>
        </div>
        <div className="row">
          {generated && (
            <>
              <button aria-pressed={!ai} onClick={() => mode(false)}>
                本地原文
              </button>
              <button aria-pressed={ai} onClick={() => mode(true)}>
                AI 总结
              </button>
            </>
          )}
          {can && pending.length > 0 && !selected && !v.running && (
            <button
              onClick={() => {
                preview(false);
                pick(
                  pending
                    .filter((x) => !x.omitted)
                    .slice(0, 40)
                    .map((x) => x.key),
                );
              }}
            >
              <Sparkles size={14} />
              {generated ? "补充总结" : "生成 AI 总结"}
            </button>
          )}
        </div>
      </header>
      {v.yesterday && (
        <details
          open={!v.delivery?.startsWith("已发送")}
          onToggle={(e) => {
            if (e.currentTarget.open)
              void call("recap", { action: "readDaily", at: v.at }).catch(
                () => {},
              );
          }}
        >
          <summary>补看昨日 · {v.delivery}</summary>
          <p className="td-brief">{briefText(v.yesterday, true)}</p>
        </details>
      )}
      {v.late && (
        <div>
          <b>日报截止后</b>
          <p className="td-brief">
            {briefText({ ...v.late, follow: [] }, true)
              .split("\n")
              .filter((_, i) => i > 2)
              .join("\n")}
          </p>
        </div>
      )}
      {selected && can && (
        <div className="td-fields">
          <strong>选择要总结的公开片段 · 最多 40 条</strong>
          {pending.map((x) => (
            <div key={x.key}>
              <label className="check">
                <input
                  type="checkbox"
                  checked={selected.includes(x.key)}
                  disabled={!selected.includes(x.key) && selected.length >= 40}
                  onChange={(e) =>
                    pick(
                      e.target.checked
                        ? [...selected, x.key]
                        : selected.filter((k) => k !== x.key),
                    )
                  }
                />
                {x.title} · {x.state} · {x.name}
              </label>
              {source && <p className="td-brief">{x.text}</p>}
            </div>
          ))}
          <small>
            将提交所选任务名、状态与本轮公开消息片段。调用模型消耗额度。
          </small>
          <div className="row">
            <button onClick={() => preview(!source)}>
              {source ? "收起原文" : "展开候选原文"}
            </button>
            <button className="end" onClick={() => pick(undefined)}>
              取消
            </button>
            <button
              className="primary"
              disabled={!selected.length}
              onClick={() => void request("generate")}
            >
              确认生成 · {selected.length} 条
            </button>
          </div>
        </div>
      )}
      {v.running && (
        <div className="row" role="status">
          正在生成，仍可查看原文
          <button onClick={() => void request("cancel")}>停止生成</button>
        </div>
      )}
      {(error || v.error) && (
        <div className="warn">
          {error || v.error}
          {error && (
            <button onClick={() => void request("visit")}>刷新回顾</button>
          )}
        </div>
      )}
      <div>
        {[...groups].slice(0, all ? undefined : 3).map(([id, list]) => (
          <React.Fragment key={id}>
            {entry(list[0])}
            {list.length > 1 && (
              <details>
                <summary>另 {list.length - 1} 条会话</summary>
                {list.slice(1).map(entry)}
              </details>
            )}
          </React.Fragment>
        ))}
        {groups.size > 3 && (
          <button className="flat" onClick={() => more(!all)}>
            {all ? "收起" : "查看全部 " + groups.size + " 项"}
          </button>
        )}
      </div>
      <footer>
        <small>
          {ai && generated ? "AI 改写 · 可核对原文" : "本地统计与原文"} ·
          不改变未读状态
        </small>
        {generated && (
          <button className="flat" onClick={usage}>
            AI 用量
          </button>
        )}
        <button
          className="end"
          disabled={v.running}
          onClick={() => {
            slot.querySelector("button")?.focus({ preventScroll: true });
            expand(false);
            pick(undefined);
            void request("seen");
          }}
        >
          看过了
        </button>
      </footer>
    </section>
  );
  return (
    <>
      {trigger}
      {panel}
    </>
  );
}
