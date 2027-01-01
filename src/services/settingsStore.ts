import * as SecureStore from 'expo-secure-store';
import type {
  EmbeddingProviderId,
  ExtractionProviderId,
} from '../domain/types.ts';

/**
 * Persists Vault preferences and API keys safely:
 * - API keys ALWAYS live in hardware-backed SecureStore (`AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`).
 * - Preferences are stored as JSON in SecureStore (zero plaintext config files on disk).
 */

const SETTINGS_KEY = 'docvault.settings.v1';
const API_KEY_PREFIX = 'docvault.apikey.';

const STORE_OPTS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

export interface VaultSettings {
  extractionProvider: ExtractionProviderId;
  embeddingProvider: EmbeddingProviderId;
  /** Separate Doc Vault processing server URL (no user API key required!). */
  serverUrl: string;
  /** Optional custom endpoint override for OpenRouter/DeepInfra ZDR. */
  openRouterEndpoint: string;
  openRouterModelId: string;
  /** Selected Gemini model ID when using direct Gemini Paid mode (not server). */
  geminiModelId: string;
  /** Explicit user attestation that their Gemini key is on a Paid Cloud Billing project. */
  geminiPaidTierConfirmed: boolean;
  /** User acknowledged off-device extraction privacy disclosure. */
  offDeviceConsentAccepted: boolean;
  /** Biometric app lock enabled (default false until user enables). */
  biometricLockEnabled: boolean;
}

export const DEFAULT_SERVER_URL =
  process.env.EXPO_PUBLIC_API_BASE_URL?.trim() ||
  'https://doc-vault-server.rahulyadu17.workers.dev';

export const DEFAULT_VAULT_SETTINGS: VaultSettings = {
  extractionProvider: 'remote_server',
  embeddingProvider: 'remote_server',
  serverUrl: DEFAULT_SERVER_URL,
  openRouterEndpoint: 'https://openrouter.ai/api/v1/chat/completions',
  openRouterModelId: 'google/gemma-4-26b-a4b-it',
  geminiModelId: 'gemini-3.1-flash-lite',
  geminiPaidTierConfirmed: false,
  offDeviceConsentAccepted: true,
  biometricLockEnabled: false,
};

export type ApiKeySlot = 'serverToken' | 'openrouter' | 'gemini' | 'openai';

export async function loadVaultSettings(): Promise<VaultSettings> {
  try {
    const raw = await SecureStore.getItemAsync(SETTINGS_KEY, STORE_OPTS);
    if (!raw) return { ...DEFAULT_VAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<VaultSettings>;
    return { ...DEFAULT_VAULT_SETTINGS, ...parsed };
  } catch {
    return { ...DEFAULT_VAULT_SETTINGS };
  }
}

export async function saveVaultSettings(next: VaultSettings): Promise<void> {
  await SecureStore.setItemAsync(SETTINGS_KEY, JSON.stringify(next), STORE_OPTS);
}

export async function getApiKey(slot: ApiKeySlot): Promise<string> {
  return (await SecureStore.getItemAsync(`${API_KEY_PREFIX}${slot}`, STORE_OPTS)) ?? '';
}

export async function setApiKey(slot: ApiKeySlot, value: string): Promise<void> {
  const trimmed = value.trim();
  if (!trimmed) {
    await SecureStore.deleteItemAsync(`${API_KEY_PREFIX}${slot}`, STORE_OPTS);
  } else {
    await SecureStore.setItemAsync(`${API_KEY_PREFIX}${slot}`, trimmed, STORE_OPTS);
  }
}

const ANON_DEVICE_ID_KEY = 'docvault.anon_device_id.v1';

/**
 * Loads or creates a random anonymous install ID (never hardware IDs or PII)
 * used by the server strictly for hashed monthly quota accounting.
 */
export async function getOrCreateAnonDeviceId(generateId: () => string): Promise<string> {
  const existing = await SecureStore.getItemAsync(ANON_DEVICE_ID_KEY, STORE_OPTS);
  if (existing && /^[a-zA-Z0-9_-]{8,128}$/.test(existing)) return existing;
  const fresh = generateId();
  await SecureStore.setItemAsync(ANON_DEVICE_ID_KEY, fresh, STORE_OPTS);
  return fresh;
}
