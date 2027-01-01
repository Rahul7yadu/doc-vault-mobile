import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Card, Text } from 'react-native-paper';
import { formatMinorUnits } from '../../domain/money.ts';
import { DOC_TYPE_LABELS, type DocumentRow } from '../../domain/types.ts';
import { colors, radius, spacing } from '../theme.ts';
import { DecryptImage } from './DecryptImage.tsx';
import { StatusBadge } from './StatusBadge.tsx';

export function DocumentCard({
  document,
  thumbKey,
  thumbDocUuid,
  thumbPhotoUuid,
  snippet,
  matchBadge,
  onPress,
}: {
  document: DocumentRow;
  thumbKey: string | null;
  thumbDocUuid: string | null;
  thumbPhotoUuid: string | null;
  snippet?: string | null;
  matchBadge?: string;
  onPress: () => void;
}) {
  const formattedAmount = formatMinorUnits(
    document.amount_minor_units,
    document.currency
  );
  const typeLabel = document.doc_type
    ? DOC_TYPE_LABELS[document.doc_type]
    : 'Analyzing…';

  return (
    <Card mode="elevated" style={styles.card} onPress={onPress}>
      <View style={styles.row}>
        <DecryptImage
          vaultKey={thumbKey}
          docUuid={thumbDocUuid}
          photoUuid={thumbPhotoUuid}
          style={styles.thumb}
        />
        <View style={styles.body}>
          <View style={styles.topRow}>
            <Text variant="titleSmall" style={styles.title} numberOfLines={1}>
              {document.title || 'Untitled Document'}
            </Text>
            {formattedAmount ? (
              <Text variant="labelLarge" style={styles.amount}>
                {formattedAmount}
              </Text>
            ) : null}
          </View>
          <Text variant="bodySmall" style={styles.meta} numberOfLines={1}>
            {[typeLabel, document.issuer, document.doc_date]
              .filter(Boolean)
              .join(' • ')}
          </Text>
          {snippet ? (
            <Text variant="bodySmall" style={styles.snippet} numberOfLines={2}>
              {snippet}
            </Text>
          ) : null}
          <View style={styles.footerRow}>
            <StatusBadge status={document.status} />
            {matchBadge ? (
              <Text variant="labelSmall" style={styles.matchBadge}>
                {matchBadge}
              </Text>
            ) : null}
          </View>
        </View>
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  card: {
    marginBottom: spacing.sm,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    padding: spacing.sm,
    gap: spacing.md,
  },
  thumb: {
    width: 68,
    height: 84,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceElevated,
  },
  body: {
    flex: 1,
    justifyContent: 'space-between',
    gap: 4,
  },
  topRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: spacing.sm,
  },
  title: {
    flex: 1,
    color: colors.text,
    fontWeight: '700',
  },
  amount: {
    color: colors.primary,
    fontWeight: '700',
  },
  meta: {
    color: colors.textSecondary,
  },
  snippet: {
    color: colors.textMuted,
    lineHeight: 16,
  },
  footerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginTop: 2,
  },
  matchBadge: {
    color: colors.secondary,
    fontWeight: '600',
  },
});
