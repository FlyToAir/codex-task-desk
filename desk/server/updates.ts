import type { DatabaseSync } from "node:sqlite";
import { activate, newer, signedManifest, version } from "./update-package.js";
import {
  saveSelection,
  selection,
  packageSource,
  updateSource,
  type Source,
} from "./update-source.js";
import { type Release, hash } from "./release.js";
import { type UpdateStatus, updatePrefix } from "../updates.js";

type State = {
  checked?: number;
  day?: string;
  error?: string;
  raw?: string;
  latest?: string;
  skipped?: string;
  pending?: number;
};
const day = (at: number) => new Date(at).toLocaleDateString("sv-SE");
export class Updates {
  private checking?: Promise<UpdateStatus>;
  constructor(
    private db: DatabaseSync,
    private source: Source,
    private current: Release,
    private root: string,
    private home: string,
    private key?: string,
  ) {}
  private get name() {
    return "update-v1-" + this.source.name;
  }
  private read(): State {
    const row = this.db
      .prepare("SELECT body FROM preferences WHERE key=?")
      .get(this.name);
    return row ? JSON.parse(String(row.body)) : {};
  }
  private save(state: State) {
    this.db
      .prepare("INSERT OR REPLACE INTO preferences(key,body) VALUES(?,?)")
      .run(this.name, JSON.stringify(state));
  }
  status(): UpdateStatus {
    const s = this.read();
    const enabled = !this.db
      .prepare("SELECT 1 FROM preferences WHERE key='update-disabled'")
      .get();
    const result: UpdateStatus = {
      enabled,
      source: this.source.name,
      version: this.current.version,
      latest: s.latest,
      checked: s.checked,
      error: s.error,
      skipped: s.skipped,
    };
    if (s.raw)
      try {
        const item = signedManifest(s.raw, this.source.name, this.key);
        if (newer(item.version, this.current.version))
          result.candidate = {
            id: hash(s.raw),
            version: item.version,
            notes: item.notes,
            hot: item.host === this.current.host && item.type === "hot",
          };
      } catch {
        result.error = "签名校验失败，请重新检查";
      }
    return result;
  }
  async handle(wire: string, now = Date.now()): Promise<UpdateStatus> {
    if (!wire.startsWith(updatePrefix)) throw Error("无效更新操作");
    const command = wire.slice(updatePrefix.length);
    if (command === "enable" || command === "disable") {
      if (command === "enable")
        this.db
          .prepare("DELETE FROM preferences WHERE key='update-disabled'")
          .run();
      else
        this.db
          .prepare(
            "INSERT OR REPLACE INTO preferences VALUES('update-disabled','true')",
          )
          .run();
      return this.status();
    }
    if (command === "daily" || command === "check") {
      if (this.checking) return this.checking;
      this.db.exec("BEGIN IMMEDIATE");
      try {
        const s = this.read();
        if (
          (command === "daily" &&
            (!this.status().enabled || s.day === day(now))) ||
          (s.pending && now - s.pending < 30000)
        ) {
          this.db.exec("COMMIT");
          return this.status();
        }
        this.save({
          ...s,
          day: day(now),
          pending: now,
          checked: now,
          error: undefined,
        });
        this.db.exec("COMMIT");
      } catch (e) {
        this.db.exec("ROLLBACK");
        throw e;
      }
      this.checking = this.check(now).finally(() => {
        this.checking = undefined;
      });
      return this.checking;
    }
    const s = this.read();
    if (!s.raw || s.pending || s.error) throw Error("请重新检查版本");
    const id = hash(s.raw);
    const item = signedManifest(s.raw, this.source.name, this.key);
    if (command === "skip." + id) {
      this.save({ ...s, skipped: item.version });
      return this.status();
    }
    if (command !== "install." + id || this.status().candidate?.hot !== true)
      throw Error("请重新检查并确认目标版本");
    const bytes = await this.source.read(
      "updates/" + item.sha256 + ".json.gz",
      8000000,
    );
    const latest = this.read();
    if (this.source.isCurrent?.() === false)
      throw Error("更新来源已改变，请重新检查");
    if (!bytes || latest.raw !== s.raw || latest.error || latest.pending)
      throw Error("更新包不可用，请重新检查");
    activate(this.home, this.current, item, bytes, this.root);
    return this.status();
  }
  private async check(now: number) {
    let next: Partial<State>;
    try {
      const file = await this.source.read("latest.json", 64000);
      if (file) {
        const raw = file.toString();
        const item = signedManifest(raw, this.source.name, this.key);
        next = { latest: item.version, raw };
      } else {
        // Legacy repositories can report their source version but cannot authorize installation.
        const pkg = JSON.parse(
          (await this.source.read("package.json", 64000))?.toString() ?? "{}",
        );
        if (pkg.name !== "codex-task-desk") throw Error();
        next = { latest: version.parse(pkg.version), raw: undefined };
      }
    } catch (e) {
      next = {
        error:
          e instanceof Error &&
          /^(无法读取 Git|更新清单签名无效|更新来源不匹配)/.test(e.message)
            ? e.message
            : "检查更新失败，请检查网络或发布清单",
      };
    }
    const s = this.read();
    if (s.pending === now) this.save({ ...s, ...next, pending: undefined });
    return this.status();
  }
}

// Keep concurrent checks scoped to the source they started with. Re-read the
// saved preference on every request so another open board sees a switch too.
export class UpdateManager {
  private service?: Updates;
  private identity = "";
  constructor(
    private db: DatabaseSync,
    private current: Release,
    private root: string,
    private home: string,
  ) {}
  private resolve() {
    const choice = selection(this.home);
    const identity = JSON.stringify(choice);
    if (identity !== this.identity) {
      this.service = choice.source
        ? new Updates(
            this.db,
            updateSource(this.home, choice),
            this.current,
            this.root,
            this.home,
          )
        : undefined;
      this.identity = identity;
    }
    return choice;
  }
  status(): UpdateStatus {
    const choice = this.resolve();
    const state = this.service?.status() ?? {
      source: null,
      version: this.current.version,
      enabled: !this.db
        .prepare("SELECT 1 FROM preferences WHERE key='update-disabled'")
        .get(),
    };
    return {
      ...state,
      manual: choice.manual,
      distribution: packageSource,
      hasGitLab: !!choice.repo,
      hasGitHub: !!choice.githubOwner,
    };
  }
  async handle(wire: string) {
    const prefix = updatePrefix + "origin.";
    if (wire.startsWith(prefix)) {
      saveSelection(this.home, wire.slice(prefix.length));
    } else {
      this.resolve();
      if (!this.service) throw Error("请先选择更新来源");
      await this.service.handle(wire);
    }
    return this.status();
  }
}
