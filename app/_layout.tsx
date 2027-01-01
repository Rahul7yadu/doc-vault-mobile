import React, { useCallback, useEffect, useState } from 'react';
import { AppState, Platform, StyleSheet, View } from 'react-native';
import { Stack, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { PaperProvider } from 'react-native-paper';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import * as LocalAuthentication from 'expo-local-authentication';
import { usePreventScreenCapture } from 'expo-screen-capture';
import { ShareIntentProvider, useShareIntent } from 'expo-share-intent';
import {
  defineBackgroundDrainTask,
  getVaultContext,
  registerBackgroundDrain,
} from '@/services/vaultService';
import { preprocessCapturedPhoto } from '@/storage/preprocess';
import { LockOverlay } from '@/ui/components/LockOverlay';
import { colors, vaultPaperTheme } from '@/ui/theme';

// Register headless task at module scope before React mounts (expo-task-manager requirement)
defineBackgroundDrainTask();

function RootShell() {
  // Block Android screenshots / Recents thumbnails (FLAG_SECURE)
  usePreventScreenCapture();

  const router = useRouter();
  const [appInactive, setAppInactive] = useState(false);
  const [isLocked, setIsLocked] = useState(false);
  const [lockEnabled, setLockEnabled] = useState(false);
  const { hasShareIntent, shareIntent, resetShareIntent } = useShareIntent();

  const promptBiometric = useCallback(async () => {
    try {
      const hasHw = await LocalAuthentication.hasHardwareAsync();
      const enrolled = await LocalAuthentication.isEnrolledAsync();
      if (!hasHw || !enrolled) {
        setIsLocked(false);
        return;
      }
      const res = await LocalAuthentication.authenticateAsync({
        promptMessage: 'Unlock Doc Vault',
        fallbackLabel: 'Use passcode',
        disableDeviceFallback: false,
      });
      if (res.success) {
        setIsLocked(false);
      }
    } catch {
      // Remain locked if auth fails unexpectedly
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const ctx = await getVaultContext();
        if (!mounted) return;
        setLockEnabled(ctx.settings.biometricLockEnabled);
        if (ctx.settings.biometricLockEnabled) {
          setIsLocked(true);
          void promptBiometric();
        }
        void registerBackgroundDrain();
        void ctx.pipeline.drainQueue({ maxJobs: 10 });
      } catch {
        // Surfaced by UI if DB fails to open
      }
    })();

    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'inactive' || nextState === 'background') {
        setAppInactive(true);
        if (lockEnabled) setIsLocked(true);
        void getVaultContext().then((ctx) => ctx.mediaVault.purgeTempDirectory());
      } else if (nextState === 'active') {
        setAppInactive(false);
        void getVaultContext().then(async (ctx) => {
          setLockEnabled(ctx.settings.biometricLockEnabled);
          await ctx.pipeline.drainQueue({ maxJobs: 10 });
        });
      }
    });

    return () => {
      mounted = false;
      sub.remove();
    };
  }, [lockEnabled, promptBiometric]);

  // Seamless Share Sheet import: immediately save, navigate, and stream progress live
  useEffect(() => {
    if (!hasShareIntent || !shareIntent.files || shareIntent.files.length === 0) return;

    (async () => {
      try {
        const ctx = await getVaultContext();
        const imageFiles = shareIntent.files?.filter((f) =>
          (f.mimeType ?? '').startsWith('image/')
        );
        if (!imageFiles || imageFiles.length === 0) {
          resetShareIntent();
          return;
        }
        const prepared = [];
        for (const f of imageFiles) {
          const p = await preprocessCapturedPhoto(f.path);
          prepared.push({
            plaintextBytes: p.archivalBytes,
            thumbnailBytes: p.thumbnailBytes,
            mimeType: p.mimeType,
            widthPx: p.widthPx,
            heightPx: p.heightPx,
            byteSize: p.byteSize,
            sha256: p.sha256,
            perceptualHash: p.perceptualHash,
            role: 'page' as const,
            sourceOrigin: 'share_sheet' as const,
            sourceExternalUri: f.path,
          });
        }
        const created = await ctx.repo.ingestNewDocument({
          mediaVault: ctx.mediaVault,
          photos: prepared,
        });
        ctx.pipeline.progress.start(created.documentId, true);
        resetShareIntent();
        router.push(`/document/${created.documentId}`);
        void ctx.pipeline.drainQueue({ maxJobs: 6 });
      } catch {
        resetShareIntent();
      }
    })();
  }, [hasShareIntent, shareIntent, resetShareIntent, router]);

  const showShield = isLocked || (appInactive && Platform.OS === 'ios');

  return (
    <View style={styles.root}>
      <StatusBar style="light" />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: colors.surface },
          headerTintColor: colors.text,
          headerShadowVisible: false,
          contentStyle: { backgroundColor: colors.bg },
        }}
      >
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen
          name="capture"
          options={{ title: 'Add Document', presentation: 'modal' }}
        />
        <Stack.Screen
          name="document/[id]"
          options={{ title: 'Document' }}
        />
        <Stack.Screen
          name="group/[id]"
          options={{ title: 'Group' }}
        />
      </Stack>
      {showShield ? (
        <LockOverlay isLocked={isLocked} onUnlock={() => void promptBiometric()} />
      ) : null}
    </View>
  );
}

export default function RootLayout() {
  return (
    <PaperProvider
      theme={vaultPaperTheme}
      settings={{
        icon: (props) => <MaterialCommunityIcons {...props} />,
      }}
    >
      <ShareIntentProvider>
        <RootShell />
      </ShareIntentProvider>
    </PaperProvider>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.bg,
  },
});
