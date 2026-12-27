import { useEffect, useRef, useState } from "react";
import { ArrowUpCircle, RefreshCw } from "lucide-react";
import {
  type UpdateStatus,
  type UpdateAction,
  updateRequest,
} from "../updates";
import { call } from "./client";
import { Modal } from "./forms";

function description(info: UpdateStatus) {
  if (!info.source) return "无法识别安装来源，选择前不会联网检查。";
  if (info.error) return info.error;
  if (info.candidate)
    return (
      (info.skipped === info.candidate.version
        ? "已跳过版本 "
        : "发现新版本 ") + info.candidate.version
    );
  if (!info.latest) return "尚未检查";
  const compare = info.version.localeCompare(info.latest, "en", {
    numeric: true,
  });
  if (compare > 0) return "本机版本较新，远端为 " + info.latest;
  if (compare < 0) return "远端源码 " + info.latest + " 尚无签名更新包";
  return "已是最新版本";
}

function SourceDialog({
  info,
  busy,
  close,
  apply,
  error,
}: {
  info: UpdateStatus;
  busy: boolean;
  close: () => void;
  apply: (value: string) => void;
  error: string;
}) {
  const [target, set] = useState<string>(
    !info.source
      ? ""
      : info.manual
        ? (info.source ?? "")
        : info.distribution
          ? "auto"
          : (info.source ?? ""),
  );
  const [address, edit] = useState("");
  const needsOwner = target === "GitHub" && !info.hasGitHub;
  const needsRepo = target === "GitLab" && !info.hasGitLab;
  const match = address
    .trim()
    .match(/^git@([a-zA-Z0-9.-]+:[a-zA-Z0-9_.\/-]+)\/codex-task-desk\.git$/);
  const value = needsOwner
    ? /^[a-z0-9][a-z0-9-]{0,38}$/i.test(address.trim())
      ? "GitHub." + address.trim()
      : ""
    : needsRepo
      ? match
        ? "GitLab." +
          btoa(match[1])
            .replaceAll("+", "-")
            .replaceAll("/", "_")
            .replace(/=+$/, "")
        : ""
      : target;
  const tooLong = updateRequest("origin", value).model.length > 100;
  return (
    <Modal title="选择更新来源" close={close}>
      <div className="source-choice">
        <p>
          {info.source
            ? "切换后只从所选来源检查更新，保留本机任务和会话。"
            : "当前版本没有可识别的来源。请按最初安装方式选择，选择前不会联网检查。"}
        </p>
        <label>
          更新来源
          <select
            value={target}
            onChange={(e) => {
              edit("");
              set(e.target.value);
            }}
          >
            {!target && (
              <option disabled value="">
                请选择
              </option>
            )}
            {info.distribution &&
              (info.distribution === "GitHub"
                ? info.hasGitHub
                : info.hasGitLab) && (
                <option value="auto">跟随安装包（{info.distribution}）</option>
              )}
            <option value="GitHub">GitHub 公开版</option>
            <option value="GitLab">GitLab 自管仓库</option>
          </select>
        </label>
        {needsOwner && (
          <label>
            GitHub 仓库所有者
            <input
              placeholder="组织名或用户名"
              value={address}
              onChange={(e) => edit(e.target.value)}
            />
            <small>
              只填写已核实的 codex-task-desk 仓库所有者。地址仅保存在本机。
            </small>
          </label>
        )}
        {needsRepo && (
          <label>
            GitLab SSH 仓库地址
            <input
              placeholder="git@host:group/codex-task-desk.git"
              value={address}
              onChange={(e) => edit(e.target.value)}
            />
            {address && (!match || tooLong) && (
              <small>
                {tooLong
                  ? "地址过长，请使用较短的 SSH 主机别名"
                  : "请使用上方格式的仓库地址"}
              </small>
            )}
          </label>
        )}
        {target === "GitLab" && (
          <small>需有 SSH 读取权限。连接失败时不会自动改用 GitHub。</small>
        )}
        <small>
          选择立即保存。若目标版本与当前启动器不兼容，需按目标仓库说明完整升级。
        </small>
        {error && <p role="alert">{error}</p>}
        <footer>
          <button type="button" onClick={close} disabled={busy}>
            取消
          </button>
          <button
            type="button"
            className="primary"
            disabled={busy || !value || tooLong}
            onClick={() => apply(value)}
          >
            确认来源
          </button>
        </footer>
      </div>
    </Modal>
  );
}

