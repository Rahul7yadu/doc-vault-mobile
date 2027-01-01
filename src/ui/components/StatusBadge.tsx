import React from 'react';
import { StyleSheet } from 'react-native';
import { Chip } from 'react-native-paper';
import type { DocumentStatus } from '../../domain/types.ts';
import { colors } from '../theme.ts';

const STATUS_META: Record<
  DocumentStatus,
  { label: string; bg: string; fg: string; icon: string }
> = {
  pending: {
    label: 'Queued',
    bg: colors.secondaryContainer,
    fg: colors.secondary,
    icon: 'clock-outline',
  },
  processing: {
    label: 'Processing',
    bg: colors.primaryContainer,
    fg: colors.primary,
    icon: 'autorenew',
  },
  ready: {
    label: 'Ready',
    bg: colors.successContainer,
    fg: colors.success,
    icon: 'check-circle-outline',
  },
  needs_review: {
    label: 'Needs Info',
    bg: colors.warningContainer,
    fg: colors.warning,
    icon: 'alert-outline',
  },
  failed: {
    label: 'Failed',
    bg: colors.dangerContainer,
    fg: colors.danger,
    icon: 'close-circle-outline',
  },
  missing_media: {
    label: 'Missing Photo',
    bg: colors.dangerContainer,
    fg: colors.danger,
    icon: 'image-broken-variant',
  },
};

export function StatusBadge({ status }: { status: DocumentStatus }) {
  const meta = STATUS_META[status] ?? STATUS_META.pending;
  return (
    <Chip
      compact
      icon={meta.icon}
      style={[styles.chip, { backgroundColor: meta.bg }]}
      textStyle={[styles.text, { color: meta.fg }]}
    >
      {meta.label}
    </Chip>
  );
}

const styles = StyleSheet.create({
  chip: {
    alignSelf: 'flex-start',
    height: 26,
  },
  text: {
    fontSize: 11,
    fontWeight: '600',
    marginVertical: 0,
    marginHorizontal: 4,
  },
});
