import React, { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import type { Conversation, DeskData, Task } from "../model";
import {
  applyEdits,
  proposedEdits,
  readiness,
  validName,
  type Choices,
  type Edit,
  type Proposal,
} from "../organize";
import { sourceLabels, sourceOf } from "../ticket";
import { call } from "./client";
import { Modal } from "./forms";

type Chats = Map<string, Conversation>;
type Intent = {
  task: Task;
  choices: Choices;
  original: Chats;
  request?: string;
  review?: { edits: Edit[]; proposal: Proposal; note: string };
};
type Notice = { message: string; undo?: Task };
type Entry = { intent?: Intent; notice?: Notice };

export function OrganizeOptions({
  task,
  chats,
  settings,
  start,
  close,
  busy,
}: {
  task: Task;
  chats: Chats;
  settings: DeskData["settings"];
  start: (c: Choices) => void;
  close: () => void;
  busy: boolean;
}) {
  const [choices, set] = useState<Choices>({
    task: false,
    chats: false,
    source: false,
    preview: false,
  });
  const source = sourceOf(task);
  const status = readiness(task, chats);
  const selected = choices.task || choices.chats || choices.source;
  function option(
    key: keyof Choices,
    title: string,
    detail: string,
    disabled = false,
  ) {
    return (
      <label className="organize-option">
        <input
          type="checkbox"
          checked={!disabled && choices[key]}
          disabled={busy || disabled}
          onChange={(e) => set({ ...choices, [key]: e.target.checked })}
        />
        <span>
          {title}
          <small>{detail}</small>
        </span>
      </label>
    );
  }
  return (
    <div className="organize" role="group" aria-label="本次 AI 整理">
      <div className="row spread">
        <h3>本次整理后更新</h3>
        <button className="flat" onClick={close} aria-label="收起整理选项">
          <X size={15} />
        </button>
      </div>
      {option("task", "修改任务名称", "概括业务目标，保留关键对象和问题")}
      {option(
        "chats",
        "修改会话名称",
        "同步到 " +
          task.links.length +
          " 个 Codex 原会话和其他关联任务，包含已命名的会话",
      )}
      {option(
        "source",
        "提取需求来源",
        source
          ? "保留已有来源 · " + sourceLabels[source.platform] + " " + source.id
          : "仅在能确认唯一需求编号时填写",
        !!source,
      )}
      {option(
        "preview",
        "应用前预览",
        selected ? "逐项核对、编辑，确认后再更新" : "请先选择要更新的内容",
        !selected,
      )}
      <small>
        使用 {settings.model || "CLI 默认模型"}（{settings.effort}
        ），发送任务信息、待办及处理记录、会话标题、首条消息节选、最近问答和已有摘要，消耗
        Codex 额度。
      </small>
      {status === "blocked" ? (
        <small className="warn">请确认关联会话可用，并有完整问答。</small>
      ) : (
        (selected || status === "waiting") && (
          <small>请保留看板页面，返回看板后会继续处理。</small>
        )
      )}
      <footer>
        <small>
          {!selected
            ? "仅整理摘要和待办"
            : choices.preview
              ? "确认后更新"
              : "自动更新所选项"}
        </small>
        <button
          className="primary"
          disabled={busy || status === "blocked"}
          onClick={() =>
            start({
              ...choices,
              source: !source && choices.source,
              preview: selected && choices.preview,
            })
          }
        >
          {status === "waiting" ? "本轮结束后整理" : "开始整理"}
        </button>
      </footer>
    </div>
  );
}

function Review({
  task,
  review,
  close,
  save,
  busy,
}: {
  task: Task;
  review: NonNullable<Intent["review"]>;
  close: () => void;
  save: (list: Edit[]) => void;
  busy: boolean;
}) {
  const [list, set] = useState(review.edits);
  const chosen = list.filter((e) => e.enabled && e.value.trim() !== e.before);
  const invalid = chosen.some((e) => e.key !== "source" && !validName(e.value));
  const patch = (key: string, edit: Partial<Edit>) =>
    set(list.map((e) => (e.key === key ? { ...e, ...edit } : e)));
  return (
    <Modal title="AI 整理 · 应用前预览" close={close}>
      <div className="organize-review">
        <small>{task.title} · 摘要和待办建议已生成</small>
        {list.map((e, i) => {
          const label =
            e.key === "task"
              ? "任务名称"
              : e.key === "source"
                ? "需求来源"
                : "会话名称";
          return (
            <div key={e.key}>
              <label className="check">
                <input
                  type="checkbox"
                  checked={e.enabled}
                  onChange={() => patch(e.key, { enabled: !e.enabled })}
                />
                {label}
              </label>
              {e.key === "source" && review.proposal.source ? (
                <div>
                  {sourceLabels[review.proposal.source.platform]} · {e.value}{" "}
                  <small>{review.proposal.evidence}</small>
                </div>
              ) : (
                <>
                  <small>{e.before}</small>
                  <input
                    aria-label={"新" + label + " " + (i + 1)}
                    value={e.value}
                    maxLength={120}
                    disabled={!e.enabled}
                    onChange={(ev) => patch(e.key, { value: ev.target.value })}
                  />
                </>
              )}
            </div>
          );
        })}
        {chosen.some((e) => e.key !== "task" && e.key !== "source") && (
          <small>会话改名将同步到 Codex 原会话和其他关联任务。</small>
        )}
        {review.note && <small>{review.note}</small>}
        {invalid && (
          <small role="alert">请填写有效名称，去掉链接、换行或工单前缀。</small>
        )}
        <footer>
          <button disabled={busy} onClick={close}>
            保留原信息
          </button>
          <button
            className="primary"
            disabled={busy || invalid || !chosen.length}
            onClick={() => save(chosen)}
          >
            应用 {chosen.length} 项
          </button>
        </footer>
      </div>
    </Modal>
  );
}

// Choices live in the initiating board only. A different window, an old cached
// answer or an automatic summary can never authorize a rename.
export function useOrganize(
  data: DeskData | undefined,
  busy: boolean,
  refresh: () => Promise<void>,
) {
  const [expanded, expand] = useState("");
  const [entries, set] = useState<Record<string, Entry>>({});
  const [saving, lock] = useState(false);
  const running = useRef(false);
  const active = Object.values(entries).flatMap((e) =>
    e.intent ? [e.intent] : [],
  );
  const chats = new Map(data?.chats.map((c) => [c.id, c]));
  function update(id: string, entry?: Entry) {
    set((prev) => {
      const next = { ...prev };
      if (entry) next[id] = entry;
      else delete next[id];
      return next;
    });
  }
  function finish(id: string, message: string, undo?: Task) {
    update(id, { notice: { message, undo } });
  }
  async function perform(id: string, work: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    lock(true);
    try {
      await work();
    } catch (e) {
      finish(id, e instanceof Error ? e.message : String(e));
    } finally {
      await refresh();
      running.current = false;
      lock(false);
    }
  }
  function apply(job: Intent, list: Edit[], proposal: Proposal, note: string) {
    const { task, original } = job;
    void perform(task.id, async () => {
      const next = applyEdits(task, list, proposal);
      const saved = await call<Task & { sidebarRefreshPending?: boolean }>(
        "save",
        { task: next },
      );
      const undo = {
        ...task,
        version: saved.version,
        source: sourceOf(task) ?? (next.source ? null : task.source),
        links: task.links.map((l, i) =>
          l.alias === next.links[i].alias
            ? l
            : {
                ...l,
                alias: l.alias || original.get(l.id)!.title.slice(0, 120),
              },
        ),
      };
      finish(
        task.id,
        [
          "已更新 " + list.length + " 项",
          note,
          saved.sidebarRefreshPending
            ? "已保存，Codex 侧栏可能需重新打开才能刷新"
            : "",
        ]
          .filter(Boolean)
          .join(" · "),
        undo,
      );
    });
  }
  function stale(job: Intent) {
    const { task, choices, original } = job;
    const t = data?.tasks.find((t) => t.id === task.id);
    return (
      !t ||
      t.stage === "done" ||
      t.version !== task.version ||
      task.links.some((l) => {
        const now = chats.get(l.id),
          old = original.get(l.id);
        return (
          !now ||
          !old ||
          (old.turn && old.turn !== now.turn) ||
          (choices.chats && old.title !== now.title)
        );
      })
    );
  }
  useEffect(() => {
    if (!data || running.current || busy || saving) return;
    if (
      expanded &&
      !data.tasks.some((t) => t.id === expanded && t.stage !== "done")
    )
      expand("");
    for (const job of active) {
      const { task, request, choices } = job;
      const id = task.id;
      const status = readiness(task, chats);
      const result = data.results[id];
      if (
        stale(job) ||
        status === "blocked" ||
        (request && status !== "ready")
      ) {
        finish(id, "任务或会话已变化，未更新。请重新整理。");
        continue;
      }
      if (status === "waiting") continue;
      if (result?.state === "等待中" || result?.state === "整理中") {
        if (job.review) finish(id, "已有新的整理请求，旧预览已失效。");
        continue;
      }
      if (!request) {
        void perform(id, async () => {
          const reply = await call<{ request?: string }>("summarize", { id });
          if (!reply.request) throw Error("后台版本已变化，请刷新后重新整理");
          if (!choices.task && !choices.chats && !choices.source) update(id);
          else update(id, { intent: { ...job, request: reply.request } });
        });
        return;
      }
      const proposal = result?.answer?.proposal;
      if (
        !proposal ||
        proposal.request !== request ||
        result?.stale ||
        result.state !== "已整理"
      ) {
        finish(id, result?.error || "未取得本次整理结果，未更新名称和来源。");
        continue;
      }
      if (job.review) continue;
      const edits = proposedEdits(task, chats, choices, proposal);
      const note = choices.source && !proposal.source ? proposal.evidence : "";
      if (!edits.length) {
        finish(id, note || "已整理，没有可更新的内容");
        continue;
      }
      if (choices.preview) {
        update(id, { intent: { ...job, review: { edits, proposal, note } } });
      } else {
        apply(job, edits, proposal, note);
        return;
      }
    }
  });
  const preview = active.find((j) => {
    const result = data?.results[j.task.id];
    return (
      j.review &&
      !stale(j) &&
      readiness(j.task, chats) === "ready" &&
      result?.state === "已整理" &&
      !result.stale &&
      result.answer?.proposal?.request === j.request
    );
  });
  const dialog =
    preview?.review && !busy ? (
      <Review
        key={preview.request}
        task={preview.task}
        busy={saving}
        review={preview.review}
        close={() => {
          if (!running.current) update(preview.task.id);
        }}
        save={(list) =>
          apply(preview, list, preview.review!.proposal, preview.review!.note)
        }
      />
    ) : null;
  function panel(t: Task) {
    const id = t.id;
    const { intent, notice } = entries[id] ?? {};
    if (expanded === id && t.stage !== "done" && data)
      return (
        <OrganizeOptions
          key={t.version}
          task={t}
          settings={data.settings}
          chats={chats}
          busy={busy || saving}
          close={() => expand("")}
          start={(choices) => {
            expand("");
            update(id, {
              intent: {
                task: t,
                choices,
                original: new Map(t.links.map((l) => [l.id, chats.get(l.id)!])),
              },
            });
          }}
        />
      );
    if (intent)
      return (
        <div className="row organize-info" role="status">
          {intent.request ? "正在整理，等待结果" : "等待关联会话本轮结束"}
          <button className="flat" disabled={saving} onClick={() => update(id)}>
            {intent.request ? "取消更新" : "取消预约"}
          </button>
        </div>
      );
    if (!notice) return null;
    const undo = notice.undo;
    return (
      <div className="row organize-info" role="status">
        <span>{notice.message}</span>
        {undo && undo.version === t.version && (
          <button
            className="flat"
            disabled={busy || saving}
            onClick={() =>
              void perform(id, async () => {
                await call("save", { task: undo });
                finish(id, "已撤销本次更新");
              })
            }
          >
            撤销
          </button>
        )}
        <button
          className="flat"
          aria-label="关闭整理提示"
          onClick={() => update(id)}
        >
          <X size={14} />
        </button>
      </div>
    );
  }
  return {
    panel,
    dialog,
    saving,
    locked: !!expanded || !!active.length,
    expanded,
    pending: (id: string) => !!entries[id]?.intent,
    toggle: (id: string) => expand(expanded === id ? "" : id),
  };
}
