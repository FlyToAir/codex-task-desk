import { useEffect, useRef, useState } from "react";

type Target = {
  id: string;
  memberId?: string;
  row: HTMLElement;
  name: string;
  summary?: string;
};
type Preview = Target & { anchor: DOMRect; pinned: boolean };

// A diagonal path to the near edge of the popover can cross several other rows.
export function towardPreview(
  x: number,
  y: number,
  lastX: number,
  lastY: number,
  box: DOMRect,
) {
  const edge = lastX < box.left ? box.left : box.right;
  const dx = x - lastX;
  if (!dx || (edge - x) * dx < 0) return false;
  const atEdge = lastY + ((y - lastY) * (edge - lastX)) / dx;
  return atEdge >= box.top - 16 && atEdge <= box.bottom + 16;
}

export function usePreview() {
  const [peek, setPeek] = useState<Preview>();
  const panel = useRef<HTMLDivElement>(null);
  const timer = useRef<number>(0);
  const lastScroll = useRef(-Infinity);
  const approaching = useRef(false);
  const pending = useRef<(() => void) | undefined>(undefined);
  function cancel() {
    window.clearTimeout(timer.current);
    pending.current = undefined;
  }
  function dismissPreview() {
    cancel();
    setPeek(undefined);
  }
  function pin(target: Target) {
    cancel();
    if (!target.memberId && peek?.row === target.row && peek.pinned)
      return dismissPreview();
    setPeek({
      ...target,
      pinned: true,
      anchor: target.row.getBoundingClientRect(),
    });
  }
  function hover(target: Target, event: React.PointerEvent) {
    if (
      event.pointerType !== "mouse" ||
      event.buttons ||
      peek?.pinned ||
      performance.now() - lastScroll.current < 300 ||
      document.querySelector(":popover-open, dialog[open]")
    )
      return;
    cancel();
    if (peek?.row === target.row) return;
    pending.current = () => {
      pending.current = undefined;
      if (
        target.row.isConnected &&
        target.row.matches(":hover") &&
        !document.querySelector(":popover-open, dialog[open]")
      )
        setPeek({
          ...target,
          pinned: false,
          anchor: target.row.getBoundingClientRect(),
        });
    };
    timer.current = window.setTimeout(
      pending.current,
      approaching.current ? 400 : 320,
    );
  }
  function leave() {
    cancel();
    if (!peek || peek.pinned) return;
    timer.current = window.setTimeout(() => {
      if (
        !document.querySelector(".side-list:popover-open") &&
        !panel.current?.matches(":hover, :has(:focus-visible)") &&
        !peek.row.matches(":hover")
      )
        dismissPreview();
    }, 400);
  }
  useEffect(() => {
    if (peek && !peek.row.isConnected) dismissPreview();
  });
  useEffect(() => {
    let lastX = 0,
      lastY = 0;
    function moving(e: PointerEvent) {
      const box = panel.current?.getBoundingClientRect();
      approaching.current =
        !!box && towardPreview(e.clientX, e.clientY, lastX, lastY, box);
      lastX = e.clientX;
      lastY = e.clientY;
      if (!peek || peek.pinned || e.buttons || !box) return;
      const target = e.target as Node;
      if (panel.current?.contains(target) || peek.row.contains(target))
        cancel();
      else if (approaching.current) {
        // Keep the old preview while moving through a neighbouring row.
        // Let the new row take over only once the pointer settles on it.
        if (pending.current) {
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(pending.current, 400);
        } else leave();
      }
    }
    function outside(e: PointerEvent) {
      if (
        !peek?.pinned &&
        !panel.current?.contains(e.target as Node) &&
        !peek?.row.contains(e.target as Node)
      )
        dismissPreview();
    }
    function keyboard(e: KeyboardEvent) {
      if (
        e.key !== "Escape" ||
        document.querySelector(".side-list:popover-open")
      )
        return;
      if (!peek) return cancel();
      if (panel.current?.contains(document.activeElement))
        peek.row
          .querySelector<HTMLButtonElement>(".thread-pin")
          ?.focus({ preventScroll: true });
      dismissPreview();
    }
    function scrolling(event: Event) {
      if (
        event.target instanceof Element &&
        event.target.closest(".kind-menu, .peek, .q-pop")
      )
        return;
      document
        .querySelectorAll<HTMLElement>(".task-actions:popover-open")
        .forEach((menu) => menu.hidePopover());
      lastScroll.current = performance.now();
      if (!peek?.pinned) dismissPreview();
    }
    function blur() {
      if (!peek?.pinned) dismissPreview();
    }
    window.addEventListener("scroll", scrolling, true);
    window.addEventListener("wheel", scrolling, { passive: true });
    window.addEventListener("blur", blur);
    window.addEventListener("resize", dismissPreview);
    document.addEventListener("pointermove", moving, true);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", keyboard);
    return () => {
      cancel();
      window.removeEventListener("scroll", scrolling, true);
      window.removeEventListener("wheel", scrolling);
      window.removeEventListener("blur", blur);
      window.removeEventListener("resize", dismissPreview);
      document.removeEventListener("pointermove", moving, true);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", keyboard);
    };
  }, [peek]);
  return {
    peek,
    panel,
    dismissPreview,
    pin,
    hover,
    leave,
    cancel,
    togglePin() {
      cancel();
      setPeek((p) => p && { ...p, pinned: !p.pinned });
    },
  };
}
