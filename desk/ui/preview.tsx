import React, { useLayoutEffect, useRef } from "react";
import { UserRound, Sparkles, Link2, CircleHelp } from "lucide-react";
import type { Conversation } from "../model";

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
function inline(text: string, compact: boolean) {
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
      result.push(
        <span className="url-label" key={key} title={address}>
          <Link2 size={13} />
          {compact
            ? display
            : label && label !== href
              ? label + " · " + address
              : address}
        </span>,
      );
    }
    offset = key + raw.length;
  }
  result.push(text.slice(offset));
  return result;
}

function Message({ text, compact }: { text: string; compact: boolean }) {
  const lines = text.trim().split(/\r?\n/);
  let fenced = false;
  const content: React.ReactNode[] = [];
  for (const [i, line] of lines.entries()) {
    if (/^\s*```/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (!line.trim() && compact) continue;
    if (content.length) content.push(<br key={"break" + i} />);
    if (fenced) content.push(<code key={i}>{line}</code>);
    else if (/^#{1,6}\s/.test(line))
      content.push(
        <strong key={i}>{inline(line.replace(/^#+\s+/, ""), compact)}</strong>,
      );
    else
      content.push(
        <React.Fragment key={i}>
          {inline(line.replace(/^\s*[-*+]\s+/, "• "), compact)}
        </React.Fragment>,
      );
  }
  return <div className="message-body">{content}</div>;
}

export function Preview({
  c,
  compact = false,
  summary,
}: {
  c: Conversation;
  compact?: boolean;
  summary?: string;
}) {
  const date = new Date(c.updated);
  const time = date.toLocaleString("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const Icon = c.question ? CircleHelp : Sparkles;
  return (
    <div className="messages">
      <div className="preview-head">
        <div className="preview-title">{c.title}</div>
        <div className="preview-meta">
          <span>{c.project}</span>
          <time>{time}</time>
          <span data-state={c.state}>{c.state}</span>
        </div>
      </div>
      {summary && <div className="thread-progress">{summary}</div>}
      <div className="turn user-turn">
        <div className="speaker">
          <UserRound size={14} />
          我的提问
        </div>
        <Message text={c.input || "暂无最近输入"} compact={compact} />
      </div>
      <div className="turn assistant-turn">
        <div className="speaker">
          <Icon size={14} />
          {c.question ? "等待你确认" : "Codex 回复"}
        </div>
        <Message
          text={c.question || c.reply || "本轮暂无可读回复"}
          compact={compact}
        />
      </div>
    </div>
  );
}

export function Peek({
  c,
  anchor,
  summary,
}: {
  c: Conversation;
  anchor: DOMRect;
  summary?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    const pad = 12;
    const right = window.innerWidth - anchor.right - pad * 2;
    const left = anchor.left - pad * 2;
    const width = Math.min(
      680,
      Math.max(left, right, 480),
      window.innerWidth - 2 * pad,
    );
    el.style.width = width + "px";
    const x =
      right >= width || right >= left
        ? anchor.right + pad
        : anchor.left - pad - width;
    el.style.left =
      Math.max(pad, Math.min(x, window.innerWidth - pad - width)) + "px";
    // 先量出标题、角色和提示占用的高度，把短提问省下的空间分给回复。
    const user = el.querySelector<HTMLElement>(".user-turn .message-body")!;
    const reply = el.querySelector<HTMLElement>(
      ".assistant-turn .message-body",
    )!;
    user.style.webkitLineClamp = "1";
    reply.style.webkitLineClamp = "1";
    const line = parseFloat(getComputedStyle(reply).lineHeight);
    const available = window.innerHeight - 2 * pad - el.offsetHeight;
    const lines = Math.max(2, 2 + Math.floor(available / line));
    const userLines = Math.min(
      6,
      Math.ceil(lines / 4),
      Math.ceil(user.scrollHeight / line),
    );
    user.style.webkitLineClamp = String(userLines);
    reply.style.webkitLineClamp = String(Math.min(22, lines - userLines));
    const y = anchor.top - 24;
    el.style.top =
      Math.max(pad, Math.min(y, window.innerHeight - el.offsetHeight - pad)) +
      "px";
  }, [anchor, c, summary]);
  return (
    <div ref={ref} className="peek" role="tooltip">
      <Preview c={c} compact summary={summary} />
      <div className="peek-hint">点击会话展开详情</div>
    </div>
  );
}
