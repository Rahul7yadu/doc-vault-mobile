import React, { useCallback, useState } from 'react';
import {
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { Card, Surface, Text } from 'react-native-paper';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import type {
  DocumentGroup,
  DocumentGroupsResult,
} from '@/db/groups';
import { getVaultContext } from '@/services/vaultService';
import { DecryptImage } from '@/ui/components/DecryptImage';
import { DocumentCard } from '@/ui/components/DocumentCard';
import { colors, radius, spacing } from '@/ui/theme';

const LABEL_SOURCE_TEXT: Record<DocumentGroup['labelSource'], string> = {
  issuer: 'Same issuer',
  doc_type: 'Same type',
  keywords: 'Shared keywords',
  fallback: 'Similar metadata',
};

export default function GroupsScreen() {
  const router = useRouter();
  const [data, setData] = useState<DocumentGroupsResult | null>(null);
  const [ungroupedOpen, setUngroupedOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const loadGroups = useCallback(async (force = false) => {
    const ctx = await getVaultContext();
    const activeModelId = ctx.getActiveEmbedder().modelId;
    const result = await ctx.groups.computeGroups({
      preferredModelId: activeModelId,
      force,
    });
    setData(result);
  }, []);

  useFocusEffect(
    useCallback(() => {
      void loadGroups(false);
    }, [loadGroups])
  );

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const ctx = await getVaultContext();
      await ctx.pipeline.drainQueue({ maxJobs: 10 });
      await loadGroups(true);
    } finally {
      setRefreshing(false);
    }
  }, [loadGroups]);

  const groups = data?.groups ?? [];
  const ungrouped = data?.ungrouped ?? [];
  const pendingCount = data?.pendingEmbeddingCount ?? 0;
  const mismatchedCount = data?.mismatchedModelCount ?? 0;

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => void onRefresh()}
          tintColor={colors.primary}
        />
      }
    >
      <View style={styles.summaryRow}>
        <Surface style={styles.summaryTile} elevation={1}>
          <MaterialCommunityIcons
            name="layers-triple-outline"
            size={16}
            color={colors.primary}
          />
          <Text variant="titleMedium" style={styles.summaryValue}>
            {groups.length}
          </Text>
          <Text variant="labelSmall" style={styles.summaryLabel}>
            Groups
          </Text>
        </Surface>
        <Surface style={styles.summaryTile} elevation={1}>
          <MaterialCommunityIcons
            name="file-document-outline"
            size={16}
            color={colors.textMuted}
          />
          <Text variant="titleMedium" style={styles.summaryValue}>
            {groups.reduce((sum, g) => sum + g.count, 0)}
          </Text>
          <Text variant="labelSmall" style={styles.summaryLabel}>
            Grouped
          </Text>
        </Surface>
        <Surface style={styles.summaryTile} elevation={1}>
          <MaterialCommunityIcons
            name="file-question-outline"
            size={16}
            color={colors.textMuted}
          />
          <Text variant="titleMedium" style={styles.summaryValue}>
            {ungrouped.length}
          </Text>
          <Text variant="labelSmall" style={styles.summaryLabel}>
            Ungrouped
          </Text>
        </Surface>
      </View>

      {pendingCount > 0 ? (
        <Surface style={styles.noticeBanner} elevation={0}>
          <MaterialCommunityIcons
            name="clock-outline"
            size={16}
            color={colors.info}
          />
          <Text variant="bodySmall" style={styles.noticeText}>
            {pendingCount}{' '}
            {pendingCount === 1 ? 'document is' : 'documents are'} awaiting
            embeddings and will join groups once processed.
          </Text>
        </Surface>
      ) : null}

      {mismatchedCount > 0 && data?.activeModelId ? (
        <Surface style={styles.noticeBanner} elevation={0}>
          <MaterialCommunityIcons
            name="information-outline"
            size={16}
            color={colors.warning}
          />
          <Text variant="bodySmall" style={styles.noticeText}>
            {mismatchedCount}{' '}
            {mismatchedCount === 1 ? 'document uses' : 'documents use'} a
            different embedding model than{' '}
            <Text style={styles.noticeStrong}>{data.activeModelId}</Text> and{' '}
            {mismatchedCount === 1 ? 'is' : 'are'} kept ungrouped to avoid
            mixing vector spaces.
          </Text>
        </Surface>
      ) : null}

      {groups.length > 0 ? (
        <View style={styles.section}>
          {groups.map((group) => (
            <GroupCard
              key={group.id}
              group={group}
              onPress={() =>
                router.push({
                  pathname: '/group/[id]',
                  params: { id: group.id },
                })
              }
            />
          ))}
        </View>
      ) : (
        <View style={styles.empty}>
          <Surface style={styles.emptyIconWrap} elevation={1}>
            <MaterialCommunityIcons
              name="layers-triple-outline"
              size={40}
              color={colors.primary}
            />
          </Surface>
          <Text variant="titleMedium" style={styles.emptyTitle}>
            No groups yet
          </Text>
          <Text variant="bodyMedium" style={styles.emptySub}>
            Similar documents are grouped automatically using their local text
            and metadata embeddings. Add or process at least two related
            documents to see your first group.
          </Text>
        </View>
      )}

      {ungrouped.length > 0 ? (
        <View style={styles.ungroupedSection}>
          <Pressable
            style={styles.ungroupedHeader}
            onPress={() => setUngroupedOpen((prev) => !prev)}
          >
            <View style={styles.ungroupedTitleRow}>
              <MaterialCommunityIcons
                name={ungroupedOpen ? 'chevron-down' : 'chevron-right'}
                size={20}
                color={colors.textSecondary}
              />
              <Text variant="titleSmall" style={styles.ungroupedTitle}>
                Ungrouped ({ungrouped.length})
              </Text>
            </View>
            <Text variant="labelSmall" style={styles.ungroupedHint}>
              {ungroupedOpen ? 'Hide' : 'Show'}
            </Text>
          </Pressable>

          {ungroupedOpen ? (
            <View style={styles.ungroupedList}>
              {ungrouped.map((item) => (
                <DocumentCard
                  key={item.document.uuid}
                  document={item.document}
                  thumbKey={item.firstPhoto?.thumb_key ?? null}
                  thumbDocUuid={item.firstPhoto ? item.document.uuid : null}
                  thumbPhotoUuid={item.firstPhoto?.uuid ?? null}
                  onPress={() => router.push(`/document/${item.document.id}`)}
                />
              ))}
            </View>
          ) : null}
        </View>
      ) : null}
    </ScrollView>
  );
}

