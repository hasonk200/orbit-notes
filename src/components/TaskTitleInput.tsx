import { useRef, useState } from 'react';
import { isComposing } from '../lib/keyboard';

/** The same keyboard contract for editing a title in task lists and on the status board. */
export function TaskTitleInput({ initialValue, onCommit, onCancel }: {
  initialValue: string; onCommit: (value: string) => void; onCancel: () => void;
}) {
  const [value, setValue] = useState(initialValue);
  const composing = useRef(false);
  const finished = useRef(false);
  const finish = (commit: boolean) => {
    if (finished.current) return;
    finished.current = true;
    if (commit) onCommit(value); else onCancel();
  };
  return <input className="tcard-edit" autoFocus value={value}
    onChange={(e) => setValue(e.currentTarget.value)}
    onCompositionStart={() => { composing.current = true; }}
    onCompositionEnd={() => { composing.current = false; }}
    onBlur={() => finish(true)}
    onKeyDown={(e) => {
      if (composing.current || isComposing(e.nativeEvent)) return;
      if (e.key === 'Enter' || e.key === 'Escape') {
        e.preventDefault();
        finish(e.key === 'Enter');
      }
    }} />;
}
