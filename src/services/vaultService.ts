import * as BackgroundTask from 'expo-background-task';
import * as Network from 'expo-network';
import * as TaskManager from 'expo-task-manager';
import { File } from 'expo-file-system';
import { bytesToBase64, generateUuidV4 } from '../crypto/bytes.ts';
import { loadOrCreateVaultKeyRing, type VaultKeyRing } from '../crypto/keys.ts';
import { ExpoSqlAdapter } from '../db/expoSqlAdapter.ts';
import { DocumentGroupingEngine } from '../db/groups.ts';
import { VaultRepository } from '../db/repository.ts';
import { HybridSearchEngine } from '../db/search.ts';
import type { SqlDatabase } from '../db/sqlAdapter.ts';
import { GeminiPaidAdapter } from '../extraction/adapters/geminiPaid.ts';
import { LocalOcrOnlyAdapter } from '../extraction/adapters/localOcrOnly.ts';
import { OpenAiNanoAdapter } from '../extraction/adapters/openaiNano.ts';
import { OpenRouterGemmaAdapter } from '../extraction/adapters/openrouterGemma.ts';
import {
  RemoteServerEmbedder,
  RemoteServerExtractor,
} from '../extraction/adapters/remoteServer.ts';
import { GeminiPaidEmbedder } from '../extraction/embeddings/geminiPaidEmbed.ts';
import { LocalStubEmbedder } from '../extraction/embeddings/localStubEmbed.ts';
import { OpenAiEmbedder } from '../extraction/embeddings/openaiEmbed.ts';
import { ExtractionPipeline } from '../extraction/pipeline.ts';
import type { EmbeddingAdapter, ExtractionAdapter } from '../extraction/types.ts';
import { exportVaultArchive, restoreVaultArchive, type RestoreSummary } from '../storage/backup.ts';
import { ExpoFsAdapter } from '../storage/expoFsAdapter.ts';
import { joinVaultPath } from '../storage/fsAdapter.ts';
import { MediaVault, type OrphanSweepReport } from '../storage/mediaVault.ts';
import { buildStrippedOutboundCopy } from '../storage/preprocess.ts';
import {
  DEFAULT_SERVER_URL,
  getApiKey,
  getOrCreateAnonDeviceId,
  loadVaultSettings,
  saveVaultSettings,
  type ApiKeySlot,
  type VaultSettings,
} from './settingsStore.ts';

/**
 * Singleton composition root for Doc Vault runtime services.
 * Works both during foreground UI sessions AND headless BGProcessingTask / WorkManager wakes.
 */

export const BACKGROUND_DRAIN_TASK_NAME = 'app.docvault.mobile.extraction-drain';

export interface VaultContext {
  readonly keyRing: VaultKeyRing;
  readonly fs: ExpoFsAdapter;
  readonly db: SqlDatabase;
  readonly mediaVault: MediaVault;
  readonly repo: VaultRepository;
  readonly search: HybridSearchEngine;
  readonly groups: DocumentGroupingEngine;
  readonly pipeline: ExtractionPipeline;
  settings: VaultSettings;
  apiKeys: Record<ApiKeySlot, string>;
  lastSweepReport: OrphanSweepReport | null;
  reloadSettings(): Promise<VaultSettings>;
  updateSettings(next: VaultSettings): Promise<void>;
  runSweep(): Promise<OrphanSweepReport>;
  getActiveExtractor(): ExtractionAdapter;
  getActiveEmbedder(): EmbeddingAdapter;
  exportBackup(passphrase: string): Promise<{ fileUri: string; documentCount: number; photoCount: number }>;
  importBackup(fileUri: string, passphrase: string): Promise<RestoreSummary>;
  decryptDataUri(params: {
    vaultKey: string;
    docUuid: string;
    photoUuid: string;
    mimeType?: string;
  }): Promise<string>;
}

let cachedContext: VaultContext | null = null;
let initPromise: Promise<VaultContext> | null = null;
let appCheckTokenProvider: (() => Promise<string | null>) | null = null;

/**
 * Registers the native Firebase App Check token provider (backed by Play Integrity
 * on Android / App Attest on iOS) so every server request attaches `X-Firebase-AppCheck`.
 */
export function setAppCheckTokenProvider(
  provider: (() => Promise<string | null>) | null
): void {
  appCheckTokenProvider = provider;
}

function getConfiguredServerUrl(settings: VaultSettings): string {
  return (
    process.env.EXPO_PUBLIC_API_BASE_URL?.trim() ||
    settings.serverUrl.trim() ||
    DEFAULT_SERVER_URL
  );
}

