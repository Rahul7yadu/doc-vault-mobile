/**
 * Live per-document pipeline progress tracker powering the Material Design stepper UI.
 * Exact seamless flow:
 *   1. encrypt_save     — Encrypt & save Photo locally (AES-256-GCM + SQLite)
 *   2. llm_extract      — Send EXIF-stripped copy to AI vision model
 *   3. save_structured  — Validate JSON & save structured record + FTS5 keyword index
 *   4. embed_index      — Generate semantic embedding & store in vector database
 *   5. completed        — Finished & ready to search
 */

export const PIPELINE_STEPS = [
  'encrypt_save',
  'llm_extract',
  'save_structured',
  'embed_index',
  'completed',
] as const;

export type PipelineStepId = (typeof PIPELINE_STEPS)[number];

export type StepState = 'pending' | 'active' | 'done' | 'error';

export interface PipelineStepSnapshot {
  id: PipelineStepId;
  label: string;
  description: string;
  state: StepState;
  detail?: string;
}

export interface DocumentPipelineProgress {
  documentId: number;
  currentStep: PipelineStepId;
  /** 0..1 overall completion fraction for Material ProgressBar. */
  fraction: number;
  steps: PipelineStepSnapshot[];
  isRunning: boolean;
  isComplete: boolean;
  error: string | null;
  updatedAtMs: number;
}

const STEP_META: Record<PipelineStepId, { label: string; description: string }> = {
  encrypt_save: {
    label: 'Encrypt & save photo',
    description: 'AES-256-GCM encryption into private Vault storage',
  },
  llm_extract: {
    label: 'Analyze with AI model',
    description: 'Strips GPS metadata and sends image to vision LLM',
  },
  save_structured: {
    label: 'Save structured data',
    description: 'Validates JSON fields and updates FTS5 keyword index',
  },
  embed_index: {
    label: 'Embed & index vector DB',
    description: 'Creates 256-dim embedding and stores in sqlite-vec',
  },
  completed: {
    label: 'Finished',
    description: 'Ready to find by keyword, filter, or meaning',
  },
};

export function createInitialProgress(
  documentId: number,
  options?: { encryptDone?: boolean; nowMs?: number }
): DocumentPipelineProgress {
  const encryptDone = options?.encryptDone ?? true;
  const steps: PipelineStepSnapshot[] = PIPELINE_STEPS.map((id) => ({
    id,
    label: STEP_META[id].label,
    description: STEP_META[id].description,
    state: id === 'encrypt_save' && encryptDone ? 'done' : 'pending',
  }));
  return {
    documentId,
    currentStep: encryptDone ? 'llm_extract' : 'encrypt_save',
    fraction: encryptDone ? 0.2 : 0.05,
    steps,
    isRunning: true,
    isComplete: false,
    error: null,
    updatedAtMs: options?.nowMs ?? Date.now(),
  };
}

type ProgressListener = (progress: DocumentPipelineProgress) => void;

export class PipelineProgressTracker {
  private readonly states = new Map<number, DocumentPipelineProgress>();
  private readonly docListeners = new Map<number, Set<ProgressListener>>();
  private readonly globalListeners = new Set<ProgressListener>();

  get(documentId: number): DocumentPipelineProgress | null {
    return this.states.get(documentId) ?? null;
  }

  getAllActive(): DocumentPipelineProgress[] {
    return Array.from(this.states.values()).filter((p) => p.isRunning);
  }

  subscribe(documentId: number, listener: ProgressListener): () => void {
    let set = this.docListeners.get(documentId);
    if (!set) {
      set = new Set();
      this.docListeners.set(documentId, set);
    }
    set.add(listener);
    const current = this.states.get(documentId);
    if (current) listener(current);
    return () => {
      set?.delete(listener);
    };
  }

  subscribeAll(listener: ProgressListener): () => void {
    this.globalListeners.add(listener);
    return () => {
      this.globalListeners.delete(listener);
    };
  }

  start(documentId: number, encryptDone = true): DocumentPipelineProgress {
    const snap = createInitialProgress(documentId, { encryptDone });
    this.setAndEmit(snap);
    return snap;
  }

  setStep(
    documentId: number,
    stepId: PipelineStepId,
    state: StepState,
    detail?: string
  ): void {
    const existing = this.states.get(documentId) ?? createInitialProgress(documentId);
    const stepIndex = PIPELINE_STEPS.indexOf(stepId);
    const steps = existing.steps.map((s, idx) => {
      if (s.id === stepId) {
        return { ...s, state, detail: detail ?? s.detail };
      }
      // Mark earlier steps done automatically when moving forward cleanly
      if (state === 'active' && idx < stepIndex && s.state !== 'error') {
        return { ...s, state: 'done' as const };
      }
      return s;
    });

    const isComplete = stepId === 'completed' && state === 'done';
    const doneCount = steps.filter((s) => s.state === 'done').length;
    const activeBonus = steps.some((s) => s.state === 'active') ? 0.5 : 0;
    const fraction = isComplete
      ? 1
      : Math.min(0.95, (doneCount + activeBonus) / PIPELINE_STEPS.length);

    this.setAndEmit({
      ...existing,
      currentStep: stepId,
      steps,
      fraction,
      isRunning: !isComplete && state !== 'error',
      isComplete,
      error: state === 'error' ? detail ?? 'Processing failed' : null,
      updatedAtMs: Date.now(),
    });
  }

  markCompleted(documentId: number, detail?: string): void {
    const existing = this.states.get(documentId) ?? createInitialProgress(documentId);
    const steps = existing.steps.map((s) => ({
      ...s,
      state: 'done' as const,
      detail: s.id === 'completed' ? detail ?? s.detail : s.detail,
    }));
    this.setAndEmit({
      ...existing,
      currentStep: 'completed',
      steps,
      fraction: 1,
      isRunning: false,
      isComplete: true,
      error: null,
      updatedAtMs: Date.now(),
    });
  }

  markFailed(documentId: number, stepId: PipelineStepId, errorMessage: string): void {
    this.setStep(documentId, stepId, 'error', errorMessage);
  }

  private setAndEmit(snap: DocumentPipelineProgress): void {
    this.states.set(snap.documentId, snap);
    const listeners = this.docListeners.get(snap.documentId);
    if (listeners) {
      for (const fn of listeners) fn(snap);
    }
    for (const fn of this.globalListeners) fn(snap);
  }
}
