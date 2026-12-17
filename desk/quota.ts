export type Spend = { input: number; cached: number | null; output: number };
export type Limit = { minutes: number; used: number; reset: number | null };
export type Snapshot = { at: number; windows: Limit[]; plan?: string };
export type GapSample = { count: number; cold: number };
export type GapHistory = {
  all: GapSample[];
  models: Record<string, GapSample[]>;
};
export function gapIndex(ms: number) {
  const hours = ms / 3600000;
  return hours < 1 ? 0 : hours < 6 ? 1 : hours < 24 ? 2 : 3;
}
export function idleText(ms: number) {
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return "不足 1 分钟";
  if (minutes < 60) return minutes + " 分钟";
  if (minutes < 1440) return Math.floor(minutes / 60) + " 小时";
  return Math.floor(minutes / 1440) + " 天";
}
export function historyRisk(
  s: Activity,
  history: GapHistory | undefined,
  now: number,
) {
  if (!s.lastAt || s.lastAt > now) return null;
  const idle = now - s.lastAt,
    index = gapIndex(idle);
  const own = s.model ? history?.models[s.model]?.[index] : undefined;
  const matched = !!own && own.count >= 8;
  const sample = matched ? own : history?.all[index];
  const bucket = ["不足 1 小时", "1–6 小时", "6–24 小时", "24 小时以上"][index];
  const high =
    !!sample && sample.count >= 8 && sample.cold >= sample.count * 0.5;
  return { idle, bucket, matched, sample, high };
}
export type Activity = {
  turns: number;
  recent: Spend[];
  window: number | null;
  incomplete: boolean;
  lastAt?: number;
  model?: string;
  starts?: Spend[];
};
export type Guidance = {
  summary: number | null;
  first: number | null;
  history?: GapHistory;
};
export type SessionUsage = Activity & {
  id: string;
  parent: string | null;
  title: string;
  days: Spend[];
};
export type QuotaReport = Guidance & {
  dates: number[];
  sessions: SessionUsage[];
  snapshots: (Snapshot | null)[];
  live: Snapshot | null;
  missing: number;
};
export function week(now = new Date()) {
  return Array.from({ length: 7 }, (_, i) =>
    new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() - 6 + i,
    ).getTime(),
  );
}
export const emptySpend = (): Spend => ({ input: 0, output: 0, cached: 0 });
export const total = (a: Spend) => a.input + a.output;
export function add(a: Spend, b: Spend) {
  a.input += b.input;
  a.output += b.output;
  a.cached =
    a.cached === null || b.cached === null ? null : a.cached + b.cached;
  return a;
}
export function sum(xs: Spend[]) {
  return xs.reduce(add, emptySpend());
}
export function hit(a: Spend) {
  return a.input && a.cached !== null ? a.cached / a.input : null;
}
export function median(values: number[]) {
  const xs = values
    .filter((n) => Number.isSafeInteger(n) && n > 0)
    .sort((a, b) => a - b);
  if (xs.length < 3) return null;
  return Math.round((xs[(xs.length - 1) >> 1] + xs[xs.length >> 1]) / 2);
}
// One policy for every member. Generation is always charged, even for a source
// that has previously been summarized. No inference or account conversion.
export function advice(s: Activity, report: Guidance, now = Date.now()) {
  const last = s.recent.at(-1),
    middle = median(s.recent.map((x) => x.input));
  const baseline = last && middle ? Math.min(last.input, middle) : null;
  const candidate =
    report.summary && report.first ? report.summary + report.first : null;
  const weighted = hit(sum(s.recent)),
    latest = last ? hit(last) : null;
  const pressure = !!(s.window && last && total(last) >= 0.8 * s.window);
  const risk = historyRisk(s, report.history, now);
  const starts = s.starts ?? [];
  const firstHit = hit(sum(starts));
  const result = (action: "summary" | "continue" | null, reason: string) => ({
    action,
    reason,
    baseline,
    candidate,
    risk,
    firstHit,
    weighted,
    latest,
  });
  if (!baseline || s.recent.length < 3 || s.incomplete)
    return result(null, "近三次调用记录不足或不完整。");
  if (!pressure && baseline < 64000 && (s.turns < 20 || baseline < 32000))
    return result("continue", "最近输入较短，建议保留原上下文。");
  if (!candidate)
    return result(null, "需要至少三条摘要生成记录及三条摘要续聊首次输入记录。");
  if (candidate > baseline * 0.8)
    return result(
      "continue",
      "计入生成摘要的开销后，预计 Token 降幅不足 20%。",
    );
  if (pressure)
    return result(
      "summary",
      "最近调用达到上下文窗口的 80%，摘要方案预计减少至少 20% 的 Token。",
    );
  if (weighted === null || latest === null)
    return result(null, "缺少缓存命中记录。");
  if (risk?.high && risk.idle >= 3600000 && risk.sample)
    return result(
      "summary",
      "已空闲 " +
        idleText(risk.idle) +
        "，间隔相近的历史续聊中，首次调用的缓存命中偏低，摘要方案预计减少至少 20% 的 Token。",
    );
  if (
    risk &&
    risk.idle >= 3600000 &&
    starts.length >= 3 &&
    firstHit !== null &&
    firstHit < 0.95 &&
    (!risk.sample || risk.sample.count < 8)
  )
    return result(
      "summary",
      "近期每轮首次调用的加权缓存命中低于 95%，空闲已超过一小时。",
    );
  if (Math.min(weighted, latest) >= 0.95)
    return result(
      "continue",
      "近三次加权命中率和最近一次命中率均达到 95%，建议保留原上下文。",
    );
  return result(
    "summary",
    "缓存命中未稳定达到 95%，计入摘要生成后预计仍可减少至少 20% 的 Token。",
  );
}
