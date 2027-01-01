export const DEFAULT_ANNOTATOR_HTTP_BASE = "http://127.0.0.1:8765";
export const DEFAULT_ANNOTATOR_WS_URL = "ws://127.0.0.1:8765/ws/annotator";

export const ANNOTATION_WINDOW_SIZE = 256;
export const MAX_CACHED_WINDOWS = 32;
export const FRAME_BITMAP_CACHE_LIMIT = 96;
export const ANNOTATION_UNDO_LIMIT = 100;
export const MIN_CVAT_BOX_PX = 4;
export const MIN_CVAT_BOX_HEIGHT_PX = 2;
export const STU_H_BAR_CLASS_NAME = "stu_h_bar" as const;
export const STU_H_BAR_COLOR = "#a3e635" as const;

export const LABEL_SOURCE = {
  UNLABELED: 0,
  AUTO_PRELABEL: 1,
  HUMAN_VERIFIED: 2,
  HUMAN_SKIP: 3,
} as const;

export type LabelSourceCode = (typeof LABEL_SOURCE)[keyof typeof LABEL_SOURCE];

export const VALID_MASK = {
  COST_TENTHS: 0x01,
  TIMER_TENTHS: 0x02,
  BOSS_HP_RATIO: 0x04,
  SKILL_SLOTS: 0x08,
  YOLO_BOXES: 0x10,
  BATTLE_PHASE: 0x20,
} as const;

export type WriterLease = "ui" | "mcp";
export type CvatDrawMode = "select" | "4points" | "2points";
export type ResizeHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

export interface Point2D {
  readonly x: number;
  readonly y: number;
}

