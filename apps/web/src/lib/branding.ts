import { brandPalettes, type ThemePalette } from '@salon/shared';
import { useEffect } from 'react';
import { useAuth } from './auth';

// The business's own look, applied while someone is signed in to it: its brand colour (light and dark shades worked
// out from one colour, each checked for contrast) and its browser tab icon. Signing out puts the product's back.

const STYLE_ID = 'business-theme';
const VARS: Record<keyof ThemePalette, string> = {
  primary: '--primary',
  primaryHover: '--primary-hover',
  primaryFg: '--primary-fg',
  primarySoft: '--primary-soft',
  primarySoftFg: '--primary-soft-fg',
  ring: '--ring',
};

const block = (palette: ThemePalette) => (Object.keys(VARS) as Array<keyof ThemePalette>).map((k) => `${VARS[k]}: ${palette[k]};`).join(' ');

/** CSS that overrides the product colour tokens (html:root outranks the stylesheet's :root, in both themes). */
export function brandCss(primary: string): string {
  const { light, dark } = brandPalettes(primary);
  return `html:root { ${block(light)} } html:root[data-theme='dark'] { ${block(dark)} }`;
}

function setFavicon(href: string | null) {
  const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!link) return;
  if (!link.dataset.productHref) {
    link.dataset.productHref = link.getAttribute('href') ?? '/favicon.svg';
    link.dataset.productType = link.getAttribute('type') ?? '';
  }
  if (href) {
    link.href = href;
    link.removeAttribute('type');
  } else {
    link.href = link.dataset.productHref;
    if (link.dataset.productType) link.type = link.dataset.productType;
  }
}

export function useBusinessLook(): void {
  const org = useAuth().user?.organization;
  const primary = org?.theme.primary ?? null;
  const favicon = org?.faviconUrl ?? null;

  useEffect(() => {
    if (!primary) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = brandCss(primary);
    document.head.appendChild(style);
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    const productColor = meta?.content;
    if (meta) meta.content = primary;
    return () => {
      style.remove();
      if (meta && productColor) meta.content = productColor;
    };
  }, [primary]);

  useEffect(() => {
    setFavicon(favicon);
    return () => setFavicon(null);
  }, [favicon]);
}
