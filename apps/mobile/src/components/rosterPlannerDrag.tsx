import type { ReactNode } from 'react';
import { Touchable } from './Touchable';

export interface DragProps {
  children: ReactNode;
  label: string;
  drag: boolean;
  start: () => void;
  finish: () => void;
  allowed: () => boolean;
  drop: () => void;
  open: () => void;
}

/** Native and touch use exactly the same move confirmation as a desktop drop. */
export function PlannerDrag({ children, label, open }: DragProps) {
  return (
    <Touchable accessibilityLabel={label} onPress={open} feedback="highlight">
      {children}
    </Touchable>
  );
}