export interface PixelRect {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

export interface CanvasViewport {
  readonly scale: number;
  readonly panX: number;
  readonly panY: number;
}

export interface YoloClassEntry {
  readonly id: number;
  readonly name: string;
  readonly color?: string;
}

export interface FormationRoleEntry {
  readonly name: string;
  readonly role: "main" | "support";
  readonly cls_id: number | null;
  readonly schaledb_id?: number | null;
  readonly schaledb_ids?: readonly number[];
  readonly cn_name?: string;
  readonly is_ts_summoner?: boolean;
}

export interface AnnotationBox {
  readonly id: number;
  readonly cls: number;
  readonly cx: number;
  readonly cy: number;
  readonly w: number;
  readonly h: number;
  readonly conf: number;
}

export interface GhostProposalBox {
  readonly issueId: string;
  readonly ruleId: string;
  readonly cls: number | null;
  readonly clsName?: string;
  readonly cx: number;
  readonly cy: number;
  readonly w: number;
  readonly h: number;
  readonly conf?: number;
  readonly tag?: string;
}

export interface CompactTimelinePayload {
  readonly encoding: "u8_b64" | string;
  readonly label_source_b64: string;
  readonly box_count_b64: string;
  readonly ref_frame_rle: readonly (readonly [number, number, number])[];
}

export interface DecodedTimelineColumns {
  readonly frameCount: number;
  readonly labelSource: Uint8Array;
  readonly boxCount: Uint8Array;
  readonly entityOfFrame: Int32Array;
}

export interface WindowFrameEntry {
  readonly f: number;
  readonly e: number;
  readonly s: number;
  readonly m: number;
  readonly boxes: readonly AnnotationBox[];
}

export interface SampleWindowResponse {
  readonly sample_id: string;
  readonly start: number;
  readonly end: number;
  readonly labels_sha256: string;
  readonly frames: readonly WindowFrameEntry[];
}

export interface SampleDetailResponse {
  readonly sample_id: string;
  readonly frame_count: number;
  readonly unique_png_count: number;
  readonly width: number;
  readonly height: number;
  readonly target_fps: number;
  readonly battle_type: string;
  readonly slot_count: number;
  readonly max_cost: number;
  readonly boss: string;
  readonly server: string;
  readonly language?: string;
  readonly capture_mode?: string;
  readonly mcap_cached?: boolean;
  readonly formation: readonly string[];
  readonly formation_roles: readonly FormationRoleEntry[];
  readonly yolo_classes: readonly YoloClassEntry[];
  readonly labels_sha256: string;
  readonly review_sha256: string;
  readonly writer_lease: WriterLease;
  readonly timeline: CompactTimelinePayload;
}

export interface AnnotatorCapabilities {
  readonly onnx: boolean;
  readonly modelscope: boolean;
  readonly cv2: boolean;
}

export interface AnnotatorHealthResponse {
  readonly status: string;
  readonly version: string;
  readonly battle_root: string;
  readonly sample_count: number;
  readonly capabilities: AnnotatorCapabilities;
}

export interface DiskUsageSummary {
  readonly cache_bytes: number;
  readonly free_bytes: number;
  readonly evictable_bytes: number;
  readonly evictable_count: number;
}

export interface SampleSummaryItem {
  readonly sample_id: string;
  readonly battle_type: string;
  readonly boss?: string;
  readonly server?: string;
  readonly language?: string;
  readonly capture_mode?: string;
  readonly frame_count: number;
  readonly unique_png_count: number;
  readonly target_fps?: number;
  readonly slot_count?: number;
  readonly max_cost?: number;
  readonly formation: readonly string[];
  readonly unregistered_formation_members?: readonly string[];
  readonly mcap_cached?: boolean;
  readonly mcap_size_mb?: number;
  readonly has_labels_pb?: boolean;
  readonly verified_frames?: number;
  readonly prelabeled_frames?: number;
  readonly skipped_frames?: number;
  readonly unlabeled_frames?: number;
  readonly box_count?: number;
  readonly open_issues_count?: number;
  readonly has_open_issues?: boolean;
  readonly workflow_state?: string;
  readonly labels_sha256?: string;
  readonly synced_with_remote?: boolean;
}

export interface ClassStatRow {
  readonly cls_id: number | null;
  readonly id?: number | null;
  readonly name: string;
  readonly registered?: boolean;
  readonly sample_appearances?: number;
  readonly sample_count?: number;
  readonly verified_frames?: number;
  readonly verified_boxes?: number;
  readonly prelabeled_boxes?: number;
  readonly total_boxes?: number;
  readonly role?: string;
  readonly schaledb_id?: number | null;
}

export interface ModeStatRow {
  readonly battle_type: string;
  readonly boss?: string;
  readonly server?: string;
  readonly sample_count: number;
  readonly frame_count: number;
  readonly unique_png_count?: number;
  readonly verified_frames?: number;
  readonly prelabeled_frames?: number;
  readonly total_boxes?: number;
  readonly mcap_size_mb?: number;
}

export interface DatasetOverviewResponse {
  readonly battle_root: string;
  readonly disk: DiskUsageSummary;
  readonly yolo_classes: readonly YoloClassEntry[];
  readonly samples: readonly SampleSummaryItem[];
  readonly class_stats: readonly ClassStatRow[];
  readonly mode_stats: readonly ModeStatRow[];
}

export interface RemoteStatusResponse {
  readonly repo_id: string;
  readonly revision: string;
  readonly connected: boolean;
  readonly token_configured: boolean;
  readonly synced_at: string | null;
  readonly remote_head_sha?: string;
  readonly samples: readonly SampleSummaryItem[];
  readonly class_stats: readonly ClassStatRow[];
  readonly mode_stats: readonly ModeStatRow[];
  readonly offline_snapshot?: boolean;
  readonly error?: string;
}

export interface PatchBoxInput {
  readonly cls_id: number;
  readonly cls?: number;
  readonly cls_name?: string;
  readonly cx: number;
  readonly cy: number;
  readonly w: number;
  readonly h: number;
  readonly conf?: number;
}

export type TypedLabelOperation =
  | {
      readonly op: "replace_frame_boxes";
      readonly frame_idx: number;
      readonly boxes: readonly PatchBoxInput[];
      readonly expand_duplicate_run?: boolean;
      readonly target_label_source?: LabelSourceCode;
    }
  | {
      readonly op: "mark_empty_negative_range";
      readonly expand_duplicate_run?: boolean;
      readonly start_frame: number;
      readonly end_frame: number;
      readonly target_label_source?: LabelSourceCode;
    }
  | {
      readonly op: "set_frame_source_range";
      readonly expand_duplicate_run?: boolean;
      readonly start_frame: number;
      readonly end_frame: number;
      readonly label_source: LabelSourceCode;
    }
  | {
      readonly op: "set_label_source_range";
      readonly start_frame: number;
      readonly end_frame: number;
      readonly label_source: LabelSourceCode;
      readonly clear_boxes?: boolean;
    }
  | {
      readonly op: "upsert_box";
      readonly frame_idx: number;
      readonly match_box_idx?: number;
      readonly match_iou?: number;
      readonly box: PatchBoxInput;
      readonly expand_duplicate_run?: boolean;
    }
  | {
      readonly op: "relabel_box_class_range";
      readonly start_frame: number;
      readonly end_frame: number;
      readonly from_cls_id: number;
      readonly to_cls_id?: number;
      readonly to_cls_name?: string;
      readonly track_anchor_boxes?: readonly {
        readonly frame_idx: number;
        readonly cx: number;
        readonly cy: number;
        readonly w: number;
        readonly h: number;
      }[];
      readonly iou_threshold?: number;
    }
  | {
      readonly op: "interpolate_box_gap";
      readonly cls_id?: number;
      readonly cls_name?: string;
      readonly start_frame: number;
      readonly end_frame: number;
      readonly box_start: {
        readonly cx: number;
        readonly cy: number;
        readonly w: number;
        readonly h: number;
      };
      readonly box_end: {
        readonly cx: number;
        readonly cy: number;
        readonly w: number;
        readonly h: number;
      };
      readonly conf?: number;
    }
  | {
      readonly op: "delete_boxes_in_range";
      readonly start_frame: number;
      readonly end_frame: number;
      readonly cls_id?: number;
      readonly max_conf?: number;
      readonly roi?: readonly [number, number, number, number];
    }
  | {
      readonly op: "clear_frames_unlabeled";
      readonly expand_duplicate_run?: boolean;
      readonly start_frame: number;
      readonly end_frame: number;
    }
  | {
      readonly op: "set_hud_fields_range";
      readonly start_frame: number;
      readonly end_frame: number;
      readonly cost_tenths?: number;
      readonly timer_tenths?: number;
      readonly boss_hp_ratio?: number;
      readonly battle_phase?: number;
      readonly skill_slots?: readonly unknown[];
    };

export interface PatchLabelsRequest {
  readonly expected_labels_sha256: string;
  readonly actor: "human_ui" | "ai_agent";
  readonly checked_frames?: readonly number[];
  readonly target_label_source?: 1 | 2 | 3;
  readonly operations: readonly TypedLabelOperation[];
  readonly preview_only?: boolean;
  readonly on_human_verified?: "reject" | "skip_and_propose";
}

export interface PatchLabelsResponse {
  readonly applied: boolean;
  readonly prev_sha256: string;
  readonly labels_sha256: string;
  readonly mutated_frames: number;
  readonly mutated_entities?: number;
  readonly elapsed_ms: number;
  readonly diff_ranges?: readonly (readonly [number, number])[];
}

export type AiReviewSeverity = "error" | "warning" | "info";
export type AiReviewIssueStatus = "open" | "accepted" | "dismissed" | "fixed" | "verified";
export type AiReviewDecision = "pending" | "needs_rework" | "passed";

export interface AiReviewIssue {
  readonly id: string;
  readonly rule_id: string;
  readonly severity: AiReviewSeverity;
  readonly status: AiReviewIssueStatus;
  readonly target_label_source?: 1 | 2;
  readonly start_frame: number;
  readonly end_frame: number;
  readonly anchor_frame: number;
  readonly anchor_frame_box_digest?: string;
  readonly evidence_view?: string | null;
  readonly message: string;
  readonly proposed_patch: TypedLabelOperation | null;
  readonly proposed_boxes?: readonly {
    readonly cls_id?: number | null;
    readonly cls_name?: string;
    readonly cx: number;
    readonly cy: number;
    readonly w: number;
    readonly h: number;
    readonly conf?: number;
  }[];
  readonly stale?: boolean;
  readonly resolution_note?: string;
}

export interface AiReviewReport {
  readonly schema?: string;
  readonly sample_id: string;
  readonly frame_count?: number;
  readonly label_sha256?: string;
  readonly review_sha256?: string;
  readonly updated_at?: string;
  readonly reviewer?: string;
  readonly decision?: AiReviewDecision;
  readonly summary?: string;
  readonly issues: readonly AiReviewIssue[];
}

export interface ReviewMutationRequest {
  readonly actor?: "human_ui";
  readonly verification_token?: string;
  readonly body_checked?: boolean;
  readonly hp_checked?: boolean;
  readonly op: "verify_proposal" | "resolve" | "clear_stale" | "upsert_issues" | "list";
  readonly issue_id?: string;
  readonly action?: "accept" | "dismiss";
  readonly resolution_note?: string;
  readonly expected_review_sha256?: string;
  readonly expected_labels_sha256?: string;
  readonly issues?: readonly Partial<AiReviewIssue>[];
}

export interface ReviewMutationResponse {
  readonly sample_id?: string;
  readonly verification_token?: string;
  readonly ok?: boolean;
  readonly review_sha256: string;
  readonly labels_sha256?: string;
  readonly report?: AiReviewReport;
  readonly open_count?: number;
}

export interface YoloModelInfo {
  readonly model_id: string;
  readonly name: string;
  readonly onnx_path: string;
  readonly yaml_path?: string | null;
  readonly preprocess_mode?: string;
  readonly input_size?: readonly [number, number] | number;
  readonly num_classes?: number;
  readonly class_names?: readonly string[];
  readonly is_default?: boolean;
}

export interface RegisterYoloModelRequest {
  readonly onnx_path: string;
  readonly yaml_path?: string | null;
  readonly name?: string;
  readonly preprocess_mode?: string;
  readonly model_id?: string;
}

export interface VlmProfileInfo {
  readonly profile_id: string;
  readonly driver: string;
  readonly base_url?: string;
  readonly model: string;
  readonly coord_profile?: string;
  readonly key_configured: boolean;
  readonly masked_hint?: string;
}

export interface VlmConfigResponse {
  readonly active_profile: string;
  readonly profiles: Readonly<Record<string, VlmProfileInfo>>;
}

export interface UpdateVlmConfigRequest {
  readonly active_profile?: string;
  readonly profiles?: Readonly<
    Record<
      string,
      {
        readonly driver?: string;
        readonly base_url?: string;
        readonly model?: string;
        readonly coord_profile?: string;
        readonly api_key?: string;
      }
    >
  >;
}

export type AssistCommitMode = "apply_prelabel" | "stage_proposals" | "preview";

export type PixelBounds = readonly [number, number, number, number];

export interface BoxInspection {
  readonly kind: "hp_bar" | "body";
  readonly status: "suggested" | "uncertain";
  readonly reason: string;
  readonly original_xyxy: PixelBounds;
  readonly estimated_xyxy: PixelBounds | null;
  readonly roi_xyxy: PixelBounds;
  readonly zoom: number;
  readonly png_base64: string;
  readonly evidence: {
    readonly top_support?: number;
    readonly bottom_support?: number;
    readonly left_support?: number;
    readonly right_support?: number;
    readonly foreground_fraction?: number;
    readonly delta_xyxy?: PixelBounds;
  };
}

export type AssistTaskKind =
  | "inspect_box_edges"
  | "joint_prelabel"
  | "onnx_prelabel"
  | "yolo_prelabel"
  | "ground_hp_bars"
  | "vlm_ground_boxes"
  | "track_boxes_4dof"
  | "detect_noncombat_spans"
  | "qa_deterministic_scan";

export interface GroundHpBarsAssistParams {
  readonly frame_range?: readonly [number, number];
  readonly frame_indices?: readonly number[];
  readonly stride?: number;
  readonly commit_mode?: AssistCommitMode;
}

export interface TrackBoxes4DofAssistParams {
  readonly seed_frame?: number;
  readonly anchor_frame?: number;
  readonly seed_frames?: readonly number[] | Readonly<Record<number, unknown>>;
  readonly frame_range?: readonly [number, number];
  readonly only_classes?: readonly string[];
  readonly exclude_classes?: readonly string[];
  readonly commit_mode?: AssistCommitMode;
}

export interface AssistTaskRequest {
  readonly task: AssistTaskKind;
  readonly params?: Readonly<Record<string, unknown>>;
}

export interface AssistTaskResponse {
  readonly labels_sha256?: string;
  readonly frame_idx?: number;
  readonly entity_id?: number;
  readonly inspection?: BoxInspection;
  readonly sample_id: string;
  readonly task: AssistTaskKind | string;
  readonly status: string;
  readonly commit_mode?: string;
  readonly summary?: Readonly<Record<string, unknown>> | string;
  readonly operations?: readonly TypedLabelOperation[];
  readonly issues?: readonly AiReviewIssue[];
  readonly views?: readonly Readonly<Record<string, unknown>>[];
  readonly patch_result?: PatchLabelsResponse;
}

export interface RegisterClassResponse {
  readonly id: number;
  readonly name: string;
  readonly yolo_classes: readonly YoloClassEntry[];
  readonly classes_sha256?: string;
}

export interface SyncPullSkeletonResponse {
  readonly ok: boolean;
  readonly downloaded_files?: number;
  readonly total_bytes?: number;
  readonly sample_count?: number;
  readonly revision?: string;
}

export interface SyncPullSampleProgress {
  readonly sample_id: string;
  readonly downloaded_bytes: number;
  readonly total_bytes: number;
  readonly speed_bps?: number;
  readonly status: "idle" | "downloading" | "done" | "cancelled" | "error";
  readonly error?: string;
}

export interface SyncEvictMcapResponse {
  readonly ok: boolean;
  readonly evicted_count: number;
  readonly freed_bytes: number;
  readonly evicted_samples?: readonly string[];
}

export interface SyncPushRequest {
  readonly commit_message?: string;
  readonly sample_id?: string;
  readonly sample_ids?: readonly string[];
  readonly expected_remote_sha?: string;
}

export interface SyncPushResponse {
  readonly ok: boolean;
  readonly commit_sha?: string;
  readonly revision?: string;
  readonly uploaded_files?: readonly string[];
  readonly total_bytes?: number;
  readonly conflict?: boolean;
  readonly message?: string;
}

export type ExcludedBoxPolicy = "drop_frame" | "strip_box";

export interface ExportYoloIncludedClass {
  readonly train_id: number;
  readonly global_id: number;
  readonly name: string;
  readonly boxes: number;
  readonly frames: number;
}

export interface ExportYoloExcludedClass {
  readonly global_id: number;
  readonly name: string;
  readonly boxes: number;
  readonly frames: number;
}

export interface ExportYoloDatasetRequest {
  readonly output_dir: string;
  readonly min_boxes?: number;
  readonly min_frames?: number;
  readonly val_ratio?: number;
  readonly stride?: number;
  readonly only_verified?: boolean;
  readonly excluded_box_policy?: ExcludedBoxPolicy;
  readonly keep_empty_classes?: boolean;
  readonly sample_ids?: readonly string[];
}

export interface ExportYoloDatasetResponse {
  readonly ok?: boolean;
  readonly output_dir: string;
  readonly data_yaml: string;
  readonly export_manifest_path: string;
  readonly manifest_path?: string;
  readonly min_boxes: number;
  readonly min_frames: number;
  readonly val_ratio?: number;
  readonly only_verified?: boolean;
  readonly excluded_box_policy: ExcludedBoxPolicy;
  readonly included_classes: readonly ExportYoloIncludedClass[];
  readonly excluded_classes: readonly ExportYoloExcludedClass[];
  readonly exported_train_frames: number;
  readonly exported_val_frames: number;
  readonly exported_boxes: number;
  readonly exported_negative_frames: number;
  readonly dropped_contaminated_frames: number;
}

export type AnnotatorWsEvent =
  | {
      readonly type: "lease_changed";
      readonly sample_id: string;
      readonly writer_lease: WriterLease;
      readonly active_tool?: string | null;
    }
  | {
      readonly type: "labels_updated";
      readonly sample_id: string;
      readonly prev_sha256?: string;
      readonly labels_sha256: string;
      readonly actor?: string;
      readonly changed_ranges?: readonly (readonly [number, number])[];
      readonly summary?: string;
    }
  | {
      readonly type: "review_updated";
      readonly sample_id: string;
      readonly review_sha256: string;
      readonly label_sha256?: string;
      readonly open_count?: number;
      readonly issues_delta?: number;
    }
  | {
      readonly type: "pull_progress";
      readonly sample_id: string;
      readonly file?: string;
      readonly received?: number;
      readonly total?: number;
      readonly done?: boolean;
      readonly downloaded_bytes?: number;
      readonly total_bytes?: number;
      readonly speed_bps?: number;
      readonly status?: "downloading" | "done" | "cancelled" | "error";
      readonly error?: string;
    }
  | {
      readonly type: "index_synced";
      readonly dataset_version?: string;
      readonly total_verified_frames?: number;
      readonly total_boxes?: number;
      readonly manifest_sha256?: string;
    };

export interface PendingFrameEdit {
  readonly frameIdx: number;
  readonly labelSource: LabelSourceCode;
  readonly validMask: number;
  readonly boxes: readonly AnnotationBox[];
  readonly expandDuplicateRun: boolean;
  readonly checked?: boolean;
}

export interface AnnotationRevisionConflict {
  readonly sampleId: string;
  readonly expectedSha256: string;
  readonly remoteSha256: string;
  readonly changedRanges?: readonly (readonly [number, number])[];
  readonly message: string;
}

export interface FrameSourceCounts {
  readonly unlabeled: number;
  readonly prelabeled: number;
  readonly verified: number;
  readonly skipped: number;
}

export interface CvatCanvasLabels {
  readonly canvasAriaLabel?: string;
  readonly emptyFrameHint?: string;
  readonly mcapNotCachedHint?: string;
  readonly fitActionText?: string;
  readonly modeSelectBadge?: string;
  readonly mode4PointsBadge?: string;
  readonly mode2PointsBadge?: string;
  readonly pointStepHint?: string;
  readonly mcpLockedBadge?: string;
}

export interface CanvasTimelineLabels {
  readonly timelineAriaLabel?: string;
  readonly zoomResetText?: string;
}
