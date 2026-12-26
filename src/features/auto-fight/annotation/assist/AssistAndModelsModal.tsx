import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  Bot,
  CheckCircle2,
  Cpu,
  KeyRound,
  Play,
  Plus,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Workflow,
} from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/Button";
import { Card, CardContent } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/Select";
import { Separator } from "@/components/ui/Separator";
import SwitchButton from "@/components/ui/SwitchButton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/Tabs";
import {
  getVlmConfig,
  listYoloModels,
  registerYoloModel,
  runSampleAssist,
  updateVlmConfig,
} from "@/features/auto-fight/annotation/api/annotatorClient";
import {
  STU_H_BAR_CLASS_NAME,
  type AssistCommitMode,
  type AssistTaskKind,
  type AssistTaskResponse,
  type TypedLabelOperation,
  type VlmConfigResponse,
  type YoloModelInfo,
} from "@/features/auto-fight/annotation/types";
import { useAppTranslation } from "@/shared/useAppTranslation";
import { canReviewFrame, useAutoFightAnnotationStore } from "@/store/useAutoFightAnnotationStore";

export type AssistModalTab = "yolo" | "hpbar" | "vlm" | "tracker" | "qa";

export interface AssistAndModelsModalBodyProps {
  readonly isOpen?: boolean;
  readonly closeAfterPreview?: () => void;
  readonly initialTab?: AssistModalTab;
}

export interface AssistAndModelsModalProps {
  readonly isOpen: boolean;
  readonly onClose: () => void;
  readonly initialTab?: AssistModalTab;
}

