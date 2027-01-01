import React from 'react';
import { StyleSheet, View } from 'react-native';
import { BlurView } from 'expo-blur';
import { Button, Surface, Text } from 'react-native-paper';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { colors, spacing } from '../theme.ts';

/**
 * Material Design 3 privacy shield & biometric lock overlay (ADR-0004).
 */
export function LockOverlay({
  isLocked,
  onUnlock,
}: {
  isLocked: boolean;
  onUnlock: () => void;
}) {
  return (
    <BlurView intensity={90} tint="dark" style={StyleSheet.absoluteFill}>
      <View style={styles.container}>
        <Surface style={styles.iconCircle} elevation={3}>
          <MaterialCommunityIcons
            name="shield-lock"
            size={44}
            color={colors.primary}
          />
        </Surface>
        <Text variant="headlineSmall" style={styles.title}>
          Doc Vault Locked
        </Text>
        <Text variant="bodyMedium" style={styles.subtitle}>
          Your Documents and Photos stay encrypted on this device.
        </Text>
        {isLocked ? (
          <Button
            mode="contained"
            icon="fingerprint"
            onPress={onUnlock}
            style={styles.button}
            contentStyle={{ paddingVertical: 4, paddingHorizontal: 8 }}
          >
            Unlock Vault
          </Button>
        ) : null}
      </View>
    </BlurView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(14, 19, 27, 0.86)',
    padding: spacing.xl,
    gap: spacing.md,
  },
  iconCircle: {
    width: 88,
    height: 88,
    borderRadius: 44,
    backgroundColor: colors.surfaceElevated,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.border,
  },
  title: {
    color: colors.text,
    fontWeight: '700',
  },
  subtitle: {
    color: colors.textSecondary,
    textAlign: 'center',
    maxWidth: 280,
  },
  button: {
    marginTop: spacing.md,
    borderRadius: 999,
  },
});
