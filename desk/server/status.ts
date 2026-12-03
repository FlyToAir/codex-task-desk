import { columnFor, type Thread } from "../../shared/types.js";
import type { Conversation } from "../model.js";

export function conversationState(t: Thread): Conversation["state"] {
  const runtime = columnFor(t);
  if (runtime === "error") return "执行失败";
  if (runtime === "waiting")
    return t.runtime?.activeFlags?.includes("waitingOnApproval")
      ? "待操作确认"
      : "待用户输入";
  if (runtime === "running") return "执行中";
  const turn = t.turnUsage;
  if (turn?.status === "interrupted") return "已中断";
  if (t.pendingUserInput) return "待用户输入";
  if (turn?.status === "completed") {
    if (t.unread === null) return "已结束";
    return t.unread ? "结束未读" : "结束已读";
  }
  // 客户端异常退出可能留下无结束事件的回合，仅在近期有活动时推断仍在执行。
  if (
    turn?.status === "inProgress" &&
    runtime !== "idle" &&
    Date.now() - Date.parse(turn.updatedAt) < 30 * 60 * 1000
  )
    return "执行中";
  return "状态未知";
}
