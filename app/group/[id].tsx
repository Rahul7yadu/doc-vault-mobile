import React, { useCallback, useState } from 'react';
import { FlatList, StyleSheet, View } from 'react-native';
import {
  Stack,
  useFocusEffect,
  useLocalSearchParams,
  useRouter,
} from 'expo-router';
import { Surface, Text } from 'react-native-paper';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import type { DocumentGroup } from '@/db/groups';
import { getVaultContext } from '@/services/vaultService';
import { DocumentCard } from '@/ui/components/DocumentCard';
import { colors, radius, spacing } from '@/ui/theme';

const LABEL_SOURCE_TEXT: Record<DocumentGroup['labelSource'], string> = {
  issuer: 'Grouped by issuer similarity',
  doc_type: 'Grouped by document type similarity',
  keywords: 'Grouped by shared keywords',
  fallback: 'Grouped by metadata similarity',
};

export default function GroupDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const [group, setGroup] = useState<DocumentGroup | null>(null);
  const [loaded, setLoaded] = useState(false);

  const loadGroup = useCallback(async () => {
    const decodedId = id ? decodeURIComponent(id) : '';
    const ctx = await getVaultContext();
    let found = decodedId ? ctx.groups.getCachedGroup(decodedId) : null;
    if (!found && decodedId) {
      const result = await ctx.groups.computeGroups({
        preferredModelId: ctx.getActiveEmbedder().modelId,
      });
      found = result.groups.find((g) => g.id === decodedId) ?? null;
    }
    setGroup(found);
    setLoaded(true);
  }, [id]);

  useFocusEffect(
    useCallback(() => {
      void loadGroup();
    }, [loadGroup])
  );

  const matchPct = group ? Math.round(group.avgSimilarity * 100) : 0;

  return (
    <View style={styles.container}>
      <Stack.Screen options={{ title: group?.label ?? 'Group' }} />

      {group ? (
        <FlatList
          data={group.items}
          keyExtractor={(item) => item.document.uuid}
          contentContainerStyle={styles.listContent}
          ListHeaderComponent={
            <Surface style={styles.headerCard} elevation={0}>
              <MaterialCommunityIcons
                name="layers-triple-outline"
                size={18}
                color={colors.primary}
              />
              <Text variant="bodySmall" style={styles.headerText}>
                {group.count} {group.count === 1 ? 'document' : 'documents'} •{' '}
                {matchPct}% avg match • {LABEL_SOURCE_TEXT[group.labelSource]}
              </Text>
            </Surface>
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
        />
      ) : loaded ? (
        <View style={styles.empty}>
          <MaterialCommunityIcons
            name="layers-off-outline"
            size={40}
            color={colors.textMuted}
          />
          <Text variant="titleSmall" style={styles.emptyTitle}>
            Group no longer available
          </Text>
          <Text variant="bodySmall" style={styles.emptySub}>
            Documents in this group may have been updated or deleted. Pull to
            refresh on the Groups tab.
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg },
  listContent: {
    padding: spacing.lg,
    paddingBottom: 48,
  },
  headerCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    marginBottom: spacing.md,
  },
  headerText: {
    flex: 1,
    color: colors.textSecondary,
  },
  empty: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
    gap: spacing.sm,
  },
  emptyTitle: { color: colors.text, fontWeight: '700' },
  emptySub: { color: colors.textSecondary, textAlign: 'center', lineHeight: 18 },
});