function getConfiguredClientToken(keys: Record<ApiKeySlot, string>): string | undefined {
  const token =
    process.env.EXPO_PUBLIC_CLIENT_AUTH_TOKEN?.trim() || keys.serverToken.trim();
  return token || undefined;
}

function buildExtractor(
  settings: VaultSettings,
  keys: Record<ApiKeySlot, string>,
  deviceId: string
): ExtractionAdapter {
  if (settings.extractionProvider === 'local_ocr_only') {
    return new LocalOcrOnlyAdapter();
  }
  if (!settings.offDeviceConsentAccepted) {
    // Never transmit Photos/OCR off-device before explicit user consent
    return new LocalOcrOnlyAdapter();
  }
  if (settings.extractionProvider === 'remote_server') {
    const serverUrl = getConfiguredServerUrl(settings);
    if (!serverUrl) {
      return new LocalOcrOnlyAdapter();
    }
    return new RemoteServerExtractor({
      baseUrl: serverUrl,
      clientAuthToken: getConfiguredClientToken(keys),
      deviceId,
      getAppCheckToken: appCheckTokenProvider ?? undefined,
    });
  }
  if (settings.extractionProvider === 'gemini_paid') {
    return new GeminiPaidAdapter({
      apiKey: keys.gemini,
      paidTierConfirmed: settings.geminiPaidTierConfirmed,
      modelId: settings.geminiModelId,
    });
  }
  if (settings.extractionProvider === 'openai_gpt5_nano') {
    return new OpenAiNanoAdapter({ apiKey: keys.openai });
  }
  // Default: Gemma 4 26B via OpenRouter ZDR / DeepInfra
  if (!keys.openrouter) {
    return new LocalOcrOnlyAdapter();
  }
  return new OpenRouterGemmaAdapter({
    apiKey: keys.openrouter,
    endpointUrl: settings.openRouterEndpoint,
    modelId: settings.openRouterModelId,
  });
}

function buildEmbedder(
  settings: VaultSettings,
  keys: Record<ApiKeySlot, string>,
  deviceId: string
): EmbeddingAdapter {
  if (!settings.offDeviceConsentAccepted) {
    return new LocalStubEmbedder();
  }
  if (settings.embeddingProvider === 'remote_server') {
    const serverUrl = getConfiguredServerUrl(settings);
    if (serverUrl) {
      return new RemoteServerEmbedder({
        baseUrl: serverUrl,
        clientAuthToken: getConfiguredClientToken(keys),
        deviceId,
        getAppCheckToken: appCheckTokenProvider ?? undefined,
      });
    }
  }
  if (settings.embeddingProvider === 'openai_small' && keys.openai) {
    return new OpenAiEmbedder({ apiKey: keys.openai });
  }
  if (
    settings.embeddingProvider === 'gemini_paid' &&
    keys.gemini &&
    settings.geminiPaidTierConfirmed
  ) {
    return new GeminiPaidEmbedder({
      apiKey: keys.gemini,
      paidTierConfirmed: settings.geminiPaidTierConfirmed,
    });
  }
  return new LocalStubEmbedder();
}