function GroupCard({
  group,
  onPress,
}: {
  group: DocumentGroup;
  onPress: () => void;
}) {
  const previews = group.items.slice(0, 3);
  const matchPct = Math.round(group.avgSimilarity * 100);

  return (
    <Card mode="elevated" style={styles.groupCard} onPress={onPress}>
      <View style={styles.groupRow}>
        <View style={styles.thumbStack}>
          {previews.map((item, idx) => (
            <View
              key={item.document.uuid}
              style={[
                styles.stackItem,
                {
                  left: idx * 14,
                  zIndex: previews.length - idx,
                  opacity: idx === 0 ? 1 : idx === 1 ? 0.92 : 0.82,
                },
              ]}
            >
              <DecryptImage
                vaultKey={item.firstPhoto?.thumb_key ?? null}
                docUuid={item.firstPhoto ? item.document.uuid : null}
                photoUuid={item.firstPhoto?.uuid ?? null}
                style={styles.stackThumb}
              />
            </View>
          ))}
        </View>

        <View style={styles.groupBody}>
          <Text variant="titleSmall" style={styles.groupTitle} numberOfLines={1}>
            {group.label}
          </Text>
          <Text variant="bodySmall" style={styles.groupMeta} numberOfLines={1}>
            {group.count} {group.count === 1 ? 'document' : 'documents'} •{' '}
            {LABEL_SOURCE_TEXT[group.labelSource]}
          </Text>
          <View style={styles.groupFooter}>
            <View style={styles.matchPill}>
              <Text variant="labelSmall" style={styles.matchPillText}>
                {matchPct}% avg match
              </Text>
            </View>
          </View>
        </View>

        <MaterialCommunityIcons
          name="chevron-right"
          size={22}
          color={colors.textMuted}
        />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg },
  content: {
    padding: spacing.lg,
    paddingBottom: 48,
    gap: spacing.md,
  },
  summaryRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  summaryTile: {
    flex: 1,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingVertical: spacing.sm,
    alignItems: 'center',
    gap: 2,
  },
  summaryValue: { color: colors.text, fontWeight: '700' },
  summaryLabel: { color: colors.textMuted },
  noticeBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  noticeText: {
    flex: 1,
    color: colors.textSecondary,
    lineHeight: 18,
  },
  noticeStrong: {
    color: colors.text,
    fontWeight: '600',
  },
  section: {
    gap: spacing.sm,
  },
  groupCard: {
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  groupRow: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: spacing.md,
    gap: spacing.md,
  },
  thumbStack: {
    width: 82,
    height: 68,
    position: 'relative',
  },
  stackItem: {
    position: 'absolute',
    top: 0,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
    backgroundColor: colors.surfaceElevated,
  },
  stackThumb: {
    width: 52,
    height: 66,
    backgroundColor: colors.surfaceElevated,
  },
  groupBody: {
    flex: 1,
    gap: 3,
  },
  groupTitle: {
    color: colors.text,
    fontWeight: '700',
  },
  groupMeta: {
    color: colors.textSecondary,
  },
  groupFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 2,
  },
  matchPill: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    borderRadius: radius.full,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.border,
  },
  matchPillText: {
    color: colors.primary,
    fontWeight: '600',
  },
  empty: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 40,
    paddingHorizontal: spacing.xl,
    gap: spacing.sm,
  },
  emptyIconWrap: {
    width: 76,
    height: 76,
    borderRadius: 38,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.border,
    marginBottom: spacing.xs,
  },
  emptyTitle: { color: colors.text, fontWeight: '700' },
  emptySub: {
    color: colors.textSecondary,
    textAlign: 'center',
    lineHeight: 20,
  },
  ungroupedSection: {
    marginTop: spacing.xs,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingTop: spacing.md,
  },
  ungroupedHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: spacing.xs,
  },
  ungroupedTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  ungroupedTitle: {
    color: colors.textSecondary,
    fontWeight: '600',
  },
  ungroupedHint: {
    color: colors.primary,
    fontWeight: '600',
  },
  ungroupedList: {
    marginTop: spacing.sm,
  },
});
