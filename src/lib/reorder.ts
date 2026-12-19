/**
 * Move `dragId` so it sits at `toIndex` of the visible list `visible`, and return the new order of
 * the full list `all`. Items that are not visible (types of the other space) keep their slots.
 */
export function reorderVisible(all: readonly string[], visible: readonly string[], dragId: string, toIndex: number): string[] {
  const from = visible.indexOf(dragId);
  if (from === -1) return [...all];
  const nextVisible = visible.filter((id) => id !== dragId);
  const at = Math.max(0, Math.min(nextVisible.length, toIndex > from ? toIndex - 1 : toIndex));
  nextVisible.splice(at, 0, dragId);
  // Put the visible items back into the slots the visible items held, in their new order.
  const visibleSet = new Set(visible);
  let k = 0;
  return all.map((id) => (visibleSet.has(id) ? nextVisible[k++] : id));
}
