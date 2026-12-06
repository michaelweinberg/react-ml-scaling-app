// The one place for brand name and colors. To rebrand for a client, edit
// this file only: nothing else in the app names a color.
//
// CSS reads the colors as custom properties (`var(--color-accent)`), set by
// applyTheme() at startup. Code that draws (the charts) imports `theme`.

export const brand = {
  // Neutral placeholder; replace with the client's name.
  name: 'Kestrel Travel',
};

export const theme = {
  colors: {
    // Surfaces
    page: '#f6f4ef',
    surface: '#ffffff',
    border: '#dcd8ce',
    // Text
    text: '#1d2430',
    textMuted: '#5d6675',
    textOnAccent: '#ffffff',
    // Brand
    accent: '#1f6f6b',
    accentStrong: '#17524f',
    accentSoft: '#dcefed',
    // Status, used by the ops page
    good: '#2e7d4f',
    warning: '#b7791f',
    bad: '#b83a3a',
  },
} as const;

const kebab = (name: string) => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** Publish every color as a CSS custom property: accentSoft -> --color-accent-soft. */
export function applyTheme(root: HTMLElement = document.documentElement): void {
  for (const [name, value] of Object.entries(theme.colors)) {
    root.style.setProperty(`--color-${kebab(name)}`, value);
  }
}
