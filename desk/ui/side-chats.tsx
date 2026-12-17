import React, { useId, useRef } from "react";
import { Check, ChevronDown, GitBranch, MessageSquare } from "lucide-react";
import type { Conversation } from "../model";

export function memberLabel(i: number) {
  return i === 0 ? "主会话" : "侧边 " + i;
}
export function memberStatus(c: Conversation) {
  return c.state === "状态未知" && !c.turn && !c.input && !c.reply
    ? "暂无消息"
    : c.state;
}

export function SideList({
  chat,
  selected,
  choose,
  open,
}: {
  chat: Conversation;
  selected?: string;
  choose: (id: string, anchor: HTMLButtonElement) => void;
  open?: () => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  const members = [chat, ...(chat.sides ?? [])];
  const inPanel = selected !== undefined;
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={inPanel ? "flat side-overflow" : "flat side-count"}
        popoverTarget={id}
        aria-haspopup="listbox"
        aria-label={
          inPanel
            ? "查看全部聊天"
            : "查看 " + (members.length - 1) + " 条侧边聊天"
        }
        title={"查看全部会话（含 " + (members.length - 1) + " 条侧聊）"}
        onClick={(e) => {
          open?.();
          const rect = e.currentTarget.getBoundingClientRect(),
            box = list.current!;
          const spaceBelow = innerHeight - rect.bottom - 12,
            spaceAbove = rect.top - 12;
          const down =
            spaceBelow >= Math.min(375, members.length * 40 + 38) ||
            spaceBelow >= spaceAbove;
          box.style.left =
            Math.max(8, Math.min(rect.right - 282, innerWidth - 290)) + "px";
          box.style.maxHeight =
            Math.max(0, Math.min(375, down ? spaceBelow : spaceAbove)) + "px";
          box.style.top = down ? rect.bottom + 4 + "px" : "auto";
          box.style.bottom = down ? "auto" : innerHeight - rect.top + 4 + "px";
        }}
      >
        {inPanel ? (
          <>
            <span>+{members.length - 3}</span>
            <ChevronDown size={13} />
          </>
        ) : (
          <>
            <GitBranch size={14} />
            {members.length - 1} 条侧聊
          </>
        )}
      </button>
      <div
        className="task-actions kind-menu side-list"
        role="listbox"
        aria-label="选择预览会话"
        popover="auto"
        ref={list}
        id={id}
        onToggle={(e) => {
          if (!e.currentTarget.matches(":popover-open")) return;
          const button =
            e.currentTarget.querySelector<HTMLButtonElement>(
              '[aria-selected="true"]',
            ) ?? e.currentTarget.querySelector("button");
          button?.focus({ preventScroll: true });
          if (button)
            e.currentTarget.scrollTop =
              button.offsetTop - e.currentTarget.clientHeight / 2;
        }}
        onKeyDown={(e) => {
          const options = Array.from(
            e.currentTarget.querySelectorAll("button"),
          );
          const pos = options.indexOf(
            document.activeElement as HTMLButtonElement,
          );
          const map: Record<string, number> = {
            ArrowUp: (pos + options.length - 1) % options.length,
            ArrowDown: (pos + 1) % options.length,
            Home: 0,
            End: options.length - 1,
          };
          if (e.key in map) {
            e.preventDefault();
            options[map[e.key]]?.focus();
          }
        }}
      >
        <div className="side-list-title">
          会话列表 · {members.length - 1} 条侧边聊天
        </div>
        {members.map((c, i) => (
          <button
            type="button"
            key={c.id}
            role="option"
            aria-selected={c.id === selected}
            onClick={() => {
              list.current?.hidePopover();
              if (trigger.current) choose(c.id, trigger.current);
            }}
          >
            <span className="member-index">{memberLabel(i)}</span>
            <span className="member-name" title={c.title}>
              {c.title || "未命名"}
            </span>
            <small data-state={c.state}>{memberStatus(c)}</small>
            {selected === c.id && <Check size={13} />}
          </button>
        ))}
      </div>
    </>
  );
}

export function MemberTabs({
  chat,
  current,
  source,
  choose,
}: {
  chat: Conversation;
  current: Conversation;
  source: Conversation;
  choose: (id: string) => void;
}) {
  const members = [chat, ...(chat.sides ?? [])];
  const visible =
    members.length <= 3
      ? members
      : [
          chat,
          members[1],
          current !== chat && current !== members[1]
            ? current
            : source !== chat && source !== members[1]
              ? source
              : members[2],
        ];
  return (
    <div className="member-tabs" role="group" aria-label="切换会话预览">
      {visible.map((item) => {
        const i = members.indexOf(item);
        const Icon = i ? GitBranch : MessageSquare;
        return (
          <button
            type="button"
            className="flat member-tab"
            key={item.id}
            title={item.title}
            aria-pressed={item === current}
            data-session-state={item.state}
            onClick={() => choose(item.id)}
          >
            <span>
              <Icon size={13} />
              {memberLabel(i)}
            </span>
            <span className="member-status" data-state={item.state}>
              {memberStatus(item)}
            </span>
          </button>
        );
      })}
      {members.length > 3 && (
        <SideList chat={chat} selected={current.id} choose={choose} />
      )}
    </div>
  );
}
