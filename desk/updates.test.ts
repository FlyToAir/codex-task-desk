import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { gzipSync } from "node:zlib";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Store } from "./server/store";
import { type Source } from "./server/update-source";
import { Updates } from "./server/updates";
import { hash, updateDirectory, readRelease } from "./server/release";
import { running, newer } from "./server/update-package";
import { updateRequest } from "./updates";
import { inputs } from "./server/api";

function fixture(t: import("node:test").TestContext) {
  const home = mkdtempSync(join(tmpdir(), "desk-updates-")),
    store = new Store(home);
  t.after(() => {
    store.db.close();
    rmSync(home, { recursive: true, force: true });
  });
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const root = resolve("releases/task-desk/plugins/codex-task-desk");
  const base = running(root, home);
  const file = gzipSync(
    JSON.stringify({
      html: '<div id="root">__TASK_DESK_UI__</div><script type="module">export {}</script>',
      worker: "// isolated test",
    }),
  );
  const fields = {
    product: "codex-task-desk",
    version: "8.0.0",
    type: "hot",
    source: "GitHub",
    notes: ["测试"],
    host: base.host,
    sha256: hash(file),
  };
  const calls: string[] = [];
  const files = new Map<string, Buffer>([
    ["updates/" + hash(file) + ".json.gz", file],
  ]);
  function publish(extra: object = {}) {
    const payload = JSON.stringify({ ...fields, ...extra });
    const signature = sign(null, Buffer.from(payload), privateKey).toString(
      "base64",
    );
    files.set(
      "latest.json",
      Buffer.from(JSON.stringify({ payload, signature })),
    );
  }
  publish();
  const source: Source = {
    name: "GitHub",
    async read(path) {
      calls.push(path);
      return files.get(path) ?? null;
    },
  };
  const service = () =>
    new Updates(
      store.db,
      source,
      base,
      root,
      home,
      publicKey.export({ type: "spki", format: "pem" }).toString(),
    );
  const ptr = join(home, updateDirectory, base.host + ".current");
  return { service, calls, files, ptr, home, base, publish, source };
}
const cmd = (...args: Parameters<typeof updateRequest>) =>
  inputs.desk_settings.parse(updateRequest(...args)).model;
test("每天首次打开按本地自然日跨窗口去重，主动检查可绕过，禁用只影响自动", async (t) => {
  const { service, calls } = fixture(t);
  const a = service(),
    b = service();
  const first = +new Date(2026, 11, 31, 23, 59),
    second = +new Date(2027, 0, 1, 0, 1);
  await Promise.all([
    a.handle(cmd("daily"), first),
    b.handle(cmd("daily"), first),
  ]);
  await service().handle(cmd("daily"), first + 1000);
  assert.equal(calls.length, 1);
  await b.handle(cmd("daily"), second);
  await a.handle(cmd("check"), second + 1);
  assert.equal(calls.length, 3);
  await a.handle(cmd("disable"));
  await b.handle(cmd("daily"), second + 86400000);
  assert.equal(calls.length, 3);
  await a.handle(cmd("check"), second + 86400001);
  assert.equal(calls.length, 4);
  assert.equal(service().status().enabled, false);
  await b.handle(cmd("enable"));
  assert.equal(a.status().enabled, true);
});
test("检查和跳过都不下载，手动确认绑定签名清单，保留完整旧版", async (t) => {
  const { service, calls, base, ptr, home } = fixture(t);
  const a = service();
  const info = await a.handle(cmd("check"));
  const id = info.candidate!.id;
  await a.handle(cmd("skip", id));
  assert.equal(service().status().skipped, "8.0.0");
  await assert.rejects(a.handle(cmd("install", "0".repeat(64))));
  assert.deepEqual(calls, ["latest.json"]);
  assert.equal(existsSync(ptr), false);
  await a.handle(cmd("install", id));
  assert.equal(calls.length, 2);
  assert.equal(readFileSync(ptr + ".previous", "utf8"), base.id);
  assert.equal(
    readRelease(
      join(home, updateDirectory),
      readFileSync(ptr, "utf8"),
      base.host,
    ).version,
    "8.0.0",
  );
  await assert.rejects(a.handle(cmd("install", id)));
});
test("错误签名、错源、损坏下载、完整更新与过期确认均不切换指针", async (t) => {
  const { service, files, publish, ptr, source } = fixture(t);
  const a = service();
  files.set(
    "latest.json",
    Buffer.from(files.get("latest.json")!.toString().replace("8.0.0", "9.0.0")),
  );
  assert.match((await a.handle(cmd("check"))).error!, /签名/);
  publish({ source: "GitLab" });
  assert.match((await a.handle(cmd("check"))).error!, /来源/);
  publish({ host: "0".repeat(64) });
  const full = (await a.handle(cmd("check"))).candidate!;
  assert.equal(full.hot, false);
  await assert.rejects(a.handle(cmd("install", full.id)));
  publish();
  const hot = (await a.handle(cmd("check"))).candidate!;
  await assert.rejects(a.handle(cmd("install", full.id)));
  files.delete([...files.keys()][0]);
  await assert.rejects(a.handle(cmd("install", hot.id)));
  source.read = async () => Buffer.from("broken");
  await assert.rejects(a.handle(cmd("install", hot.id)), /校验/);
  assert.equal(existsSync(ptr), false);
});
test("源码仓没有签名包时只报告版本，不安装；失败后当天不轮询", async (t) => {
  const { service, files, calls, source } = fixture(t);
  const a = service();
  files.delete("latest.json");
  files.set(
    "package.json",
    Buffer.from('{"name":"codex-task-desk","version":"9.0.0"}'),
  );
  const info = await a.handle(cmd("daily"));
  assert.equal(info.latest, "9.0.0");
  assert.equal(info.candidate, undefined);
  source.read = async () => {
    calls.push("offline");
    throw Error("offline");
  };
  assert.ok((await a.handle(cmd("check"))).error);
  await a.handle(cmd("daily"));
  assert.equal(calls.length, 3);
  assert.ok(newer("0.10.0", "0.9.9"));
  assert.ok(!newer("0.6.33", "0.6.37"));
});

