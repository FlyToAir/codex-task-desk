import { test } from "node:test";
import assert from "node:assert/strict";
import { Alerts, collect, type Item } from "./menu/events";
import type { Task } from "./model";
import type { Thread } from "../shared/types";
function item(id: string, state: Item["state"], turn = "a"): Item {
  return { id, state, turn, task: "task", name: "name", at: 0 };
}
test("启动静默，普通未读按首条时间合并，已读自动移除，同一回合不重复发", () => {
  const a = new Alerts(),
    old = item("old", "结束未读"),
    one = item("1", "结束未读"),
    two = item("2", "结束未读");
  assert.deepEqual(a.tick([old], 0), []);
  assert.deepEqual(a.tick([old, one], 1000), []);
  assert.deepEqual(a.tick([one, two], 29000), []);
  assert.deepEqual(a.tick([one, two], 31000), [one, two]);
  assert.deepEqual(a.tick([one, two], 62000), []);
  assert.deepEqual(a.tick([item("1", "结束已读")], 63000), []);
  assert.deepEqual(a.tick([one], 96000), []);
  const next = item("1", "结束未读", "b");
  a.tick([next], 97000);
  assert.deepEqual(a.tick([next], 127000), [next]);
});
test("决策和异常立即触发并带上等待的未读，已读和关闭的任务撤回提醒", () => {
  const a = new Alerts(),
    run = item("1", "执行中"),
    wait = item("1", "待用户输入"),
    reply = item("2", "结束未读");
  a.tick([run], 0);
  a.tick([run, reply], 500);
  assert.deepEqual(a.tick([wait, reply], 800), [wait, reply]);
  assert.deepEqual(a.tick([wait], 900), []);
  const error = item("1", "执行失败");
  assert.deepEqual(a.tick([error], 1100), [error]);
  a.tick([item("3", "结束未读")], 2000);
  assert.deepEqual(a.tick([], 40000), []);
  a.tick([item("4", "结束未读")], 41000);
  assert.deepEqual(a.tick([item("4", "结束已读")], 74000), []);
});
test("共享会话仅计一次，优先别名，排除关闭任务与子代理", () => {
  const task = {
    id: "a",
    title: "demo",
    stage: "active",
    links: [
      { id: "x", alias: "alias" },
      { id: "y", alias: "" },
    ],
  } as Task;
  const t = {
    id: "x",
    kind: "user",
    fresh: true,
    runtime: { type: "active", activeFlags: ["waitingOnApproval"] },
  } as Thread;
  const list = collect(
    [task, task, { ...task, stage: "done", links: [{ id: "z", alias: "" }] }],
    [t, { ...t, id: "y", kind: "agent" }, { ...t, id: "z" }],
    new Map(),
  );
  assert.equal(list.length, 1);
  assert.equal(list[0].state, "待操作确认");
  assert.equal(list[0].name, "alias");
});