export function useUpdates(
  info: UpdateStatus | undefined,
  changed: (value: UpdateStatus) => void,
  refresh: () => Promise<void>,
) {
  const [action, setAction] = useState<UpdateAction>();
  const [choosing, choose] = useState(false);
  const [message, notify] = useState("");
  const [selected, select] = useState<UpdateStatus["candidate"]>();
  const running = useRef(false),
    lastOpen = useRef("");
  const current = useRef(info);
  current.current = info;
  async function run(op: UpdateAction, id = "") {
    if (running.current) return;
    running.current = true;
    setAction(op);
    notify("");
    try {
      const reply = await call<UpdateStatus>("settings", updateRequest(op, id));
      if (!reply.source) throw Error("请刷新工作台后再试");
      changed(reply);
      if (op === "origin") {
        choose(false);
        select(undefined);
      }
      if (op === "install" || op === "skip") select(undefined);
      if (op === "install") await refresh();
      if (op === "check" && reply.candidate && !reply.error)
        select(reply.candidate);
    } catch (e) {
      if (op !== "daily")
        notify(e instanceof Error ? e.message : "更新失败，请稍后重试");
    } finally {
      running.current = false;
      setAction(undefined);
    }
  }
  useEffect(() => {
    if (!info?.enabled || !info.source) return;
    let visible = false;
    function opened() {
      if (document.hidden || !visible || running.current) return;
      const today = new Date().toLocaleDateString("sv-SE");
      const key = current.current?.source + today;
      if (lastOpen.current === key) return;
      lastOpen.current = key;
      if (
        current.current?.checked &&
        new Date(current.current.checked).toLocaleDateString("sv-SE") === today
      )
        return;
      void run("daily");
    }
    const observer = new IntersectionObserver(([entry]) => {
      visible = !!entry?.isIntersecting;
      if (visible) opened();
    });
    observer.observe(document.documentElement);
    document.addEventListener("visibilitychange", opened);
    window.addEventListener("focus", opened);
    window.addEventListener("pageshow", opened);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", opened);
      window.removeEventListener("focus", opened);
      window.removeEventListener("pageshow", opened);
    };
  }, [info?.enabled, info?.source]);
  useEffect(() => {
    select(undefined);
    notify("");
  }, [info?.source]);
  const candidate = info?.candidate;
  const close = () => {
    if (!running.current) {
      select(undefined);
      choose(false);
      notify("");
    }
  };
  return {
    open: !!selected || choosing,
    badge:
      info && !info.source ? (
        <button className="flat accent" onClick={() => choose(true)}>
          选择更新来源
        </button>
      ) : (
        candidate &&
        info?.skipped !== candidate.version &&
        !info?.error && (
          <button
            className="flat accent"
            disabled={!!action}
            onClick={() => {
              notify("");
              select(candidate);
            }}
          >
            <ArrowUpCircle size={15} />
            新版本 {candidate.version}
          </button>
        )
      ),
    settings: info ? (
      <section className="desk-updates">
        <div className="row">
          <h3>版本与更新</h3>
          <small>
            v{info.version} · {info.source ?? "未选择"}
            {info.manual ? "（手动）" : ""}
          </small>
          <button
            className="flat accent end"
            type="button"
            disabled={!!action}
            onClick={() => {
              notify("");
              choose(true);
            }}
          >
            {info.source ? "切换来源" : "选择来源"}
          </button>
          <button
            type="button"
            disabled={!!action || !info.source}
            onClick={() => void run("check")}
          >
            <RefreshCw size={14} />
            {action === "check" || action === "daily" ? "检查中…" : "检查更新"}
          </button>
        </div>
        <div role="status" className={info.error || message ? "warn" : ""}>
          {message || description(info)}
        </div>
        {info.checked && (
          <small>
            上次检查{" "}
            {new Date(info.checked).toLocaleString("zh-CN", {
              hourCycle: "h23",
            })}
          </small>
        )}
        <label className="check">
          <input
            type="checkbox"
            checked={info.enabled}
            disabled={!!action || !info.source}
            onChange={(e) => void run(e.target.checked ? "enable" : "disable")}
          />
          每天首次打开看板时检查更新
        </label>
        <small>此开关立即生效。只有你确认后才会下载并安装。</small>
      </section>
    ) : (
      <small>更新服务不可用，请核对安装来源和版本配置。</small>
    ),
    dialog:
      choosing && info ? (
        <SourceDialog
          info={info}
          busy={!!action}
          error={message}
          close={close}
          apply={(value) => void run("origin", value)}
        />
      ) : (
        selected && (
          <Modal title="发现新版本" close={close}>
            <p>
              {info?.version} → <strong>{selected.version}</strong> ·{" "}
              {info?.source}
            </p>
            <ul>
              {selected.notes.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
            <p>
              {selected.hot
                ? "确认后下载并校验更新包，工作台空闲时切换。若设置页仍打开，请先保存或关闭设置。"
                : "此版本需要完整升级。请按所选更新来源的说明更新插件并重启 Codex。"}
            </p>
            {message && <p role="alert">{message}</p>}
            <footer style={{ marginTop: 16 }}>
              <button
                type="button"
                disabled={!!action}
                onClick={() => void run("skip", selected.id)}
              >
                跳过此版本
              </button>
              <button type="button" disabled={!!action} onClick={close}>
                稍后提醒
              </button>
              {selected.hot && (
                <button
                  type="button"
                  className="primary"
                  disabled={!!action}
                  onClick={() => void run("install", selected.id)}
                >
                  {action === "install" ? "正在更新…" : "立即更新"}
                </button>
              )}
            </footer>
          </Modal>
        )
      ),
  };
}