export async function getVaultContext(): Promise<VaultContext> {
  if (cachedContext) return cachedContext;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    const keyRing = await loadOrCreateVaultKeyRing();
    const deviceId = await getOrCreateAnonDeviceId(generateUuidV4);
    const fs = new ExpoFsAdapter('docvault');
    const mediaVault = new MediaVault(fs, keyRing);
    await mediaVault.ensureLayout();
    await mediaVault.purgeTempDirectory();

    const db = await ExpoSqlAdapter.open({
      dbName: 'docvault.db',
      dbKeyHex: keyRing.dbKeyHex,
    });

    const repo = new VaultRepository(db);
    const search = new HybridSearchEngine(db);
    const groups = new DocumentGroupingEngine(db);

    let settings = await loadVaultSettings();
    let apiKeys: Record<ApiKeySlot, string> = {
      serverToken: await getApiKey('serverToken'),
      openrouter: await getApiKey('openrouter'),
      gemini: await getApiKey('gemini'),
      openai: await getApiKey('openai'),
    };

    const isOnline = async (): Promise<boolean> => {
      try {
        const state = await Network.getNetworkStateAsync();
        return Boolean(state.isConnected && state.isInternetReachable !== false);
      } catch {
        return true;
      }
    };

    const pipeline = new ExtractionPipeline({
      repo,
      mediaVault,
      getExtractor: () => buildExtractor(settings, apiKeys, deviceId),
      getEmbedder: () => buildEmbedder(settings, apiKeys, deviceId),
      isOnline,
      imagePreparer: {
        async prepare(decryptedBytes) {
          const tmpPath = joinVaultPath(
            fs.tempRoot,
            `outbound-${generateUuidV4()}.jpg`
          );
          return buildStrippedOutboundCopy({
            decryptedBytes,
            tempFileAbsPath: tmpPath,
          });
        },
      },
    });

    const lastSweepReport = await mediaVault.runOrphanSweep(db);

    const ctx: VaultContext = {
      keyRing,
      fs,
      db,
      mediaVault,
      repo,
      search,
      groups,
      pipeline,
      settings,
      apiKeys,
      lastSweepReport,
      async reloadSettings() {
        settings = await loadVaultSettings();
        apiKeys = {
          serverToken: await getApiKey('serverToken'),
          openrouter: await getApiKey('openrouter'),
          gemini: await getApiKey('gemini'),
          openai: await getApiKey('openai'),
        };
        ctx.settings = settings;
        ctx.apiKeys = apiKeys;
        return settings;
      },
      async updateSettings(next: VaultSettings) {
        await saveVaultSettings(next);
        settings = next;
        ctx.settings = next;
      },
      async runSweep() {
        const report = await mediaVault.runOrphanSweep(db);
        ctx.lastSweepReport = report;
        return report;
      },
      getActiveExtractor: () => buildExtractor(settings, apiKeys, deviceId),
      getActiveEmbedder: () => buildEmbedder(settings, apiKeys, deviceId),
      async exportBackup(passphrase: string) {
        const { archiveBytes, manifest } = await exportVaultArchive({
          db,
          fs,
          keyRing,
          passphrase,
        });
        const fileName = `docvault-backup-${new Date()
          .toISOString()
          .replace(/[:.]/g, '-')}.docvault`;
        const fileUri = joinVaultPath(fs.tempRoot, fileName);
        await fs.writeBytes(fileUri, archiveBytes);
        return {
          fileUri,
          documentCount: manifest.documentCount,
          photoCount: manifest.photoCount,
        };
      },
      async importBackup(fileUri: string, passphrase: string) {
        const src = new File(fileUri);
        const archiveBytes = await src.bytes();
        const summary = await restoreVaultArchive({
          archiveBytes,
          passphrase,
          targetFs: fs,
          targetKeyRing: keyRing,
          openAndReplaceDb: async (plainDbBytes) => {
            // Re-save restored plaintext snapshot over a fresh DB handle path
            const targetDbPath = db.dbPath.startsWith('file://')
              ? db.dbPath
              : `file://${db.dbPath}`;
            await fs.writeBytes(targetDbPath, plainDbBytes);
            // Note: on SQLCipher builds, reopening triggers re-keying/verification cleanly
            return db;
          },
        });
        await mediaVault.runOrphanSweep(db);
        return summary;
      },
      async decryptDataUri({ vaultKey, docUuid, photoUuid, mimeType = 'image/jpeg' }) {
        const bytes = await mediaVault.decryptPhoto({
          vaultKey,
          docUuid,
          photoUuid,
        });
        return `data:${mimeType};base64,${bytesToBase64(bytes)}`;
      },
    };

    cachedContext = ctx;
    return ctx;
  })();

  try {
    return await initPromise;
  } catch (err) {
    initPromise = null;
    throw err;
  }
}

/**
 * Registers opportunistic background extraction draining via expo-background-task
 * (Android WorkManager + iOS BGProcessingTask). Foreground draining remains mandatory!
 */
export function defineBackgroundDrainTask(): void {
  if (TaskManager.isTaskDefined(BACKGROUND_DRAIN_TASK_NAME)) return;
  TaskManager.defineTask(BACKGROUND_DRAIN_TASK_NAME, async () => {
    try {
      const ctx = await getVaultContext();
      await ctx.pipeline.drainQueue({ maxJobs: 5 });
      return BackgroundTask.BackgroundTaskResult.Success;
    } catch {
      return BackgroundTask.BackgroundTaskResult.Failed;
    }
  });
}

export async function registerBackgroundDrain(): Promise<void> {
  try {
    const isRegistered = await TaskManager.isTaskRegisteredAsync(
      BACKGROUND_DRAIN_TASK_NAME
    );
    if (!isRegistered) {
      await BackgroundTask.registerTaskAsync(BACKGROUND_DRAIN_TASK_NAME, {
        minimumInterval: 15 * 60, // 15 min minimum OS interval
      });
    }
  } catch {
    // Expected on simulators / unsupported environments; foreground drain handles everything
  }
}
