import React, { useCallback, useMemo, useState } from "react";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  CloudDownload,
  CloudUpload,
  Database,
  FolderOpen,
  FolderOutput,
  HardDrive,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/Button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { SearchInput } from "@/components/ui/SearchInput";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/Select";
import { Separator } from "@/components/ui/Separator";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/Tabs";
import {
  cancelSamplePull,
  evictSyncedMcaps,
  exportYoloDataset,
  pullDatasetSample,
  pullDatasetSkeleton,
  pushDatasetAnnotations,
} from "@/features/auto-fight/annotation/api/annotatorClient";
import type {
  ClassStatRow,
  ExcludedBoxPolicy,
  ExportYoloDatasetResponse,
  ModeStatRow,
  SampleSummaryItem,
} from "@/features/auto-fight/annotation/types";
import { useAppTranslation } from "@/shared/useAppTranslation";
import { useAutoFightAnnotationStore } from "@/store/useAutoFightAnnotationStore";

export interface DatasetManagerViewProps {
  readonly onOpenSample: (sampleId: string) => void;
  readonly onOpenAssistModal: () => void;
  readonly onSwitchToWorkflows?: () => void;
}

export interface ExportYoloModalBodyProps {
  readonly daemonOnline: boolean;
  readonly busy: boolean;
  readonly outputDir: string;
  readonly minBoxes: number;
  readonly minFrames: number;
  readonly valRatio: string;
  readonly policy: ExcludedBoxPolicy;
  readonly result: ExportYoloDatasetResponse | null;
  readonly onChangeOutputDir: (value: string) => void;
  readonly onChangeMinBoxes: (value: number) => void;
  readonly onChangeMinFrames: (value: number) => void;
  readonly onChangeValRatio: (value: string) => void;
  readonly onChangePolicy: (value: ExcludedBoxPolicy) => void;
  readonly onRunExport: () => void;
  readonly onClose: () => void;
}

