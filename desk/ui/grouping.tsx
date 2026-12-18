import { useState } from "react";
import { stages } from "../model";
import {
  GripVertical,
  Layers,
  ClipboardCheck,
  CalendarClock,
  CircleDot,
  Columns3,
  Tag,
} from "lucide-react";
import {
  orderedIds,
  moveColumn,
  dimensions,
  groupOpenTasks,
  type Dimension,
} from "../grouping";
import type { Kinds, Task } from "../model";

const groupingKey = "task-desk.board.grouping";
export function readGrouping(): Dimension {
  try {
    const value = localStorage.getItem(groupingKey);
    if (value && Object.hasOwn(dimensions, value)) return value as Dimension;
  } catch {
    /* Some embedded views disable storage. */
  }
  return "stage";
}

export function GroupSwitch({
  grouping,
  onChange,
}: {
  grouping: Dimension;
  onChange: (value: Dimension) => void;
}) {
  return (
    <div className="group-switch" role="group" aria-label="分栏依据">
      <span>
        <Columns3 size={14} />
        分栏
      </span>
      {Object.entries(dimensions).map(([key, label]) => (
        <button
          key={key}
          aria-pressed={grouping === key}
          onClick={() => {
            onChange(key as Dimension);
            try {
              localStorage.setItem(groupingKey, key);
            } catch {
              /* Session only. */
            }
          }}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

const orderKey = "task-desk.board.column-order";
type Orders = Partial<Record<Dimension, string[]>>;
function readOrders(): Orders {
  const result: Orders = {};
  try {
    const saved = JSON.parse(localStorage.getItem(orderKey) ?? "{}");
    for (const field of Object.keys(dimensions) as Dimension[]) {
      const ids = saved?.[field];
      if (Array.isArray(ids) && ids.every((id) => typeof id === "string"))
        result[field] = ids;
    }
  } catch {
    /* Storage may be unavailable in an embedded view. */
  }
  return result;
}

const stageIds = ["active", "review", "follow"] as const;
type LaneStage = (typeof stageIds)[number];
const stageIcons = {
  active: Layers,
  review: ClipboardCheck,
  follow: CalendarClock,
};
export function GroupedBoard({
  grouping,
  active,
  options,
  card,
  move,
  over,
  highlight,
}: {
  grouping: Dimension;
  active: Task[];
  options: Kinds["items"];
  card: (task: Task) => React.ReactNode;
  move: (task: Task, stage: LaneStage) => void;
  over: string;
  highlight: (id: string) => void;
}) {
  const [orders, setOrders] = useState(readOrders);
  const [drag, setDrag] = useState<{ field: Dimension; id: string }>();
  const source = drag?.field === grouping ? drag.id : undefined;
  const groups =
    grouping === "stage"
      ? stageIds.map((id) => ({
          id,
          label: stages[id],
          range: "",
          items: active.filter((t) => t.stage === id),
          stage: id,
        }))
      : groupOpenTasks(active, grouping, options).map((g) => ({
          ...g,
          stage: undefined,
        }));
  const byId = new Map(groups.map((g) => [g.id, g]));
  const saved = orders[grouping] ?? [];
  const ids = orderedIds([...byId.keys()], saved);
  function reorder(from: string, to: string) {
    const next = moveColumn(saved, ids, from, to);
    if (next === saved) return;
    const updated = { ...orders, [grouping]: next };
    setOrders(updated);
    try {
      localStorage.setItem(
        orderKey,
        JSON.stringify({ ...readOrders(), [grouping]: next }),
      );
    } catch {
      /* Session only. */
    }
  }
  function finish() {
    setDrag(undefined);
    highlight("");
  }
  if (!ids.length) return <p className="hint">没有符合条件的任务</p>;
  return (
    <div className={grouping === "stage" ? "lanes" : "lanes grouped-lanes"}>
      {ids.map((id, index) => {
        const { stage, items, label, range } = byId.get(id)!;
        const Icon = stage
          ? stageIcons[stage]
          : grouping === "kind"
            ? Tag
            : grouping === "created"
              ? CalendarClock
              : CircleDot;
        const target = "column:" + id;
        const dropping =
          source !== undefined && source !== id && over === target;
        return (
          <section
            key={grouping + ":" + id}
            className={
              dropping ? "column-target" : stage && over === stage ? "over" : ""
            }
            data-dragging={source === id || undefined}
            onDragOver={(e) => {
              if (source === undefined && !stage) return;
              e.preventDefault();
              highlight(source !== undefined ? target : stage!);
            }}
            onDrop={(e) => {
              if (source === undefined && !stage) return;
              e.preventDefault();
              if (source !== undefined) reorder(source, id);
              else if (stage) {
                const task = active.find(
                  (t) => t.id === e.dataTransfer.getData("text/plain"),
                );
                if (task) move(task, stage);
              }
              finish();
            }}
          >
            <h2
              className="column-title"
              draggable={ids.length > 1}
              title={
                ids.length > 1
                  ? "拖动调整栏顺序，或按 Option + 左右方向键移动"
                  : undefined
              }
              tabIndex={ids.length > 1 ? 0 : undefined}
              onKeyDown={(e) => {
                if (!e.altKey || !["ArrowLeft", "ArrowRight"].includes(e.key))
                  return;
                e.preventDefault();
                const to = ids[index + (e.key === "ArrowLeft" ? -1 : 1)];
                if (to !== undefined) reorder(id, to);
              }}
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData(
                  "application/x-task-desk-column",
                  target,
                );
                setDrag({ field: grouping, id });
                highlight(target);
              }}
              onDragEnd={finish}
            >
              <Icon size={16} />
              {label} <small>{items.length}</small>
              {range && <small className="end">{range}</small>}
              {ids.length > 1 && (
                <GripVertical size={15} className="column-grip" />
              )}
            </h2>
            {items.map(card)}
            {!items.length && (
              <p className="hint">{stage ? "拖入任务" : "暂无任务"}</p>
            )}
          </section>
        );
      })}
    </div>
  );
}
