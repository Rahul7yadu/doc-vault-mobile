import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { CameraView } from 'expo-camera';
import * as ImagePicker from 'expo-image-picker';
import { Button, Card, Surface, Text } from 'react-native-paper';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import {
  type PhotoRole,
  type SourceOrigin,
} from '@/domain/types';
import { type DocumentPipelineProgress } from '@/extraction/progress';
import { getVaultContext } from '@/services/vaultService';
import { preprocessCapturedPhoto } from '@/storage/preprocess';
import { PipelineStepper } from '@/ui/components/PipelineStepper';
import { colors, radius, spacing } from '@/ui/theme';

/**
 * Seamless zero-manual-entry Capture & Import screen:
 *   Photo selected/scanned -> IMMEDIATELY runs:
 *     1. Encrypt & save locally
 *     2. Send to AI vision model
 *     3. Save structured data + FTS5 index
 *     4. Embed & store in vector database
 *     5. Finished!
 */
export default function CaptureScreen() {
  const router = useRouter();
  const [activeDocId, setActiveDocId] = useState<number | null>(null);
  const [progress, setProgress] = useState<DocumentPipelineProgress | null>(null);
  const [busy, setBusy] = useState(false);

  // Subscribe live to pipeline progress for the active document
  useEffect(() => {
    if (activeDocId === null) return;
    let unsub: (() => void) | undefined;
    (async () => {
      const ctx = await getVaultContext();
      unsub = ctx.pipeline.progress.subscribe(activeDocId, (snap) => {
        setProgress(snap);
      });
    })();
    return () => unsub?.();
  }, [activeDocId]);

  const processImmediately = useCallback(
    async (
      items: Array<{ uri: string; role: PhotoRole; sourceOrigin: SourceOrigin }>
    ) => {
      if (items.length === 0) return;
      setBusy(true);
      setProgress(null);

      try {
        const ctx = await getVaultContext();

        // Step 1: Preprocess, encrypt, and commit locally
        const photos = [];
        for (const item of items) {
          const pre = await preprocessCapturedPhoto(item.uri);
          photos.push({
            plaintextBytes: pre.archivalBytes,
            thumbnailBytes: pre.thumbnailBytes,
            mimeType: pre.mimeType,
            widthPx: pre.widthPx,
            heightPx: pre.heightPx,
            byteSize: pre.byteSize,
            sha256: pre.sha256,
            perceptualHash: pre.perceptualHash,
            role: item.role,
            sourceOrigin: item.sourceOrigin,
            sourceExternalUri: item.uri,
          });
        }

        const created = await ctx.repo.ingestNewDocument({
          mediaVault: ctx.mediaVault,
          photos,
        });

        setActiveDocId(created.documentId);
        ctx.pipeline.progress.start(created.documentId, true);
        ctx.pipeline.progress.setStep(
          created.documentId,
          'encrypt_save',
          'done',
          `Encrypted ${photos.length} photo${photos.length === 1 ? '' : 's'} with AES-256-GCM`
        );

        // Steps 2 -> 3 -> 4 -> 5 run automatically end-to-end
        await ctx.pipeline.drainQueue({ maxJobs: 6 });

        if (created.duplicates.length > 0) {
          Alert.alert(
            'Possible Duplicate Detected',
            `This looks like an existing document ("${created.duplicates[0].title}"). Both are safely saved.`
          );
        }
      } catch (err) {
        Alert.alert('Upload Failed', (err as Error).message);
      } finally {
        setBusy(false);
      }
    },
    []
  );

  const handleScan = async () => {
    try {
      if (!CameraView.isDocumentScannerAvailable) {
        Alert.alert(
          'Scanner Unavailable',
          'Native ML Kit / VisionKit scanner is unavailable on this device/simulator. Use Import from Gallery instead.'
        );
        return;
      }
      const res = await CameraView.scanDocumentAsync({
        requestPdf: false,
        quality: 0.9,
      });
      if (!res || res.pages.length === 0) return;

      await processImmediately(
        res.pages.map((uri, idx) => ({
          uri,
          role: res.pages.length === 2 ? (idx === 0 ? 'front' : 'back') : 'page',
          sourceOrigin: 'capture',
        }))
      );
    } catch (err) {
      Alert.alert('Scan Error', (err as Error).message);
    }
  };

  const handleImportGallery = async () => {
    // System Photo Picker (Android) / PHPicker (iOS) — zero broad storage permission
    const res = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsMultipleSelection: true,
      quality: 1,
    });
    if (res.canceled || res.assets.length === 0) return;

    await processImmediately(
      res.assets.map((a, idx) => ({
        uri: a.uri,
        role: res.assets.length === 2 ? (idx === 0 ? 'front' : 'back') : 'page',
        sourceOrigin: 'gallery_import',
      }))
    );
  };

  const handleRetry = async () => {
    if (activeDocId === null) return;
    setBusy(true);
    try {
      const ctx = await getVaultContext();
      await ctx.repo.resetJobsForImmediateRun(activeDocId);
      ctx.pipeline.progress.start(activeDocId, true);
      await ctx.pipeline.drainQueue({ maxJobs: 6 });
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      {!progress ? (
        <>
          <Surface style={styles.heroCard} elevation={2}>
            <MaterialCommunityIcons
              name="auto-fix"
              size={34}
              color={colors.primary}
            />
            <Text variant="titleLarge" style={styles.heroTitle}>
              Zero-effort indexing
            </Text>
            <Text variant="bodyMedium" style={styles.heroSub}>
              Pick or scan a document. Doc Vault encrypts it, reads it with AI,
              extracts structured fields, and saves embeddings into your vector
              database automatically.
            </Text>
          </Surface>

          <Card mode="elevated" style={styles.actionCard} onPress={() => void handleScan()}>
            <Card.Content style={styles.actionContent}>
              <Surface style={[styles.actionIcon, { backgroundColor: colors.primaryContainer }]} elevation={0}>
                <MaterialCommunityIcons name="line-scan" size={28} color={colors.primary} />
              </Surface>
              <View style={{ flex: 1 }}>
                <Text variant="titleMedium" style={styles.actionTitle}>
                  Scan with Camera
                </Text>
                <Text variant="bodySmall" style={styles.actionSub}>
                  Auto-crop & multi-page (ML Kit / VisionKit)
                </Text>
              </View>
              <MaterialCommunityIcons name="chevron-right" size={24} color={colors.textMuted} />
            </Card.Content>
          </Card>

          <Card mode="elevated" style={styles.actionCard} onPress={() => void handleImportGallery()}>
            <Card.Content style={styles.actionContent}>
              <Surface style={[styles.actionIcon, { backgroundColor: colors.secondaryContainer }]} elevation={0}>
                <MaterialCommunityIcons name="image-plus" size={28} color={colors.secondary} />
              </Surface>
              <View style={{ flex: 1 }}>
                <Text variant="titleMedium" style={styles.actionTitle}>
                  Import from Gallery
                </Text>
                <Text variant="bodySmall" style={styles.actionSub}>
                  Pick 1 or more photos — starts immediately
                </Text>
              </View>
              <MaterialCommunityIcons name="chevron-right" size={24} color={colors.textMuted} />
            </Card.Content>
          </Card>
        </>
      ) : (
        <>
          <PipelineStepper progress={progress} onRetry={() => void handleRetry()} />

          {!busy && activeDocId !== null ? (
            <View style={styles.doneActions}>
              <Button
                mode="contained"
                icon="file-document-outline"
                onPress={() => router.replace(`/document/${activeDocId}`)}
              >
                View Document
              </Button>
              <Button
                mode="outlined"
                icon="plus"
                onPress={() => {
                  setActiveDocId(null);
                  setProgress(null);
                }}
              >
                Add Another
              </Button>
            </View>
          ) : null}
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg },
  content: { padding: spacing.lg, gap: spacing.md },
  heroCard: {
    borderRadius: radius.lg,
    padding: spacing.lg,
    borderWidth: 1,
    borderColor: colors.border,
    gap: spacing.sm,
    alignItems: 'flex-start',
  },
  heroTitle: { color: colors.text, fontWeight: '700' },
  heroSub: { color: colors.textSecondary, lineHeight: 21 },
  actionCard: {
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
  },
  actionContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.sm,
  },
  actionIcon: {
    width: 52,
    height: 52,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionTitle: { color: colors.text, fontWeight: '700' },
  actionSub: { color: colors.textSecondary },
  doneActions: {
    gap: spacing.sm,
    marginTop: spacing.sm,
  },
});
