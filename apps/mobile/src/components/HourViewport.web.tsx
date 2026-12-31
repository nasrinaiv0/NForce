import { useEffect, useId, useRef, useState } from 'react';
import { useTheme } from '@/design/theme';
import { useCopy } from '@/i18n/copy';
import type { ViewportProps } from './HourViewport';

/** Desktop reports may span a month and over thirty columns. Keep both
 * axes in one scrolling region so pinned cells share a coordinate system.
 * Provide a visible scroll control even when the OS hides scrollbars. */
export function HourViewport({ children }: ViewportProps) {
  const { colors } = useTheme(),
    l = useCopy();
  const id = useId(),
    body = useRef<HTMLDivElement>(null),
    drag = useRef<number | undefined>(undefined);
  const [height, setHeight] = useState<number>();
  const [area, setArea] = useState({ width: 0, total: 0, left: 0 });
  useEffect(() => {
    const element = body.current;
    if (!element) return;
    const measure = () => setArea({ width: element.clientWidth, total: element.scrollWidth, left: element.scrollLeft });
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    observer?.observe(element);
    if (element.firstElementChild) observer?.observe(element.firstElementChild);
    measure();
    element.addEventListener('scroll', measure, { passive: true });
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      element.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
    };
  }, []);
  const max = Math.max(0, area.total - area.width);
  const showRail = max > 0 && area.width >= 580;
  // Fit the totals above the desktop fold, allowing at least three data rows.
  // Measure on layout changes only, so scrolling the page never resizes the table.
  useEffect(() => {
    const fit = () => {
      const element = body.current;
      if (!element) return;
      const available = window.innerHeight - Math.max(0, element.getBoundingClientRect().top) - 20;
      setHeight(
        window.innerWidth >= 980 ? Math.round(Math.max(300, Math.min(available, window.innerHeight * 0.76, 900))) : undefined,
      );
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [showRail]);
  const fraction = area.total > 0 ? area.width / area.total : 1;
  const move = (value: number) => {
    if (body.current) body.current.scrollLeft = Math.min(max, Math.max(0, value));
  };
  const label = l('Scroll working hours columns', 'Desplazar columnas de horas', 'I-scroll ang mga column ng oras');
  return (
    <>
      {showRail && (
        <div
          role="scrollbar"
          aria-label={label}
          aria-controls={id}
          aria-orientation="horizontal"
          aria-valuemin={0}
          aria-valuemax={max}
          aria-valuenow={Math.round(area.left)}
          aria-valuetext={Math.round((area.left * 100) / max) + '%'}
          tabIndex={0}
          onKeyDown={(e) => {
            const target: Record<string, number> = {
              ArrowRight: area.left + 108,
              ArrowLeft: area.left - 108,
              PageDown: area.left + area.width * 0.75,
              PageUp: area.left - area.width * 0.75,
              Home: 0,
              End: max,
            };
            const value = target[e.key];
            if (typeof value === 'number') {
              e.preventDefault();
              move(value);
            }
          }}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            const box = e.currentTarget.getBoundingClientRect();
            const x = ((e.clientX - box.left) / box.width) * area.total;
            const delta = x - area.left;
            drag.current = delta >= 0 && delta <= area.width ? delta : area.width / 2;
            e.currentTarget.setPointerCapture(e.pointerId);
            move(x - drag.current);
          }}
          onPointerMove={(e) => {
            if (drag.current === undefined || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
            const box = e.currentTarget.getBoundingClientRect();
            move(((e.clientX - box.left) / box.width) * area.total - drag.current);
          }}
          onLostPointerCapture={() => {
            drag.current = undefined;
          }}
          style={{
            display: 'flex',
            alignItems: 'center',
            height: 24,
            background: colors.fill,
            touchAction: 'none',
            cursor: 'ew-resize',
            outlineOffset: -2,
          }}
        >
          <div style={{ height: 6, display: 'flex', width: '100%', backgroundColor: colors.separator, pointerEvents: 'none' }}>
            <div
              style={{
                borderRadius: 6,
                width: fraction * 100 + '%',
                marginLeft: (area.left * 100) / area.total + '%',
                background: colors.primary,
              }}
            />
          </div>
        </div>
      )}
      <div
        ref={body}
        id={id}
        tabIndex={0}
        role="region"
        aria-label={l('Working hours table', 'Tabla de horas', 'Talaan ng oras')}
        style={{
          overflow: 'auto',
          maxHeight: height ?? 'clamp(320px, 68vh, 900px)',
          scrollPaddingBlock: '60px 48px',
          scrollPaddingInlineStart: '192px',
          outlineOffset: -2,
        }}
      >
        {children}
      </div>
    </>
  );
}
