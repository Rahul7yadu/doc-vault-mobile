import React, { useCallback, useEffect, useState } from 'react';
import {
  FlatList,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { ActivityIndicator, Chip, Searchbar, Text, TextInput } from 'react-native-paper';
import {
  DOC_TYPE_LABELS,
  DOC_TYPES,
  type DocType,
  type SearchHit,
} from '@/domain/types';
import { getVaultContext } from '@/services/vaultService';
import { DocumentCard } from '@/ui/components/DocumentCard';
import { colors, radius, spacing } from '@/ui/theme';

const MATCH_LABELS: Record<SearchHit['matchSource'], string> = {
  hybrid: 'Keyword + Vector',
  keyword: 'Keyword',
  semantic: 'Semantic',
  filter: 'Filtered',
};

export default function SearchScreen() {
  const router = useRouter();
  const [query, setQuery] = useState('');
  const [docType, setDocType] = useState<DocType | null>(null);
  const [dateFrom, setDateFrom] = useState('');
  const [results, setResults] = useState<SearchHit[]>([]);
  const [loading, setLoading] = useState(false);

  const runSearch = useCallback(async () => {
    setLoading(true);
    try {
      const ctx = await getVaultContext();
      let queryVec: Float32Array | null = null;
      const trimmed = query.trim();
      if (trimmed.length >= 2) {
        try {
          const embedder = ctx.getActiveEmbedder();
          queryVec = await embedder.embed(trimmed);
        } catch {
          queryVec = null;
        }
      }
      const hits = await ctx.search.search({
        filter: {
          query: trimmed,
          docType,
          dateFrom: /^\d{4}-\d{2}-\d{2}$/.test(dateFrom.trim()) ? dateFrom.trim() : null,
          limit: 30,
        },
        queryVector: queryVec,
      });
      setResults(hits);
    } finally {
      setLoading(false);
    }
  }, [query, docType, dateFrom]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void runSearch();
    }, 200);
    return () => clearTimeout(timer);
  }, [runSearch]);

  return (
    <View style={styles.container}>
      <Searchbar
        placeholder="Search by meaning, merchant, ID, Hindi/English…"
        value={query}
        onChangeText={setQuery}
        onSubmitEditing={() => void runSearch()}
        style={styles.searchBar}
        elevation={1}
      />

      <View style={styles.filterMetaRow}>
        <TextInput
          mode="outlined"
          dense
          label="From date"
          placeholder="YYYY-MM-DD"
          value={dateFrom}
          onChangeText={setDateFrom}
          maxLength={10}
          style={styles.dateInput}
        />
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.chipScroll}
        contentContainerStyle={styles.chipRow}
      >
        <Chip
          selected={docType === null}
          onPress={() => setDocType(null)}
          style={styles.chip}
          compact
        >
          All types
        </Chip>
        {DOC_TYPES.map((t) => (
          <Chip
            key={t}
            selected={docType === t}
            onPress={() => setDocType(docType === t ? null : t)}
            style={styles.chip}
            compact
          >
            {DOC_TYPE_LABELS[t]}
          </Chip>
        ))}
      </ScrollView>

      {loading ? (
        <ActivityIndicator style={{ marginTop: spacing.xl }} color={colors.primary} />
      ) : (
        <FlatList
          data={results}
          keyExtractor={(h) => h.document.uuid}
          contentContainerStyle={styles.listContent}
          renderItem={({ item }) => (
            <DocumentCard
              document={item.document}
              thumbKey={item.thumbKey}
              thumbDocUuid={item.thumbDocUuid}
              thumbPhotoUuid={item.thumbPhotoUuid}
              snippet={item.snippet}
              matchBadge={MATCH_LABELS[item.matchSource]}
              onPress={() => router.push(`/document/${item.document.id}`)}
            />
          )}
          ListEmptyComponent={
            <View style={styles.empty}>
              <Text variant="bodyMedium" style={styles.emptyText}>
                No matching Documents found.
              </Text>
            </View>
          }
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg },
  searchBar: {
    margin: spacing.lg,
    marginBottom: spacing.sm,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  filterMetaRow: {
    paddingHorizontal: spacing.lg,
    marginBottom: spacing.xs,
  },
  dateInput: {
    width: 156,
    backgroundColor: colors.surface,
  },
  chipScroll: { maxHeight: 48 },
  chipRow: { paddingHorizontal: spacing.lg, gap: spacing.sm, alignItems: 'center' },
  chip: { borderRadius: radius.full },
  listContent: { padding: spacing.lg },
  empty: { padding: spacing.xl, alignItems: 'center' },
  emptyText: { color: colors.textSecondary },
});
