import { WorkspacePicker } from "./workspace-picker";
import { folderRequest, type Workspaces } from "../workspaces";
import React, { useEffect, useRef, useState } from "react";
import {
  Folder,
  ArrowUpRight,
  GitFork,
  GitBranch,
  MessageSquarePlus,
  Sparkles,
} from "lucide-react";
import { forkHint, latestSource, type ForkSource } from "./fork-source";
import { Modal } from "./forms";
import { call, jump } from "./client";

type Summary = {
  state: "idle" | "running" | "cancelling" | "cancelled" | "ready" | "failed";
  phase?: "checking" | "reading" | "summarizing" | "merging" | "verifying";
  runId?: string;
  startedAt?: number;
  timing?: { typical: number; upper: number };
  done?: number;
  total?: number;
  error?: string;
  summary?: string;
  fingerprint?: string;
  messages?: number;
  omitted?: number;
  shortened?: number;
  files?: number;
  filesDirectory?: string;
  images?: number;
  generatedAt?: string;
  snapshotAt?: number;
};
const phaseLabels = {
  checking: "正在检查来源会话",
  reading: "正在读取历史",
  summarizing: "正在生成分段摘要",
  merging: "正在合并摘要",
  verifying: "正在核对来源",
};
const activeSummary = (s: Summary) => s.state === "running" || s.state === "cancelling";
export function NewChat({
  pause,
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
  pause?:string;
  sources: ForkSource[];
  onLinked: (notice?: string) => void;
  close: () => void;
}) {
  const [spaces, setSpaces] = useState<Workspaces>(),
    dirs = spaces?.dirs,
    [cwd, choose] = useState("");
  const [message, change] = useState(seed),
    [error, warn] = useState("");
  const [mode, setMode] = useState<"summary" | "full" | "blank">(pause?"blank":"summary");
  const [chosen, setParent] = useState(source ?? ""),
    [name, setName] = useState("");
  const [dirError, reportDirs] = useState(""),
    [isolated, isolate] = useState(false);
  const [linked, setLinked] = useState(""),
    [busy, lock] = useState(false);
  const [summary, setSummary] = useState<Summary>({ state: "idle" });
  const [stopping, setStopping] = useState(false);
  const [now, setNow] = useState(Date.now);
  const [progressError, setProgressError] = useState("");
  const [text, edit] = useState(""),
    [preview, show] = useState(false);
  const [stale, expire] = useState(false),
    [frozen, freeze] = useState(false);
  const [copyNotice, copied] = useState("");
  const [filesDirectory, setFilesDirectory] = useState("");
  const sending = useRef(false),
    request = useRef(crypto.randomUUID());
  const capture = useRef({ parent: "", updated: "" });
  const action = useRef(0);
  const sourceMode = mode === "summary" ? "summary" : "full";
  const parent =
    chosen ||
    (sources.length === 1
      ? sources[0].id
      : dirs
        ? latestSource(sources, dirs, sourceMode)
        : "");
  const origin = sources.find((s) => s.id === parent);
  const snapshotLabel = summary.snapshotAt
    ? `仅含截至 ${new Date(summary.snapshotAt).toLocaleString("zh-CN", { hour12: false })} 已保存的记录。`
    : "";
  const inherited = mode !== "blank",
    fork = mode === "full";
  const generating = activeSummary(summary);
  // The multipart total includes one extra call for merging.
  const segmentCount = Math.max(0, (summary.total ?? 0) - 1);
  const segmentsDone = Math.min(summary.done ?? 0, segmentCount);
  const showSegments =
    segmentCount > 1 &&
    (summary.phase === "summarizing" || summary.phase === "merging") &&
    summary.state !== "cancelling" && !stopping;
  const elapsed = summary.startedAt
    ? Math.max(0, Math.floor((now - summary.startedAt) / 1000))
    : 0;
  const { typical, upper } = summary.timing ?? { typical: 35, upper: 75 };
  const estimating = summary.state === "running" && !stopping &&
    summary.phase === "summarizing" && summary.total === 1;
  const estimatedPercent = elapsed <= typical
    ? 10 + Math.floor(70 * elapsed / typical)
    : Math.min(94, 80 + Math.floor(14 * (elapsed - typical) / (upper - typical)));
  const remaining = (seconds: number) => Math.max(5, Math.ceil(seconds / 5) * 5);
  const progressValue = showSegments && summary.phase === "summarizing" ? segmentsDone
    : estimating ? estimatedPercent
    : summary.state !== "running" || stopping ? undefined
    : summary.phase === "checking" ? 3
    : summary.phase === "reading" ? 7
    : summary.phase === "verifying" ? 98
    : undefined;
  useEffect(() => {
    if (!generating) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [generating]);
  const disabled = busy || generating || frozen || !!linked;
  const sourceProblem = dirs
    ? forkHint(sources, parent, dirs, sourceMode)
    : "正在读取会话目录…";
  const problem =
    dirError ||
    (!dirs
      ? "正在读取会话目录…"
      : inherited
        ? sourceProblem
        : !cwd.trim()
          ? "请选择工作空间"
          : !message.trim()
            ? "请填写首条消息"
            : "");
  const summaryProblem =
    mode === "summary" && summary.state === "ready" && !frozen
      ? stale
        ? "来源已更新，请更新摘要"
        : !text.trim()
          ? "摘要不能为空"
          : ""
      : "";
  const reason =
    busy || generating
      ? "正在处理，请稍候"
      : linked || frozen
        ? ""
        : problem || summaryProblem;
  useEffect(() => {
    let active = true;
    call<Workspaces>("chat", { id })
      .then((data) => {
        if (active) {
          setSpaces(data);
          choose(data.dirs[0] ?? data.current ?? "");
        }
      })
      .catch((e) => {
        if (active) reportDirs(e.message);
      });
    return () => {
      active = false;
    };
  }, [id]);
  useEffect(() => {
    if (
      capture.current.parent &&
      capture.current.parent !== parent &&
      !frozen
    ) {
      setSummary({ state: "idle" });
      edit("");
      expire(false);
      show(false);
    } else if (
      capture.current.parent === parent &&
      capture.current.updated !== (origin?.updated ?? "") &&
      !summary.snapshotAt &&
      summary.state === "ready"
    )
      expire(true);
  }, [parent, origin?.updated, summary.state, summary.snapshotAt, frozen]);
  useEffect(() => {
    if (mode !== "summary" || !parent || !dirs) return;
    let active = true;
    const revision = action.current;
    call<Summary>("handoff", { id, source: parent, action: "status" })
      .then((next) => {
        if (active && next.filesDirectory) setFilesDirectory(next.filesDirectory);
        if (active && revision === action.current && activeSummary(next)) {
          setParent(parent);
          capture.current = { parent, updated: origin?.updated ?? "" };
          setSummary(next);
        }
      })
      .catch(() => {});
    return () => { active = false; };
  }, [mode, id, parent, dirs, origin?.updated]);
  useEffect(() => {
    if (!generating) return;
    let active = true,
      timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const revision = action.current;
      try {
        const next = await call<Summary>("handoff", {
          id,
          source: parent,
          action: "status",
        });
        if (!active) return;
        if (revision === action.current) {
          setProgressError("");
          if (next.filesDirectory) setFilesDirectory(next.filesDirectory);
          setSummary(next);
          if (next.state === "ready") {
            edit(next.summary ?? "");
            expire(false);
          } else if (next.state === "idle") {
            warn("生成服务已重启，请重试。已完成分段可复用。");
          }
        }
        if (activeSummary(next) || revision !== action.current) timer = setTimeout(poll, 900);
      } catch {
        if (!active) return;
        setProgressError("暂时无法读取进度，正在重试。");
        timer = setTimeout(poll, 1500);
      }
    };
    timer = setTimeout(poll, 350);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [generating, id, parent]);
  async function generate(force = false) {
    if (sending.current || problem || frozen) return;
    if (
      force &&
      text &&
      !window.confirm("重新生成将替换当前编辑内容，并消耗 AI 额度，是否继续？")
    )
      return;
    sending.current = true;
    setParent(parent);
    action.current++;
    lock(true);
    warn("");
    capture.current = { parent, updated: origin?.updated ?? "" };
    try {
      const next = await call<Summary>("handoff", {
        id,
        source: parent,
        action: "start",
        force,
      });
      setSummary(next);
      expire(false);
      if (next.state === "ready") edit(next.summary ?? "");
    } catch (e) {
      warn(e instanceof Error ? e.message : "摘要生成失败");
    } finally {
      sending.current = false;
      lock(false);
    }
  }
  async function stop() {
    if (stopping || !summary.runId || summary.state !== "running") return;
    setStopping(true);
    action.current++;
    warn("");
    try {
      const next = await call<Summary>("handoff", {
        id,
        source: parent,
        action: "cancel",
        request: summary.runId,
      });
      action.current++;
      setSummary(next);
      if (next.state === "ready") edit(next.summary ?? "");
    } catch (e) {
      warn(e instanceof Error ? e.message : "无法停止生成");
    } finally {
      setStopping(false);
    }
  }
  async function addWorkspace() {
    if (busy || !spaces) return;
    lock(true);
    warn("");
    try {
      const { selected } = await call<{ selected: string | null }>("chat", { id, draft: folderRequest });
      if (!selected) return;
      setSpaces({ ...spaces, added: [selected, ...(spaces.added ?? []).filter(p => p !== selected)] });
      choose(selected);
    } catch (e) {
      warn(e instanceof Error ? e.message : "无法选择文件夹");
    } finally {
      lock(false);
    }
  }
  async function launch(e: React.FormEvent) {
    e.preventDefault();
    if (sending.current || reason) return;
    if (mode === "summary" && summary.state !== "ready" && !frozen)
      return generate();
    sending.current = true;
    lock(true);
    warn("");
    const explicitName = name.trim();
    try {
      if (mode === "summary") {
        // Freeze the exact request on the first open attempt; a retry must not create a second worktree.
        freeze(true);
        await call("handoff", {
          id,
          source: parent,
          action: "draft",
          fingerprint: summary.fingerprint,
          summary: text,
          message,
          workspace: isolated ? "worktree" : "shared",
          request: request.current,
          ...(explicitName && { name: explicitName }),
        });
        onLinked(
          "摘要草稿已打开，含交接要点和完整摘要的本地文件引用。确认发送后自动关联此任务。",
        );
      } else if (fork) {
        let child = linked;
        if (!child) {
          const result = await call<{
            threadId: string;
            nameSync?: "desktop" | "local" | "unverified";
          }>("fork", {
            id,
            source: parent,
            workspace: isolated ? "worktree" : "shared",
            message,
            ...(explicitName && { name: explicitName }),
          });
          child = result.threadId;
          setLinked(child);
          onLinked(
            result.nameSync === "local"
              ? "会话名称已保存到 Codex。若侧边栏仍显示旧名称，请重新打开桌面端。"
              : undefined,
          );
          if (
            explicitName &&
            result.nameSync !== "desktop" &&
            result.nameSync !== "local"
          )
            throw Error(
              "分支已创建并关联，暂无法确认名称。可打开已建分支核对。",
            );
        }
        try {
          await jump(child, message);
        } catch {
          throw Error("分支已关联，自动跳转失败。请重新打开已建分支。");
        }
      } else await call("chat", { id, draft: { cwd, message } });
      close();
    } catch (e) {
      const detail = e instanceof Error ? e.message : "无法打开草稿";
      if (
        mode === "summary" &&
        /未创建|请先生成有效摘要|来源目录不可用|请等待来源本轮结束/.test(detail)
      ) {
        freeze(false);
        request.current = crypto.randomUUID();
        if (/更新/.test(detail)) expire(true);
      }
      warn(
        detail +
          (mode === "summary"
            ? " 若打开结果不确定，请先核对 Codex，不要重复创建；摘要可复制恢复。"
            : ""),
      );
    } finally {
      sending.current = false;
      lock(false);
    }
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(
        [`来源：codex://threads/${parent}`, snapshotLabel, text,
          `本次指令：\n${message || "请阅读交接摘要，等待下一步指令。"}`].filter(Boolean).join("\n\n"),
      );
      copied("已复制摘要与本次指令；手动粘贴的新会话需自行关联任务。");
    } catch {
      copied("复制不可用，请展开摘要并手动选择复制。");
      show(true);
    }
  }
  async function copyFilesDirectory() {
    try {
      await navigator.clipboard.writeText(filesDirectory);
      copied("已复制摘要目录，可在 Finder 按 ⇧⌘G 粘贴打开。");
    } catch {
      copied("请选择目录路径手动复制，再到 Finder 按 ⇧⌘G 打开。");
    }
  }
  return (
    <Modal
      title={linked ? "分支已关联" : "新会话"}
      close={() => {
        if (generating) void stop();
        else if (!busy) close();
      }}
    >
      <form className="new-chat-form" onSubmit={launch}>
        <strong>{title}</strong>
        <div className="chat-modes continuation-modes">
          {(
            [
              ["summary", Sparkles, "摘要续聊", "默认 · 仅携带摘要"],
              ["full", GitFork, "完整历史", "原生聊天分支"],
              ["blank", MessageSquarePlus, "空白会话", "不携带历史"],
            ] as const
          ).map(([value, Icon, label, hint]) => (
            <button
              key={value}
              type="button"
              disabled={disabled||!!pause&&value==="summary"}
              title={value==="summary"?pause:undefined}
              aria-pressed={mode === value}
              onClick={() => {
                setMode(value);
                warn("");
              }}
            >
              <Icon size={15} />
              <span>
                {label}
                <small>{value==="summary"&&pause?"已暂停":hint}</small>
              </span>
            </button>
          ))}
        </div>
        {inherited ? (
          <>
            <label>
              来源会话
              <select
                aria-label="来源会话"
                value={origin?.id ?? ""}
                disabled={disabled}
                onChange={(e) => {
                  setParent(e.target.value);
                  setSummary({ state: "idle" });
                  edit("");
                  expire(false);
                  warn("");
                }}
              >
                <option value="" disabled>
                  选择来源会话
                </option>
                {sources.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} · {s.state || "未同步"}
                  </option>
                ))}
              </select>
            </label>
            {origin?.cwd && (
              <small className="chat-path">来源目录　{origin.cwd}</small>
            )}
            {mode === "summary" && (snapshotLabel ? (
              <small>
                {snapshotLabel}
                {summary.state === "ready" && "如需后续进展，请点「重新生成」。"}
              </small>
            ) : origin?.state === "执行中" && (
              <small>仅汇总点击生成时已保存的记录，原会话会继续执行。</small>
            ))}
            <div className="chat-modes workspace">
              <button
                type="button"
                aria-pressed={!isolated}
                disabled={disabled}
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
                disabled={disabled}
                onClick={() => isolate(true)}
              >
                <GitBranch size={16} />
                <span>
                  新工作树<small>独立 Git 工作目录</small>
                </span>
              </button>
            </div>
            {fork && (
              <small>
                继承完整历史，之后独立继续。
                {isolated
                  ? "从来源当前提交创建，不复制未提交或未跟踪文件。"
                  : "两个会话的文件修改会相互影响。"}
              </small>
            )}
            <label>
              会话名称（可选）
              <input
                aria-label="会话名称"
                maxLength={120}
                readOnly={frozen || !!linked}
                disabled={busy}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="留空时按默认规则命名"
              />
            </label>
          </>
        ) : !spaces ? (
          <small>正在读取工作空间…</small>
        ) : (
          <WorkspacePicker
            key={cwd}
            data={spaces}
            cwd={cwd}
            disabled={busy}
            choose={choose}
            add={addWorkspace}
          />
        )}
        {mode === "summary" && summary.state !== "idle" && (
          <section className="handoff-panel" aria-live="polite">
            <div className="row handoff-heading">
              <strong>
                {generating
                  ? summary.state === "cancelling" || stopping
                    ? "正在停止生成"
                    : summary.phase === "summarizing" && segmentCount <= 1
                      ? "正在生成摘要"
                      : phaseLabels[summary.phase ?? "summarizing"]
                  : stale
                    ? "摘要已过期"
                    : summary.state === "ready"
                      ? "摘要已生成"
                      : summary.state === "failed"
                        ? "摘要生成失败"
                        : summary.state === "cancelled"
                          ? "已停止生成"
                          : "AI 交接摘要"}
              </strong>
              {summary.state === "ready" && (
                <button type="button" onClick={() => show(!preview)}>
                  {preview ? "收起" : "查看 / 编辑"}
                </button>
              )}
              {(summary.state === "ready" || summary.state === "failed") && (
                <button
                  type="button"
                  disabled={busy || frozen || !!problem}
                  onClick={() =>
                    void generate(!stale && summary.state === "ready")
                  }
                >
                  {stale
                    ? "更新摘要"
                    : summary.state === "failed"
                      ? "重试生成"
                      : "重新生成"}
                </button>
              )}
            </div>
            {generating && (
              <>
                <progress
                  aria-label={showSegments ? "摘要分段进度" : "摘要估算进度"}
                  max={showSegments && summary.phase === "summarizing" ? segmentCount : 100}
                  value={progressValue}
                />
                <small>
                  {showSegments && `已整理 ${segmentsDone}/${segmentCount} 段 · `}
                  <span aria-live="off">
                    {estimating && (
                      <>
                        <strong>估算 {estimatedPercent}%</strong>
                        {elapsed < typical
                          ? ` · 预计还需 ${remaining(typical - elapsed)}–${remaining(upper - elapsed)} 秒`
                          : elapsed < upper
                            ? ` · 预计还需约 ${remaining(upper - elapsed)} 秒`
                            : " · 已超出常见耗时，仍在生成"}
                        {" · "}
                      </>
                    )}
                    已用时 {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, "0")}
                  </span>
                </small>
                {progressError && <small role="status">{progressError}</small>}
              </>
            )}
            {summary.error && <p role="alert">{summary.error}</p>}
            {summary.state === "ready" && (
              <>
                {!stale && <progress aria-label="摘要已完成" value={100} max={100} />}
                <small>
                  {summary.omitted || summary.shortened ? (
                    <>采用 {(summary.messages ?? 0) - (summary.omitted ?? 0)}/{summary.messages} 条公开记录
                    {summary.shortened ? `，其中 ${summary.shortened} 条为节选` : ""} / </>
                  ) : <>覆盖 {summary.messages} 条公开记录 / </>}
                  {summary.files}{" "}
                  个来源日志；
                  {summary.images
                    ? `${summary.images} 张图片未做视觉读取，`
                    : ""}
                  不读取隐藏推理或工具正文。代码状态与验证结果为历史报告，需重新核实。
                </small>
                {preview ? (
                  <textarea
                    aria-label="交接摘要"
                    rows={10}
                    maxLength={6000}
                    value={text}
                    readOnly={frozen}
                    disabled={busy}
                    onChange={(e) => edit(e.target.value)}
                  />
                ) : (
                  <p className="handoff-excerpt">{text.slice(0, 180)}…</p>
                )}
                <div className="row">
                  <button type="button" onClick={() => void copy()}>
                    复制摘要与指令
                  </button>
                  {filesDirectory && (
                    <button type="button" onClick={() => void copyFilesDirectory()}>
                      复制摘要目录
                    </button>
                  )}
                </div>
                {filesDirectory && <small style={{ overflowWrap: "anywhere" }}>保存目录　{filesDirectory}</small>}
                {copyNotice && <small role="status">{copyNotice}</small>}
              </>
            )}
          </section>
        )}
        <label>
          {mode === "summary"
            ? "本次要做什么（可选）"
            : fork
              ? "首条消息（可选）"
              : "首条消息"}
          <textarea
            rows={3}
            readOnly={frozen || !!linked}
            required={mode === "blank"}
            maxLength={2000}
            disabled={busy || generating}
            value={message}
            onChange={(e) => change(e.target.value)}
            placeholder={
              mode === "summary"
                ? "写下一步目标；草稿会带上交接要点和摘要文件路径"
                : "希望新会话处理什么？"
            }
          />
        </label>
        <small>
          {fork
            ? "自动关联当前任务。消息在 Codex 中确认发送。"
            : mode === "summary"
              ? isolated
                ? "打开 Codex 草稿，由你确认发送。草稿带交接要点和本地文件路径，完整摘要可在这里查看和编辑。请保留 [Task Desk:…] 标记以自动关联任务。"
                : "先在来源目录创建独立会话，再填入摘要草稿。切换后可回到同一会话。请保留 [Task Desk:…] 标记，确认发送后自动关联任务。"
              : "打开 Codex 草稿，由你确认发送。请保留 [Task Desk:…] 标记以自动关联任务。"}
        </small>
        {error && <p role="alert">{error}</p>}
        <footer>
          {reason && (
            <small role="status" id="chat-disabled-reason" className="warn">
              {reason}
            </small>
          )}
          {generating ? (
            <button type="button"
              disabled={!summary.runId || stopping || summary.state === "cancelling"}
              onClick={() => void stop()}
            >
              停止生成
            </button>
          ) : (
            <button type="button" disabled={busy} onClick={close}>取消</button>
          )}
          <span className="chat-submit" title={reason || undefined}>
            <button
              className="primary"
              disabled={!!reason}
              aria-describedby={reason ? "chat-disabled-reason" : undefined}
            >
              {busy
                ? "处理中…"
                : generating
                  ? "正在生成摘要…"
                  : linked
                    ? "打开已建分支"
                    : frozen
                      ? "核对原草稿结果"
                      : mode === "summary"
                        ? summary.state === "ready"
                          ? "打开摘要草稿"
                          : summary.state === "failed"
                            ? "重试生成摘要"
                            : "生成摘要"
                        : fork
                          ? "创建并打开分支"
                          : "在 Codex 中打开"}
              <ArrowUpRight size={15} />
            </button>
          </span>
        </footer>
      </form>
    </Modal>
  );
}
