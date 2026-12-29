// The product's own name, kept in one place so a later rename is one change. A business's own name stays the main
// brand on its pages; this is the frame around it ("Powered by …", the sign-in page, support).

export const BRAND = {
  /** The short name. On its own only inside the logo, next to `by ${company}`; anywhere else write `full`. */
  name: 'AMS',
  /** The company behind it. */
  company: 'VSCodesLabs',
  /** The product's name as people read it: logo, browser tab, sentences, messages, docs. */
  full: 'AMS by VSCodesLabs',
  /** The small line on pages and messages a business's customers see. */
  poweredBy: 'Powered by AMS by VSCodesLabs',
  /** Who answers support tickets. */
  team: 'AMS by VSCodesLabs team',
  /** Where to ask for help, in a sentence. */
  support: 'AMS by VSCodesLabs support',
} as const;

/**
 * The value the web app sends in `X-Requested-With` on the cookie-authenticated endpoints (refresh, logout). Browsers
 * only send a custom header after a CORS preflight we never allow, so a cross-site form cannot call them.
 */
export const CSRF_HEADER_VALUE = 'ams';
/** Accepted for one release after the rename, so pages opened before the update keep working. */
export const LEGACY_CSRF_HEADER_VALUES: readonly string[] = ['salonos'];
