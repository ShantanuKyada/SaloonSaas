import { BRAND } from '@salon/shared';
import { useEffect, useId } from 'react';
import { cn } from '@/lib/utils';

// The product's own logo and name, drawn the same way everywhere. The name is long, so it never breaks across lines by
// accident: what surrounds it gives way instead (see the platform header).

/** The figure inside the mark, on its own: the placeholder for a business that has no logo yet. */
export function BrandGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="14 11 36 40" className={className} fill="currentColor" aria-hidden>
      <circle cx="32" cy="20.6" r="5.6" />
      <path d="M18.6 48C18.6 38.4 23.6 31.4 32 28C40.4 31.4 45.4 38.4 45.4 48C41.2 45.9 36.8 44.8 32 44.8S22.8 45.9 18.6 48Z" />
    </svg>
  );
}

/** The mark: violet tile with a white figure, or the other way round on a coloured background. */
export function BrandMark({ reverse = false, className }: { reverse?: boolean; className?: string }) {
  const id = useId();
  const violet = `url(#${id})`;
  return (
    <svg viewBox="0 0 64 64" className={cn('shrink-0', className)} aria-hidden>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#8B5CF6" />
          <stop offset="1" stopColor="#6D28D9" />
        </linearGradient>
      </defs>
      <path d="M32 0C7 0 0 7 0 32s7 32 32 32 32-7 32-32S57 0 32 0Z" fill={reverse ? '#fff' : violet} />
      <g fill={reverse ? '#6D28D9' : '#fff'}>
        <circle cx="32" cy="20.6" r="5.6" />
        <path d="M18.6 48C18.6 38.4 23.6 31.4 32 28C40.4 31.4 45.4 38.4 45.4 48C41.2 45.9 36.8 44.8 32 44.8S22.8 45.9 18.6 48Z" />
      </g>
    </svg>
  );
}

const SIZES = {
  sm: { gap: 'gap-2', mark: 'size-5', text: 'text-xs' },
  md: { gap: 'gap-2', mark: 'size-7', text: 'text-sm' },
  lg: { gap: 'gap-3', mark: 'size-10', text: 'text-lg' },
} as const;

/** Mark and full name on one line. */
export function BrandLockup({ size = 'md', reverse = false, className }: { size?: keyof typeof SIZES; reverse?: boolean; className?: string }) {
  const s = SIZES[size];
  return (
    <span className={cn('inline-flex items-center whitespace-nowrap', s.gap, s.text, className)}>
      <BrandMark reverse={reverse} className={s.mark} />
      <span>
        <span className="font-semibold">{BRAND.name}</span> <span className={reverse ? 'text-white/85' : 'text-muted'}>by {BRAND.company}</span>
      </span>
    </span>
  );
}

/** Browser tab title: the page first, because a tab is too narrow for the page and the full product name. */
export function useTabTitle(page?: string): void {
  useEffect(() => { document.title = page ? `${page} · ${BRAND.full}` : BRAND.full; }, [page]);
}
