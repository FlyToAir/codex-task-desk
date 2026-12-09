import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import type { Method } from "./api.js";
import {
  describe,
  installedAt,
  launcherId,
  readRelease,
  updateDirectory,
  type Release,
} from "./release.js";

type Reply = {
  id: number;
  error?: string;
  value?: object;
  busy: boolean;
  ready?: boolean;
  protocol?: number;
};
type Pending = { resolve: (value: object) => void; reject: (e: Error) => void };
class Backend {
  readonly worker: Worker;
  readonly ready: Promise<void>;
  readonly pending = new Map<number, Pending>();
  private serial = 0;
  dead = false;
  busy = false;
  constructor(dir: string, installed: number, home: string) {
    this.worker = new Worker(join(dir, "runtime/server/worker.mjs"), {
      workerData: { installedAt: installed, home },
      stdout: true,
      stderr: true,
    });
    this.worker.stdout.resume();
    this.worker.stderr.resume();
    this.ready = new Promise((resolve, reject) => {
      const fail = () => {
        this.dead = true;
        clearTimeout(timer);
        const error = Error("工作台服务已停止，请刷新后核对操作结果");
        reject(error);
        for (const p of this.pending.values()) p.reject(error);
        this.pending.clear();
      };
      const timer = setTimeout(() => {
        fail();
        void this.worker.terminate();
      }, 8000);
      this.worker.once("error", fail);
      this.worker.once("exit", fail);
      this.worker.on("message", (reply: Reply) => {
        if (reply.ready) {
          if (reply.protocol !== 1) {
            fail();
            void this.worker.terminate();
            return;
          }
          clearTimeout(timer);
          resolve();
          return;
        }
        this.busy = reply.busy;
        const p = this.pending.get(reply.id);
        if (!p) return;
        this.pending.delete(reply.id);
        if (reply.error) p.reject(Error(reply.error));
        else p.resolve(reply.value ?? {});
      });
    });
  }
  request(name: Method, args: object) {
    return new Promise<object>((resolve, reject) => {
      if (this.dead) return reject(Error("服务正在恢复，请稍后刷新"));
      const id = ++this.serial;
      this.pending.set(id, { resolve, reject });
      try {
        this.worker.postMessage({ id, name, args });
      } catch (e) {
        this.pending.delete(id);
        reject(e);
      }
    });
  }
}
type Running = { release: Release; backend: Backend; html: string };
export class Supervisor {
  private active?: Running;
  private previous?: Running;
  private refused = "";
  private checking?: Promise<void>;
  private readonly location: string;
  private readonly installed: number;
  private readonly base: Release;
  private stopped = false;
  constructor(
    private root: string,
    private home: string,
  ) {
    this.location = join(home, updateDirectory);
    this.installed = installedAt(root);
    const version = JSON.parse(
      readFileSync(join(root, ".codex-plugin/plugin.json"), "utf8"),
    ).version;
    this.base = describe(root, version, launcherId(root));
  }
  private async start(release: Release, dir: string) {
    const html = readFileSync(join(dir, "runtime/ui/index.html"), "utf8");
    if (!html.includes('id="root"') || !html.includes("task-desk-view"))
      throw Error("工作台页面不完整");
    const backend = new Backend(dir, this.installed, this.home);
    await backend.ready;
    if (this.stopped) {
      void backend.worker.terminate();
      throw Error("工作台已关闭");
    }
    return { release, html, backend };
  }
  private async candidate(id: string) {
    const release = readRelease(this.location, id, this.base.host);
    return this.start(release, join(this.location, id));
  }
  private async check() {
    if (this.stopped) throw Error("工作台已关闭");
    if (this.active?.backend.dead) {
      this.refused = this.active.release.id;
      this.active = this.previous;
      this.previous = undefined;
    }
    const cold = !this.active || this.active.backend.dead;
    if (cold) this.active = await this.start(this.base, this.root);
    const current = this.active!;
    if (current.backend.pending.size || current.backend.busy) return;
    let id: string;
    try {
      id = readFileSync(
        join(this.location, this.base.host + ".current"),
        "utf8",
      ).trim();
    } catch {
      return;
    }
    if (id === current.release.id) {
      this.refused = "";
      return;
    }
    if (id === this.refused) return;
    try {
      const next = await this.candidate(id);
      if (current.backend.pending.size || current.backend.busy) {
        void next.backend.worker.terminate();
        return;
      }
      this.active = next;
      this.refused = "";
      void this.previous?.backend.worker.terminate();
      this.previous = current;
      current.backend.worker.postMessage({ pause: true });
    } catch (error) {
      this.refused = id;
      if (cold && !this.stopped) {
        try {
          const previous = readFileSync(
            join(this.location, this.base.host + ".current.previous"),
            "utf8",
          ).trim();
          if (previous !== id && previous !== this.base.id) {
            this.active = await this.candidate(previous);
            this.previous = current;
          }
        } catch {
          /* The bundled release is already running. */
        }
      }
      console.error(
        "Task Desk: candidate rejected, serving the last working version",
        error instanceof Error ? error.message : "unknown",
      );
    }
  }
  async current() {
    this.checking ??= this.check().finally(() => {
      this.checking = undefined;
    });
    await this.checking;
    return this.active!;
  }
  async call(name: Method, args: object) {
    const current = await this.current();
    const data = await current.backend.request(name, args);
    if (name !== "desk_snapshot") return data;
    const { version, id, ui } = current.release;
    return { ...data, release: { version, id, ui, failed: !!this.refused } };
  }
  stop() {
    this.stopped = true;
    void this.active?.backend.worker.terminate();
    void this.previous?.backend.worker.terminate();
  }
}
