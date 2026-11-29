import { create } from 'zustand';

/**
 * Ask the editor of a note to enter the phone's "select blocks" mode (from the note's ⋯ menu),
 * and let the rest of the phone layout know while that mode is on.
 */
const EVENT = 'orbit-block-select';

export function requestBlockSelect(docKey: string) {
  window.dispatchEvent(new CustomEvent(EVENT, { detail: docKey }));
}

export function onBlockSelectRequest(fn: (docKey: string) => void) {
  const handler = (e: Event) => fn((e as CustomEvent<string>).detail);
  window.addEventListener(EVENT, handler);
  return () => window.removeEventListener(EVENT, handler);
}

/** True while a note on the phone is in "select blocks" mode (the tab bar steps aside). */
export const useBlockSelecting = create<{ on: boolean }>(() => ({ on: false }));
