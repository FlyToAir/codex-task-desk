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

export function useUpdates(
  info: UpdateStatus | undefined,
  changed: (value: UpdateStatus) => void,
  refresh: () => Promise<void>,
) {
  const [action, setAction] = useState<UpdateAction>();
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
    if (!info?.enabled) return;
    let visible = false;
    function opened() {
      if (document.hidden || !visible || running.current) return;
      const today = new Date().toLocaleDateString("sv-SE");
      if (lastOpen.current === today) return;
      lastOpen.current = today;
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
  }, [info?.enabled]);
  const candidate = info?.candidate;
  const close = () => {
    if (!running.current) {
      select(undefined);
      notify("");
    }
  };
  return {
    open: !!selected,
    badge: candidate && info?.skipped !== candidate.version && !info?.error && (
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
    ),
    settings: info ? (
      <section className="desk-updates">
        <div className="row">
          <h3>版本与更新</h3>
          <small>
            v{info.version} · {info.source}
          </small>
          <button
            type="button"
            className="end"
            disabled={!!action}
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
            disabled={!!action}
            onChange={(e) => void run(e.target.checked ? "enable" : "disable")}
          />
          每天首次打开看板时检查更新
        </label>
        <small>此开关立即生效。只有你确认后才会下载并安装。</small>
      </section>
    ) : (
      <small>更新服务不可用，请核对安装来源和版本配置。</small>
    ),
    dialog: selected && (
      <Modal title="发现新版本" close={close}>
        <p>
          {info?.version} → <strong>{selected.version}</strong> · {info?.source}
        </p>
        <ul>
          {selected.notes.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
        <p>
          {selected.hot
            ? "确认后下载并校验更新包，工作台空闲时切换。若设置页仍打开，请先保存或关闭设置。"
            : "此版本需要完整升级。请按原安装来源的说明更新插件并重启 Codex。"}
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
    ),
  };
}