export const AssistAndModelsModalBody: React.FC<AssistAndModelsModalBodyProps> = ({
  isOpen = true,
  closeAfterPreview,
  initialTab = "yolo",
}) => {
  const { t } = useAppTranslation();

  const daemonOnline = useAutoFightAnnotationStore((s) => s.daemonOnline);
  const sampleId = useAutoFightAnnotationStore((s) => s.sampleId);
  const frameCount = useAutoFightAnnotationStore((s) => s.frameCount);
  const frameIdx = useAutoFightAnnotationStore((s) => s.frameIdx);
  const refreshReviewReport = useAutoFightAnnotationStore((s) => s.refreshReviewReport);

  const [yoloModels, setYoloModels] = useState<readonly YoloModelInfo[]>([]);
  const [selectedYoloId, setSelectedYoloId] = useState<string>("");
  const [newOnnxPath, setNewOnnxPath] = useState("");
  const [newYamlPath, setNewYamlPath] = useState("");
  const [newModelName, setNewModelName] = useState("");
  const [preprocessMode, setPreprocessMode] = useState("auto");

  const [vlmConfig, setVlmConfig] = useState<VlmConfigResponse | null>(null);
  const [selectedProfileId, setSelectedProfileId] = useState("gemini");
  const [vlmDriver, setVlmDriver] = useState("gemini");
  const [vlmModel, setVlmModel] = useState("gemini-2.5-pro");
  const [vlmBaseUrl, setVlmBaseUrl] = useState("");
  const [vlmCoordProfile, setVlmCoordProfile] = useState("gemini_native_yx1000");
  const [vlmApiKeyDraft, setVlmApiKeyDraft] = useState("");

  const [startFrame, setStartFrame] = useState(0);
  const [endFrame, setEndFrame] = useState(0);
  const [keyframeStride, setKeyframeStride] = useState(15);
  const [yoloConfThreshold, setYoloConfThreshold] = useState("0.55");
  const [agnosticFallbackConf, setAgnosticFallbackConf] = useState("0.10");
  const [twoStageZoom, setTwoStageZoom] = useState(true);
  const [trackPropagate, setTrackPropagate] = useState(false);
  const [vlmIncludeHpBars, setVlmIncludeHpBars] = useState(false);
  const [trackOnlyHpBars, setTrackOnlyHpBars] = useState(false);
  const [commitMode, setCommitMode] = useState<AssistCommitMode>("preview");

  const [busyTask, setBusyTask] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<AssistTaskResponse | null>(null);

  useEffect(() => {
    if (frameCount > 0) {
      setStartFrame(0);
      setEndFrame(Math.max(0, frameCount - 1));
    }
  }, [frameCount, sampleId]);

  const loadModelsAndVlm = useCallback(async () => {
    if (!daemonOnline) return;
    setBusyTask("load");
    try {
      const [rawModels, vlm] = await Promise.all([listYoloModels(), getVlmConfig()]);
      const models: readonly YoloModelInfo[] = "models" in rawModels ? rawModels.models : rawModels;
      setYoloModels(models);
      if (models.length > 0 && !selectedYoloId) {
        const def = models.find((m) => m.is_default) ?? models[0];
        setSelectedYoloId(def.model_id);
      }
      setVlmConfig(vlm);
      const activeId = vlm.active_profile || Object.keys(vlm.profiles)[0] || "gemini";
      setSelectedProfileId(activeId);
      const prof = vlm.profiles[activeId];
      if (prof) {
        setVlmDriver(prof.driver);
        setVlmModel(prof.model);
        setVlmBaseUrl(prof.base_url ?? "");
        setVlmCoordProfile(prof.coord_profile ?? "gemini_native_yx1000");
      }
    } catch (error) {
      toast.error(t("autofight.annotation.toastActionFailed"), {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setBusyTask(null);
    }
  }, [daemonOnline, selectedYoloId, t]);

  useEffect(() => {
    if (isOpen) {
      void loadModelsAndVlm();
    }
  }, [isOpen, loadModelsAndVlm]);

  const handleSelectVlmProfile = (profileId: string) => {
    setSelectedProfileId(profileId);
    const prof = vlmConfig?.profiles[profileId];
    if (prof) {
      setVlmDriver(prof.driver);
      setVlmModel(prof.model);
      setVlmBaseUrl(prof.base_url ?? "");
      setVlmCoordProfile(prof.coord_profile ?? "gemini_native_yx1000");
      setVlmApiKeyDraft("");
    }
  };

  const handleRegisterYolo = async () => {
    if (!newOnnxPath.trim()) return;
    setBusyTask("reg-yolo");
    try {
      const created = await registerYoloModel({
        onnx_path: newOnnxPath.trim(),
        yaml_path: newYamlPath.trim() || null,
        name: newModelName.trim() || undefined,
        preprocess_mode: preprocessMode,
      });
      setNewOnnxPath("");
      setNewYamlPath("");
      setNewModelName("");
      await loadModelsAndVlm();
      setSelectedYoloId(created.model_id);
      toast.success(t("autofight.annotation.toastYoloRegistered"));
    } catch (error) {
      toast.error(t("autofight.annotation.toastActionFailed"), {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setBusyTask(null);
    }
  };

  const handleSaveVlmProfile = async () => {
    setBusyTask("save-vlm");
    try {
      const updated = await updateVlmConfig({
        active_profile: selectedProfileId,
        profiles: {
          [selectedProfileId]: {
            driver: vlmDriver,
            model: vlmModel.trim(),
            base_url: vlmBaseUrl.trim() || undefined,
            coord_profile: vlmCoordProfile,
            ...(vlmApiKeyDraft.trim() ? { api_key: vlmApiKeyDraft.trim() } : {}),
          },
        },
      });
      setVlmConfig(updated);
      setVlmApiKeyDraft("");
      toast.success(t("autofight.annotation.toastVlmSaved"));
    } catch (error) {
      toast.error(t("autofight.annotation.toastActionFailed"), {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setBusyTask(null);
    }
  };

  const executeAssist = async (task: AssistTaskKind, params: Readonly<Record<string, unknown>>) => {
    if (!sampleId) {
      toast.warning(t("autofight.annotation.toastOpenSampleFirst"));
      return;
    }
    const state = useAutoFightAnnotationStore.getState();
    if (state.pendingCount || state.saving || state.conflictState) {
      toast.warning(t("autofight.annotation.calibrationLocked"));
      return;
    }
    setPreview(null);
    setBusyTask(task);
    try {
      const res = await runSampleAssist(sampleId, {
        task,
        params: {
          ...params,
          expected_labels_sha256: state.labelsSha256,
          expected_review_sha256: state.reviewSha256,
        },
      });
      if (sampleId !== useAutoFightAnnotationStore.getState().sampleId) return;
      setLastResult({ ...res, labels_sha256: res.labels_sha256 ?? state.labelsSha256 });
      if (params.commit_mode === "stage_proposals") await refreshReviewReport();
      toast.success(t("autofight.annotation.toastAssistCompleted"));
    } catch (error) {
      toast.error(t("autofight.annotation.toastActionFailed"), {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setBusyTask(null);
    }
  };

  const previewOps = useMemo(() => {
    if (lastResult?.commit_mode !== "preview") return [];
    return [
      ...(lastResult.operations ?? []),
      ...(lastResult.issues ?? []).map((issue) => issue.proposed_patch),
    ].filter(
      (op): op is Extract<TypedLabelOperation, { op: "replace_frame_boxes" }> =>
        op?.op === "replace_frame_boxes"
    );
  }, [lastResult]);
  const [preview, setPreview] = useState<(typeof previewOps)[number] | null>(null);
  const canInspect = useAutoFightAnnotationStore(canReviewFrame);
  useEffect(() => {
    if (
      !preview ||
      !canInspect ||
      !lastResult ||
      !closeAfterPreview ||
      lastResult.sample_id !== sampleId
    )
      return;
    const state = useAutoFightAnnotationStore.getState();
    if (state.frameIdx !== preview.frame_idx) return;
    setPreview(null);
    if (
      lastResult.labels_sha256 !== undefined &&
      state.previewFrameBoxes(preview.frame_idx, preview.boxes, lastResult.labels_sha256)
    ) {
      closeAfterPreview();
    } else toast.error(t("autofight.annotation.reviewUnavailable"));
  }, [canInspect, preview, lastResult, sampleId, closeAfterPreview, t, frameIdx]);

  const activeProfileInfo = vlmConfig?.profiles[selectedProfileId];
  const jointButton = (
    <Button
      type="button"
      variant="secondary"
      size="sm"
      data-testid="run-joint-prelabel"
      disabled={!daemonOnline || !sampleId || busyTask !== null}
      onClick={() =>
        void executeAssist("joint_prelabel", {
          frame_range: [startFrame, endFrame],
          stride: keyframeStride,
          model_id: selectedYoloId || undefined,
          commit_mode: commitMode,
        })
      }
    >
      <Sparkles className="size-3.5" aria-hidden="true" />
      {t("autofight.annotation.jointPrelabel")}
    </Button>
  );

  return (
    <div className="space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-secondary/40 px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <Bot className="size-4 text-sky-500" aria-hidden="true" />
          <span>
            {sampleId
              ? t("autofight.annotation.assistTargetSample", {
                  sample: sampleId,
                  frames: frameCount,
                })
              : t("autofight.annotation.assistNoActiveSample")}
          </span>
          <span className="rounded bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] font-medium text-sky-700 dark:text-sky-300">
            {t("autofight.annotation.mcpEndpointBadge")}
          </span>
        </div>
        <Button
          variant="ghost"
          size="sm"
          disabled={!daemonOnline || busyTask === "load"}
          onClick={() => void loadModelsAndVlm()}
        >
          <RefreshCw
            className={`size-3.5 ${busyTask === "load" ? "animate-spin" : ""}`}
            aria-hidden="true"
          />
          <span>{t("autofight.annotation.refreshAllBtn")}</span>
        </Button>
      </div>

      {/* Shared Frame Range & Commit Mode Bar */}
      {sampleId ? (
        <div className="grid grid-cols-2 gap-2 rounded-lg border border-border bg-card p-2.5 sm:grid-cols-4">
          <div>
            <label className="mb-1 block text-[11px] text-muted-foreground">
              {t("autofight.annotation.fieldStartFrame")}
            </label>
            <Input
              type="number"
              min={0}
              max={Math.max(0, frameCount - 1)}
              value={startFrame}
              onChange={(e) => setStartFrame(Math.max(0, Number(e.target.value) || 0))}
              className="h-8 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-muted-foreground">
              {t("autofight.annotation.fieldEndFrame")}
            </label>
            <Input
              type="number"
              min={0}
              max={Math.max(0, frameCount - 1)}
              value={endFrame}
              onChange={(e) => setEndFrame(Math.max(0, Number(e.target.value) || 0))}
              className="h-8 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-muted-foreground">
              {t("autofight.annotation.fieldKeyframeStride")}
            </label>
            <Input
              type="number"
              min={1}
              max={300}
              value={keyframeStride}
              onChange={(e) => setKeyframeStride(Math.max(1, Number(e.target.value) || 1))}
              className="h-8 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-muted-foreground">
              {t("autofight.annotation.fieldCommitMode")}
            </label>
            <Select value={commitMode} onValueChange={(v) => setCommitMode(v as AssistCommitMode)}>
              <SelectTrigger size="sm" className="w-full text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="stage_proposals">
                  {t("autofight.annotation.commitStageProposals")}
                </SelectItem>
                <SelectItem value="preview">
                  {t("autofight.annotation.commitPreviewOnly")}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
      ) : null}

      <Tabs defaultValue={initialTab}>
        <TabsList className="w-full">
          <TabsTrigger value="yolo" className="flex-1 text-xs">
            <Cpu className="mr-1 size-3.5" aria-hidden="true" />
            <span>{t("autofight.annotation.assistTabYolo")}</span>
          </TabsTrigger>
          <TabsTrigger value="hpbar" className="flex-1 text-xs">
            <Activity className="mr-1 size-3.5 text-lime-500" aria-hidden="true" />
            <span>{t("autofight.annotation.assistTabHpBar")}</span>
          </TabsTrigger>
          <TabsTrigger value="vlm" className="flex-1 text-xs">
            <Sparkles className="mr-1 size-3.5" aria-hidden="true" />
            <span>{t("autofight.annotation.assistTabVlm")}</span>
          </TabsTrigger>
          <TabsTrigger value="tracker" className="flex-1 text-xs">
            <Workflow className="mr-1 size-3.5" aria-hidden="true" />
            <span>{t("autofight.annotation.assistTabTracker")}</span>
          </TabsTrigger>
          <TabsTrigger value="qa" className="flex-1 text-xs">
            <ShieldAlert className="mr-1 size-3.5" aria-hidden="true" />
            <span>{t("autofight.annotation.assistTabQa")}</span>
          </TabsTrigger>
        </TabsList>

        {/* Tab 1: Trained YOLO (.onnx) */}
        <TabsContent value="yolo" className="space-y-3 pt-2">
          <Card>
            <CardContent className="space-y-2.5 p-3">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <div className="sm:col-span-1">
                  <label className="mb-1 block text-[11px] text-muted-foreground">
                    {t("autofight.annotation.selectYoloCheckpoint")}
                  </label>
                  <Select value={selectedYoloId} onValueChange={setSelectedYoloId}>
                    <SelectTrigger size="sm" className="w-full text-xs">
                      <SelectValue placeholder={t("autofight.annotation.selectYoloCheckpoint")} />
                    </SelectTrigger>
                    <SelectContent>
                      {yoloModels.map((m) => (
                        <SelectItem key={m.model_id} value={m.model_id}>
                          {m.name}
                          {" ("}
                          {m.num_classes ?? 0}
                          {")"}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-muted-foreground">
                    {t("autofight.annotation.fieldConfThreshold")}
                  </label>
                  <Input
                    value={yoloConfThreshold}
                    onChange={(e) => setYoloConfThreshold(e.target.value)}
                    className="h-8 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-muted-foreground">
                    {t("autofight.annotation.fieldAgnosticConf")}
                  </label>
                  <Input
                    value={agnosticFallbackConf}
                    onChange={(e) => setAgnosticFallbackConf(e.target.value)}
                    className="h-8 font-mono text-xs"
                  />
                </div>
              </div>

              <Button
                variant="default"
                size="sm"
                disabled={!daemonOnline || !sampleId || busyTask !== null}
                onClick={() =>
                  void executeAssist("onnx_prelabel", {
                    model_id: selectedYoloId || undefined,
                    frame_range: [startFrame, endFrame],
                    keyframe_stride: keyframeStride,
                    interpolate_tracks: false,
                    conf_threshold: Number(yoloConfThreshold) || 0.55,
                    agnostic_fallback_conf: Number(agnosticFallbackConf) || 0.1,
                    commit_mode: commitMode,
                  })
                }
              >
                <Play className="size-3.5" aria-hidden="true" />
                <span>{t("autofight.annotation.runYoloPrelabelBtn")}</span>
              </Button>
              {jointButton}
            </CardContent>
          </Card>

          {/* Register new trained .onnx checkpoint */}
          <Card>
            <CardContent className="space-y-2 p-3">
              <div className="text-xs font-semibold">
                {t("autofight.annotation.registerYoloHeading")}
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <Input
                  value={newOnnxPath}
                  onChange={(e) => setNewOnnxPath(e.target.value)}
                  placeholder={t("autofight.annotation.onnxPathPlaceholder")}
                  aria-label={t("autofight.annotation.onnxPathPlaceholder")}
                  className="h-8 font-mono text-xs"
                />
                <Input
                  value={newYamlPath}
                  onChange={(e) => setNewYamlPath(e.target.value)}
                  placeholder={t("autofight.annotation.dataYamlPathPlaceholder")}
                  aria-label={t("autofight.annotation.dataYamlPathPlaceholder")}
                  className="h-8 font-mono text-xs"
                />
                <Input
                  value={newModelName}
                  onChange={(e) => setNewModelName(e.target.value)}
                  placeholder={t("autofight.annotation.checkpointNamePlaceholder")}
                  aria-label={t("autofight.annotation.checkpointNamePlaceholder")}
                  className="h-8 text-xs"
                />
                <Select value={preprocessMode} onValueChange={setPreprocessMode}>
                  <SelectTrigger size="sm" className="w-full text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">{t("autofight.annotation.preprocessAuto")}</SelectItem>
                    <SelectItem value="baas_topleft_640">
                      {t("autofight.annotation.preprocessBaasTopleft")}
                    </SelectItem>
                    <SelectItem value="ultralytics_letterbox_640">
                      {t("autofight.annotation.preprocessLetterbox")}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <Button
                variant="outline"
                size="sm"
                disabled={!daemonOnline || !newOnnxPath.trim() || busyTask !== null}
                onClick={() => void handleRegisterYolo()}
              >
                <Plus className="size-3.5" aria-hidden="true" />
                <span>{t("autofight.annotation.registerYoloBtn")}</span>
              </Button>
            </CardContent>
          </Card>
        </TabsContent>

        {/* Tab 2: Head-Top Structural HP-Bar Outer-Frame Snap & Backfill (`ground_hp_bars`) */}
        <TabsContent value="hpbar" className="space-y-3 pt-2">
          <Card>
            <CardContent className="space-y-2.5 p-3">
              <p className="text-xs leading-relaxed text-muted-foreground">
                {t("autofight.annotation.groundHpBarsHint")}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                {jointButton}
                <Button
                  data-testid="run-ground-hp-bars-btn"
                  variant="default"
                  size="sm"
                  disabled={!daemonOnline || !sampleId || busyTask !== null}
                  onClick={() =>
                    void executeAssist("ground_hp_bars", {
                      frame_range: [startFrame, endFrame],
                      stride: keyframeStride,
                      commit_mode: commitMode,
                    })
                  }
                >
                  <Activity className="size-3.5" aria-hidden="true" />
                  <span>{t("autofight.annotation.groundHpBarsRunBtn")}</span>
                </Button>
                <Button
                  data-testid="run-backfill-hp-bars-proposals-btn"
                  variant="secondary"
                  size="sm"
                  disabled={!daemonOnline || !sampleId || busyTask !== null}
                  onClick={() =>
                    void executeAssist("ground_hp_bars", {
                      frame_range: [startFrame, endFrame],
                      stride: 1,
                      commit_mode: "stage_proposals",
                    })
                  }
                >
                  <Sparkles className="size-3.5" aria-hidden="true" />
                  <span>{t("autofight.annotation.groundHpBarsBackfillBtn")}</span>
                </Button>
                <Button
                  data-testid="run-ground-current-hp-bars-btn"
                  variant="outline"
                  size="sm"
                  disabled={!daemonOnline || !sampleId || busyTask !== null}
                  onClick={() =>
                    void executeAssist("ground_hp_bars", {
                      frame_range: [frameIdx, frameIdx],
                      stride: 1,
                      commit_mode: commitMode,
                    })
                  }
                >
                  <span>{t("autofight.annotation.groundHpBarsCurrentBtn")}</span>
                </Button>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* Tab 3: Gemini / GPT 2-Stage Coordinate Grounding */}
        <TabsContent value="vlm" className="space-y-3 pt-2">
          <Card>
            <CardContent className="space-y-2.5 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold">
                  {t("autofight.annotation.vlmProviderHeading")}
                </span>
                {activeProfileInfo?.key_configured ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] text-emerald-600 dark:text-emerald-400">
                    <CheckCircle2 className="size-3" aria-hidden="true" />
                    <span>{t("autofight.annotation.apiKeyConfiguredBadge")}</span>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] text-amber-700 dark:text-amber-300">
                    <KeyRound className="size-3" aria-hidden="true" />
                    <span>{t("autofight.annotation.apiKeyMissingBadge")}</span>
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <Select value={selectedProfileId} onValueChange={handleSelectVlmProfile}>
                  <SelectTrigger size="sm" className="w-full text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Object.keys(vlmConfig?.profiles ?? { gemini: true, openai: true }).map(
                      (pid) => (
                        <SelectItem key={pid} value={pid}>
                          {pid}
                        </SelectItem>
                      )
                    )}
                  </SelectContent>
                </Select>

                <Select value={vlmCoordProfile} onValueChange={setVlmCoordProfile}>
                  <SelectTrigger size="sm" className="w-full text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="gemini_native_yx1000">
                      {t("autofight.annotation.coordGeminiBox2d")}
                    </SelectItem>
                    <SelectItem value="gpt_ruler_xy1000">
                      {t("autofight.annotation.coordGptRuler")}
                    </SelectItem>
                    <SelectItem value="qwen_native_xy1000">
                      {t("autofight.annotation.coordQwenNative")}
                    </SelectItem>
                  </SelectContent>
                </Select>

                <Input
                  value={vlmModel}
                  onChange={(e) => setVlmModel(e.target.value)}
                  placeholder={t("autofight.annotation.vlmModelPlaceholder")}
                  aria-label={t("autofight.annotation.vlmModelPlaceholder")}
                  className="h-8 font-mono text-xs"
                />
                <Input
                  value={vlmBaseUrl}
                  onChange={(e) => setVlmBaseUrl(e.target.value)}
                  placeholder={t("autofight.annotation.vlmBaseUrlPlaceholder")}
                  aria-label={t("autofight.annotation.vlmBaseUrlPlaceholder")}
                  className="h-8 font-mono text-xs"
                />
              </div>

              <div className="flex items-center gap-2">
                <Input
                  type="password"
                  value={vlmApiKeyDraft}
                  onChange={(e) => setVlmApiKeyDraft(e.target.value)}
                  placeholder={t("autofight.annotation.vlmApiKeyPlaceholder")}
                  aria-label={t("autofight.annotation.vlmApiKeyPlaceholder")}
                  className="h-8 flex-1 font-mono text-xs"
                />
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!daemonOnline || busyTask !== null}
                  onClick={() => void handleSaveVlmProfile()}
                >
                  {t("autofight.annotation.saveVlmProfileBtn")}
                </Button>
              </div>

              <Separator />

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <SwitchButton
                  checked={twoStageZoom}
                  onChange={setTwoStageZoom}
                  label={t("autofight.annotation.toggleTwoStageZoom")}
                  className="min-h-9 text-xs"
                />
                <SwitchButton
                  checked={trackPropagate}
                  onChange={setTrackPropagate}
                  label={t("autofight.annotation.toggleTrackPropagate")}
                  className="min-h-9 text-xs"
                />
                <SwitchButton
                  checked={vlmIncludeHpBars}
                  onChange={setVlmIncludeHpBars}
                  label={t("autofight.annotation.toggleVlmIncludeHpBars")}
                  className="min-h-9 text-xs sm:col-span-2"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="default"
                  size="sm"
                  disabled={!daemonOnline || !sampleId || busyTask !== null}
                  onClick={() =>
                    void executeAssist("vlm_ground_boxes", {
                      provider_profile: selectedProfileId,
                      frame_indices: [frameIdx],
                      two_stage_zoom: twoStageZoom,
                      include_hp_bars: vlmIncludeHpBars,
                      track_propagate: false,
                      commit_mode: commitMode,
                    })
                  }
                >
                  <Sparkles className="size-3.5" aria-hidden="true" />
                  <span>{t("autofight.annotation.groundCurrentFrameBtn")}</span>
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!daemonOnline || !sampleId || busyTask !== null}
                  onClick={() =>
                    void executeAssist("vlm_ground_boxes", {
                      provider_profile: selectedProfileId,
                      frame_range: [startFrame, endFrame],
                      keyframe_stride: keyframeStride,
                      two_stage_zoom: twoStageZoom,
                      include_hp_bars: vlmIncludeHpBars,
                      track_propagate: trackPropagate,
                      commit_mode: commitMode,
                    })
                  }
                >
                  <Play className="size-3.5" aria-hidden="true" />
                  <span>{t("autofight.annotation.groundRangeBtn")}</span>
                </Button>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* Tab 4: 4-DoF Optical Flow & EX Cut-In Detection */}
        <TabsContent value="tracker" className="space-y-3 pt-2">
          <Card>
            <CardContent className="space-y-2.5 p-3">
              <p className="text-xs text-muted-foreground">
                {t("autofight.annotation.trackerTabHint")}
              </p>
              <SwitchButton
                checked={trackOnlyHpBars}
                onChange={setTrackOnlyHpBars}
                label={t("autofight.annotation.toggleTrackOnlyHpBars")}
                className="min-h-9 text-xs"
              />
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="default"
                  size="sm"
                  disabled={!daemonOnline || !sampleId || busyTask !== null}
                  onClick={() =>
                    void executeAssist("track_boxes_4dof", {
                      seed_frame: frameIdx,
                      anchor_frame: frameIdx,
                      frame_range: [startFrame, endFrame],
                      ...(trackOnlyHpBars ? { only_classes: [STU_H_BAR_CLASS_NAME] } : {}),
                      commit_mode: commitMode,
                    })
                  }
                >
                  <Play className="size-3.5" aria-hidden="true" />
                  <span>{t("autofight.annotation.run4DofTrackerBtn")}</span>
                </Button>
                <Button
                  data-testid="run-4dof-hpbar-smoke-btn"
                  variant="secondary"
                  size="sm"
                  disabled={!daemonOnline || !sampleId || busyTask !== null}
                  onClick={() =>
                    void executeAssist("track_boxes_4dof", {
                      frame_range: [startFrame, endFrame],
                      only_classes: [STU_H_BAR_CLASS_NAME],
                      commit_mode: commitMode,
                    })
                  }
                >
                  <Activity className="size-3.5 text-lime-500" aria-hidden="true" />
                  <span>{t("autofight.annotation.run4DofHpBarSmokeBtn")}</span>
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!daemonOnline || !sampleId || busyTask !== null}
                  onClick={() =>
                    void executeAssist("detect_noncombat_spans", {
                      frame_range: [startFrame, endFrame],
                      commit_mode: commitMode,
                    })
                  }
                >
                  {t("autofight.annotation.detectExCutinsBtn")}
                </Button>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* Tab 5: Automated QA (QA-01..07) */}
        <TabsContent value="qa" className="space-y-3 pt-2">
          <Card>
            <CardContent className="space-y-2.5 p-3">
              <p className="text-xs text-muted-foreground">{t("autofight.annotation.qaTabHint")}</p>
              <Button
                variant="default"
                size="sm"
                disabled={!daemonOnline || !sampleId || busyTask !== null}
                onClick={() =>
                  void executeAssist("qa_deterministic_scan", {
                    commit_mode: "preview",
                    write_sidecar: false,
                    scan_hud_pixels: true,
                    step_scan: 1,
                  })
                }
              >
                <ShieldAlert className="size-3.5" aria-hidden="true" />
                <span>{t("autofight.annotation.runQaScanBtn")}</span>
              </Button>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {lastResult && lastResult.sample_id === sampleId ? (
        <div className="rounded-lg border border-border bg-secondary/40 p-2.5 font-mono text-[11px]">
          <div>
            {lastResult.task}
            {" · "}
            {lastResult.status}
          </div>
          {previewOps.length > 0 && closeAfterPreview && (
            <div className="mt-2 space-y-1">
              <div className="font-sans">{t("autofight.annotation.previewReadOnly")}</div>
              <div className="flex max-h-32 flex-wrap gap-1 overflow-auto">
                {previewOps.map((op, i) => (
                  <Button
                    key={i}
                    type="button"
                    variant={preview === op ? "default" : "outline"}
                    size="sm"
                    disabled={busyTask !== null}
                    onClick={() => {
                      const state = useAutoFightAnnotationStore.getState();
                      if (
                        state.writerLease !== "ui" ||
                        state.conflictState ||
                        state.pendingCount ||
                        state.sampleDetail?.mcap_cached === false ||
                        state.entityOfFrame[op.frame_idx] < 0
                      ) {
                        toast.warning(t("autofight.annotation.reviewUnavailable"));
                        return;
                      }
                      state.setPlaying(false);
                      state.setFrame(op.frame_idx);
                      setPreview(op);
                    }}
                  >
                    {t("autofight.annotation.pixelFrame", { frame: op.frame_idx })} ·{" "}
                    {op.boxes.length}
                  </Button>
                ))}
              </div>
            </div>
          )}
          {typeof lastResult.summary === "string" ? (
            <div className="mt-1 text-muted-foreground">{lastResult.summary}</div>
          ) : lastResult.summary ? (
            <div className="mt-1 text-muted-foreground">
              <span className="break-all">{JSON.stringify(lastResult.summary)}</span>
              {lastResult.commit_mode === "preview" && lastResult.issues?.length ? (
                <div className="mt-2 max-h-48 space-y-1 overflow-auto">
                  {lastResult.issues.map((issue) => (
                    <p key={issue.id}>
                      {issue.start_frame + 1}–{issue.end_frame + 1} · {issue.message}
                    </p>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
};

export const AssistAndModelsModal: React.FC<AssistAndModelsModalProps> = ({
  isOpen,
  onClose,
  initialTab = "yolo",
}) => {
  const { t } = useAppTranslation();
  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={t("autofight.annotation.assistModalTitle")}
      width={56}
    >
      <AssistAndModelsModalBody
        isOpen={isOpen}
        initialTab={initialTab}
        closeAfterPreview={onClose}
      />
    </Modal>
  );
};

export default AssistAndModelsModal;
