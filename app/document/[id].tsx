import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import * as Sharing from 'expo-sharing';
import {
  ActivityIndicator,
  Button,
  Card,
  Chip,
  Divider,
  IconButton,
  Surface,
  Text,
  TextInput,
} from 'react-native-paper';
import {
  formatMinorUnits,
  minorUnitsToDecimalInput,
  parseMoneyToMinorUnits,
} from '@/domain/money';
import {
  DOC_TYPE_LABELS,
  DOC_TYPES,
  type DocType,
  type DocumentWithPhotos,
  type PendingSuggestion,
} from '@/domain/types';
import type { DocumentPipelineProgress } from '@/extraction/progress';
import { getVaultContext } from '@/services/vaultService';
import { joinVaultPath } from '@/storage/fsAdapter';
import { preprocessCapturedPhoto } from '@/storage/preprocess';
import { DecryptImage } from '@/ui/components/DecryptImage';
import { FullImageModal } from '@/ui/components/FullImageModal';
import { PipelineStepper } from '@/ui/components/PipelineStepper';
import { StatusBadge } from '@/ui/components/StatusBadge';
import { colors, radius, spacing } from '@/ui/theme';

export default function DocumentDetailScreen() {
  const { width: screenWidth } = useWindowDimensions();
  const { id } = useLocalSearchParams<{ id: string }>();
  const docId = Number(id);
  const router = useRouter();

  const [doc, setDoc] = useState<DocumentWithPhotos | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(false);
  const [progress, setProgress] = useState<DocumentPipelineProgress | null>(null);
  const [fullImageIndex, setFullImageIndex] = useState<number | null>(null);

  const [title, setTitle] = useState('');
  const [docType, setDocType] = useState<DocType | null>(null);
  const [issuer, setIssuer] = useState('');
  const [docDate, setDocDate] = useState('');
  const [amountInput, setAmountInput] = useState('');
  const [currency, setCurrency] = useState('INR');
  const [userNotes, setUserNotes] = useState('');
  const [showOcr, setShowOcr] = useState(false);

  const load = useCallback(async () => {
    try {
      const ctx = await getVaultContext();
      const loaded = await ctx.repo.getDocumentWithPhotos(docId);
      setDoc(loaded);
      if (loaded) {
        setTitle(loaded.title);
        setDocType(loaded.doc_type);
        setIssuer(loaded.issuer ?? '');
        setDocDate(loaded.doc_date ?? '');
        setCurrency(loaded.currency ?? 'INR');
        setAmountInput(
          minorUnitsToDecimalInput(loaded.amount_minor_units, loaded.currency)
        );
        setUserNotes(loaded.user_notes);
      }
    } finally {
      setLoading(false);
    }
  }, [docId]);

  useEffect(() => {
    void load();
  }, [load]);

  // Subscribe live to pipeline steps so Share Sheet / Re-extract update in real time
  useEffect(() => {
    let unsub: (() => void) | undefined;
    (async () => {
      const ctx = await getVaultContext();
      unsub = ctx.pipeline.progress.subscribe(docId, (snap) => {
        setProgress(snap);
        if (snap.isComplete || snap.error) {
          void load();
        }
      });
    })();
    return () => unsub?.();
  }, [docId, load]);

  const handleSaveEdits = async () => {
    if (!doc) return;
    setSaving(true);
    try {
      const parsedAmount = amountInput.trim()
        ? parseMoneyToMinorUnits(amountInput.trim(), currency)
        : null;
      if (amountInput.trim() && parsedAmount === null) {
        Alert.alert('Invalid Amount', 'Enter a valid decimal number like 1499.50');
        setSaving(false);
        return;
      }
      const ctx = await getVaultContext();
      await ctx.repo.applyUserEdits(doc.id, {
        title: title.trim() || doc.title,
        docType,
        issuer: issuer.trim() || null,
        docDate: docDate.trim() || null,
        amountMinorUnits: parsedAmount,
        currency: parsedAmount !== null ? currency.trim().toUpperCase() || null : null,
        userNotes,
      });
      setEditing(false);
      void ctx.pipeline.drainQueue({ maxJobs: 3 });
      await load();
    } finally {
      setSaving(false);
    }
  };

  const handleAddPhoto = async () => {
    if (!doc) return;
    const res = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsMultipleSelection: true,
      quality: 1,
    });
    if (res.canceled || res.assets.length === 0) return;

    const ctx = await getVaultContext();
    const photos = [];
    for (const asset of res.assets) {
      const pre = await preprocessCapturedPhoto(asset.uri);
      photos.push({
        plaintextBytes: pre.archivalBytes,
        thumbnailBytes: pre.thumbnailBytes,
        mimeType: pre.mimeType,
        widthPx: pre.widthPx,
        heightPx: pre.heightPx,
        byteSize: pre.byteSize,
        sha256: pre.sha256,
        perceptualHash: pre.perceptualHash,
        role: 'page' as const,
        sourceOrigin: 'gallery_import' as const,
        sourceExternalUri: asset.uri,
      });
    }
    await ctx.repo.addPhotosToDocument({
      mediaVault: ctx.mediaVault,
      documentId: doc.id,
      photos,
    });
    ctx.pipeline.progress.start(doc.id, true);
    void ctx.pipeline.drainQueue({ maxJobs: 6 });
    await load();
  };

  const handleReextract = async () => {
    if (!doc) return;
    const ctx = await getVaultContext();
    await ctx.repo.enqueueReextractForDocument(doc.id);
    ctx.pipeline.progress.start(doc.id, true);
    await ctx.pipeline.drainQueue({ maxJobs: 6 });
    await load();
  };

  const handleRetry = async () => {
    if (!doc) return;
    const ctx = await getVaultContext();
    await ctx.repo.resetJobsForImmediateRun(doc.id);
    ctx.pipeline.progress.start(doc.id, true);
    await ctx.pipeline.drainQueue({ maxJobs: 6 });
    await load();
  };

  const handleShareFirstPhoto = async () => {
    if (!doc || doc.photos.length === 0) return;
    const ctx = await getVaultContext();
    const p = doc.photos[0];
    const tmpAbs = joinVaultPath(ctx.fs.tempRoot, `share-${p.uuid}.jpg`);
    try {
      const bytes = await ctx.mediaVault.decryptPhoto({
        vaultKey: p.vault_key,
        docUuid: doc.uuid,
        photoUuid: p.uuid,
      });
      await ctx.fs.writeBytes(tmpAbs, bytes);
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(tmpAbs, { mimeType: p.mime_type });
      }
    } finally {
      await ctx.fs.deleteIfExists(tmpAbs);
    }
  };

  const handleDelete = () => {
    if (!doc) return;
    Alert.alert(
      'Delete Document Permanently?',
      'Removes all encrypted Photos, structured metadata, FTS5 entries, and vector embeddings.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => {
            void (async () => {
              const ctx = await getVaultContext();
              await ctx.repo.deleteDocument(doc.id, ctx.mediaVault);
              router.back();
            })();
          },
        },
      ]
    );
  };

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }

  if (!doc) {
    return (
      <View style={styles.center}>
        <Text style={{ color: colors.textSecondary }}>Document not found.</Text>
      </View>
    );
  }

  let reviewReasons: string[] = [];
  let suggestions: PendingSuggestion[] = [];
  let tags: string[] = [];
  let summary: string | null = null;
  try {
    const meta = JSON.parse(doc.metadata_json || '{}') as {
      review_reasons?: string[];
      pending_suggestions?: PendingSuggestion[];
      tags?: string[];
      summary?: string | null;
    };
    reviewReasons = meta.review_reasons ?? [];
    suggestions = meta.pending_suggestions ?? [];
    tags = meta.tags ?? [];
    summary = meta.summary ?? null;
  } catch {
    // ignore
  }

  const formattedAmount = formatMinorUnits(doc.amount_minor_units, doc.currency);

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      {/* Multi-photo horizontal decrypt pager */}
      <ScrollView
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        style={styles.pager}
      >
        {doc.photos.map((p, index) => (
          <View key={p.uuid} style={[styles.pageWrap, { width: screenWidth }]}>
            <Pressable
              onPress={() => setFullImageIndex(index)}
              accessibilityRole="button"
              accessibilityLabel={`View page ${p.page_order + 1} full screen`}
              style={[styles.pagePressable, { width: screenWidth }]}
            >
              <DecryptImage
                vaultKey={p.vault_key}
                docUuid={doc.uuid}
                photoUuid={p.uuid}
                mimeType={p.mime_type}
                style={[styles.pageImg, { width: screenWidth }]}
                resizeMode="contain"
              />
              <View style={styles.expandBadge}>
                <MaterialCommunityIcons
                  name="fullscreen"
                  size={18}
                  color={colors.text}
                />
              </View>
            </Pressable>
            <Text variant="labelSmall" style={styles.pageLabel}>
              Page {p.page_order + 1} of {doc.photos.length} ({p.role})
              {p.missing_media ? ' — FILE MISSING' : ''}
            </Text>
          </View>
        ))}
      </ScrollView>

      {/* Action Toolbar */}
      <View style={styles.toolbar}>
        <StatusBadge status={doc.status} />
        <View style={styles.toolbarIcons}>
          <IconButton
            icon="image-plus"
            size={20}
            mode="contained-tonal"
            onPress={() => void handleAddPhoto()}
          />
          <IconButton
            icon="refresh"
            size={20}
            mode="contained-tonal"
            onPress={() => void handleReextract()}
          />
          <IconButton
            icon={editing ? 'close' : 'pencil-outline'}
            size={20}
            mode="contained-tonal"
            onPress={() => setEditing((v) => !v)}
          />
          <IconButton
            icon="share-variant-outline"
            size={20}
            mode="contained-tonal"
            onPress={() => void handleShareFirstPhoto()}
          />
          <IconButton
            icon="delete-outline"
            size={20}
            mode="contained-tonal"
            iconColor={colors.danger}
            onPress={handleDelete}
          />
        </View>
      </View>

      {/* Live pipeline progress stepper (shown while running, errored, or just finished) */}
      {progress ? (
        <View style={styles.pad}>
          <PipelineStepper progress={progress} onRetry={() => void handleRetry()} />
        </View>
      ) : null}

      {/* Extracted Record View (Default — zero manual entry!) */}
      {!editing ? (
        <Card mode="elevated" style={styles.card}>
          <Card.Content style={{ gap: spacing.sm }}>
            <View style={styles.titleAmountRow}>
              <Text variant="titleLarge" style={styles.docTitle}>
                {doc.title || 'Untitled Document'}
              </Text>
              {formattedAmount ? (
                <Text variant="titleMedium" style={styles.docAmount}>
                  {formattedAmount}
                </Text>
              ) : null}
            </View>

            {summary ? (
              <Text variant="bodyMedium" style={styles.summary}>
                {summary}
              </Text>
            ) : null}

            <Divider style={styles.divider} />

            <MetaRow
              label="Type"
              value={doc.doc_type ? DOC_TYPE_LABELS[doc.doc_type] : '—'}
            />
            <MetaRow label="Issuer" value={doc.issuer ?? '—'} />
            <MetaRow label="Date" value={doc.doc_date ?? '—'} />
            {doc.invoice_number ? (
              <MetaRow label="Invoice #" value={doc.invoice_number} />
            ) : null}
            {doc.user_notes ? (
              <MetaRow label="Notes" value={doc.user_notes} />
            ) : null}

            {tags.length > 0 ? (
              <View style={styles.tagsWrap}>
                {tags.map((t) => (
                  <Chip key={t} compact style={styles.tagChip}>
                    #{t}
                  </Chip>
                ))}
              </View>
            ) : null}

            {reviewReasons.length > 0 && doc.status === 'needs_review' ? (
              <Surface style={styles.warnBox} elevation={0}>
                <Text variant="labelMedium" style={styles.warnTitle}>
                  Optional review notes:
                </Text>
                {reviewReasons.map((r, i) => (
                  <Text key={i} variant="bodySmall" style={styles.warnText}>
                    • {r}
                  </Text>
                ))}
              </Surface>
            ) : null}

            {suggestions.length > 0 ? (
              <Surface style={styles.infoBox} elevation={0}>
                <Text variant="labelMedium" style={styles.infoTitle}>
                  New AI suggestions (your edits were kept):
                </Text>
                {suggestions.map((s) => (
                  <Text key={s.fieldKey} variant="bodySmall" style={styles.infoText}>
                    • {s.fieldKey}: &quot;{s.suggestedValue}&quot;
                  </Text>
                ))}
              </Surface>
            ) : null}
          </Card.Content>
        </Card>
      ) : (
        /* Optional Manual Edit Card */
        <Card mode="elevated" style={styles.card}>
          <Card.Content style={{ gap: spacing.sm }}>
            <Text variant="titleMedium" style={styles.sectionTitle}>
              Edit details (protected from AI overwrites)
            </Text>
            <TextInput mode="outlined" label="Title" value={title} onChangeText={setTitle} />
            <View style={styles.typeWrap}>
              {DOC_TYPES.map((t) => (
                <Chip
                  key={t}
                  selected={docType === t}
                  onPress={() => setDocType(docType === t ? null : t)}
                  compact
                >
                  {DOC_TYPE_LABELS[t]}
                </Chip>
              ))}
            </View>
            <TextInput mode="outlined" label="Issuer / Merchant" value={issuer} onChangeText={setIssuer} />
            <TextInput mode="outlined" label="Date (YYYY-MM-DD)" value={docDate} onChangeText={setDocDate} maxLength={10} />
            <View style={{ flexDirection: 'row', gap: spacing.sm }}>
              <TextInput
                mode="outlined"
                label="Amount"
                value={amountInput}
                onChangeText={setAmountInput}
                keyboardType="decimal-pad"
                style={{ flex: 2 }}
              />
              <TextInput
                mode="outlined"
                label="Currency"
                value={currency}
                onChangeText={setCurrency}
                autoCapitalize="characters"
                maxLength={3}
                style={{ flex: 1 }}
              />
            </View>
            <TextInput
              mode="outlined"
              label="Personal Notes"
              value={userNotes}
              onChangeText={setUserNotes}
              multiline
              numberOfLines={3}
            />
            <Button
              mode="contained"
              icon="check"
              loading={saving}
              disabled={saving}
              onPress={() => void handleSaveEdits()}
              style={{ marginTop: spacing.xs }}
            >
              Save Changes
            </Button>
          </Card.Content>
        </Card>
      )}

      {/* Expandable Raw OCR Text */}
      <Card mode="elevated" style={styles.card} onPress={() => setShowOcr((v) => !v)}>
        <Card.Content>
          <View style={styles.ocrHeader}>
            <Text variant="titleSmall" style={styles.sectionTitle}>
              Raw Extracted Text ({doc.raw_ocr_text.length} chars)
            </Text>
            <IconButton
              icon={showOcr ? 'chevron-up' : 'chevron-down'}
              size={20}
              style={{ margin: 0 }}
            />
          </View>
          {showOcr ? (
            <Text variant="bodySmall" style={styles.ocrText}>
              {doc.raw_ocr_text || 'No extracted text stored yet.'}
            </Text>
          ) : null}
        </Card.Content>
      </Card>

      <Text variant="labelSmall" style={styles.provenance}>
        Model: {doc.extraction_model_id ?? 'none'} • Embed:{' '}
        {doc.embedding_model_id ?? 'none'}
      </Text>

      <FullImageModal
        visible={fullImageIndex !== null}
        docUuid={doc.uuid}
        photos={doc.photos}
        initialIndex={fullImageIndex ?? 0}
        onClose={() => setFullImageIndex(null)}
      />
    </ScrollView>
  );
}

function MetaRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.metaRow}>
      <Text variant="bodySmall" style={styles.metaLabel}>
        {label}
      </Text>
      <Text variant="bodyMedium" style={styles.metaValue}>
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg },
  content: { paddingBottom: 60, gap: spacing.md },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.bg,
  },
  pager: { backgroundColor: '#000', height: 340 },
  pageWrap: { alignItems: 'center', justifyContent: 'center' },
  pagePressable: { position: 'relative', alignItems: 'center', justifyContent: 'center' },
  pageImg: { height: 312 },
  expandBadge: {
    position: 'absolute',
    right: spacing.sm,
    bottom: spacing.sm,
    backgroundColor: 'rgba(14, 19, 27, 0.72)',
    borderRadius: radius.full,
    padding: 6,
  },
  pageLabel: { color: colors.textSecondary, paddingVertical: 4 },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
  },
  toolbarIcons: { flexDirection: 'row', alignItems: 'center' },
  pad: { paddingHorizontal: spacing.lg },
  card: {
    marginHorizontal: spacing.lg,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
  },
  titleAmountRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  docTitle: { flex: 1, color: colors.text, fontWeight: '700' },
  docAmount: { color: colors.primary, fontWeight: '700' },
  summary: { color: colors.textSecondary, lineHeight: 20 },
  divider: { marginVertical: 4, backgroundColor: colors.border },
  metaRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: spacing.md,
  },
  metaLabel: { color: colors.textMuted, minWidth: 72 },
  metaValue: { color: colors.text, flex: 1, textAlign: 'right' },
  tagsWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
    marginTop: spacing.xs,
  },
  tagChip: { borderRadius: radius.full },
  warnBox: {
    backgroundColor: colors.warningContainer,
    borderRadius: radius.sm,
    padding: spacing.sm,
    marginTop: spacing.xs,
  },
  warnTitle: { color: colors.warning, fontWeight: '700' },
  warnText: { color: '#FDE68A' },
  infoBox: {
    backgroundColor: colors.secondaryContainer,
    borderRadius: radius.sm,
    padding: spacing.sm,
    marginTop: spacing.xs,
  },
  infoTitle: { color: colors.secondary, fontWeight: '700' },
  infoText: { color: '#E0E7FF' },
  typeWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  sectionTitle: { color: colors.text, fontWeight: '700' },
  ocrHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  ocrText: { color: colors.textSecondary, lineHeight: 19, marginTop: spacing.sm },
  provenance: {
    color: colors.textMuted,
    textAlign: 'center',
    paddingHorizontal: spacing.lg,
  },
});
