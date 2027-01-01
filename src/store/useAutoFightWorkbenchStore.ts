import { create } from "zustand";

export const AUTOFIGHT_OPEN_EVENT = "baas:open-autofight";
export const AUTOFIGHT_ANNOTATION_OPEN_EVENT = "baas:open-autofight-annotation";
export const DEFAULT_DEMO_WORKFLOW_ID = "sample-raid-hovercraft-insane";

export type RaidWorkbenchSubMode = "workflow" | "annotation";

export interface UploadedWorkflowEntry {
  readonly id: string;
  readonly filename: string;
  readonly rawJsonText: string;
  readonly sha256: string;
}

export interface AutoFightWorkbenchState {
  readonly raidSubMode: RaidWorkbenchSubMode;
  readonly requestedWorkflowSlug: string | null;
  readonly requestedAnnotationSampleId: string | null;
  readonly uploadedWorkflows: readonly UploadedWorkflowEntry[];
  setRaidSubMode: (mode: RaidWorkbenchSubMode) => void;
  requestOpenWorkflow: (slug?: string | null) => void;
  consumeRequestedWorkflow: () => string | null;
  requestOpenAnnotationSample: (sampleId?: string | null) => void;
  consumeRequestedAnnotationSample: () => string | null;
  upsertUploadedWorkflow: (entry: UploadedWorkflowEntry) => void;
  removeUploadedWorkflow: (id: string) => void;
}

export const useAutoFightWorkbenchStore = create<AutoFightWorkbenchState>((set, get) => ({
  raidSubMode: "workflow",
  requestedWorkflowSlug: null,
  requestedAnnotationSampleId: null,
  uploadedWorkflows: [],

  setRaidSubMode: (mode) => {
    set({ raidSubMode: mode });
  },

  requestOpenWorkflow: (slug = null) => {
    set({
      raidSubMode: "workflow",
      requestedWorkflowSlug: slug && slug.trim() ? slug.trim() : null,
    });
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event(AUTOFIGHT_OPEN_EVENT));
    }
  },

  consumeRequestedWorkflow: () => {
    const slug = get().requestedWorkflowSlug;
    if (slug !== null) {
      set({ requestedWorkflowSlug: null });
    }
    return slug;
  },

  requestOpenAnnotationSample: (sampleId = null) => {
    set({
      raidSubMode: "annotation",
      requestedAnnotationSampleId: sampleId && sampleId.trim() ? sampleId.trim() : null,
    });
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event(AUTOFIGHT_ANNOTATION_OPEN_EVENT));
    }
  },

  consumeRequestedAnnotationSample: () => {
    const sampleId = get().requestedAnnotationSampleId;
    if (sampleId !== null) {
      set({ requestedAnnotationSampleId: null });
    }
    return sampleId;
  },

  upsertUploadedWorkflow: (entry) => {
    set((state) => {
      const filtered = state.uploadedWorkflows.filter((item) => item.id !== entry.id);
      return { uploadedWorkflows: [entry, ...filtered] };
    });
  },

  removeUploadedWorkflow: (id) => {
    set((state) => ({
      uploadedWorkflows: state.uploadedWorkflows.filter((item) => item.id !== id),
    }));
  },
}));
