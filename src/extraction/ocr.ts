/**
 * Pluggable on-device OCR bridge (ML Kit Text Recognition v2 / Apple Vision iOS 18+).
 * When a native OCR module is linked in a dev build, register it via `setOnDeviceOcrEngine()`.
 * Otherwise returns empty string cleanly so extraction proceeds via VLM or manual review.
 */

export interface OnDeviceOcrEngine {
  readonly id: string;
  recognize(imageBytes: Uint8Array, mimeType: string): Promise<string>;
}

let registeredEngine: OnDeviceOcrEngine | null = null;

export function setOnDeviceOcrEngine(engine: OnDeviceOcrEngine | null): void {
  registeredEngine = engine;
}

export function getOnDeviceOcrEngine(): OnDeviceOcrEngine | null {
  return registeredEngine;
}
