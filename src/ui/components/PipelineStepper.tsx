import React from 'react';
import { StyleSheet, View } from 'react-native';
import {
  ActivityIndicator,
  Button,
  ProgressBar,
  Surface,
  Text,
} from 'react-native-paper';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import type {
  DocumentPipelineProgress,
  PipelineStepSnapshot,
} from '../../extraction/progress.ts';
import { colors, radius, spacing } from '../theme.ts';

/**
 * Material Design 3 live step-by-step progress tracker showing every stage of
 * the seamless Document ingestion flow:
 *   1. Encrypt & save photo
 *   2. Analyze with AI model
 *   3. Save structured data
 *   4. Embed & index vector DB
 *   5. Finished
 */
export function PipelineStepper({
  progress,
  onRetry,
  compact = false,
}: {
  progress: DocumentPipelineProgress;
  onRetry?: () => void;
  compact?: boolean;
}) {
  const headline = progress.isComplete
    ? 'Processed & indexed'
    : progress.error
      ? 'Processing paused'
      : 'Processing document…';

  const barColor = progress.error
    ? colors.danger
    : progress.isComplete
      ? colors.success
      : colors.primary;

  return (
    <Surface style={styles.card} elevation={2}>
      <View style={styles.headerRow}>
        <View style={styles.titleRow}>
          {progress.isComplete ? (
            <MaterialCommunityIcons
              name="check-decagram"
              size={20}
              color={colors.success}
            />
          ) : progress.error ? (
            <MaterialCommunityIcons
              name="alert-circle"
              size={20}
              color={colors.danger}
            />
          ) : (
            <ActivityIndicator size={16} color={colors.primary} />
          )}
          <Text variant="titleSmall" style={styles.headline}>
            {headline}
          </Text>
        </View>
        <Text variant="labelMedium" style={styles.percent}>
          {Math.round(progress.fraction * 100)}%
        </Text>
      </View>

      <ProgressBar
        progress={progress.fraction}
        color={barColor}
        style={styles.bar}
      />

      {!compact ? (
        <View style={styles.stepList}>
          {progress.steps.map((step, idx) => (
            <StepRow
              key={step.id}
              step={step}
              isLast={idx === progress.steps.length - 1}
            />
          ))}
        </View>
      ) : null}

      {progress.error && onRetry ? (
        <Button
          mode="contained-tonal"
          icon="refresh"
          onPress={onRetry}
          style={styles.retryBtn}
          compact
        >
          Retry now
        </Button>
      ) : null}
    </Surface>
  );
}

function StepRow({
  step,
  isLast,
}: {
  step: PipelineStepSnapshot;
  isLast: boolean;
}) {
  const iconColor =
    step.state === 'done'
      ? colors.success
      : step.state === 'active'
        ? colors.primary
        : step.state === 'error'
          ? colors.danger
          : colors.textMuted;

  return (
    <View style={styles.stepRow}>
      <View style={styles.railCol}>
        <View style={styles.iconWrap}>
          {step.state === 'done' ? (
            <MaterialCommunityIcons
              name="check-circle"
              size={20}
              color={iconColor}
            />
          ) : step.state === 'active' ? (
            <ActivityIndicator size={16} color={iconColor} />
          ) : step.state === 'error' ? (
            <MaterialCommunityIcons
              name="close-circle"
              size={20}
              color={iconColor}
            />
          ) : (
            <MaterialCommunityIcons
              name="circle-outline"
              size={18}
              color={iconColor}
            />
          )}
        </View>
        {!isLast ? (
          <View
            style={[
              styles.connector,
              step.state === 'done' && { backgroundColor: colors.success },
            ]}
          />
        ) : null}
      </View>

      <View style={styles.stepContent}>
        <Text
          variant="bodyMedium"
          style={[
            styles.stepLabel,
            step.state === 'done' && { color: colors.text },
            step.state === 'active' && { color: colors.primary, fontWeight: '700' },
            step.state === 'error' && { color: colors.danger, fontWeight: '700' },
            step.state === 'pending' && { color: colors.textMuted },
          ]}
        >
          {step.label}
        </Text>
        <Text variant="bodySmall" style={styles.stepDesc} numberOfLines={2}>
          {step.detail ?? step.description}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: radius.md,
    padding: spacing.md,
    borderWidth: 1,
    borderColor: colors.border,
    gap: spacing.sm,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  headline: {
    color: colors.text,
    fontWeight: '700',
  },
  percent: {
    color: colors.textSecondary,
    fontWeight: '700',
  },
  bar: {
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.surfaceElevated,
  },
  stepList: {
    marginTop: spacing.xs,
  },
  stepRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    minHeight: 42,
  },
  railCol: {
    width: 24,
    alignItems: 'center',
  },
  iconWrap: {
    height: 22,
    width: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  connector: {
    width: 2,
    flex: 1,
    backgroundColor: colors.border,
    marginVertical: 2,
  },
  stepContent: {
    flex: 1,
    paddingBottom: spacing.sm,
  },
  stepLabel: {
    fontWeight: '600',
  },
  stepDesc: {
    color: colors.textSecondary,
    marginTop: 1,
  },
  retryBtn: {
    alignSelf: 'flex-start',
    marginTop: spacing.xs,
  },
});
