import test from "node:test";
import assert from "node:assert/strict";
import { groupOpenTasks, moveColumn, orderedIds } from "./grouping";
import type { Task } from "./model";

const task = (id: string, fields: Partial<Task> = {}): Task => ({
  id,
  title: id,
  version: 1,
  kind: "dev",
  project: "demo",
  goal: "",
  note: "",
  stage: "active",
  due: "",
  block: "",
  auto: false,
  links: [],
  ...fields,
});
test("按本地自然日分栏，跨年、估算时间、未知时间和倒序", () => {
  const at = (n: number, h = 0) => +new Date(2026, 0, 2 - n, h);
  const tasks = [
    task("unknown"),
    task("closed", { stage: "done", createdAt: at(0) }),
    ...[0, 6, 1, 7].map((n) =>
      task(String(n), { createdAt: at(n), createdEstimated: true }),
    ),
    task("new", { createdAt: at(0, 11), stage: "planned" }),
  ];
  const groups = groupOpenTasks(tasks, "created", [], new Date(at(0, 12)));
  assert.deepEqual(
    groups.map((g) => g.items.map((t) => t.id)),
    [["new", "0"], ["1", "6"], ["7"], ["unknown"]],
  );
  assert.equal(tasks[0].id, "unknown");
  assert.equal(groupOpenTasks([], "created", []).length, 3);
});
test("类型按配置顺序，保留旧类型，隐藏空列", () => {
  const groups = groupOpenTasks(
    [task("a"), task("b", { kind: "old" }), task("c", { kind: "bug" })],
    "kind",
    ["bug", "unused", "dev"].map((id) => ({ id, name: id })),
  );
  assert.deepEqual(
    groups.map((g) => g.label),
    ["bug", "dev", "old"],
  );
});
test("当前状态独立于阶段，未设置合并，已关闭排除", () => {
  const groups = groupOpenTasks(
    [
      task("a"),
      task("b", { progress: null, stage: "follow" }),
      task("c", { progress: "qa", stage: "review" }),
      task("d", { stage: "done" }),
    ],
    "progress",
    [{ id: "qa", name: "测试中" }],
  );
  assert.deepEqual(
    groups.map((g) => [g.label, g.items.length]),
    [
      ["测试中", 1],
      ["未设置", 2],
    ],
  );
});

test("整栏跨位置移动，不改变原数组或隐藏栏的位置", () => {
  const saved = ["a", "b", "hidden", "c"];
  const visible = ["a", "b", "c"];
  assert.deepEqual(moveColumn(saved, visible, "c", "a"), [
    "c",
    "a",
    "hidden",
    "b",
  ]);
  assert.deepEqual(moveColumn(saved, visible, "a", "c"), [
    "b",
    "c",
    "hidden",
    "a",
  ]);
  assert.deepEqual(saved, ["a", "b", "hidden", "c"]);
  assert.equal(moveColumn(saved, visible, "hidden", "a"), saved);
});
test("未设置状态可拖动，新栏排在已保存顺序之后", () => {
  const next = moveColumn([], ["dev", ""], "", "dev");
  assert.deepEqual(orderedIds(["dev", "qa", ""], next), ["", "dev", "qa"]);
  assert.deepEqual(orderedIds(["qa", ""], next), ["", "qa"]);
});
