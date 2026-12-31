import type { ReactNode } from 'react';
import { ScrollView } from 'react-native';

export type ViewportProps = { children: ReactNode };
/** Native platforms keep the horizontal swipe gesture and full-height report. */
export function HourViewport({ children }: ViewportProps) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator bounces={false} contentContainerStyle={{ flexGrow: 1 }}>
      {children}
    </ScrollView>
  );
}
