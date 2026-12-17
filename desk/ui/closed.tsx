import { CalendarClock } from "lucide-react";
import type { Task } from "../model";
import { groupClosed } from "../closed";

export function ClosedBoard({
  tasks,
  card,
  filtering,
}: {
  tasks: Task[];
  card: (task: Task) => React.ReactNode;
  filtering: boolean;
}) {
  const { lanes, months } = groupClosed(tasks);
  return (
    <>
      <div className="lanes closed-lanes">
        {lanes.map(({ label, range, items }) => (
          <section key={label}>
            <h2>
              <CalendarClock size={16} />
              {label} <small>{items.length}</small>
              <small className="range">{range}</small>
            </h2>
            {items.map(card)}
            {!items.length && <p className="hint">暂无任务</p>}
          </section>
        ))}
      </div>
      {[...months].map(([month, items]) => (
        <details
          key={month + filtering}
          className="closed-month"
          open={filtering}
        >
          <summary>
            {month} <small>{items.length}</small>
          </summary>
          <div className="list">{items.map(card)}</div>
        </details>
      ))}
    </>
  );
}
