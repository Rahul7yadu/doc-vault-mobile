import * as ImageManipulator from 'expo-image-manipulator';
import { File } from 'expo-file-system';
import { sha256Hex } from '../crypto/hash.ts';

/**
 * Image preprocessing contract (mvp-spec §4):
 * - Re-encode through native ImageManipulator to bake EXIF orientation into pixel rows
 *   and strip GPS/camera serials/maker notes/embedded thumbnails.
 * - Archival Vault Photo: <= 2048 px long edge, q=0.82 JPEG
 * - Thumbnail: <= 420 px long edge, q=0.72 JPEG (~15-40 KB)
 * - Outbound cloud extraction copy: ephemeral <= 1536 px long edge, q=0.80 JPEG
 *   (deleted immediately after the API request finishes).
 */

export const ARCHIVAL_MAX_EDGE_PX = 2048;
export const ARCHIVAL_JPEG_QUALITY = 0.82;
export const THUMB_MAX_EDGE_PX = 420;
export const THUMB_JPEG_QUALITY = 0.72;
export const OUTBOUND_MAX_EDGE_PX = 1536;
export const OUTBOUND_JPEG_QUALITY = 0.8;

export interface PreprocessedPhoto {
  archivalBytes: Uint8Array;
  thumbnailBytes: Uint8Array;
  mimeType: string;
  widthPx: number;
  heightPx: number;
  byteSize: number;
  sha256: string;
  perceptualHash: string | null;
}

function resizeAction(
  width: number,
  height: number,
  maxEdge: number
): ImageManipulator.Action[] {
  const longest = Math.max(width, height);
  if (longest <= maxEdge) return [];
  if (width >= height) {
    return [{ resize: { width: maxEdge } }];
  }
  return [{ resize: { height: maxEdge } }];
}

async function readAndUnlink(uri: string): Promise<Uint8Array> {
  const f = new File(uri);
  const bytes = await f.bytes();
  try {
    if (f.exists) f.delete();
  } catch {
    // Best-effort cleanup of Expo cache output
  }
  return bytes;
}

export async function preprocessCapturedPhoto(sourceUri: string): Promise<PreprocessedPhoto> {
  // Probe dimensions & bake EXIF orientation by re-encoding once (also strips GPS/EXIF)
  const initial = await ImageManipulator.manipulateAsync(sourceUri, [], {
    compress: 0.92,
    format: ImageManipulator.SaveFormat.JPEG,
  });

  const archivalActions = resizeAction(initial.width, initial.height, ARCHIVAL_MAX_EDGE_PX);
  const archival =
    archivalActions.length > 0
      ? await ImageManipulator.manipulateAsync(initial.uri, archivalActions, {
          compress: ARCHIVAL_JPEG_QUALITY,
          format: ImageManipulator.SaveFormat.JPEG,
        })
      : initial;

  const thumbActions = resizeAction(archival.width, archival.height, THUMB_MAX_EDGE_PX);
  const thumb = await ImageManipulator.manipulateAsync(archival.uri, thumbActions, {
    compress: THUMB_JPEG_QUALITY,
    format: ImageManipulator.SaveFormat.JPEG,
  });

  const archivalBytes = await readAndUnlink(archival.uri);
  const thumbnailBytes = await readAndUnlink(thumb.uri);
  if (archival.uri !== initial.uri) {
    try {
      const fInit = new File(initial.uri);
      if (fInit.exists) fInit.delete();
    } catch {
      // ignore
    }
  }

  return {
    archivalBytes,
    thumbnailBytes,
    mimeType: 'image/jpeg',
    widthPx: archival.width,
    heightPx: archival.height,
    byteSize: archivalBytes.byteLength,
    sha256: sha256Hex(archivalBytes),
    // Perceptual dHash requires decoded RGBA pixels; computed lazily when a native decoder is attached
    perceptualHash: null,
  };
}

/**
 * Generates an ephemeral, EXIF-stripped, resized copy (<=1536 px) for outbound cloud VLM calls.
 * Always writes to a temp file and unlinks immediately after reading bytes into memory.
 */
export async function buildStrippedOutboundCopy(params: {
  decryptedBytes: Uint8Array;
  tempFileAbsPath: string;
}): Promise<{ bytes: Uint8Array; mimeType: string }> {
  const srcFile = new File(params.tempFileAbsPath);
  if (!srcFile.exists) {
    srcFile.create({ intermediates: true, overwrite: true });
  }
  srcFile.write(params.decryptedBytes);

  try {
    const probed = await ImageManipulator.manipulateAsync(srcFile.uri, [], {
      compress: OUTBOUND_JPEG_QUALITY,
      format: ImageManipulator.SaveFormat.JPEG,
    });
    const actions = resizeAction(probed.width, probed.height, OUTBOUND_MAX_EDGE_PX);
    if (actions.length === 0) {
      const bytes = await readAndUnlink(probed.uri);
      return { bytes, mimeType: 'image/jpeg' };
    }
    const resized = await ImageManipulator.manipulateAsync(probed.uri, actions, {
      compress: OUTBOUND_JPEG_QUALITY,
      format: ImageManipulator.SaveFormat.JPEG,
    });
    try {
      const pFile = new File(probed.uri);
      if (pFile.exists) pFile.delete();
    } catch {
      // ignore
    }
    const bytes = await readAndUnlink(resized.uri);
    return { bytes, mimeType: 'image/jpeg' };
  } finally {
    try {
      if (srcFile.exists) srcFile.delete();
    } catch {
      // ignore
    }
  }
}
