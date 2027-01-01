import { MD3DarkTheme, type MD3Theme } from 'react-native-paper';

/**
 * Material Design 3 (Material You) dark theme for Doc Vault.
 */
export const colors = {
  bg: '#0E131B',
  surface: '#161D28',
  surfaceElevated: '#1F2937',
  border: '#2D3A4D',
  text: '#F1F5F9',
  textSecondary: '#9FB0C7',
  textMuted: '#6E829E',
  primary: '#56C2F6',
  primaryContainer: '#0C3B54',
  onPrimary: '#062030',
  secondary: '#A5B4FC',
  secondaryContainer: '#262C5A',
  success: '#34D399',
  successContainer: '#0A3A2B',
  warning: '#FBBF24',
  warningContainer: '#422B05',
  danger: '#F87171',
  dangerContainer: '#471515',
  info: '#93C5FD',
  chipBg: '#1F2937',
  chipActiveBg: '#56C2F6',
} as const;

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
} as const;

export const radius = {
  sm: 10,
  md: 16,
  lg: 22,
  full: 999,
} as const;

export const vaultPaperTheme: MD3Theme = {
  ...MD3DarkTheme,
  roundness: 4,
  colors: {
    ...MD3DarkTheme.colors,
    primary: colors.primary,
    onPrimary: colors.onPrimary,
    primaryContainer: colors.primaryContainer,
    onPrimaryContainer: '#D6F2FF',
    secondary: colors.secondary,
    secondaryContainer: colors.secondaryContainer,
    onSecondaryContainer: '#E0E7FF',
    tertiary: colors.success,
    tertiaryContainer: colors.successContainer,
    background: colors.bg,
    surface: colors.surface,
    surfaceVariant: colors.surfaceElevated,
    onSurface: colors.text,
    onSurfaceVariant: colors.textSecondary,
    outline: colors.border,
    outlineVariant: '#243041',
    error: colors.danger,
    errorContainer: colors.dangerContainer,
    onError: '#FFFFFF',
    elevation: {
      level0: 'transparent',
      level1: colors.surface,
      level2: '#1A2331',
      level3: colors.surfaceElevated,
      level4: '#232F40',
      level5: '#283548',
    },
  },
};