export const ExportYoloModalBody: React.FC<ExportYoloModalBodyProps> = ({
  daemonOnline,
  busy,
  outputDir,
  minBoxes,
  minFrames,
  valRatio,
  policy,
  result,
  onChangeOutputDir,
  onChangeMinBoxes,
  onChangeMinFrames,
  onChangeValRatio,
  onChangePolicy,
  onRunExport,
  onClose,
}) => {
  const { t } = useAppTranslation();
  return (
    <div className="space-y-3 text-xs">
      <div className="flex items-start gap-2 rounded-lg border border-sky-500/30 bg-sky-500/10 p-2.5 text-[11px] text-foreground">
        <ShieldCheck className="mt-0.5 size-4 shrink-0 text-sky-500" aria-hidden="true" />
        <span>{t("autofight.annotation.exportYoloRulesHint")}</span>
      </div>

      <div className="space-y-2.5 rounded-xl border border-border bg-card p-3">
        <div>
          <label className="mb-1 block text-[11px] text-muted-foreground">
            {t("autofight.annotation.exportOutputDirLabel")}
          </label>
          <Input
            value={outputDir}
            onChange={(e) => onChangeOutputDir(e.target.value)}
            placeholder={t("autofight.annotation.exportOutputDirPlaceholder")}
            aria-label={t("autofight.annotation.exportOutputDirLabel")}
            className="h-8 font-mono text-xs"
          />
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <div>
            <label className="mb-1 block text-[11px] text-muted-foreground">
              {t("autofight.annotation.exportMinBoxesLabel")}
            </label>
            <Input
              type="number"
              min={0}
              max={100000}
              value={minBoxes}
              onChange={(e) => onChangeMinBoxes(Math.max(0, Number(e.target.value) || 0))}
              className="h-8 font-mono text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-muted-foreground">
              {t("autofight.annotation.exportMinFramesLabel")}
            </label>
            <Input
              type="number"
              min={0}
              max={100000}
              value={minFrames}
              onChange={(e) => onChangeMinFrames(Math.max(0, Number(e.target.value) || 0))}
              className="h-8 font-mono text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-muted-foreground">
              {t("autofight.annotation.exportValRatioLabel")}
            </label>
            <Input
              value={valRatio}
              onChange={(e) => onChangeValRatio(e.target.value)}
              className="h-8 font-mono text-xs"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-[11px] text-muted-foreground">
              {t("autofight.annotation.exportExcludedPolicyLabel")}
            </label>
            <Select
              value={policy}
              onValueChange={(val) =>
                onChangePolicy(val === "strip_box" ? "strip_box" : "drop_frame")
              }
            >
              <SelectTrigger size="sm" className="w-full text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="drop_frame">
                  {t("autofight.annotation.exportPolicyDropFrame")}
                </SelectItem>
                <SelectItem value="strip_box">
                  {t("autofight.annotation.exportPolicyStripBox")}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="flex items-end">
            <label className="flex items-center gap-2 text-xs">
              <input type="checkbox" checked readOnly disabled />
              {t("autofight.annotation.exportOnlyVerifiedToggle")}
            </label>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 pt-1">
          <Button variant="outline" size="sm" onClick={onClose}>
            {t("common.close")}
          </Button>
          <Button
            variant="default"
            size="sm"
            disabled={!daemonOnline || busy}
            onClick={onRunExport}
          >
            <FolderOutput className="size-3.5" aria-hidden="true" />
            <span>{t("autofight.annotation.exportRunBtn")}</span>
          </Button>
        </div>
      </div>

      {result ? (
        <div className="space-y-2.5 rounded-xl border border-border bg-secondary/25 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold">
              {t("autofight.annotation.exportResultHeading")}
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 font-mono text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                {t("autofight.annotation.exportTrainValStats", {
                  train: result.exported_train_frames,
                  val: result.exported_val_frames,
                  negatives: result.exported_negative_frames,
                })}
              </span>
              <span className="rounded-full bg-amber-500/15 px-2 py-0.5 font-mono text-[11px] font-medium text-amber-700 dark:text-amber-300">
                {t("autofight.annotation.exportDroppedContaminatedBadge", {
                  dropped: result.dropped_contaminated_frames,
                })}
              </span>
            </div>
          </div>

          <div className="space-y-1 rounded-lg border border-border bg-background/80 p-2 font-mono text-[11px]">
            <div className="truncate">
              <span className="text-muted-foreground">
                {t("autofight.annotation.exportManifestPathLabel")}
                {": "}
              </span>
              <span>{result.export_manifest_path}</span>
            </div>
            <div className="truncate">
              <span className="text-muted-foreground">
                {t("autofight.annotation.exportDataYamlPathLabel")}
                {": "}
              </span>
              <span>{result.data_yaml}</span>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2 lg:grid-cols-2">
            <div className="space-y-1.5 rounded-lg border border-border bg-card p-2">
              <div className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                {t("autofight.annotation.exportIncludedClassesTitle", {
                  count: result.included_classes.length,
                })}
              </div>
              {result.included_classes.length === 0 ? (
                <p className="text-[11px] text-muted-foreground">
                  {t("autofight.annotation.exportNoIncludedClasses")}
                </p>
              ) : (
                <div className="max-h-36 space-y-1 overflow-y-auto pr-1">
                  {result.included_classes.map((cls) => (
                    <div
                      key={`${cls.train_id}:${cls.name}`}
                      className="flex items-center justify-between gap-2 rounded bg-secondary/40 px-2 py-1 text-[11px]"
                    >
                      <span className="truncate font-medium">
                        <span className="font-mono text-emerald-600 dark:text-emerald-400">
                          {cls.train_id}
                        </span>
                        {" ("}
                        {"#"}
                        {cls.global_id}
                        {") · "}
                        {cls.name}
                      </span>
                      <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                        {cls.boxes}
                        {" / "}
                        {cls.frames}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-1.5 rounded-lg border border-border bg-card p-2">
              <div className="text-[11px] font-semibold text-amber-700 dark:text-amber-300">
                {t("autofight.annotation.exportExcludedClassesTitle", {
                  count: result.excluded_classes.length,
                })}
              </div>
              {result.excluded_classes.length === 0 ? (
                <p className="text-[11px] text-muted-foreground">
                  {t("autofight.annotation.exportNoExcludedClasses")}
                </p>
              ) : (
                <div className="max-h-36 space-y-1 overflow-y-auto pr-1">
                  {result.excluded_classes.map((cls) => (
                    <div
                      key={`${cls.global_id}:${cls.name}`}
                      className="flex items-center justify-between gap-2 rounded bg-secondary/40 px-2 py-1 text-[11px]"
                    >
                      <span className="truncate">
                        <span className="font-mono text-muted-foreground">
                          {"#"}
                          {cls.global_id}
                        </span>
                        {" · "}
                        {cls.name}
                      </span>
                      <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                        {cls.boxes}
                        {" / "}
                        {cls.frames}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
};

type SessionFilterMode = "all" | "cached" | "unverified" | "issues";

function formatMegabytes(bytes: number | undefined): string {
  if (!bytes || bytes <= 0) return "0.0";
  return (bytes / (1024 * 1024)).toFixed(1);
}

function formatGibibytes(bytes: number | undefined): string {
  if (!bytes || bytes <= 0) return "0.00";
  return (bytes / (1024 * 1024 * 1024)).toFixed(2);
}

export const DatasetManagerView: React.FC<DatasetManagerViewProps> = ({
  onOpenSample,
  onOpenAssistModal,
  onSwitchToWorkflows,
}) => {
  const { t } = useAppTranslation();

  const daemonOnline = useAutoFightAnnotationStore((s) => s.daemonOnline);
  const wsConnected = useAutoFightAnnotationStore((s) => s.wsConnected);
  const health = useAutoFightAnnotationStore((s) => s.health);
  const overview = useAutoFightAnnotationStore((s) => s.overview);
  const remoteStatus = useAutoFightAnnotationStore((s) => s.remoteStatus);
  const pullProgressBySample = useAutoFightAnnotationStore((s) => s.pullProgressBySample);

  const refreshOverview = useAutoFightAnnotationStore((s) => s.refreshOverview);
  const refreshRemoteStatus = useAutoFightAnnotationStore((s) => s.refreshRemoteStatus);
  const changeBattleRoot = useAutoFightAnnotationStore((s) => s.changeBattleRoot);
  const registerAndSelectClass = useAutoFightAnnotationStore((s) => s.registerAndSelectClass);

  const [rootDraft, setRootDraft] = useState("");
  const [commitMsg, setCommitMsg] = useState("");
  const [sessionSearch, setSessionSearch] = useState("");
  const [classSearch, setClassSearch] = useState("");
  const [sessionFilter, setSessionFilter] = useState<SessionFilterMode>("all");
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [exportOutputDir, setExportOutputDir] = useState("");
  const [exportMinBoxes, setExportMinBoxes] = useState(50);
  const [exportMinFrames, setExportMinFrames] = useState(0);
  const [exportValRatio, setExportValRatio] = useState("0.15");
  const [exportPolicy, setExportPolicy] = useState<ExcludedBoxPolicy>("drop_frame");
  const [exportResult, setExportResult] = useState<ExportYoloDatasetResponse | null>(null);

  const effectiveRootDisplay = rootDraft || overview?.battle_root || health?.battle_root || "";

  const mergedSamples: readonly SampleSummaryItem[] = useMemo(() => {
    const localSamples = overview?.samples ?? [];
    const remoteSamples = remoteStatus?.samples ?? [];
    if (localSamples.length === 0) return remoteSamples;
    const remoteById = new Map(remoteSamples.map((item) => [item.sample_id, item]));
    const seen = new Set<string>();
    const combined: SampleSummaryItem[] = [];
    for (const loc of localSamples) {
      seen.add(loc.sample_id);
      const rem = remoteById.get(loc.sample_id);
      combined.push({
        ...rem,
        ...loc,
        mcap_size_mb: loc.mcap_size_mb ?? rem?.mcap_size_mb,
        synced_with_remote:
          loc.synced_with_remote ??
          Boolean(
            loc.labels_sha256 && rem?.labels_sha256 && loc.labels_sha256 === rem.labels_sha256
          ),
      });
    }
    for (const rem of remoteSamples) {
      if (!seen.has(rem.sample_id)) {
        combined.push(rem);
      }
    }
    return combined;
  }, [overview, remoteStatus]);

  const effectiveClassStats: readonly ClassStatRow[] = useMemo(() => {
    if (overview?.class_stats && overview.class_stats.length > 0) {
      return overview.class_stats;
    }
    return remoteStatus?.class_stats ?? [];
  }, [overview, remoteStatus]);

  const effectiveModeStats: readonly ModeStatRow[] = useMemo(() => {
    if (overview?.mode_stats && overview.mode_stats.length > 0) {
      return overview.mode_stats;
    }
    return remoteStatus?.mode_stats ?? [];
  }, [overview, remoteStatus]);

  const kpis = useMemo(() => {
    let totalFrames = 0;
    let verifiedFrames = 0;
    let prelabeledFrames = 0;
    let totalBoxes = 0;
    let cachedMcaps = 0;
    let openIssues = 0;
    for (const item of mergedSamples) {
      totalFrames += item.frame_count ?? 0;
      verifiedFrames += item.verified_frames ?? 0;
      prelabeledFrames += item.prelabeled_frames ?? 0;
      totalBoxes += item.box_count ?? 0;
      if (item.mcap_cached) cachedMcaps += 1;
      openIssues += item.open_issues_count ?? 0;
    }
    let registeredClasses = 0;
    let unregisteredStudents = 0;
    for (const row of effectiveClassStats) {
      const cid = row.cls_id ?? row.id ?? null;
      if (row.registered || (cid !== null && cid >= 0)) {
        registeredClasses += 1;
      } else {
        unregisteredStudents += 1;
      }
    }
    return {
      sessionCount: mergedSamples.length,
      totalFrames,
      verifiedFrames,
      prelabeledFrames,
      totalBoxes,
      cachedMcaps,
      openIssues,
      registeredClasses,
      unregisteredStudents,
    };
  }, [effectiveClassStats, mergedSamples]);

  const filteredSamples = useMemo(() => {
    const q = sessionSearch.trim().toLocaleLowerCase();
    return mergedSamples.filter((item) => {
      if (sessionFilter === "cached" && !item.mcap_cached) return false;
      if (
        sessionFilter === "unverified" &&
        (item.verified_frames ?? 0) >= item.frame_count &&
        item.frame_count > 0
      ) {
        return false;
      }
      if (
        sessionFilter === "issues" &&
        !item.has_open_issues &&
        (item.open_issues_count ?? 0) === 0
      ) {
        return false;
      }
      if (!q) return true;
      const inId = item.sample_id.toLocaleLowerCase().includes(q);
      const inBoss = (item.boss ?? "").toLocaleLowerCase().includes(q);
      const inType = item.battle_type.toLocaleLowerCase().includes(q);
      const inFormation = item.formation.some((st) => st.toLocaleLowerCase().includes(q));
      return inId || inBoss || inType || inFormation;
    });
  }, [mergedSamples, sessionFilter, sessionSearch]);

  const filteredClasses = useMemo(() => {
    const q = classSearch.trim().toLocaleLowerCase();
    if (!q) return effectiveClassStats;
    return effectiveClassStats.filter((row) => row.name.toLocaleLowerCase().includes(q));
  }, [classSearch, effectiveClassStats]);

  const handleRefreshAll = useCallback(async () => {
    setBusyAction("refresh");
    try {
      await Promise.all([refreshOverview(), refreshRemoteStatus(true)]);
      toast.success(t("autofight.annotation.toastRefreshed"));
    } catch (error) {
      toast.error(t("autofight.annotation.toastActionFailed"), {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setBusyAction(null);
    }
  }, [refreshOverview, refreshRemoteStatus, t]);

  const handleApplyBattleRoot = useCallback(async () => {
    const target = effectiveRootDisplay.trim();
    if (!target) return;
    setBusyAction("root");
    try {
      await changeBattleRoot(target);
      setRootDraft("");
      toast.success(t("autofight.annotation.toastRootUpdated"));
    } catch (error) {
      toast.error(t("autofight.annotation.toastActionFailed"), {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setBusyAction(null);
    }
  }, [changeBattleRoot, effectiveRootDisplay, t]);

  const handlePullSkeleton = useCallback(async () => {
    setBusyAction("skeleton");
    try {
      await pullDatasetSkeleton();
      await refreshOverview();
      toast.success(t("autofight.annotation.toastSkeletonPulled"));
    } catch (error) {
      toast.error(t("autofight.annotation.toastActionFailed"), {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setBusyAction(null);
    }
  }, [refreshOverview, t]);

  const handlePullSample = useCallback(
    async (sampleId: string) => {
      setBusyAction(`pull:${sampleId}`);
      try {
        await pullDatasetSample(sampleId);
        await refreshOverview();
        toast.success(t("autofight.annotation.toastSamplePulled", { sample: sampleId }));
      } catch (error) {
        toast.error(t("autofight.annotation.toastActionFailed"), {
          description: error instanceof Error ? error.message : String(error),
        });
      } finally {
        setBusyAction(null);
      }
    },
    [refreshOverview, t]
  );

  const handleCancelPull = useCallback(
    async (sampleId: string) => {
      try {
        await cancelSamplePull(sampleId);
        toast.info(t("autofight.annotation.toastPullCancelled"));
      } catch (error) {
        toast.error(t("autofight.annotation.toastActionFailed"), {
          description: error instanceof Error ? error.message : String(error),
        });
      }
    },
    [t]
  );

  const handleEvictMcaps = useCallback(
    async (sampleIds?: readonly string[]) => {
      setBusyAction("evict");
      try {
        const res = await evictSyncedMcaps(sampleIds ? [...sampleIds] : undefined);
        await refreshOverview();
        toast.success(
          t("autofight.annotation.toastEvictedMcaps", {
            count: res.evicted_count,
            mb: formatMegabytes(res.freed_bytes),
          })
        );
      } catch (error) {
        toast.error(t("autofight.annotation.toastActionFailed"), {
          description: error instanceof Error ? error.message : String(error),
        });
      } finally {
        setBusyAction(null);
      }
    },
    [refreshOverview, t]
  );

  const handlePushAnnotations = useCallback(async () => {
    setBusyAction("push");
    try {
      const res = await pushDatasetAnnotations({
        commit_message: commitMsg.trim() || undefined,
        expected_remote_sha: remoteStatus?.remote_head_sha,
      });
      if (res.conflict) {
        toast.error(t("autofight.annotation.toastPushConflict"));
      } else {
        setCommitMsg("");
        await Promise.all([refreshOverview(), refreshRemoteStatus(true)]);
        toast.success(t("autofight.annotation.toastPushedModelScope"));
      }
    } catch (error) {
      toast.error(t("autofight.annotation.toastActionFailed"), {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setBusyAction(null);
    }
  }, [commitMsg, refreshOverview, refreshRemoteStatus, remoteStatus, t]);

  const handleRegisterClass = useCallback(
    async (studentName: string) => {
      setBusyAction(`cls:${studentName}`);
      try {
        await registerAndSelectClass(studentName);
        await refreshOverview();
        toast.success(t("autofight.annotation.toastClassRegistered", { name: studentName }));
      } catch (error) {
        toast.error(t("autofight.annotation.toastActionFailed"), {
          description: error instanceof Error ? error.message : String(error),
        });
      } finally {
        setBusyAction(null);
      }
    },
    [refreshOverview, registerAndSelectClass, t]
  );

  const handleRunExportYolo = useCallback(async () => {
    const resolvedDir =
      exportOutputDir.trim() ||
      (effectiveRootDisplay
        ? `${effectiveRootDisplay.replace(/[\\/]+$/, "")}/yolo_export`
        : "./yolo_export");
    const parsedRatio = Number(exportValRatio);
    const safeValRatio =
      Number.isFinite(parsedRatio) && parsedRatio >= 0 && parsedRatio < 1 ? parsedRatio : 0.15;

    setBusyAction("export-yolo");
    try {
      const result = await exportYoloDataset({
        output_dir: resolvedDir,
        min_boxes: Math.max(0, Math.floor(exportMinBoxes)),
        min_frames: Math.max(0, Math.floor(exportMinFrames)),
        val_ratio: safeValRatio,
        only_verified: true,
        excluded_box_policy: exportPolicy,
      });
      setExportResult(result);
      toast.success(
        t("autofight.annotation.toastYoloExported", {
          classes: result.included_classes.length,
          train: result.exported_train_frames,
          val: result.exported_val_frames,
        })
      );
    } catch (error) {
      toast.error(t("autofight.annotation.toastActionFailed"), {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setBusyAction(null);
    }
  }, [
    effectiveRootDisplay,
    exportMinBoxes,
    exportMinFrames,
    exportOutputDir,
    exportPolicy,
    exportValRatio,
    t,
  ]);

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
      {/* Top Companion & Local Root Bar */}
      <Card>
        <CardContent className="flex flex-col gap-3 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Database className="size-4 text-sky-500" aria-hidden="true" />
              <span className="text-sm font-semibold">
                {t("autofight.annotation.dashboardHeading")}
              </span>
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                  daemonOnline
                    ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                    : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                }`}
              >
                {daemonOnline
                  ? wsConnected
                    ? t("autofight.annotation.daemonLiveWs")
                    : t("autofight.annotation.daemonHttpOnly")
                  : t("autofight.annotation.daemonOfflineSnapshot")}
              </span>
              {remoteStatus ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-secondary px-2.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                  {remoteStatus.repo_id}
                  {"@"}
                  {remoteStatus.revision}
                </span>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {onSwitchToWorkflows ? (
                <Button variant="outline" size="sm" onClick={onSwitchToWorkflows}>
                  {t("autofight.annotation.backToWorkflowsBtn")}
                </Button>
              ) : null}
              <Button variant="outline" size="sm" onClick={() => setExportModalOpen(true)}>
                <FolderOutput className="size-3.5" aria-hidden="true" />
                <span>{t("autofight.annotation.exportYoloBtn")}</span>
              </Button>
              <Button variant="secondary" size="sm" onClick={onOpenAssistModal}>
                <Bot className="size-3.5" aria-hidden="true" />
                <span>{t("autofight.annotation.modelsAndAssistBtn")}</span>
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={busyAction === "refresh"}
                onClick={() => void handleRefreshAll()}
              >
                <RefreshCw
                  className={`size-3.5 ${busyAction === "refresh" ? "animate-spin" : ""}`}
                  aria-hidden="true"
                />
                <span>{t("autofight.annotation.refreshAllBtn")}</span>
              </Button>
            </div>
          </div>

          <Separator />

          {/* Local battle_root selector + disk usage + ModelScope sync actions */}
          <div className="grid grid-cols-1 gap-2 lg:grid-cols-12">
            <div className="flex items-center gap-1.5 lg:col-span-5">
              <FolderOpen className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <Input
                value={effectiveRootDisplay}
                onChange={(e) => setRootDraft(e.target.value)}
                placeholder={t("autofight.annotation.battleRootPlaceholder")}
                aria-label={t("autofight.annotation.battleRootLabel")}
                className="h-8 font-mono text-xs"
              />
              <Button
                variant="outline"
                size="sm"
                disabled={!daemonOnline || busyAction === "root"}
                onClick={() => void handleApplyBattleRoot()}
              >
                {t("autofight.annotation.applyRootBtn")}
              </Button>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground lg:col-span-4">
              <HardDrive className="size-3.5 shrink-0" aria-hidden="true" />
              <span>
                {t("autofight.annotation.diskUsageSummary", {
                  cacheGib: formatGibibytes(overview?.disk.cache_bytes),
                  freeGib: formatGibibytes(overview?.disk.free_bytes),
                })}
              </span>
              {(overview?.disk.evictable_count ?? 0) > 0 ? (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={!daemonOnline || busyAction === "evict"}
                  onClick={() => void handleEvictMcaps()}
                  className="h-7 px-2 text-xs text-amber-600 dark:text-amber-400"
                >
                  <Trash2 className="size-3" aria-hidden="true" />
                  <span>
                    {t("autofight.annotation.evictSyncedBtn", {
                      count: overview?.disk.evictable_count ?? 0,
                    })}
                  </span>
                </Button>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-1.5 lg:col-span-3">
              <Button
                variant="outline"
                size="sm"
                disabled={!daemonOnline || busyAction === "skeleton"}
                onClick={() => void handlePullSkeleton()}
              >
                <CloudDownload className="size-3.5" aria-hidden="true" />
                <span>{t("autofight.annotation.pullSkeletonBtn")}</span>
              </Button>
              <Button
                variant="default"
                size="sm"
                disabled={!daemonOnline || busyAction === "push"}
                onClick={() => void handlePushAnnotations()}
              >
                <CloudUpload className="size-3.5" aria-hidden="true" />
                <span>{t("autofight.annotation.pushModelScopeBtn")}</span>
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* 4 KPI Summary Cards */}
      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        <Card>
          <CardHeader className="p-3 pb-1.5">
            <CardDescription className="text-xs">
              {t("autofight.annotation.kpiSessionsTitle")}
            </CardDescription>
            <CardTitle className="text-lg font-semibold">
              {kpis.sessionCount}
              {" · "}
              {kpis.totalFrames.toLocaleString()}
            </CardTitle>
          </CardHeader>
          <CardContent className="p-3 pt-1 text-[11px] text-muted-foreground">
            {t("autofight.annotation.kpiSessionsHint", {
              cached: kpis.cachedMcaps,
              total: kpis.sessionCount,
            })}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="p-3 pb-1.5">
            <CardDescription className="text-xs">
              {t("autofight.annotation.kpiVerifiedTitle")}
            </CardDescription>
            <CardTitle className="text-lg font-semibold text-emerald-600 dark:text-emerald-400">
              {kpis.verifiedFrames.toLocaleString()}
              {" / "}
              {kpis.totalBoxes.toLocaleString()}
            </CardTitle>
          </CardHeader>
          <CardContent className="p-3 pt-1 text-[11px] text-muted-foreground">
            {t("autofight.annotation.kpiVerifiedHint", {
              prelabeled: kpis.prelabeledFrames.toLocaleString(),
            })}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="p-3 pb-1.5">
            <CardDescription className="text-xs">
              {t("autofight.annotation.kpiClassGapsTitle")}
            </CardDescription>
            <CardTitle className="text-lg font-semibold">
              {kpis.registeredClasses}
              {" + "}
              <span className="text-amber-600 dark:text-amber-400">
                {kpis.unregisteredStudents}
              </span>
            </CardTitle>
          </CardHeader>
          <CardContent className="p-3 pt-1 text-[11px] text-muted-foreground">
            {t("autofight.annotation.kpiClassGapsHint")}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="p-3 pb-1.5">
            <CardDescription className="text-xs">
              {t("autofight.annotation.kpiModelScopeTitle")}
            </CardDescription>
            <CardTitle className="text-sm font-semibold">
              {remoteStatus?.connected
                ? t("autofight.annotation.remoteConnected")
                : t("autofight.annotation.remoteOffline")}
            </CardTitle>
          </CardHeader>
          <CardContent className="p-3 pt-1 text-[11px] text-muted-foreground">
            {t("autofight.annotation.kpiIssuesSummary", {
              issues: kpis.openIssues,
            })}
          </CardContent>
        </Card>
      </div>

      {/* Commit message bar when pushing */}
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card px-3 py-2">
        <Input
          value={commitMsg}
          onChange={(e) => setCommitMsg(e.target.value)}
          placeholder={t("autofight.annotation.commitMessagePlaceholder")}
          aria-label={t("autofight.annotation.commitMessageLabel")}
          className="h-8 flex-1 text-xs"
        />
        <span className="text-[11px] text-muted-foreground">
          {t("autofight.annotation.pushZeroMcapHint")}
        </span>
      </div>

      {/* 3 Sub-Tabs: Sessions / Class Gaps (74) / Mode Matrix */}
      <Tabs defaultValue="sessions" className="min-h-0 flex-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <TabsList>
            <TabsTrigger value="sessions">
              {t("autofight.annotation.tabSessions", { count: mergedSamples.length })}
            </TabsTrigger>
            <TabsTrigger value="classes">
              {t("autofight.annotation.tabClassGaps", { count: effectiveClassStats.length })}
            </TabsTrigger>
            <TabsTrigger value="modes">
              {t("autofight.annotation.tabModeMatrix", { count: effectiveModeStats.length })}
            </TabsTrigger>
          </TabsList>
        </div>

        {/* Tab 1: Sessions */}
        <TabsContent value="sessions" className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SearchInput
              value={sessionSearch}
              onChange={(e) => setSessionSearch(e.target.value)}
              placeholder={t("autofight.annotation.searchSessionsPlaceholder")}
              containerClassName="max-w-md"
            />
            <div className="flex flex-wrap items-center gap-1">
              <Button
                variant={sessionFilter === "all" ? "secondary" : "ghost"}
                size="sm"
                onClick={() => setSessionFilter("all")}
              >
                {t("autofight.annotation.filterAll")}
              </Button>
              <Button
                variant={sessionFilter === "cached" ? "secondary" : "ghost"}
                size="sm"
                onClick={() => setSessionFilter("cached")}
              >
                {t("autofight.annotation.filterCached")}
              </Button>
              <Button
                variant={sessionFilter === "unverified" ? "secondary" : "ghost"}
                size="sm"
                onClick={() => setSessionFilter("unverified")}
              >
                {t("autofight.annotation.filterNeedsVerify")}
              </Button>
              <Button
                variant={sessionFilter === "issues" ? "secondary" : "ghost"}
                size="sm"
                onClick={() => setSessionFilter("issues")}
              >
                {t("autofight.annotation.filterQaIssues")}
              </Button>
            </div>
          </div>

          {filteredSamples.length === 0 ? (
            <Card>
              <CardContent className="p-6 text-center text-xs text-muted-foreground">
                {t("autofight.annotation.noSessionsFound")}
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-2">
              {filteredSamples.map((sample) => {
                const pullProg = pullProgressBySample[sample.sample_id];
                const isPulling =
                  pullProg?.status === "downloading" || busyAction === `pull:${sample.sample_id}`;
                const verifiedRatio =
                  sample.frame_count > 0
                    ? Math.min(
                        100,
                        Math.round(((sample.verified_frames ?? 0) / sample.frame_count) * 100)
                      )
                    : 0;
                const prelabeledRatio =
                  sample.frame_count > 0
                    ? Math.min(
                        100 - verifiedRatio,
                        Math.round(((sample.prelabeled_frames ?? 0) / sample.frame_count) * 100)
                      )
                    : 0;
                const unregisteredSet = new Set(sample.unregistered_formation_members ?? []);

                return (
                  <Card key={sample.sample_id}>
                    <CardContent className="flex flex-col gap-2 p-3">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate font-mono text-xs font-semibold">
                              {sample.sample_id}
                            </span>
                            <span className="rounded bg-secondary px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                              {sample.battle_type}
                            </span>
                            {sample.boss ? (
                              <span className="rounded bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-medium text-sky-600 dark:text-sky-400">
                                {sample.boss}
                              </span>
                            ) : null}
                            {sample.mcap_cached ? (
                              <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                                <CheckCircle2 className="size-3" aria-hidden="true" />
                                <span>
                                  {t("autofight.annotation.mcapCachedBadge", {
                                    mb: Math.round(sample.mcap_size_mb ?? 0),
                                  })}
                                </span>
                              </span>
                            ) : (
                              <span className="rounded bg-secondary px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                {t("autofight.annotation.mcapRemoteOnlyBadge")}
                              </span>
                            )}
                            {(sample.open_issues_count ?? 0) > 0 ? (
                              <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                                <AlertTriangle className="size-3" aria-hidden="true" />
                                <span>
                                  {t("autofight.annotation.openIssuesBadge", {
                                    count: sample.open_issues_count ?? 0,
                                  })}
                                </span>
                              </span>
                            ) : null}
                          </div>

                          {/* Formation chips */}
                          {sample.formation.length > 0 ? (
                            <div className="mt-1.5 flex flex-wrap items-center gap-1">
                              {sample.formation.map((student) => {
                                const isUnreg = unregisteredSet.has(student);
                                return (
                                  <span
                                    key={`${sample.sample_id}:${student}`}
                                    className={`rounded px-1.5 py-0.5 text-[10px] ${
                                      isUnreg
                                        ? "border border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                                        : "bg-secondary/70 text-foreground"
                                    }`}
                                  >
                                    {student}
                                  </span>
                                );
                              })}
                            </div>
                          ) : null}
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          {isPulling ? (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => void handleCancelPull(sample.sample_id)}
                            >
                              <XCircle className="size-3.5" aria-hidden="true" />
                              <span>{t("autofight.annotation.cancelPullBtn")}</span>
                            </Button>
                          ) : !sample.mcap_cached ? (
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={!daemonOnline}
                              onClick={() => void handlePullSample(sample.sample_id)}
                            >
                              <CloudDownload className="size-3.5" aria-hidden="true" />
                              <span>{t("autofight.annotation.pullMcapBtn")}</span>
                            </Button>
                          ) : sample.synced_with_remote ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={!daemonOnline || busyAction === "evict"}
                              onClick={() => void handleEvictMcaps([sample.sample_id])}
                            >
                              <Trash2 className="size-3.5" aria-hidden="true" />
                              <span>{t("autofight.annotation.evictOneBtn")}</span>
                            </Button>
                          ) : null}

                          <Button
                            variant="default"
                            size="sm"
                            disabled={!daemonOnline}
                            onClick={() => onOpenSample(sample.sample_id)}
                          >
                            <Play className="size-3.5" aria-hidden="true" />
                            <span>{t("autofight.annotation.openSampleBtn")}</span>
                          </Button>
                        </div>
                      </div>

                      {/* Completion & Pull Progress Bars */}
                      <div className="flex items-center gap-3 text-[11px] text-muted-foreground">
                        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-secondary">
                          <div className="flex h-full w-full">
                            <div
                              className="bg-emerald-500 transition-all"
                              style={{ width: `${verifiedRatio}%` }}
                            />
                            <div
                              className="bg-sky-500 transition-all"
                              style={{ width: `${prelabeledRatio}%` }}
                            />
                          </div>
                        </div>
                        <span className="shrink-0 font-mono">
                          {t("autofight.annotation.sampleFrameStats", {
                            verified: sample.verified_frames ?? 0,
                            total: sample.frame_count,
                            boxes: sample.box_count ?? 0,
                          })}
                        </span>
                      </div>

                      {pullProg && pullProg.status === "downloading" ? (
                        <div className="flex items-center gap-2 rounded-lg bg-sky-500/10 px-2.5 py-1 text-[11px] text-sky-700 dark:text-sky-300">
                          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-secondary">
                            <div
                              className="h-full bg-sky-500 transition-all"
                              style={{
                                width: `${
                                  pullProg.total_bytes > 0
                                    ? Math.min(
                                        100,
                                        Math.round(
                                          (pullProg.downloaded_bytes / pullProg.total_bytes) * 100
                                        )
                                      )
                                    : 0
                                }%`,
                              }}
                            />
                          </div>
                          <span className="font-mono">
                            {t("autofight.annotation.pullProgressStats", {
                              doneMb: formatMegabytes(pullProg.downloaded_bytes),
                              totalMb: formatMegabytes(pullProg.total_bytes),
                              speedMb: formatMegabytes(pullProg.speed_bps),
                            })}
                          </span>
                        </div>
                      ) : null}
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </TabsContent>

        {/* Tab 2: Class Gaps (74) */}
        <TabsContent value="classes" className="space-y-2.5">
          <SearchInput
            value={classSearch}
            onChange={(e) => setClassSearch(e.target.value)}
            placeholder={t("autofight.annotation.searchClassesPlaceholder")}
            containerClassName="max-w-md"
          />

          <Card>
            <CardContent className="overflow-x-auto p-0">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-border bg-secondary/40 text-[11px] text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2">{t("autofight.annotation.colClassId")}</th>
                    <th className="px-3 py-2">{t("autofight.annotation.colStudentName")}</th>
                    <th className="px-3 py-2">{t("autofight.annotation.colSessions")}</th>
                    <th className="px-3 py-2">{t("autofight.annotation.colVerifiedBoxes")}</th>
                    <th className="px-3 py-2">{t("autofight.annotation.colPrelabeledBoxes")}</th>
                    <th className="px-3 py-2 text-right">{t("autofight.annotation.colAction")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {filteredClasses.map((row) => {
                    const cid = row.cls_id ?? row.id ?? null;
                    const isReg = Boolean(row.registered || (cid !== null && cid >= 0));
                    return (
                      <tr key={row.name} className="hover:bg-secondary/30">
                        <td className="px-3 py-2 font-mono">
                          {isReg && cid !== null && cid >= 0 ? (
                            <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[11px] text-emerald-600 dark:text-emerald-400">
                              {"#"}
                              {cid}
                            </span>
                          ) : (
                            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] text-amber-700 dark:text-amber-300">
                              {t("autofight.annotation.unregisteredBadge")}
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2 font-medium">{row.name}</td>
                        <td className="px-3 py-2 font-mono">
                          {row.sample_appearances ?? row.sample_count ?? 0}
                        </td>
                        <td className="px-3 py-2 font-mono">{row.verified_boxes ?? 0}</td>
                        <td className="px-3 py-2 font-mono">{row.prelabeled_boxes ?? 0}</td>
                        <td className="px-3 py-2 text-right">
                          {!isReg ? (
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={!daemonOnline || busyAction === `cls:${row.name}`}
                              onClick={() => void handleRegisterClass(row.name)}
                              className="h-7 px-2 text-xs"
                            >
                              <Plus className="size-3" aria-hidden="true" />
                              <span>{t("autofight.annotation.registerClassBtn")}</span>
                            </Button>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </CardContent>
          </Card>
        </TabsContent>

        {/* Tab 3: Mode Matrix */}
        <TabsContent value="modes">
          <Card>
            <CardContent className="overflow-x-auto p-0">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-border bg-secondary/40 text-[11px] text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2">{t("autofight.annotation.colServer")}</th>
                    <th className="px-3 py-2">{t("autofight.annotation.colBattleType")}</th>
                    <th className="px-3 py-2">{t("autofight.annotation.colSessions")}</th>
                    <th className="px-3 py-2">{t("autofight.annotation.colTotalFrames")}</th>
                    <th className="px-3 py-2">{t("autofight.annotation.colVerifiedFrames")}</th>
                    <th className="px-3 py-2">{t("autofight.annotation.colTotalBoxes")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {effectiveModeStats.map((mode, idx) => (
                    <tr
                      key={`${mode.server ?? ""}:${mode.battle_type}:${idx}`}
                      className="hover:bg-secondary/30"
                    >
                      <td className="px-3 py-2 font-mono">{mode.server ?? "—"}</td>
                      <td className="px-3 py-2 font-medium">{mode.battle_type}</td>
                      <td className="px-3 py-2 font-mono">{mode.sample_count}</td>
                      <td className="px-3 py-2 font-mono">{mode.frame_count.toLocaleString()}</td>
                      <td className="px-3 py-2 font-mono">
                        {(mode.verified_frames ?? 0).toLocaleString()}
                      </td>
                      <td className="px-3 py-2 font-mono">
                        {(mode.total_boxes ?? 0).toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {exportModalOpen ? (
        <Modal
          isOpen={exportModalOpen}
          onClose={() => setExportModalOpen(false)}
          title={t("autofight.annotation.exportYoloModalTitle")}
          width={52}
        >
          <ExportYoloModalBody
            daemonOnline={daemonOnline}
            busy={busyAction === "export-yolo"}
            outputDir={exportOutputDir}
            minBoxes={exportMinBoxes}
            minFrames={exportMinFrames}
            valRatio={exportValRatio}
            policy={exportPolicy}
            result={exportResult}
            onChangeOutputDir={setExportOutputDir}
            onChangeMinBoxes={setExportMinBoxes}
            onChangeMinFrames={setExportMinFrames}
            onChangeValRatio={setExportValRatio}
            onChangePolicy={setExportPolicy}
            onRunExport={() => void handleRunExportYolo()}
            onClose={() => setExportModalOpen(false)}
          />
        </Modal>
      ) : null}
    </div>
  );
};

export default DatasetManagerView;
