import React, { useEffect, useRef, useState } from "react";
import {
  Folder,
  ArrowUpRight,
  GitFork,
  GitBranch,
  MessageSquarePlus,
} from "lucide-react";
import { forkHint, latestSource, type ForkSource } from "./fork-source";
import { Modal } from "./forms";
import { call, jump } from "./client";

export function NewChat({
  id,
  title,
  seed,
  source,
  sources,
  onLinked,
  close,
}: {
  id: string;
  title: string;
  seed: string;
  source?: string;
  sources: ForkSource[];
  onLinked: () => void;
  close: () => void;
}) {
  const [dirs, setDirs] = useState<string[]>(),
    [cwd, choose] = useState(""),
    [message, change] = useState(seed),
    [error, warn] = useState(""),
    [busy, lock] = useState(false);
  const [fork, branch] = useState(!!source),
    [chosen, setParent] = useState(source ?? ""),
    [dirError, reportDirs] = useState(""),
    [isolated, isolate] = useState(false),
    [linked, setLinked] = useState("");
  const parent =
    chosen ||
    (sources.length === 1
      ? sources[0].id
      : dirs
        ? latestSource(sources, dirs)
        : "");
  const origin = sources.find((s) => s.id === parent);
  const problem =
    dirError ||
    (!dirs
      ? "正在读取会话目录…"
      : fork
        ? forkHint(sources, parent, dirs)
        : !cwd.trim()
          ? dirs.length
            ? "请选择工作目录"
            : "请填写工作目录的绝对路径"
          : !message.trim()
            ? "请填写首条消息"
            : "");
  const reason = busy ? "正在处理，请稍候" : linked ? "" : problem;
  const invalidSource = fork && !linked && !!dirs && !!problem;
  const sending = useRef(false);
  useEffect(() => {
    let active = true;
    call<{ dirs: string[] }>("chat", { id })
      .then(({ dirs }) => {
        if (active) {
          setDirs(dirs);
          if (dirs.length === 1) choose(dirs[0]);
        }
      })
      .catch((e) => {
        if (active) reportDirs(e.message);
      });
    return () => {
      active = false;
    };
  }, [id, source]);
  async function launch(e: React.FormEvent) {
    e.preventDefault();
    if (sending.current || reason) return;
    sending.current = true;
    lock(true);
    warn("");
    try {
      if (fork) {
        const child =
          linked ||
          (
            await call<{ threadId: string }>("fork", {
              id,
              source: parent,
              workspace: isolated ? "worktree" : "shared",
              message,
            })
          ).threadId;
        setLinked(child);
        if (!linked) onLinked();
        try {
          await jump(child, linked ? "" : message);
        } catch {
          throw Error(
            "分支已关联，自动跳转失败。可复制首条消息后重新打开分支。",
          );
        }
      } else await call("chat", { id, draft: { cwd, message } });
      close();
    } catch (e) {
      warn(e instanceof Error ? e.message : "无法打开草稿");
      sending.current = false;
      lock(false);
    }
  }
  return (
    <Modal
      title={linked ? "分支已关联" : source ? "创建聊天分支" : "新会话"}
      close={() => {
        if (!sending.current) close();
      }}
    >
      <form className="new-chat-form" onSubmit={launch}>
        <strong>{title}</strong>
        {!source && sources.length > 0 && !linked && (
          <div className="chat-modes">
            <button
              type="button"
              disabled={busy}
              aria-pressed={!fork}
              onClick={() => {
                branch(false);
                warn("");
              }}
            >
              <MessageSquarePlus size={15} />
              空白会话
            </button>
            <button
              type="button"
              disabled={busy}
              aria-pressed={fork}
              onClick={() => {
                branch(true);
                warn("");
              }}
            >
              <GitFork size={15} />
              聊天分支
            </button>
          </div>
        )}
        {fork ? (
          <>
            {source || (sources.length === 1 && !!origin) ? (
              <div className="row">
                <GitFork size={16} />
                {origin?.name || "来源不可用"}
              </div>
            ) : (
              <label>
                来源会话
                <select
                  aria-label="来源会话"
                  value={origin?.id ?? ""}
                  aria-invalid={invalidSource}
                  aria-describedby={
                    invalidSource ? "chat-disabled-reason" : undefined
                  }
                  disabled={busy || !!linked}
                  onChange={(e) => {
                    setParent(e.target.value);
                    warn("");
                  }}
                >
                  <option value="" disabled>
                    选择要继承的会话
                  </option>
                  {sources.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} · {s.state || "未同步"} ·{" "}
                      {s.cwd?.split("/").pop() || s.id.slice(-6)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {origin?.cwd && (
              <small className="chat-path">来源目录　{origin.cwd}</small>
            )}
            {!linked && (
              <>
                <div className="chat-modes workspace">
                  <button
                    type="button"
                    aria-pressed={!isolated}
                    disabled={busy}
                    onClick={() => isolate(false)}
                  >
                    <Folder size={16} />
                    <span>
                      当前工作空间<small>共用同一套文件</small>
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={isolated}
                    disabled={busy}
                    onClick={() => isolate(true)}
                  >
                    <GitBranch size={16} />
                    <span>
                      新工作树<small>独立 Git 工作目录</small>
                    </span>
                  </button>
                </div>
                <small>
                  继承截至最新一轮的对话，之后独立继续。
                  {isolated
                    ? "从来源仓库当前提交创建，不复制未提交改动。"
                    : "两个会话的文件修改会相互影响。"}
                </small>
              </>
            )}
          </>
        ) : dirs === undefined ? (
          !error && <small>正在读取会话目录…</small>
        ) : dirs.length === 1 ? (
          <div className="row chat-path">
            <Folder size={15} />
            {cwd}
          </div>
        ) : dirs.length ? (
          <label>
            工作目录
            <select
              required
              title={cwd}
              disabled={busy}
              value={cwd}
              onChange={(e) => choose(e.target.value)}
            >
              <option value="" disabled>
                选择一个关联会话的工作目录
              </option>
              {dirs.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <label>
            工作目录
            <input
              required
              disabled={busy}
              value={cwd}
              onChange={(e) => choose(e.target.value)}
              placeholder="输入本机工作目录的绝对路径"
            />
            <small>没有可沿用的目录，请手动指定。</small>
          </label>
        )}
        <label>
          {fork ? "首条消息（可选）" : "首条消息"}
          <textarea
            autoFocus={!fork}
            rows={fork ? 3 : 4}
            readOnly={!!linked}
            required={!fork}
            maxLength={2000}
            disabled={busy}
            placeholder={
              fork ? "可留空，进入分支后继续聊" : "希望新会话处理什么？"
            }
            value={message}
            onChange={(e) => change(e.target.value)}
          />
        </label>
        {fork ? (
          <small>
            自动关联当前任务，无需保留标记。消息在 Codex 中确认发送。
          </small>
        ) : (
          <small>
            在 Codex 中确认目录并发送。保留首条消息中的 [Task Desk:…]
            标记，发送后自动关联此任务。不会复制原会话记录。
          </small>
        )}
        {error && <p role="alert">{error}</p>}
        <footer>
          {reason && (
            <small
              role="status"
              id="chat-disabled-reason"
              className={invalidSource ? "warn" : ""}
            >
              {reason}
            </small>
          )}
          <button type="button" disabled={busy} onClick={close}>
            取消
          </button>
          <span className="chat-submit" title={reason || undefined}>
            <button
              className="primary"
              disabled={!!reason}
              aria-describedby={reason ? "chat-disabled-reason" : undefined}
            >
              {linked
                ? "打开已建分支"
                : fork
                  ? busy
                    ? "创建中…"
                    : "创建并打开分支"
                  : "在 Codex 中打开"}
              <ArrowUpRight size={15} />
            </button>
          </span>
        </footer>
      </form>
    </Modal>
  );
}
