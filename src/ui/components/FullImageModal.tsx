import React, { useEffect, useRef, useState } from 'react';
import {
  FlatList,
  Modal,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { IconButton, Text } from 'react-native-paper';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { DocumentPhotoRow } from '../../domain/types.ts';
import { colors, spacing } from '../theme.ts';
import { DecryptImage } from './DecryptImage.tsx';

export function FullImageModal({
  visible,
  docUuid,
  photos,
  initialIndex,
  onClose,
}: {
  visible: boolean;
  docUuid: string;
  photos: DocumentPhotoRow[];
  initialIndex: number;
  onClose: () => void;
}) {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const listRef = useRef<FlatList<DocumentPhotoRow>>(null);
  const clampedInitial = Math.max(0, Math.min(initialIndex, Math.max(0, photos.length - 1)));
  const [currentIndex, setCurrentIndex] = useState(clampedInitial);

  useEffect(() => {
    if (!visible) return;
    setCurrentIndex(clampedInitial);
    requestAnimationFrame(() => {
      listRef.current?.scrollToIndex({ index: clampedInitial, animated: false });
    });
  }, [visible, clampedInitial]);

  const handleMomentumScrollEnd = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (width <= 0) return;
    const next = Math.round(e.nativeEvent.contentOffset.x / width);
    setCurrentIndex(Math.max(0, Math.min(next, Math.max(0, photos.length - 1))));
  };

  const activePhoto = photos[currentIndex];

  return (
    <Modal
      visible={visible}
      transparent={false}
      animationType="fade"
      presentationStyle="fullScreen"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <View style={styles.container}>
        <FlatList
          ref={listRef}
          data={photos}
          keyExtractor={(p) => p.uuid}
          horizontal
          pagingEnabled
          showsHorizontalScrollIndicator={false}
          initialScrollIndex={clampedInitial}
          getItemLayout={(_, index) => ({
            length: width,
            offset: width * index,
            index,
          })}
          onMomentumScrollEnd={handleMomentumScrollEnd}
          renderItem={({ item }) => (
            <ScrollView
              style={{ width, height }}
              contentContainerStyle={[styles.zoomContent, { width, height }]}
              maximumZoomScale={4}
              minimumZoomScale={1}
              centerContent
              showsHorizontalScrollIndicator={false}
              showsVerticalScrollIndicator={false}
            >
              <DecryptImage
                vaultKey={item.vault_key}
                docUuid={docUuid}
                photoUuid={item.uuid}
                mimeType={item.mime_type}
                style={{ width, height }}
                resizeMode="contain"
              />
            </ScrollView>
          )}
        />

        <View
          style={[
            styles.header,
            { paddingTop: Math.max(insets.top, spacing.md) },
          ]}
          pointerEvents="box-none"
        >
          <View style={styles.headerPill}>
            <Text variant="labelMedium" style={styles.headerText}>
              {activePhoto
                ? `Page ${activePhoto.page_order + 1} of ${photos.length} (${activePhoto.role})${
                    activePhoto.missing_media ? ' — FILE MISSING' : ''
                  }`
                : ''}
            </Text>
          </View>
          <IconButton
            icon="close"
            size={24}
            iconColor={colors.text}
            containerColor="rgba(14, 19, 27, 0.72)"
            onPress={onClose}
            accessibilityLabel="Close full image view"
          />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#000',
  },
  zoomContent: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  header: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.sm,
  },
  headerPill: {
    backgroundColor: 'rgba(14, 19, 27, 0.72)',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs + 2,
    borderRadius: 999,
  },
  headerText: {
    color: colors.text,
    fontWeight: '600',
  },
});
