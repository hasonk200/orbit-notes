/**
 * When you pick another option in a segmented control or a row of tabs, the highlight glides from
 * the old option to the new one instead of jumping. Every group of tabs shares this one listener,
 * so the components only need their usual "active" class.
 */
const GROUPS = '.segmented, .tasks-tabs, .day-tabs, .m-seg, .m-nav, .palette-scope, .month-strip';
const ACTIVE = '.active, .is-active, [aria-pressed="true"]';

export function initSlideHighlight() {
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  document.addEventListener(
    'click',
    (e) => {
      const group = (e.target as Element | null)?.closest?.(GROUPS);
      if (!group || reduced?.matches) return;
      const from = group.querySelector<HTMLElement>(ACTIVE);
      const a = from?.getBoundingClientRect();
      if (!from || !a?.width) return;
      // React has re-rendered by the next frame, and nothing has been painted in between.
      requestAnimationFrame(() => {
        const to = group.isConnected ? group.querySelector<HTMLElement>(ACTIVE) : null;
        if (!to || to === from) return;
        const b = to.getBoundingClientRect();
        if (!b.width || !to.animate) return;
        to.animate(
          [{ transform: `translate(${a.left - b.left}px, ${a.top - b.top}px) scaleX(${a.width / b.width})` }, { transform: 'none' }],
          { duration: 260, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', pseudoElement: '::before' },
        );
      });
    },
    true,
  );
}
