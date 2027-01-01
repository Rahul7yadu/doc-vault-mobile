import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  StyleSheet,
  View,
  type ImageStyle,
  type StyleProp,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { getVaultContext } from '../../services/vaultService.ts';
import { colors } from '../theme.ts';

/**
 * Memory-safe encrypted image viewer:
 * Decrypts AES-256-GCM blobs in memory via VaultContext (never leaves plaintext files on disk)
 * and cancels cleanly on unmount.
 */
export function DecryptImage({
  vaultKey,
  docUuid,
  photoUuid,
  mimeType = 'image/jpeg',
  style,
  resizeMode = 'cover',
}: {
  vaultKey: string | null;
  docUuid: string | null;
  photoUuid: string | null;
  mimeType?: string;
  style?: StyleProp<ImageStyle>;
  resizeMode?: 'cover' | 'contain';
}) {
  const [dataUri, setDataUri] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    setDataUri(null);
    setFailed(false);

    if (!vaultKey || !docUuid || !photoUuid) {
      setFailed(true);
      return;
    }

    (async () => {
      try {
        const ctx = await getVaultContext();
        const uri = await ctx.decryptDataUri({
          vaultKey,
          docUuid,
          photoUuid,
          mimeType,
        });
        if (active) setDataUri(uri);
      } catch {
        if (active) setFailed(true);
      }
    })();

    return () => {
      active = false;
      setDataUri(null);
    };
  }, [vaultKey, docUuid, photoUuid, mimeType]);

  if (failed) {
    return (
      <View style={[styles.placeholder, style]}>
        <Ionicons name="document-lock-outline" size={24} color={colors.textMuted} />
      </View>
    );
  }

  if (!dataUri) {
    return (
      <View style={[styles.placeholder, style]}>
        <ActivityIndicator size="small" color={colors.primary} />
      </View>
    );
  }

  return <Image source={{ uri: dataUri }} style={style} resizeMode={resizeMode} />;
}

const styles = StyleSheet.create({
  placeholder: {
    backgroundColor: colors.surfaceElevated,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
