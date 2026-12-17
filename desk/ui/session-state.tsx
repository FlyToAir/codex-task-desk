import React, { useId, useRef } from "react";
import { Check, ChevronDown } from "lucide-react";
import {
  displayState,
  statusSource,
  sessionStates,
  type Conversation,
  type SessionState,
} from "../model";

export function SessionStatePicker({
  chat,
  name,
  busy,
  choose,
  dismiss,
}: {
  chat?: Conversation;
  name: string;
  busy: boolean;
  choose: (state: SessionState | null) => void;
  dismiss: () => void;
}) {
  const id = useId(),
    menu = useRef<HTMLDivElement>(null);
  const current = chat ? displayState(chat) : "状态未知";
  const auto = chat && statusSource(chat).state;
  const group = !!chat?.sides?.length;
  const hint = !chat?.statusKey
    ? "会话未同步，请刷新后重试"
    : chat.mark
      ? "手动标记，自动识别为" + auto
      : group
        ? "手动标记整组会话"
        : "修改本轮会话状态";
  function change(value: SessionState | null) {
    menu.current?.hidePopover();
    if (value !== current) choose(value);
  }
  return (
    <>
      <button
        type="button"
        className="flat thread-status"
        aria-label={name + "，" + current + "，修改会话状态"}
        disabled={busy || !chat?.statusKey}
        title={hint}
        popoverTarget={id}
        aria-haspopup="listbox"
        onClick={(e) => {
          dismiss();
          const box = e.currentTarget.getBoundingClientRect();
          const popup = menu.current!;
          const below = window.innerHeight - box.bottom - 12,
            above = box.top - 12;
          const down = below >= 375 || below >= above;
          popup.style.maxHeight = Math.max(0, down ? below : above) + "px";
          popup.style.left =
            Math.max(8, Math.min(box.right - 186, window.innerWidth - 194)) +
            "px";
          popup.style.top = down ? box.bottom + 4 + "px" : "auto";
          popup.style.bottom = down
            ? "auto"
            : window.innerHeight - box.top + 4 + "px";
        }}
      >
        <small className="thread-state status-tag" data-state={current}>
          <span data-manual={!!chat?.mark}>{current}</span>
          <ChevronDown size={13} aria-hidden />
        </small>
      </button>
      <div
        id={id}
        ref={menu}
        className="task-actions kind-menu session-menu"
        popover="auto"
        onToggle={(e) => {
          if (!e.currentTarget.matches(":popover-open")) return;
          const selected = e.currentTarget.querySelector<HTMLButtonElement>(
            '[aria-selected="true"]',
          );
          selected?.focus({ preventScroll: true });
          if (selected)
            e.currentTarget.scrollTop =
              selected.offsetTop - e.currentTarget.clientHeight / 2;
        }}
        onKeyDown={(e) => {
          const list = Array.from(
            e.currentTarget.querySelectorAll<HTMLButtonElement>(
              "button:enabled",
            ),
          );
          const i = list.indexOf(document.activeElement as HTMLButtonElement);
          const next: Record<string, number> = {
            ArrowDown: (i + 1) % list.length,
            ArrowUp: (i + list.length - 1) % list.length,
            Home: 0,
            End: list.length - 1,
          };
          if (e.key in next) {
            e.preventDefault();
            list[next[e.key]]?.focus();
          }
        }}
      >
        {group && <div className="side-list-title">手动标记整组会话</div>}
        <div role="listbox" aria-label={"设置本轮状态 " + name}>
          {sessionStates.map((state) => (
            <button
              type="button"
              role="option"
              aria-selected={current === state}
              key={state}
              onClick={() => change(state)}
              disabled={busy}
            >
              {state}
              {current === state && <Check size={14} />}
            </button>
          ))}
        </div>
        <button
          type="button"
          disabled={busy || !chat?.mark}
          onClick={() => change(null)}
        >
          {chat?.mark ? "恢复自动" : "自动识别"}
          <small>{auto}</small>
        </button>
      </div>
    </>
  );
}
