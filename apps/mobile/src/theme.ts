/**
 * Design tokens for the Hextrail mobile monitor.
 *
 * These are the dark-theme tokens of the web dashboard
 * (`apps/web/src/app/globals.css`, `.dark`) converted from oklch to sRGB hex,
 * because React Native does not parse oklch. The interface is monochrome: color
 * is for status (success, warning, destructive) and for providers in charts.
 */

import type { Provider } from '@hextrail/protocol';
import { StyleSheet } from 'react-native';

export const COLORS = {
  background: '#171717',
  card: '#0E0E0E',
  /** Card outline: foreground at 10%, like the web card ring. */
  cardBorder: 'rgba(250, 250, 250, 0.1)',
  foreground: '#FAFAFA',
  muted: '#262626',
  mutedForeground: '#A1A1A1',
  accent: '#404040',
  border: '#262626',
  /** Outline for controls, which need 3:1 against their surroundings. */
  controlBorder: '#737373',
  primary: '#E5E5E5',
  primaryPressed: '#BFBFBF',
  primaryForeground: '#171717',
  success: '#3ECB82',
  successSoft: 'rgba(62, 203, 130, 0.1)',
  successBorder: 'rgba(62, 203, 130, 0.3)',
  warning: '#F1BA4B',
  warningSoft: 'rgba(241, 186, 75, 0.1)',
  warningBorder: 'rgba(241, 186, 75, 0.3)',
  destructive: '#FF6467',
  destructiveSoft: 'rgba(255, 100, 103, 0.1)',
  destructiveBorder: 'rgba(255, 100, 103, 0.3)',
  /** Chart mark with no known provider. */
  chartNeutral: '#8A8A8A',
} as const;

/** One fixed chart color per provider: the web `--chart-provider-*` dark tokens. */
export const PROVIDER_COLORS: Record<Provider, string> = {
  claude_code: '#E76624',
  codex: '#00A888',
  opencode: '#E24D8B',
  // The daemon reports Antigravity as `shell`.
  shell: '#9887EF',
  pty: COLORS.chartNeutral,
  demo: COLORS.chartNeutral,
};

/** Strength of a provider color for each token type, as on the web. */
export const TOKEN_OPACITY = {
  cacheRead: 1,
  cacheWrite: 0.65,
  output: 0.4,
  input: 0.25,
} as const;

/**
 * Bundled brand faces. Each weight is its own family, so styles pick a family
 * and never set `fontWeight`, which would add synthetic bold on Android.
 */
export const FONTS = {
  heading: 'SpaceGrotesk_600SemiBold',
  regular: 'Inter_400Regular',
  medium: 'Inter_500Medium',
  semibold: 'Inter_600SemiBold',
  mono: 'GeistMono_400Regular',
  monoMedium: 'GeistMono_500Medium',
} as const;

export const RADIUS = {
  sm: 8,
  md: 12,
  /** Web `--radius` (1rem): cards, buttons, inputs and badges. */
  lg: 16,
} as const;

/** Smallest touch target: Android asks for 48dp, iOS for 44pt. */
export const TOUCH_TARGET = 48;

/** Keeps one readable column on tablets instead of stretching the phone layout. */
export const CONTENT_MAX_WIDTH = 640;

export const TYPE = StyleSheet.create({
  title: {
    color: COLORS.foreground,
    fontFamily: FONTS.heading,
    fontSize: 24,
    lineHeight: 30,
    letterSpacing: -0.4,
  },
  heading: {
    color: COLORS.foreground,
    fontFamily: FONTS.heading,
    fontSize: 16,
    lineHeight: 22,
  },
  body: {
    color: COLORS.foreground,
    fontFamily: FONTS.regular,
    fontSize: 14,
    lineHeight: 21,
  },
  label: {
    color: COLORS.foreground,
    fontFamily: FONTS.medium,
    fontSize: 14,
    lineHeight: 20,
  },
  caption: {
    color: COLORS.mutedForeground,
    fontFamily: FONTS.regular,
    fontSize: 12,
    lineHeight: 17,
  },
  number: {
    color: COLORS.foreground,
    fontFamily: FONTS.semibold,
    fontSize: 14,
    lineHeight: 20,
    fontVariant: ['tabular-nums'],
  },
  mono: {
    color: COLORS.foreground,
    fontFamily: FONTS.mono,
    fontSize: 13,
    lineHeight: 19,
  },
});