import {
  packageSource,
  resolveSelection,
  saveSelection,
  selection,
  updateSource,
} from "./server/update-source";
import { UpdateManager } from "./server/updates";
const ssh = "git@git.example.org:team/codex-task-desk.git";
test("发行来源优先于旧的自动记录，用户手动选择优先，信息不足不自动联网", () => {
  const old = { source: "GitLab", repo: ssh, githubOwner: "demo-team" };
  assert.equal(resolveSelection(old, "GitHub").source, "GitHub");
  assert.equal(
    resolveSelection({ ...old, manual: true }, "GitHub").source,
    "GitLab",
  );
  assert.equal(
    resolveSelection({ source: "GitHub" }, "GitLab", ssh).source,
    "GitLab",
  );
  assert.equal(resolveSelection(old).source, "GitLab");
  assert.equal(resolveSelection(old, "GitLab").repo, ssh);
  assert.equal(resolveSelection({ source: "GitHub" }, "GitHub").source, null);
  assert.equal(
    resolveSelection({ source: "GitHub", githubOwner: "../invalid" }, "GitHub")
      .source,
    null,
  );
  assert.equal(
    resolveSelection({ source: "GitHub", githubOwner: "demo-team" }, "GitHub")
      .githubOwner,
    "demo-team",
  );
  assert.equal(
    resolveSelection({ source: "GitHub", githubOwner: "demo-team" }).source,
    "GitHub",
  );
  assert.equal(
    resolveSelection({ source: "GitLab", repo: "bad" }).source,
    null,
  );
  assert.equal(resolveSelection(null).source, null);
  assert.throws(
    () => updateSource(".", resolveSelection(null)),
    /选择更新来源/,
  );
});
test("新安装匹配打包来源，切换持久化并能跨窗口恢复自动识别", async (t) => {
  const { home, base } = fixture(t);
  const store = new Store(home);
  t.after(() => store.db.close());
  const manager = () => new UpdateManager(store.db, base, "", home);
  const first = manager(),
    other = manager();
  assert.equal(first.status().source, null);
  assert.equal(first.status().distribution, packageSource);
  assert.throws(() => saveSelection(home, "GitHub.bad/owner"), /所有者/);
  assert.throws(() => saveSelection(home, "GitHub"), /所有者/);
  assert.throws(() => saveSelection(home, "GitLab"), /仓库地址/);
  assert.ok(
    readFileSync(
      resolve(
        "releases/task-desk/plugins/codex-task-desk/runtime/server/worker.mjs",
      ),
      "utf8",
    ).includes("task-desk-distribution:" + packageSource),
  );
  await first.handle(cmd("origin", "GitHub.demo-team"));
  const oldSource = updateSource(home);
  assert.equal(other.status().source, "GitHub");
  const target =
    "GitLab." + Buffer.from("git.example.org:team").toString("base64url");
  await first.handle(cmd("origin", target));
  assert.equal(oldSource.isCurrent!(), false);
  assert.equal(other.status().source, "GitLab");
  assert.equal(other.status().manual, true);
  assert.equal(selection(home).repo, ssh);
  await first.handle(cmd("origin", "GitHub"));
  await manager().handle(cmd("origin", "GitLab"));
  assert.equal(selection(home).repo, ssh);
  assert.throws(() =>
    saveSelection(
      home,
      "GitLab." + Buffer.from("bad@host:../team").toString("base64url"),
    ),
  );
  assert.equal(selection(home).repo, ssh);
  await other.handle(cmd("origin", "auto"));
  assert.equal(first.status().source, packageSource);
  assert.equal(first.status().manual, false);
});
test("下载期间其他窗口换源时拒绝切换版本", async (t) => {
  const { service, source, ptr } = fixture(t);
  const a = service();
  const { candidate } = await a.handle(cmd("check"));
  source.isCurrent = () => false;
  await assert.rejects(a.handle(cmd("install", candidate!.id)), /来源已改变/);
  assert.equal(existsSync(ptr), false);
});
