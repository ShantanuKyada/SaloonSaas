import { BRAND, isUsableBrandColor } from '@salon/shared';
import type { ReactNode } from 'react';
import { useEffect } from 'react';
import { BrandMark } from '@/components/common/Brand';
import { brandCss } from '@/lib/branding';

/** The plain page around public screens: no sidebar, no sign-in, comfortable on a phone. */
/** The business's own logo and colour, when the page knows which business it is. */
export interface PublicLook {
  logoUrl: string | null;
  themePrimary: string | null;
}

export function PublicFrame({ title, subtitle, look, children }: { title: string; subtitle?: string; look?: PublicLook; children: ReactNode }) {
  useEffect(() => { document.title = `${title} · Book online`; }, [title]);
  const primary = look?.themePrimary ?? null;
  return (
    <div className="min-h-dvh bg-bg text-fg">
      {primary && isUsableBrandColor(primary) && <style>{brandCss(primary)}</style>}
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex max-w-2xl items-center gap-3 px-4 py-5">
          {look?.logoUrl && <img src={look.logoUrl} alt="" className="size-11 shrink-0 rounded-xl border border-line bg-white object-contain" />}
          <div className="min-w-0"><h1 className="text-xl font-semibold">{title}</h1>{subtitle && <p className="text-sm text-muted">{subtitle}</p>}</div>
        </div>
      </header>
      <main className="mx-auto max-w-2xl px-4 py-6">{children}</main>
      <footer className="mx-auto flex max-w-2xl items-center justify-center gap-2 px-4 pb-8 text-xs text-muted"><BrandMark className="size-4" />{BRAND.poweredBy}</footer>
    </div>
  );
}
