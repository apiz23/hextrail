/**
 * Shared design tokens for the Hextrail mobile companion UI.
 */

import { Platform } from 'react-native';

export const COLORS = {
  bg: '#0B0E14',
  surface: '#131822',
  surfaceElevated: '#1A2130',
  border: '#252E42',
  textPrimary: '#F3F6FC',
  textSecondary: '#9AA7BD',
  textMuted: '#69758B',
  accent: '#5B8DEF',
  accentDim: '#1D2F52',
  success: '#34D399',
  successDim: '#0F2E24',
  warning: '#FBBF24',
  warningDim: '#33260C',
  danger: '#F87171',
  dangerDim: '#3A1519',
  purple: '#A78BFA',
  purpleDim: '#241B42',
  cyan: '#22D3EE',
  cyanDim: '#0E2E36',
  teal: '#2DD4BF',
  barTrack: '#1F2737',
  diffAddBg: '#10291E',
  diffAddText: '#6EE7B7',
  diffDelBg: '#321418',
  diffDelText: '#FCA5A5',
  diffHunkBg: '#162338',
  diffHunkText: '#93C5FD',
} as const;

export const MONO_FONT = Platform.select({
  ios: 'Menlo',
  android: 'monospace',
  default: 'monospace',
});
