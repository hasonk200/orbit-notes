import { useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { projectTypeDrag, reorderVisible } from '../lib/reorder';

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id, i) => id === b[i]);
type Pending = { before: string[]; after: string[] };
type Motion = { id: string; offsets: number[] };
type Gesture = { ids: string[]; all: string[]; cancel: () => void; dispose: () => void };

/** Sort real, keyed rows. During a drag the DOM order stays put; only their transforms change. */
export function useTypeReorder(visible: string[], all: string[], save: (ids: string[]) => Promise<void>, onError: () => void) {
  const listRef = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const suppressClick = useRef(false);
  const landing = useRef<Map<string, number> | null>(null);
  const animations = useRef<Animation[]>([]);
  const [motion, setMotion] = useState<Motion | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  // Use the new DOM order on pointer-up, without briefly flashing the original order while IndexedDB writes.
  const order = pending && same(visible, pending.before) ? pending.after : visible;
  const rows = () => Array.from(listRef.current?.querySelectorAll<HTMLElement>(':scope > [data-type-id]') ?? []);

  useLayoutEffect(() => {
    const session = gesture.current;
    if (session && (!same(session.ids, visible) || !same(session.all, all))) session.cancel();
    if (pending && !same(visible, pending.before)) setPending(null);

    const old = landing.current;
    if (!old) return;
    landing.current = null;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    // Final few pixels settle from their last *visible* coordinates, even on a rapid direction change.
    for (const el of rows()) {
      const previous = old.get(el.dataset.typeId!);
      if (previous == null) continue;
      const dy = previous - el.getBoundingClientRect().top;
      if (Math.abs(dy) < 0.5 || typeof el.animate !== 'function') continue;
      animations.current.push(el.animate(
        [{ transform: `translateY(${dy}px)` }, { transform: 'translateY(0)' }],
        { duration: 150, easing: 'cubic-bezier(.2,.75,.25,1)' },
      ));
    }
  });
  useLayoutEffect(() => () => {
    gesture.current?.dispose();
    animations.current.forEach((a) => a.cancel());
  }, []);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>, id: string) => {
    if (gesture.current || !e.isPrimary || e.button !== 0) return;
    suppressClick.current = false;
    const group = e.currentTarget;
    const handle = group.firstElementChild;
    // Collections are links of their own. Touch keeps native scrolling and tapping.
    if (e.pointerType === 'touch' || !(handle instanceof HTMLElement) || !handle.contains(e.target as Node)
        || pending || visible.length < 2) return;
    animations.current.forEach((a) => a.cancel());
    animations.current = [];
    const boxes = rows().map((row) => row.getBoundingClientRect());
    const from = visible.indexOf(id);
    if (from < 0 || boxes.length !== visible.length) return;
    const scroll = group.closest<HTMLElement>('.sb-scroll');
    const initialTop = scroll?.scrollTop ?? 0;
    const startY = e.clientY;
    const pointer = e.pointerId;
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    let y = startY, active = false, frame = 0, lastTick = 0;

    const project = () => projectTypeDrag(boxes, from, y - startY + (scroll?.scrollTop ?? 0) - initialTop);
    const schedule = () => { if (active && !frame) frame = requestAnimationFrame(draw); };
    const draw = (now: number) => {
      frame = 0;
      if (scroll) {
        const bounds = scroll.getBoundingClientRect();
        const edge = Math.min(32, bounds.height / 4);
        const direction = y < bounds.top + edge ? -1 : y > bounds.bottom - edge ? 1 : 0;
        const before = scroll.scrollTop;
        if (direction) scroll.scrollTop += direction * Math.min(16, Math.max(3, (now - lastTick) * 0.46));
        if (scroll.scrollTop !== before) schedule(); // continue while held near an edge
      }
      lastTick = now;
      setMotion({ id, offsets: project().offsets });
    };
    const dispose = () => {
      listeners.abort();
      cancelAnimationFrame(frame);
      if (active) document.body.classList.remove('is-sorting');
      if (handle.hasPointerCapture(pointer)) handle.releasePointerCapture(pointer);
      gesture.current = null;
    };
    const finish = (commit: boolean) => {
      dispose();
      if (!active) return;
      suppressClick.current = true;
      landing.current = new Map(rows().map((el) => [el.dataset.typeId!, el.getBoundingClientRect().top]));
      setMotion(null);
      if (!commit) return;
      const { slot } = project();
      if (slot === from) return;
      const to = slot > from ? slot + 1 : slot; // reorderVisible takes an insertion boundary
      const next = reorderVisible(all, visible, id, to);
      const optimistic = { before: visible, after: reorderVisible(visible, visible, id, to) };
      setPending(optimistic);
      void save(next).catch(() => {
        setPending((p) => p === optimistic ? null : p);
        onError();
      });
    };
    gesture.current = { ids: visible, all, dispose, cancel: () => finish(false) };
    window.addEventListener('pointermove', (ev) => {
      if (ev.pointerId !== pointer) return;
      y = ev.clientY;
      if (!active) {
        if (Math.abs(y - startY) < 6) return;
        active = true;
        handle.setPointerCapture(pointer);
        document.body.classList.add('is-sorting');
      }
      if (ev.cancelable) ev.preventDefault();
      schedule();
    }, options);
    window.addEventListener('pointerup', (ev) => {
      if (ev.pointerId !== pointer) return;
      y = ev.clientY;
      finish(true);
    }, options);
    const cancelPointer = (ev: PointerEvent) => { if (ev.pointerId === pointer) finish(false); };
    window.addEventListener('pointercancel', cancelPointer, options);
    handle.addEventListener('lostpointercapture', cancelPointer, options);
    window.addEventListener('blur', () => finish(false), options);
    window.addEventListener('resize', () => finish(false), options);
    window.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && active) { ev.preventDefault(); ev.stopPropagation(); finish(false); }
    }, { ...options, capture: true });
    scroll?.addEventListener('scroll', schedule, { ...options, passive: true });
  };
  const onClickCapture = (e: MouseEvent) => {
    if (e.detail === 0 || !suppressClick.current) return; // keyboard activation stays native
    suppressClick.current = false;
    e.preventDefault();
    e.stopPropagation();
  };
  return { listRef, order, motion, onPointerDown, onClickCapture };
}
