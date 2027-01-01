import React, { useCallback, useState } from 'react';
import { Alert, ScrollView, StyleSheet, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import * as DocumentPicker from 'expo-document-picker';
import * as Sharing from 'expo-sharing';
import {
  Button,
  Card,
  Dialog,
  Portal,
  Switch,
  Text,
  TextInput,
} from 'react-native-paper';
import { CURRENT_PROMPT_VERSION } from '@/domain/types';
import { OFF_DEVICE_DISCLOSURE_TEXT } from '@/security/privacy';
import {
  DEFAULT_VAULT_SETTINGS,
  type VaultSettings,
} from '@/services/settingsStore';
import { getVaultContext } from '@/services/vaultService';
import { colors, radius, spacing } from '@/ui/theme';

export default function SettingsScreen() {
  const [settings, setSettings] = useState<VaultSettings>(DEFAULT_VAULT_SETTINGS);
  const [diagText, setDiagText] = useState('');
  const [backupModal, setBackupModal] = useState<'export' | 'import' | null>(null);
  const [passphrase, setPassphrase] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const ctx = await getVaultContext();
    setSettings(await ctx.reloadSettings());
  }, []);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load])
  );

  const update = async (patch: Partial<VaultSettings>) => {
    const next = { ...settings, ...patch };
    setSettings(next);
    const ctx = await getVaultContext();
    await ctx.updateSettings(next);
  };

  const runDiagnostics = async () => {
    setBusy(true);
    try {
      const ctx = await getVaultContext();
      const fts = await ctx.search.checkFtsIntegrity();
      const sweep = await ctx.runSweep();
      const queue = await ctx.repo.getQueueStats();
      setDiagText(
        [
          `SQLCipher active: ${ctx.db.isEncrypted ? 'YES' : 'NO (dev build)'}`,
          `sqlite-vec vec0 active: ${ctx.db.hasVec0 ? 'YES' : 'Fallback cosine'}`,
          `FTS5 integrity: ${fts.ok ? 'OK' : `ERROR (${fts.error})`}`,
          `Orphan sweep: tombstones=${sweep.tombstonesDrained}, tmp=${sweep.tmpFilesRemoved}, orphans=${sweep.orphanBlobsRemoved}, missing=${sweep.missingMediaFlagged}`,
          `Queue: queued=${queue.queued}, retry=${queue.failed_retryable}, done=${queue.succeeded}, permFail=${queue.failed_permanent}`,
        ].join('\n')
      );
    } finally {
      setBusy(false);
    }
  };

  const runReindex = async () => {
    const ctx = await getVaultContext();
    const res = await ctx.repo.enqueueOutdatedJobs({
      targetPromptVersion: CURRENT_PROMPT_VERSION,
      targetEmbeddingModelId: ctx.getActiveEmbedder().modelId,
    });
    const drained = await ctx.pipeline.drainQueue({ maxJobs: 10 });
    Alert.alert(
      'Re-index Complete',
      `Re-extract queued: ${res.reextractQueued}\nEmbed queued: ${res.embedQueued}\nProcessed: ${drained.succeeded} succeeded, ${drained.failed} failed.`
    );
  };

  const handleExport = async () => {
    if (passphrase.length < 8) {
      Alert.alert('Passphrase Too Short', 'Use at least 8 characters.');
      return;
    }
    setBusy(true);
    try {
      const ctx = await getVaultContext();
      const out = await ctx.exportBackup(passphrase);
      setBackupModal(null);
      setPassphrase('');
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(out.fileUri, {
          dialogTitle: 'Save encrypted .docvault backup',
          mimeType: 'application/octet-stream',
        });
      }
      Alert.alert(
        'Backup Created',
        `Exported ${out.documentCount} Document(s) and ${out.photoCount} Photo(s) using Argon2id + AES-256-GCM.`
      );
    } catch (err) {
      Alert.alert('Export Failed', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleImport = async () => {
    if (passphrase.length < 8) {
      Alert.alert('Passphrase Required', 'Enter the backup passphrase.');
      return;
    }
    setBusy(true);
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        copyToCacheDirectory: true,
        type: '*/*',
      });
      if (picked.canceled || !picked.assets?.[0]) {
        setBusy(false);
        return;
      }
      const ctx = await getVaultContext();
      const summary = await ctx.importBackup(picked.assets[0].uri, passphrase);
      setBackupModal(null);
      setPassphrase('');
      Alert.alert(
        'Vault Restored',
        `Restored ${summary.documentCount} Document(s), ${summary.photoCount} Photo(s). FTS5 rebuilt: ${summary.ftsRebuilt ? 'Yes' : 'No (valid)'}.`
      );
    } catch (err) {
      Alert.alert('Restore Failed', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <Section title="Device Security">
        <RowSwitch
          label="Biometric App Lock"
          subtitle="Gate Vault access with Face ID / BiometricPrompt"
          value={settings.biometricLockEnabled}
          onChange={(v) => void update({ biometricLockEnabled: v })}
        />
        <Text variant="bodySmall" style={styles.hint}>
          Android FLAG_SECURE, data_extraction_rules.xml (no cloud backup or D2D
          transfer), and iOS Class C + App Switcher blur are active automatically.
        </Text>
      </Section>

      <Section title="AI Processing & Privacy">
        <Text variant="bodySmall" style={styles.hint}>
          {OFF_DEVICE_DISCLOSURE_TEXT}
        </Text>
        <RowSwitch
          label="Allow Cloud AI Extraction"
          subtitle="Off = strictly offline Local OCR Only"
          value={settings.offDeviceConsentAccepted}
          onChange={(v) => void update({ offDeviceConsentAccepted: v })}
        />
      </Section>

      <Section title="Portable Backup (.docvault)">
        <Text variant="bodySmall" style={styles.hint}>
          Because OS backups are excluded and keys are ThisDeviceOnly, export a
          passphrase-encrypted .docvault archive (VACUUM INTO + Argon2id).
        </Text>
        <View style={styles.buttonRow}>
          <Button
            mode="contained"
            icon="export-variant"
            style={{ flex: 1 }}
            onPress={() => setBackupModal('export')}
          >
            Export
          </Button>
          <Button
            mode="outlined"
            icon="import"
            style={{ flex: 1 }}
            onPress={() => setBackupModal('import')}
          >
            Restore
          </Button>
        </View>
      </Section>

      <Section title="Diagnostics & Re-Indexing">
        <View style={styles.buttonRow}>
          <Button
            mode="contained-tonal"
            style={{ flex: 1 }}
            disabled={busy}
            onPress={() => void runDiagnostics()}
          >
            Check Integrity
          </Button>
          <Button
            mode="contained-tonal"
            style={{ flex: 1 }}
            disabled={busy}
            onPress={() => void runReindex()}
          >
            Re-Index
          </Button>
        </View>
        {diagText ? <Text style={styles.diagBox}>{diagText}</Text> : null}
      </Section>

      <Portal>
        <Dialog visible={backupModal !== null} onDismiss={() => setBackupModal(null)}>
          <Dialog.Title>
            {backupModal === 'export' ? 'Encrypt Backup' : 'Decrypt & Restore Backup'}
          </Dialog.Title>
          <Dialog.Content style={{ gap: spacing.sm }}>
            <Text variant="bodySmall" style={styles.hint}>
              Key derived with OWASP Argon2id (m=19 MiB, t=2, p=1). Minimum 8 characters.
            </Text>
            <TextInput
              mode="outlined"
              label="Backup passphrase"
              secureTextEntry
              value={passphrase}
              onChangeText={setPassphrase}
            />
          </Dialog.Content>
          <Dialog.Actions>
            <Button
              onPress={() => {
                setBackupModal(null);
                setPassphrase('');
              }}
            >
              Cancel
            </Button>
            <Button
              mode="contained"
              loading={busy}
              disabled={busy}
              onPress={() =>
                void (backupModal === 'export' ? handleExport() : handleImport())
              }
            >
              {backupModal === 'export' ? 'Export' : 'Restore'}
            </Button>
          </Dialog.Actions>
        </Dialog>
      </Portal>
    </ScrollView>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Card mode="elevated" style={styles.section}>
      <Card.Content style={{ gap: spacing.sm }}>
        <Text variant="titleMedium" style={styles.sectionTitle}>
          {title}
        </Text>
        {children}
      </Card.Content>
    </Card>
  );
}

function RowSwitch({
  label,
  subtitle,
  value,
  onChange,
}: {
  label: string;
  subtitle?: string;
  value: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <View style={styles.switchRow}>
      <View style={{ flex: 1 }}>
        <Text variant="bodyMedium" style={styles.switchLabel}>
          {label}
        </Text>
        {subtitle ? (
          <Text variant="bodySmall" style={styles.optionSub}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      <Switch value={value} onValueChange={onChange} />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg },
  content: { padding: spacing.lg, gap: spacing.md, paddingBottom: 60 },
  section: {
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
  },
  sectionTitle: { color: colors.text, fontWeight: '700' },
  hint: { color: colors.textSecondary, lineHeight: 18 },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  switchLabel: { color: colors.text, fontWeight: '600' },
  optionSub: { color: colors.textMuted, lineHeight: 15 },
  buttonRow: { flexDirection: 'row', gap: spacing.sm, marginTop: 4 },
  diagBox: {
    fontFamily: 'monospace',
    fontSize: 11,
    color: colors.primary,
    backgroundColor: colors.bg,
    padding: spacing.sm,
    borderRadius: radius.sm,
  },
});
