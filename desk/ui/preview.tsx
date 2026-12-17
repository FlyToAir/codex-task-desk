import React, { useLayoutEffect, useRef, useState } from "react";
import {
  UserRound,
  Sparkles,
  Link2,
  CircleHelp,
  ArrowUpRight,
  ArrowDown,
  Pin,
  X,
} from "lucide-react";
import { openTicket } from "./client";
import { CopyChatId, CopyText } from "./copy-chat-id";
import { useLivePreview } from "./use-live-preview";
import { displayState, statusSource, type Conversation } from "../model";
import { MemberTabs, memberLabel } from "./side-chats";

function shortLink(value: string) {
  try {
    const url = new URL(value);
    const path = url.hash.startsWith("#/")
      ? url.hash.slice(1).split("?")[0]
      : url.pathname;
    const parts = path.split("/").filter(Boolean);
    const id = parts.reverse().find((part) => /^\d+$/.test(part));
    const tail = id ? "#" + id : parts[0]?.slice(0, 22);
    return url.hostname + (tail ? " · " + tail : "");
  } catch {
    return value;
  }
}

// 只渲染文本与排版，不执行消息中的 HTML 或加载远程资源。
function inline(text: string) {
  const tokens =
    /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s，。；、！？）)\]]+)|`([^`\n]+)`|\*\*([^*\n]+)\*\*/g;
  const result: React.ReactNode[] = [];
  let offset = 0;
  for (const match of text.matchAll(tokens)) {
    const [raw, label, href, bare, code, bold] = match;
    const key = match.index;
    result.push(text.slice(offset, key));
    if (code) result.push(<code key={key}>{code}</code>);
    else if (bold) result.push(<strong key={key}>{bold}</strong>);
    else {
      const address = href || bare;
      const display =
        label && !/^https?:\/\//.test(label) ? label : shortLink(address);
      result.push(<PreviewLink key={key} url={address} label={display} />);
    }
    offset = key + raw.length;
  }
  result.push(text.slice(offset));
  return result;
}

function Message({ text }: { text: string }) {
  const lines = text.trim().split(/\r?\n/);
  let fenced = false;
  const content: React.ReactNode[] = [];
  for (const [i, line] of lines.entries()) {
    if (/^\s*```/.test(line)) {
      fenced = !fenced;
      continue;
    }

    if (content.length) content.push(<br key={"break" + i} />);
    if (fenced) content.push(<code key={i}>{line}</code>);
    else if (/^#{1,6}\s/.test(line))
      content.push(
        <strong key={i}>{inline(line.replace(/^#+\s+/, ""))}</strong>,
      );
    else
      content.push(
        <React.Fragment key={i}>
          {inline(line.replace(/^\s*[-*+]\s+/, "• "))}
        </React.Fragment>,
      );
  }
  return <div className="message-body">{content}</div>;
}

function PreviewLink({ url, label }: { url: string; label: string }) {
  const [failed, setFailed] = useState(false);
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return <>{url}</>;
  }
  if (
    !["https:", "http:"].includes(target.protocol) ||
    target.username ||
    target.password
  )
    return <>{url}</>;
  return (
    <>
      <a
        className="url-label"
        href={target.href}
        title={target.href}
        rel="noopener noreferrer"
        onClick={(e) => {
          e.preventDefault();
          void openTicket(target.href).catch(() => setFailed(true));
        }}
      >
        <Link2 size={13} />
        {label}
      </a>
      {failed && <span role="alert">无法打开，可复制链接：{url}</span>}
    </>
  );
}

export function Peek({
  c,
  memberId,
  name,
  anchor,
  summary,
  pinned,
  panel,
  togglePin,
  dismissPreview,
  cancel,
  leave,
  jump,
}: {
  c: Conversation;
  memberId?: string;
  name: string;
  anchor: DOMRect;
  summary?: string;
  pinned: boolean;
  panel: React.RefObject<HTMLDivElement | null>;
  togglePin: () => void;
  dismissPreview: () => void;
  cancel: () => void;
  leave: () => void;
  jump: (id: string) => void;
}) {
  const [chosen, choose] = useState(memberId);
  const source = statusSource(c);
  const members = [c, ...(c.sides ?? [])];
  const grouped = members.length > 1;
  const current = members.find((item) => item.id === chosen) ?? source;
  const label = memberLabel(members.indexOf(source));
  const state = displayState(c);
  useLayoutEffect(() => {
    const el = panel.current!;
    const pad = 10,
      gap = 9;
    const right = window.innerWidth - anchor.right - pad - gap;
    const left = anchor.left - pad - gap;
    const side = Math.max(right, left) >= 350;
    const width = Math.min(
      640,
      side ? Math.max(right, left) : window.innerWidth - 2 * pad,
    );
    const above = anchor.top - pad - gap,
      below = window.innerHeight - anchor.bottom - pad - gap;
    const beside = side || Math.max(above, below) < (grouped ? 420 : 320);
    el.style.width = width + "px";
    el.style.height =
      Math.min(
        480,
        beside ? window.innerHeight - 2 * pad : Math.max(above, below),
      ) + "px";
    const x = side
      ? right >= left
        ? anchor.right + gap
        : anchor.left - gap - width
      : anchor.left;
    const y = beside
      ? anchor.top - 24
      : below >= above
        ? anchor.bottom + gap
        : anchor.top - gap - el.offsetHeight;
    el.style.left =
      Math.max(pad, Math.min(x, window.innerWidth - pad - width)) + "px";
    el.style.top =
      Math.max(pad, Math.min(y, window.innerHeight - pad - el.offsetHeight)) +
      "px";
  }, [anchor, panel, grouped]);

  return (
    <div
      ref={panel}
      className="peek"
      role="dialog"
      aria-label={"会话预览 " + name}
      data-pinned={pinned}
      data-grouped={grouped}
      onPointerEnter={cancel}
      onPointerLeave={leave}
      onBlur={leave}
      onPointerDown={cancel}
    >
      <div className="preview-head">
        <div className="row">
          <div className="preview-title" title={name}>
            {name}
          </div>
          <button className="flat" aria-pressed={pinned} onClick={togglePin}>
            <Pin size={14} />
            {pinned ? "取消固定" : "固定"}
          </button>
          <button
            className="flat"
            aria-label="关闭预览"
            onClick={dismissPreview}
          >
            <X size={16} />
          </button>
        </div>
        <div className="preview-meta">
          <span>{current.project}</span>
          <time>
            {new Date(current.updated).toLocaleString("zh-CN", {
              month: "2-digit",
              day: "2-digit",
              hour: "2-digit",
              minute: "2-digit",
              hour12: false,
            })}
          </time>
          {grouped && !c.mark ? (
            <button
              className="flat group-source"
              data-state={state}
              title="查看影响整组状态的会话"
              onClick={() => choose(undefined)}
            >
              {state} · 来自{label}
            </button>
          ) : (
            <span data-state={state}>
              {c.mark ? (grouped ? "手动标记整组 · " : "手动 · ") : ""}
              {state}
            </span>
          )}
        </div>
      </div>
      {grouped && (
        <>
          <MemberTabs
            chat={c}
            current={current}
            source={source}
            choose={choose}
          />
          <div className="member-subject" title={current.title}>
            {current === c
              ? name
              : current.title || memberLabel(members.indexOf(current))}
          </div>
        </>
      )}
      <PreviewBody
        key={JSON.stringify([current.id, current.turn])}
        c={current}
        summary={current === c ? summary : undefined}
      />
      <div className="row preview-actions">
        <CopyChatId key={current.id} id={current.id} />
        <button className="primary" onClick={() => jump(current.id)}>
          {current !== c
            ? "打开侧边聊天"
            : grouped
              ? "打开主会话"
              : "打开原会话"}{" "}
          <ArrowUpRight size={14} />
        </button>
      </div>
    </div>
  );
}

function PreviewBody({ c, summary }: { c: Conversation; summary?: string }) {
  const { data, unavailable } = useLivePreview(c);
  const input = data?.input || c.input;
  const reply = data?.reply || c.reply;
  const entries = data?.entries ?? [];
  const running = c.state === "执行中" && !data?.finished;
  const interrupted = data?.interrupted || c.state === "已中断";
  const waiting =
    c.state === "待操作确认" || c.state === "待用户输入" || !!c.question;
  const failure = c.state === "执行失败";
  const [history, setHistory] = useState(c.state === "执行中" || !c.reply);
  const showEntries = history || !reply || waiting || interrupted || failure;
  const feed = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(
    running || waiting || interrupted || failure || !reply,
  );
  const [missed, setMissed] = useState(0);
  const unreadRows = useRef(new Set<string>());
  const tail = entries.at(-1);
  const last = useRef({ id: "", text: "", count: 0, reply: "", question: "" });
  const hasUpdates = running || waiting;
  const showControl = hasUpdates || missed > 0;
  function follow(value: boolean) {
    setFollowing(value);
    if (value) {
      unreadRows.current.clear();
      setMissed(0);
      const el = feed.current;
      if (el) el.scrollTop = el.scrollHeight;
    }
  }

  useLayoutEffect(() => {
    const el = feed.current!;
    const prev = last.current;
    const next = {
      id: tail?.id ?? "",
      text: tail?.text ?? "",
      count: tail?.count ?? 1,
      reply,
      question: c.question,
    };
    last.current = next;
    if (following) {
      el.scrollTop = el.scrollHeight;
      return;
    }
    if (!prev.id && !prev.reply && !prev.question && !running) return;
    const previousIndex = entries.findIndex((e) => e.id === prev.id);
    // Count messages, not streaming fragments or repeated refreshes.
    const unseen = unreadRows.current;
    if (showEntries) {
      if (next.id !== prev.id) {
        for (const row of entries.slice(previousIndex + 1)) unseen.add(row.id);
      } else if (
        next.id &&
        (next.text !== prev.text || next.count !== prev.count)
      ) {
        unseen.add(next.id);
      }
    }
    if (reply && prev.reply !== reply) unseen.add("final");
    if (c.question && prev.question !== c.question) unseen.add("question");
    setMissed(unseen.size);
  }, [data, reply, c.question, following, showEntries, running, input]);

  const heading = waiting
    ? c.state === "待操作确认"
      ? "等待操作确认"
      : "等待你回复"
    : failure
      ? "执行失败"
      : interrupted
        ? "已中断"
        : running
          ? "Codex 执行进展"
          : "Codex 回复";
  const Icon = waiting ? CircleHelp : Sparkles;
  const copy =
    c.question ||
    reply ||
    entries
      .filter((e) => e.kind === "message")
      .map((e) => e.text)
      .join("\n\n");
  return (
    <>
      <div className="user-turn">
        <div className="speaker">
          <UserRound size={14} />
          我的提问
        </div>
        <Message key={input} text={input || "暂无最近输入"} />
      </div>
      <div className="assistant-turn">
        <div className="speaker">
          <Icon size={14} />
          {heading}
          <div className="progress-controls">
            {showControl && (
              <button
                className="flat follow"
                type="button"
                aria-pressed={following}
                title={following ? "暂停自动跟随" : "跟随最新输出"}
                onClick={() => follow(!following)}
              >
                {following ? "自动跟随" : "跟随已暂停"}
              </button>
            )}
            {copy && (
              <CopyText
                key={reply ? "reply" : "updates"}
                value={copy}
                label={reply || c.question ? "回复" : "进展"}
              />
            )}
          </div>
        </div>
        <div className="progress-viewport">
          <div
            className="messages"
            ref={feed}
            role="region"
            aria-label="本轮输出"
            tabIndex={0}
            onScroll={(event) => {
              const el = event.currentTarget;
              const bottom =
                el.scrollHeight - el.scrollTop - el.clientHeight < 5;
              if (bottom !== following) follow(bottom);
            }}
            onPointerUp={() => {
              if (window.getSelection()?.toString()) follow(false);
            }}
          >
            {summary && !running && (
              <div className="thread-progress">{summary}</div>
            )}
            {entries.length > 0 &&
              reply &&
              !hasUpdates &&
              !interrupted &&
              !failure && (
                <button
                  className="flat progress-history"
                  aria-expanded={history}
                  onClick={() => {
                    setHistory(!history);
                    setFollowing(false);
                    unreadRows.current.clear();
                    setMissed(0);
                    if (feed.current) feed.current.scrollTop = 0;
                  }}
                >
                  {history ? "收起执行进展" : "查看本轮执行进展"} ·{" "}
                  {entries.length}
                </button>
              )}
            {showEntries &&
              entries.map((entry) => (
                <div
                  key={entry.id}
                  className="progress-line"
                  data-kind={entry.kind}
                >
                  <time dateTime={entry.at || undefined}>
                    {entry.at
                      ? new Date(entry.at).toLocaleTimeString("zh-CN", {
                          hour12: false,
                        })
                      : "实时"}
                  </time>
                  <span className="progress-dot" aria-hidden />
                  {entry.kind === "message" ? (
                    <Message text={entry.text} />
                  ) : (
                    <span>
                      {entry.text}
                      {entry.count ? " × " + entry.count : ""}
                    </span>
                  )}
                </div>
              ))}
            {reply && (
              <div className="progress-final">
                {showEntries && entries.length > 0 && <small>最终回复</small>}
                <Message text={reply} />
              </div>
            )}
            {waiting && (
              <div className="progress-notice">
                <Message
                  text={
                    c.question ||
                    (c.state === "待操作确认"
                      ? "请在原会话确认待处理的操作。"
                      : "请在原会话回复 Codex。")
                  }
                />
              </div>
            )}
            {(failure || interrupted) && (
              <div className="progress-notice">
                {failure
                  ? "执行失败，请在原会话查看错误详情。"
                  : "本轮已中断。"}
              </div>
            )}
            {running && unavailable && <small>进展暂未同步，正在重试…</small>}
            {!entries.length &&
              !reply &&
              !waiting &&
              !failure &&
              !interrupted &&
              (!running || !unavailable) && (
                <small>
                  {running ? "正在执行，等待首条公开进展…" : "本轮暂无可读回复"}
                </small>
              )}
          </div>
          {!following && showControl && (
            <button
              className="jump-latest"
              type="button"
              onClick={() => follow(true)}
            >
              <ArrowDown size={14} />
              {missed ? missed + " 条新输出 · " : ""}回到最新
            </button>
          )}
        </div>
      </div>
    </>
  );
}
