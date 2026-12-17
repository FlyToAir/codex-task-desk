import assert from "node:assert/strict";
import test from "node:test";
import { advice, week, type SessionUsage, type GapHistory } from "./quota";
import { Ledger } from "./server/quota";

const hour = 3600000,
  at = week()[5] + hour;
const base: SessionUsage = {
  id: "main",
  title: "main",
  parent: null,
  lastAt: at,
  model: "sample",
  window: 828400,
  turns: 31,
  recent: Array.from({ length: 3 }, () => ({
    input: 241011,
    output: 356,
    cached: 240516,
  })),
  days: week().map(() => ({ input: 0, cached: 0, output: 0 })),
  incomplete: false,
};
const history: GapHistory = {
  all: [
    { count: 591, cold: 4 },
    { count: 74, cold: 38 },
    { count: 41, cold: 36 },
    { count: 38, cold: 33 },
  ],
  models: {},
};
const data = { history, summary: 34969, first: 22627 };
test("无新消息也按空闲区间重新判断，跨模型记录只用作风险提示", () => {
  const warm = advice(base, data, at + hour / 6),
    cold = advice(base, data, at + hour * 11);
  assert.equal(warm.action, "continue");
  assert.equal(cold.action, "summary");
  assert.equal(cold.candidate, 57596);
  assert.equal(cold.risk?.matched, false);
  assert.deepEqual(cold.risk?.sample, { count: 41, cold: 36 });
  assert.equal(advice(base, data, at + hour - 1).action, "continue");
  assert.equal(advice(base, data, at + hour).action, "summary");
  assert.equal(advice(base, data, at + hour * 24).risk?.sample?.cold, 33);
});
test("优先同模型，样本不足不套用固定的隔夜命中率", () => {
  const options = {
    ...data,
    history: {
      ...history,
      models: { sample: history.all.map(() => ({ count: 8, cold: 0 })) },
    },
  };
  const r = advice(base, options, at + hour * 11);
  assert.equal(r.action, "continue");
  assert.equal(r.risk?.matched, true);
  assert.equal(
    advice(base, { ...options, history: undefined }, at + hour * 11).action,
    "continue",
  );
  const starts = base.recent.map((c) => ({ ...c, cached: 2000 }));
  assert.equal(
    advice(
      { ...base, starts },
      { ...options, history: undefined },
      at + hour * 11,
    ).action,
    "summary",
  );
  assert.equal(
    advice(base, { ...data, first: null }, at + hour * 11).action,
    null,
  );
  assert.equal(
    advice(base, { ...data, summary: 200000 }, at + hour * 11).action,
    "continue",
  );
});
test("只采集用户新轮次的首次独立调用，过滤额度重报、模型切换和上下文压缩", () => {
  const l = new Ledger(week());
  let clock = at;
  const send = (x: Ledger, type: string, payload: object) =>
    x.accept(
      JSON.stringify({
        timestamp: new Date(clock).toISOString(),
        type,
        payload,
      }),
    );
  const start = (x: Ledger, id: string, model = "m") => {
    send(x, "event_msg", { type: "task_started", turn_id: id });
    send(x, "turn_context", { model });
    send(x, "response_item", { role: "user" });
  };
  const record = (x: Ledger, n: number, cached = 99800) =>
    send(x, "event_msg", {
      type: "token_count",
      info: {
        total_token_usage: { total_tokens: n * 100100 },
        last_token_usage: {
          input_tokens: 100000,
          cached_input_tokens: cached,
          output_tokens: 100,
        },
      },
    });
  start(l, "first");
  [1, 2, 3].forEach((n) => record(l, n));
  assert.equal(l.samples.length, 0);
  assert.equal(l.starts.length, 1);
  clock += 11 * hour;
  start(l, "next");
  record(l, 3);
  clock += 10;
  record(l, 4, 3000);
  record(l, 5);
  assert.equal(l.starts.length, 2);
  assert.deepEqual(l.samples, [{ bucket: 2, model: "m", cold: true }]);
  [6, 7, 8].forEach((n) => record(l, n));
  clock += hour;
  start(l, "other", "m2");
  record(l, 9);
  send(l, "compacted", {});
  start(l, "fresh", "m2");
  record(l, 10);
  assert.equal(l.samples.length, 1);
  assert.equal(l.recent.length, 1);
  assert.equal(l.starts.length, 1);
});
