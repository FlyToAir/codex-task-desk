import { setTimeout as sleep } from "node:timers/promises";
import {
  allows,
  defaults,
  features,
  type Guard,
  type Feature,
} from "../controls.js";
import { liveQuota } from "./quota.js";
import type { Snapshot } from "../quota.js";
import type { Store } from "./store.js";
import type { UsageEvent } from "../usage.js";

export class Paused extends Error {}
export class Guardrail {
  private sample?: Snapshot | null;
  private checked = 0;
  private reading?: Promise<void>;
  constructor(
    private store: Store,
    private home: string,
    private read = liveQuota,
  ) {}
  get config() {
    return this.store.settings().ai ?? defaults;
  }
  private async update(force = false) {
    if (!this.config.reserve) return;
    if (!force && Date.now() - this.checked < 30000) return;
    await (this.reading ??= this.read(this.home)
      .then(
        (x) => {
          this.sample = x;
        },
        () => {
          this.sample = null;
        },
      )
      .finally(() => {
        this.checked = Date.now();
        this.reading = undefined;
      }));
  }
  status(now = Date.now()): Guard {
    const c = this.config;
    const row = this.store.db
      .prepare(
        `SELECT coalesce(sum(json_extract(tokens,'$.input')+json_extract(tokens,'$.output')),0) used,
      count(*) FILTER(WHERE tokens IS NULL AND (outcome!='running' OR at<?)) missing FROM desk_usage WHERE at>=?`,
      )
      .get(now - 150000, new Date(now).setHours(0, 0, 0, 0))!;
    const used = Number(row.used),
      missing = Number(row.missing);
    const windows =
      this.sample?.windows.filter((w) => w.reset === null || w.reset > now) ??
      [];
    const remaining =
      windows.length && this.sample && now - this.sample.at < 60000
        ? Math.min(...windows.map((w) => 100 - w.used))
        : undefined;
    const reasons: string[] = [];
    if (!c.enabled) reasons.push("AI 总开关已关闭");
    if (c.budget && used >= c.budget) reasons.push("今日 Token 预算已用完");
    if (c.reserve && remaining === undefined)
      reasons.push("无法核实当前周期剩余额度");
    else if (c.reserve && remaining !== undefined && remaining < c.reserve)
      reasons.push("当前周期剩余额度低于 " + c.reserve + "%");
    return {
      used,
      missing,
      reason: reasons.join(" · "),
      remaining,
      checked: this.checked,
      windows: windows
        .map(
          (w) => w.minutes / 60 + " 小时余 " + (100 - w.used).toFixed(1) + "%",
        )
        .join(" · "),
    };
  }
  inspect() {
    if (this.config.enabled) void this.update();
    return this.status();
  }
  // Serialize metered jobs across the menu helper, workers and handoff chunks.
  async begin(
    id: string,
    feature: Feature,
    event: Omit<UsageEvent, "outcome" | "tokens">,
    signal?: AbortSignal,
  ) {
    const { db, usage } = this.store;
    const check = () => {
      if (!allows(this.config, feature, event.manual))
        throw new Paused(features[feature] + "已暂停，请检查工作台 AI 设置");
    };
    const busy = () =>
      db
        .prepare(
          "SELECT 1 FROM desk_usage WHERE outcome='running' AND at>? LIMIT 1",
        )
        .get(Date.now() - 150000);
    for (;;) {
      check();
      signal?.throwIfAborted();
      const limited = this.config.budget || this.config.reserve;
      if (this.config.budget && this.status().used >= this.config.budget)
        throw new Paused("今日 Token 预算已用完");
      if (limited && busy()) {
        await sleep(250, undefined, { signal });
        continue;
      }
      if (this.config.reserve) await this.update(true);
      signal?.throwIfAborted();
      db.exec("BEGIN IMMEDIATE");
      try {
        check();
        const c = this.config;
        if ((c.budget || c.reserve) && busy()) {
          db.exec("ROLLBACK");
          continue;
        }
        const reason = this.status().reason;
        if (reason) throw new Paused("工作台 AI 暂停 · " + reason);
        usage.start(id, { ...event, at: Date.now() });
        db.prepare("INSERT INTO desk_usage_features VALUES(?,?)").run(
          id,
          feature,
        );
        db.exec("COMMIT");
        return;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    }
  }
}
