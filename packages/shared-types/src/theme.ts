/**
 * Canonical Hadramout-RadiusPlus Light Mode Palette Tokens
 * Glossy Olive-Turquoise + Pure Crisp White with Prominent Borders & AAA Text Harmony
 */

export interface HadramoutLightPalette {
  readonly primary: string;
  readonly primaryDeep: string;
  readonly oliveAccent: string;
  readonly background: string;
  readonly card: string;
  readonly border: string;
  readonly frameBorder: string;
  readonly borderActive: string;
  readonly optionSurface: string;
  readonly optionActive: string;
  readonly foreground: string;
  readonly mutedForeground: string;
  readonly optionActiveText: string;
}

export const HADRAMOUT_LIGHT_PALETTE: HadramoutLightPalette = {
  primary: '#0f6b66',
  primaryDeep: '#0a4f4b',
  oliveAccent: '#3f6b35',
  background: '#ffffff',
  card: '#f7fbfa',
  border: '#6e9a94',
  frameBorder: '#5b8a84',
  borderActive: '#0f6b66',
  optionSurface: '#e6f3f0',
  optionActive: '#cee8e3',
  foreground: '#0a2423',
  mutedForeground: '#2d5451',
  optionActiveText: '#083d3a',
} as const;
