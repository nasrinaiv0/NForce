import { useState } from 'react';
import { useTheme } from '@/design/theme';
import type { DragProps } from './rosterPlannerDrag';

/** Native HTML button preserves keyboard activation and focus rings. Only a marker
 * leaves the page during a drag. Never read a transfer payload as a schedule edit. */
export function PlannerDrag({ children, label, drag, start, finish, allowed, drop, open }: DragProps) {
  const [over, setOver] = useState(false);
  const { colors } = useTheme();
  return (
    <button
      type="button"
      aria-label={label}
      draggable={drag}
      style={{
        padding: 0,
        width: '100%',
        background: 'transparent',
        border: 0,
        borderRadius: 9,
        cursor: drag ? 'grab' : 'pointer',
        outline: over ? '2px solid ' + colors.primary : undefined,
        outlineOffset: 1,
      }}
      onClick={open}
      onDragStart={(e) => {
        if (!drag) {
          e.preventDefault();
          return;
        }
        e.dataTransfer.setData('text/plain', 'NForce');
        e.dataTransfer.effectAllowed = 'move';
        start();
      }}
      onDragEnd={() => {
        setOver(false);
        finish();
      }}
      onDragOver={(e) => {
        if (!allowed()) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        if (allowed()) drop();
        finish();
      }}
    >
      {children}
    </button>
  );
}
