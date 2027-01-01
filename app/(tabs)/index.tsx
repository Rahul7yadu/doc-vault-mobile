import React, { useCallback, useEffect, useState } from 'react';
import {
  FlatList,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { Chip, FAB, Surface, Text } from 'react-native-paper';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import {
  DOC_TYPE_LABELS,
  DOC_TYPES,
  type DocType,
  type DocumentPhotoRow,
  type DocumentRow,
  type DocumentStatus,
} from '@/domain/types';
import type { DocumentPipelineProgress } from '@/extraction/progress';
import { getVaultContext } from '@/services/vaultService';
import { DocumentCard } from '@/ui/components/DocumentCard';
import { PipelineStepper } from '@/ui/components/PipelineStepper';
import { colors, radius, spacing } from '@/ui/theme';

type ListItem = { document: DocumentRow; firstPhoto: DocumentPhotoRow | null };

export default function VaultHomeScreen() {
  const router = useRouter();
  const [items, setItems] = useState<ListItem[]>([]);
  const [counts, setCounts] = useState({
    documents: 0,
    photos: 0,
    needsReview: 0,
    pending: 0,
    missingMedia: 0,
    pendingTombstones: 0,
  });
  const [selectedType, setSelectedType] = useState<DocType | null>(null);
  const [selectedStatus, setSelectedStatus] = useState<DocumentStatus | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [activeProgress, setActiveProgress] = useState<DocumentPipelineProgress | null>(null);

  const loadData = useCallback(async () => {
    const ctx = await getVaultContext();
    const [list, stats] = await Promise.all([
      ctx.repo.listRecentDocuments({
        docType: selectedType,
        status: selectedStatus,
      }),
      ctx.repo.getVaultCounts(),
    ]);
    setItems(list);
    setCounts(stats);
    const active = ctx.pipeline.progress.getAllActive();
    setActiveProgress(active[0] ?? null);
  }, [selectedType, selectedStatus]);

  useFocusEffect(
    useCallback(() => {
      void loadData();
    }, [loadData])
  );

  // Live updates when background/foreground extraction makes progress
  useEffect(() => {
    let unsub: (() => void) | undefined;
    (async () => {
      const ctx = await getVaultContext();
      unsub = ctx.pipeline.progress.subscribeAll((snap) => {
        if (snap.isRunning) {
          setActiveProgress(snap);
        } else {
          setActiveProgress((prev) =>
            prev?.documentId === snap.documentId ? null : prev
          );
          void loadData();
        }
      });
    })();
    return () => unsub?.();
  }, [loadData]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const ctx = await getVaultContext();
      await ctx.pipeline.drainQueue({ maxJobs: 10 });
      await ctx.runSweep();
      await loadData();
    } finally {
      setRefreshing(false);
    }
  }, [loadData]);

  return (
    <View style={styles.container}>
      <View style={styles.statsRow}>
        <StatTile label="Documents" value={counts.documents} icon="file-document-outline" />
        <StatTile label="Photos" value={counts.photos} icon="image-multiple-outline" />
        <StatTile
          label="Queued"
          value={counts.pending}
          icon="clock-outline"
          accent={counts.pending > 0 ? colors.info : undefined}
          onPress={() =>
            setSelectedStatus(selectedStatus === 'pending' ? null : 'pending')
          }
        />
        <StatTile
          label="Review"
          value={counts.needsReview}
          icon="alert-circle-outline"
          accent={counts.needsReview > 0 ? colors.warning : undefined}
          onPress={() =>
            setSelectedStatus(selectedStatus === 'needs_review' ? null : 'needs_review')
          }
        />
      </View>

      {activeProgress ? (
        <View style={styles.progressWrap}>
          <PipelineStepper progress={activeProgress} compact />
        </View>
      ) : null}

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.chipRow}
        style={styles.chipScroll}
      >
        <Chip
          selected={selectedType === null && selectedStatus === null}
          onPress={() => {
            setSelectedType(null);
            setSelectedStatus(null);
          }}
          style={styles.chip}
          compact
        >
          All
        </Chip>
        {DOC_TYPES.map((t) => (
          <Chip
            key={t}
            selected={selectedType === t}
            onPress={() => setSelectedType(selectedType === t ? null : t)}
            style={styles.chip}
            compact
          >
            {DOC_TYPE_LABELS[t]}
          </Chip>
        ))}
      </ScrollView>

      <FlatList
        data={items}
        keyExtractor={(item) => item.document.uuid}
        contentContainerStyle={styles.listContent}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void onRefresh()}
            tintColor={colors.primary}
          />
        }
        renderItem={({ item }) => (
          <DocumentCard
            document={item.document}
            thumbKey={item.firstPhoto?.thumb_key ?? null}
            thumbDocUuid={item.firstPhoto ? item.document.uuid : null}
            thumbPhotoUuid={item.firstPhoto?.uuid ?? null}
            onPress={() => router.push(`/document/${item.document.id}`)}
          />
        )}
        ListEmptyComponent={
          <View style={styles.empty}>
            <Surface style={styles.emptyIconWrap} elevation={1}>
              <MaterialCommunityIcons
                name="shield-plus-outline"
                size={44}
                color={colors.primary}
              />
            </Surface>
            <Text variant="titleMedium" style={styles.emptyTitle}>
              Your encrypted Vault is ready
            </Text>
            <Text variant="bodyMedium" style={styles.emptySub}>
              Tap Add Document to scan or import a photo. Everything is encrypted,
              analyzed, structured, and indexed automatically — no manual typing required.
            </Text>
          </View>
        }
      />

      <FAB
        icon="line-scan"
        label="Add Document"
        style={styles.fab}
        color={colors.onPrimary}
        onPress={() => router.push('/capture')}
      />
    </View>
  );
}

function StatTile({
  label,
  value,
  icon,
  accent,
  onPress,
}: {
  label: string;
  value: number;
  icon: keyof typeof MaterialCommunityIcons.glyphMap;
  accent?: string;
  onPress?: () => void;
}) {
  return (
    <Surface
      style={styles.statTile}
      elevation={1}
      onTouchEnd={onPress}
    >
      <MaterialCommunityIcons
        name={icon}
        size={16}
        color={accent ?? colors.textMuted}
      />
      <Text variant="titleMedium" style={[styles.statValue, accent ? { color: accent } : null]}>
        {value}
      </Text>
      <Text variant="labelSmall" style={styles.statLabel}>
        {label}
      </Text>
    </Surface>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg },
  statsRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
  },
  statTile: {
    flex: 1,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingVertical: spacing.sm,
    alignItems: 'center',
    gap: 2,
  },
  statValue: { color: colors.text, fontWeight: '700' },
  statLabel: { color: colors.textMuted },
  progressWrap: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
  },
  chipScroll: { maxHeight: 50, marginTop: spacing.sm },
  chipRow: {
    paddingHorizontal: spacing.lg,
    gap: spacing.sm,
    alignItems: 'center',
  },
  chip: { borderRadius: radius.full },
  listContent: { padding: spacing.lg, paddingBottom: 108 },
  empty: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 56,
    paddingHorizontal: spacing.xl,
    gap: spacing.sm,
  },
  emptyIconWrap: {
    width: 84,
    height: 84,
    borderRadius: 42,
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
  fab: {
    position: 'absolute',
    right: spacing.lg,
    bottom: spacing.xl,
    backgroundColor: colors.primary,
    borderRadius: radius.lg,
  },
});
