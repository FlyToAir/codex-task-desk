import type { Conversation } from "../model";

export type ForkSource = {
  id: string;
  name: string;
  state?: Conversation["state"];
  cwd?: string;
  updated?: string;
};

type SourceMode = "summary" | "full";

export function sourceBlock(s: ForkSource, dirs: string[], mode: SourceMode = "full") {
  if (!s.state) return "来源会话尚未同步，请刷新看板";
  if (!s.cwd || !dirs.includes(s.cwd))
    return "来源工作目录不可用，请检查目录或更换会话";
  switch (s.state) {
    case "执行中":
      return mode === "summary" ? "" : "来源会话正在执行，请等本轮结束";
    case "待用户输入":
      return "请先回复来源会话，等本轮结束后再创建分支";
    case "待操作确认":
      return "请先处理来源会话中的操作确认，等本轮结束";
    default:
      return "";
  }
}

export function latestSource(sources: ForkSource[], dirs: string[], mode: SourceMode = "full") {
  let best: ForkSource | undefined;
  let time = -Infinity;
  for (const s of sources) {
    // 未知状态仅允许用户明确选择，交由原生接口检查是否有可继承的轮次。
    if (s.state === "状态未知" || sourceBlock(s, dirs, mode)) continue;
    const at = Date.parse(s.updated ?? "");
    if (!best || (Number.isFinite(at) && at > time)) {
      best = s;
      time = Number.isFinite(at) ? at : -Infinity;
    }
  }
  return best?.id ?? "";
}

export function forkHint(
  sources: ForkSource[],
  parent: string,
  dirs: string[],
  mode: SourceMode = "full",
) {
  if (!sources.length) return "没有可继承的会话，请先关联主会话";
  const current = sources.find((s) => s.id === parent);
  if (current) return sourceBlock(current, dirs, mode);
  if (parent) return "来源会话已移除，请重新选择";
  const reasons = new Set(sources.map((s) => sourceBlock(s, dirs, mode)));
  if (reasons.has("")) return "请选择要继承的来源会话";
  return reasons.size === 1
    ? sourceBlock(sources[0], dirs, mode)
    : "暂无可用来源，请检查会话状态和工作目录";
}
