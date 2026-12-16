/**
 * Shared design tokens for the Hextrail mobile companion UI.
 */

import { Platform } from 'react-native';

export const COLORS = {
  bg: '#0B0E14',
  surface: '#131822',
  surfaceElevated: '#1A2130',
  surfaceHover: '#20283A',
  border: '#252E42',
  borderStrong: '#36435E',
  textPrimary: '#F3F6FC',
  textSecondary: '#9AA7BD',
  textMuted: '#8491A7',
  primary: '#2F65D8',
  primaryPressed: '#2558C4',
  primaryText: '#F8FAFF',
  accent: '#5B8DEF',
  accentText: '#8CB4FA',
  accentDim: '#1D2F52',
  success: '#34D399',
  successText: '#6EE7B7',
  successDim: '#0F2E24',
  warning: '#FBBF24',
  warningText: '#FCD34D',
  warningDim: '#33260C',
  danger: '#F87171',
  dangerText: '#FCA5A5',
  dangerDim: '#3A1519',
  purple: '#A78BFA',
  purpleDim: '#241B42',
  cyan: '#22D3EE',
  cyanDim: '#0E2E36',
  teal: '#2DD4BF',
  coral: '#F5855B',
  barTrack: '#1F2737',
  barMuted: '#2E4A80',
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
