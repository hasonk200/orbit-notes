import { useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { projectTypeDrag, reorderVisible } from '../lib/reorder';

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id, i) => id === b[i]);
type Pending = { before: string[]; after: string[] };
type Gesture = { ids: string[]; all: string[]; cancel: () => void; dispose: () => void };
type Landing = { id: string; old: Map<string, number>; shadowTop: number; clear: () => void };
const translate = (y: number) => `translate3d(0, ${y}px, 0)`;

/** A translucent preview with the type icon and label follows the pointer; real rows open a slot. */
export function useTypeReorder(visible: string[], all: string[], save: (ids: string[]) => Promise<void>, onError: () => void) {
  const listRef = useRef<HTMLDivElement>(null);
  const shadowRef = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const suppressClick = useRef(false);
  const landing = useRef<Landing | null>(null);
  const animations = useRef<Animation[]>([]);
  const [, requestLanding] = useState(0);
  const [pending, setPending] = useState<Pending | null>(null);
  // Don't flash the old order while the IndexedDB write is completing.
  const order = pending && same(visible, pending.before) ? pending.after : visible;
  const rows = () => Array.from(listRef.current?.querySelectorAll<HTMLElement>(':scope > [data-type-id]') ?? []);
  const stopAnimations = () => {
    for (const a of animations.current) a.cancel();
    animations.current = [];
  };

  useLayoutEffect(() => {
    const session = gesture.current;
    if (session && (!same(session.ids, visible) || !same(session.all, all))) session.cancel();
    if (pending && !same(visible, pending.before)) setPending(null);

    const drop = landing.current;
    const list = listRef.current;
    const shadow = shadowRef.current;
    if (!drop || !list || !shadow) return;
    landing.current = null;
    // Reset the transforms and animate from the last *painted* positions, all before the next paint.
    drop.clear();
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || typeof shadow.animate !== 'function') return;
    const elements = rows();
    const placed = elements.find((el) => el.dataset.typeId === drop.id);
    const timing = { duration: 160, easing: 'cubic-bezier(.22,1,.36,1)' };
    const tops = elements.map((el) => el.getBoundingClientRect().top);
    if (placed) {
      const origin = list.getBoundingClientRect().top;
      animations.current.push(shadow.animate(
        [{ transform: translate(drop.shadowTop - origin), opacity: 1 },
          { transform: translate(tops[elements.indexOf(placed)] - origin), opacity: 0 }],
        timing,
      ));

    }
    for (let i = 0; i < elements.length; i++) {
      const el = elements[i];
      const previous = drop.old.get(el.dataset.typeId!);
      if (el === placed || previous == null) continue;
      const dy = previous - tops[i];
      if (Math.abs(dy) >= 0.5) animations.current.push(el.animate(
        [{ transform: translate(dy) }, { transform: translate(0) }],
        timing,
      ));
    }
  });
  useLayoutEffect(() => () => {
    gesture.current?.dispose();
    landing.current?.clear();
    stopAnimations();
  }, []);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>, id: string) => {
    if (gesture.current || !e.isPrimary || e.button !== 0) return;
    suppressClick.current = false;
    const group = e.currentTarget;
    const handle = group.firstElementChild;
    const list = listRef.current;
    const shadow = shadowRef.current;
    // A collection is a link in its own right. Leave native scrolling/taps alone on touch.
    if (!list || !shadow || e.pointerType === 'touch' || !(handle instanceof HTMLElement)
        || !handle.contains(e.target as Node) || pending || visible.length < 2) return;
    stopAnimations();
    const elements = rows();
    const boxes = elements.map((el) => el.getBoundingClientRect());
    const from = visible.indexOf(id);
    if (from < 0 || boxes.length !== visible.length) return;
    const shadowOffset = boxes[from].top - list.getBoundingClientRect().top;
    const scroll = group.closest<HTMLElement>('.sb-scroll');
    const scrollBounds = scroll?.getBoundingClientRect();
    const initialTop = scroll?.scrollTop ?? 0;
    const startY = e.clientY;
    const pointer = e.pointerId;
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    let y = startY, active = false, frame = 0, slot = from;

    const project = () => projectTypeDrag(boxes, from, y - startY + (scroll?.scrollTop ?? 0) - initialTop, slot);
    const schedule = () => { if (active && !frame) frame = requestAnimationFrame(draw); };
    const draw = () => {
      frame = 0;
      if (scroll && scrollBounds) {
        const edge = Math.min(36, scrollBounds.height / 4);
        const strength = y < scrollBounds.top + edge ? (y - scrollBounds.top - edge) / edge
          : y > scrollBounds.bottom - edge ? (y - scrollBounds.bottom + edge) / edge : 0;
        const before = scroll.scrollTop;
        if (strength) scroll.scrollTop += Math.sign(strength) * Math.max(1, 14 * Math.min(1, Math.abs(strength)) ** 2);
        if (scroll.scrollTop !== before) schedule(); // held near an edge
      }
      const next = project();
      shadow.style.transform = translate(shadowOffset + next.offsets[from]);
      // A pointer move does not render Sidebar or restyle neighbours unless the slot changes.
      if (next.slot !== slot) {
        slot = next.slot;
        for (let i = 0; i < elements.length; i++) {
          if (i !== from) elements[i].style.setProperty('--type-slide', `${next.offsets[i]}px`);
        }
      }
    };
    const clear = () => {
      list.classList.remove('is-dragging');
      group.classList.remove('is-held');
      shadow.style.removeProperty('height');
      shadow.style.removeProperty('transform');
      shadow.replaceChildren();
      for (const el of elements) el.style.removeProperty('--type-slide');
    };
    const stop = () => {
      listeners.abort();
      cancelAnimationFrame(frame);
      if (active) document.body.classList.remove('is-sorting');
      if (handle.hasPointerCapture(pointer)) handle.releasePointerCapture(pointer);
      gesture.current = null;
    };
    const finish = (commit: boolean) => {
      stop();
      if (!active) return;
      suppressClick.current = true;
      landing.current = {
        id, clear, shadowTop: shadow.getBoundingClientRect().top,
        old: new Map(elements.map((el) => [el.dataset.typeId!, el.getBoundingClientRect().top])),
      };
      requestLanding((n) => n + 1);
      const picked = project().slot;
      if (!commit || picked === from) return;
      const to = picked > from ? picked + 1 : picked; // reorderVisible takes an insertion boundary
      const next = reorderVisible(all, visible, id, to);
      const optimistic = { before: visible, after: reorderVisible(visible, visible, id, to) };
      setPending(optimistic);
      void save(next).catch(() => {
        setPending((p) => p === optimistic ? null : p);
        onError();
      });
    };
    gesture.current = { ids: visible, all, cancel: () => finish(false), dispose: () => { stop(); clear(); } };
    window.addEventListener('pointermove', (ev) => {
      if (ev.pointerId !== pointer) return;
      y = ev.clientY;
      if (!active) {
        if (Math.abs(y - startY) < 6) return;
        active = true;
        handle.setPointerCapture(pointer);
        // Copy only visual identity, not the interactive button, count, or collections.
        shadow.replaceChildren(...Array.from(handle.querySelectorAll(':scope > .nav-icon, :scope > .nav-label'),
          (part) => part.cloneNode(true)));
        shadow.style.height = `${handle.getBoundingClientRect().height}px`;
        shadow.style.transform = translate(shadowOffset);
        group.classList.add('is-held');
        list.classList.add('is-dragging');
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
    if (e.detail === 0 || !suppressClick.current) return;
    suppressClick.current = false;
    e.preventDefault();
    e.stopPropagation();
  };
  return { listRef, shadowRef, order, onPointerDown, onClickCapture };
}
