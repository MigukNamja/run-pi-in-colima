
/** Shared with the legacy cockpit (`web/app.js`), which reads/writes the same key. */
export const THEME_STORAGE_KEY = 'cez-theme'

/** The media query `system` follows. Light is the query (not dark) because dark is our default. */
export const LIGHT_MEDIA_QUERY = '(prefers-color-scheme: light)'

export type Theme = 'light' | 'dark' | 'system'
export type ResolvedTheme = 'light' | 'dark'

/** Dark, matching the legacy page's `localStorage.getItem('cez-theme') || 'dark'`. */
export const DEFAULT_THEME: Theme = 'dark'

/** Each palette's `--background` (styles/index.css), for the phone's status bar. One meta rather
 *  than two `media` ones: the cockpit defaults to dark whatever the OS asks for. */
export const THEME_COLORS: Record<ResolvedTheme, string> = { light: '#ffffff', dark: '#0d0d0d' }

/** Coerce anything (missing key, a future value, garbage) into a Theme. */
export function normalizeTheme(raw: unknown): Theme {
  return raw === 'light' || raw === 'dark' || raw === 'system' ? raw : DEFAULT_THEME
}

/** Which palette actually paints. Deliberately defensive about `pref` — it can come from
 *  localStorage, where the type system doesn't reach. */
export function resolveTheme(pref: Theme, systemPrefersLight: boolean): ResolvedTheme {
  if (pref === 'light') return 'light'
  if (pref === 'system') return systemPrefersLight ? 'light' : 'dark'
  return 'dark'
}

/** The stored preference, or the default when storage is empty/unreadable (private mode). */
export function readStoredTheme(): Theme {
  try {
    return normalizeTheme(localStorage.getItem(THEME_STORAGE_KEY))
  } catch {
    return DEFAULT_THEME
  }
}

export function writeStoredTheme(theme: Theme): void {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme)
  } catch {
  }
}

/** Does the OS ask for light right now? False wherever `matchMedia` is missing (old jsdom, SSR). */
export function systemPrefersLight(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(LIGHT_MEDIA_QUERY).matches
    : false
}

/** Stamp the root element. `.light` flips the token sheet; `color-scheme` makes native scrollbars,
 *  form controls and the canvas match before/independently of our stylesheet. */
export function applyResolvedTheme(root: HTMLElement, resolved: ResolvedTheme): void {
  root.classList.toggle('light', resolved === 'light')
  root.style.colorScheme = resolved
  root.ownerDocument.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLORS[resolved])
}
