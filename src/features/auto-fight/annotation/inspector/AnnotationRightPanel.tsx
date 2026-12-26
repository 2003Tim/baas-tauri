import React, { useCallback, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Ban,
  Check,
  ScanSearch,
  CheckCircle2,
  Eraser,
  Plus,
  ShieldCheck,
  SkipForward,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/Select";
import { Separator } from "@/components/ui/Separator";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/Tabs";
import { IconTooltip } from "@/components/ui/Tooltip";
import { mutateSampleReview } from "@/features/auto-fight/annotation/api/annotatorClient";
import { isHpBarClassName } from "@/features/auto-fight/annotation/canvas/cvatBoxMath";
import {
  LABEL_SOURCE,
  STU_H_BAR_CLASS_NAME,
  type AiReviewIssue,
  type LabelSourceCode,
} from "@/features/auto-fight/annotation/types";
import { useAppTranslation } from "@/shared/useAppTranslation";
import {
  isActionableProposalIssue,
  isSingleFrameProposal,
  canReviewFrame,
  useAutoFightAnnotationStore,
} from "@/store/useAutoFightAnnotationStore";

import { FrameReviewDialog } from "./FrameReviewDialog";

export const AnnotationRightPanel: React.FC = () => {
  const { t } = useAppTranslation();

  const sampleId = useAutoFightAnnotationStore((s) => s.sampleId);
  const sampleDetail = useAutoFightAnnotationStore((s) => s.sampleDetail);
  const storeYoloClasses = useAutoFightAnnotationStore((s) => s.yoloClasses);
  const storeFormationRoles = useAutoFightAnnotationStore((s) => s.formationRoles);
  const frameIdx = useAutoFightAnnotationStore((s) => s.frameIdx);
  const currentEntityId = useAutoFightAnnotationStore((s) => s.currentEntityId);
  const currentBoxes = useAutoFightAnnotationStore((s) => s.currentBoxes);
  const currentLabelSource = useAutoFightAnnotationStore((s) => s.currentLabelSource);
  const activeClassId = useAutoFightAnnotationStore((s) => s.activeClassId);
  const selectedBoxId = useAutoFightAnnotationStore((s) => s.selectedBoxId);
  const hoveredBoxId = useAutoFightAnnotationStore((s) => s.hoveredBoxId);
  const writerLease = useAutoFightAnnotationStore((s) => s.writerLease);
  const reviewReport = useAutoFightAnnotationStore((s) => s.reviewReport);

  const setActiveClassId = useAutoFightAnnotationStore((s) => s.setActiveClassId);
  const selectBox = useAutoFightAnnotationStore((s) => s.selectBox);
  const hoverBox = useAutoFightAnnotationStore((s) => s.hoverBox);
  const deleteBox = useAutoFightAnnotationStore((s) => s.deleteBox);
  const relabelBox = useAutoFightAnnotationStore((s) => s.relabelBox);
  const registerAndSelectClass = useAutoFightAnnotationStore((s) => s.registerAndSelectClass);
  const verifyCurrentFrame = useAutoFightAnnotationStore((s) => s.verifyCurrentFrame);
  const markCurrentFrameNegative = useAutoFightAnnotationStore((s) => s.markCurrentFrameNegative);
  const markCurrentFrameSkip = useAutoFightAnnotationStore((s) => s.markCurrentFrameSkip);
  const clearCurrentFrame = useAutoFightAnnotationStore((s) => s.clearCurrentFrame);
  const setFrame = useAutoFightAnnotationStore((s) => s.setFrame);
  const openFrameReview = useAutoFightAnnotationStore((s) => s.openFrameReview);
  const frameReview = useAutoFightAnnotationStore((s) => s.frameReview);
  const canReview = useAutoFightAnnotationStore(canReviewFrame);
  const pendingCount = useAutoFightAnnotationStore((s) => s.pendingCount);
  const labelsSha256 = useAutoFightAnnotationStore((s) => s.labelsSha256);
  const reviewSha256 = useAutoFightAnnotationStore((s) => s.reviewSha256);
  const dismissReviewIssue = useAutoFightAnnotationStore((s) => s.dismissReviewIssue);
  const refreshReviewReport = useAutoFightAnnotationStore((s) => s.refreshReviewReport);

  const [newClassName, setNewClassName] = useState("");
  const [showResolvedIssues, setShowResolvedIssues] = useState(false);
  const [busyClass, setBusyClass] = useState<string | null>(null);

  const lockedByMcp = writerLease === "mcp";
  const yoloClasses =
    storeYoloClasses.length > 0 ? storeYoloClasses : (sampleDetail?.yolo_classes ?? []);
  const formationRoles =
    storeFormationRoles.length > 0 ? storeFormationRoles : (sampleDetail?.formation_roles ?? []);
  const frameWidth = sampleDetail?.width ?? 1280;
  const frameHeight = sampleDetail?.height ?? 720;

  const classMap = useMemo(
    () => new Map(yoloClasses.map((item) => [item.id, item])),
    [yoloClasses]
  );

  const hpBarClass = useMemo(
    () => yoloClasses.find((item) => isHpBarClassName(item.name)) ?? null,
    [yoloClasses]
  );
  const isHpBarActive = hpBarClass !== null && hpBarClass.id === activeClassId;

  const openIssues = useMemo(
    () => (reviewReport?.issues ?? []).filter((iss) => iss.status === "open"),
    [reviewReport]
  );

  const actionableProposals = useMemo(
    () => openIssues.filter((iss) => isActionableProposalIssue(iss)),
    [openIssues]
  );

  const currentFrameProposals = useMemo(
    () =>
      actionableProposals.filter((iss) => frameIdx >= iss.start_frame && frameIdx <= iss.end_frame),
    [actionableProposals, frameIdx]
  );

  const displayedIssues = useMemo(
    () => (showResolvedIssues ? (reviewReport?.issues ?? []) : openIssues),
    [openIssues, reviewReport, showResolvedIssues]
  );

  const renderSourceBadge = (source: LabelSourceCode | number) => {
    switch (source) {
      case LABEL_SOURCE.HUMAN_VERIFIED:
        return (
          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
            <ShieldCheck className="size-3" aria-hidden="true" />
            <span>{t("autofight.annotation.sourceHumanVerified")}</span>
          </span>
        );
      case LABEL_SOURCE.AUTO_PRELABEL:
        return (
          <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-2 py-0.5 text-[11px] font-semibold text-sky-600 dark:text-sky-400">
            <Sparkles className="size-3" aria-hidden="true" />
            <span>{t("autofight.annotation.sourceAutoPrelabel")}</span>
          </span>
        );
      case LABEL_SOURCE.HUMAN_SKIP:
        return (
          <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-700 dark:text-amber-300">
            <SkipForward className="size-3" aria-hidden="true" />
            <span>{t("autofight.annotation.sourceHumanSkip")}</span>
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center gap-1 rounded-full bg-secondary px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
            {t("autofight.annotation.sourceUnlabeled")}
          </span>
        );
    }
  };

  const handleSelectOrRelabelClass = useCallback(
    (clsId: number) => {
      setActiveClassId(clsId);
      if (!lockedByMcp && selectedBoxId !== null) {
        relabelBox(selectedBoxId, clsId);
      }
    },
    [lockedByMcp, relabelBox, selectedBoxId, setActiveClassId]
  );

  const handleRegisterStudent = useCallback(
    async (name: string) => {
      const clean = name.trim();
      if (!clean) return;
      setBusyClass(clean);
      try {
        await registerAndSelectClass(clean);
        setNewClassName("");
        toast.success(t("autofight.annotation.toastClassRegistered", { name: clean }));
      } catch (error) {
        toast.error(t("autofight.annotation.toastActionFailed"), {
          description: error instanceof Error ? error.message : String(error),
        });
      } finally {
        setBusyClass(null);
      }
    },
    [registerAndSelectClass, t]
  );

  const handleClearStaleReviews = useCallback(async () => {
    if (!sampleId) return;
    try {
      await mutateSampleReview(sampleId, {
        op: "clear_stale",
        expected_review_sha256: reviewSha256,
        expected_labels_sha256: labelsSha256,
        actor: "human_ui",
      });
      await refreshReviewReport();
      toast.success(t("autofight.annotation.toastClearedStaleIssues"));
    } catch (error) {
      toast.error(t("autofight.annotation.toastActionFailed"), {
        description: error instanceof Error ? error.message : String(error),
      });
    }
  }, [refreshReviewReport, labelsSha256, reviewSha256, sampleId, t]);

  const inspect = (issue: AiReviewIssue) => {
    if (issue.start_frame !== frameIdx) {
      setFrame(issue.start_frame);
    } else if (!openFrameReview(issue.id)) {
      toast.warning(t("autofight.annotation.reviewUnavailable"));
    }
  };

  const handleDismissIssue = useCallback(
    async (issue: AiReviewIssue) => {
      try {
        if (!(await dismissReviewIssue(issue.id))) {
          toast.error(t("autofight.annotation.toastActionFailed"));
          return;
        }
        toast.info(t("autofight.annotation.toastProposalDismissed"));
      } catch (error) {
        toast.error(t("autofight.annotation.toastActionFailed"), {
          description: error instanceof Error ? error.message : String(error),
        });
      }
    },
    [dismissReviewIssue, t]
  );

  return (
    <aside className="flex w-full shrink-0 flex-col border-t border-border bg-card lg:w-80 lg:border-t-0 lg:border-l">
      {frameReview && <FrameReviewDialog review={frameReview} />}
      {/* Frame provenance and explicit verification. */}
      <div className="space-y-2 border-b border-border p-3">
        <div className="flex items-center justify-between gap-2">
          {renderSourceBadge(currentLabelSource)}
          <span className="font-mono text-[11px] text-muted-foreground">
            {t("autofight.annotation.entityBadge", { entity: currentEntityId })}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <Button
            variant="default"
            size="sm"
            disabled={!canReview}
            onClick={verifyCurrentFrame}
            className="h-8 text-xs"
          >
            <CheckCircle2 className="size-3.5" aria-hidden="true" />
            <span>{t("autofight.annotation.verifyFrameBtn")}</span>
          </Button>
          <IconTooltip content={t("autofight.annotation.zeroBoxNegativeTip")}>
            <Button
              variant="outline"
              size="sm"
              disabled={!canReview}
              title={t("autofight.annotation.zeroBoxNegativeTip")}
              onClick={markCurrentFrameNegative}
              className="h-8 w-full text-xs"
            >
              <Ban className="size-3.5" aria-hidden="true" />
              <span>{t("autofight.annotation.zeroBoxNegativeBtn")}</span>
            </Button>
          </IconTooltip>
          <IconTooltip content={t("autofight.annotation.skipFrameTip")}>
            <Button
              variant="outline"
              size="sm"
              disabled={lockedByMcp}
              title={t("autofight.annotation.skipFrameTip")}
              onClick={markCurrentFrameSkip}
              className="h-8 w-full text-xs"
            >
              <SkipForward className="size-3.5" aria-hidden="true" />
              <span>{t("autofight.annotation.skipFrameBtn")}</span>
            </Button>
          </IconTooltip>
          <Button
            variant="ghost"
            size="sm"
            disabled={lockedByMcp}
            onClick={clearCurrentFrame}
            className="h-8 text-xs"
          >
            <Eraser className="size-3.5" aria-hidden="true" />
            <span>{t("autofight.annotation.clearFrameBtn")}</span>
          </Button>
        </div>
        <Button
          variant="secondary"
          size="sm"
          className="w-full text-xs"
          data-testid="inspect-box-edges"
          disabled={!canReview || currentBoxes.length === 0}
          onClick={verifyCurrentFrame}
        >
          <ScanSearch className="size-3.5" aria-hidden="true" />
          {t("autofight.annotation.reviewEdges")}
        </Button>
      </div>

      {/* 2. Formation Squad Preset Bar (1..9 Hotkeys) */}
      <div className="space-y-2 border-b border-border p-3">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
            {t("autofight.annotation.squadPresetsHeading")}
          </span>
          <span className="text-[10px] text-muted-foreground">
            {selectedBoxId !== null
              ? t("autofight.annotation.clickToRelabelHint")
              : t("autofight.annotation.clickToSelectDrawClassHint")}
          </span>
        </div>

        {formationRoles.length > 0 ? (
          <div className="max-h-44 space-y-1 overflow-y-auto pr-0.5">
            {formationRoles.map((member, index) => {
              const isSelectedClass = member.cls_id !== null && member.cls_id === activeClassId;
              const hotkeyNum = index < 9 ? index + 1 : null;
              return (
                <div
                  key={`${member.name}:${index}`}
                  className={`flex items-center justify-between gap-1.5 rounded-lg border px-2 py-1 text-xs transition-colors ${
                    isSelectedClass
                      ? "border-sky-500/60 bg-sky-500/10 text-foreground"
                      : "border-border bg-background/60 text-foreground hover:bg-secondary/60"
                  }`}
                >
                  <button
                    type="button"
                    disabled={member.cls_id === null}
                    onClick={() => {
                      if (member.cls_id !== null) {
                        handleSelectOrRelabelClass(member.cls_id);
                      }
                    }}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left disabled:cursor-default"
                  >
                    {hotkeyNum !== null ? (
                      <kbd className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                        {hotkeyNum}
                      </kbd>
                    ) : null}
                    <span className="truncate font-medium">{member.name}</span>
                    <span
                      className={`shrink-0 rounded px-1 py-0.5 text-[10px] font-medium ${
                        member.role === "main"
                          ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                          : "bg-violet-500/15 text-violet-600 dark:text-violet-300"
                      }`}
                    >
                      {member.role === "main"
                        ? t("autofight.annotation.roleMainBadge")
                        : t("autofight.annotation.roleSupportBadge")}
                    </span>
                  </button>

                  {member.cls_id !== null ? (
                    <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                      {"#"}
                      {member.cls_id}
                    </span>
                  ) : (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busyClass === member.name}
                      onClick={() => void handleRegisterStudent(member.name)}
                      className="h-6 px-1.5 text-[10px]"
                    >
                      <Plus className="size-3" aria-hidden="true" />
                      <span>{t("autofight.annotation.registerShortBtn")}</span>
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <p className="text-[11px] text-muted-foreground">
            {t("autofight.annotation.noFormationHint")}
          </p>
        )}

        {/* Dedicated Pinned Quick-Select Pill for `#12 · stu_h_bar` (Hotkey [H]) */}
        <div
          data-testid="stu-hbar-quick-pill"
          className={`space-y-1 rounded-lg border px-2 py-1.5 text-xs transition-colors ${
            isHpBarActive
              ? "border-lime-500/75 bg-lime-500/15 text-foreground"
              : "border-lime-500/30 bg-lime-500/5 text-foreground hover:bg-lime-500/10"
          }`}
        >
          <div className="flex items-center justify-between gap-1.5">
            <IconTooltip content={t("autofight.annotation.hpBarRuleHint")}>
              <button
                type="button"
                disabled={hpBarClass === null}
                aria-pressed={isHpBarActive}
                title={t("autofight.annotation.hpBarRuleHint")}
                onClick={() => {
                  if (hpBarClass !== null) {
                    handleSelectOrRelabelClass(hpBarClass.id);
                  }
                }}
                className="flex min-w-0 flex-1 items-center gap-1.5 text-left disabled:cursor-default"
              >
                <kbd className="rounded bg-lime-500/20 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-lime-700 dark:text-lime-300">
                  {t("autofight.annotation.hpBarHotkeyKey")}
                </kbd>
                <Activity
                  className="size-3.5 shrink-0 text-lime-600 dark:text-lime-400"
                  aria-hidden="true"
                />
                <span className="truncate font-mono font-medium">
                  {t("autofight.annotation.hpBarQuickLabel")}
                </span>
                <span className="shrink-0 rounded bg-lime-500/20 px-1 py-0.5 text-[10px] font-semibold text-lime-700 dark:text-lime-300">
                  {t("autofight.annotation.hpBarAnchorBadge")}
                </span>
              </button>
            </IconTooltip>

            {hpBarClass !== null ? (
              <span className="shrink-0 font-mono text-[10px] text-lime-700 dark:text-lime-300">
                {"#"}
                {hpBarClass.id}
              </span>
            ) : (
              <Button
                variant="outline"
                size="sm"
                disabled={busyClass === STU_H_BAR_CLASS_NAME}
                onClick={() => void handleRegisterStudent(STU_H_BAR_CLASS_NAME)}
                className="h-6 px-1.5 text-[10px]"
              >
                <Plus className="size-3" aria-hidden="true" />
                <span>{t("autofight.annotation.registerShortBtn")}</span>
              </Button>
            )}
          </div>
          <p className="text-[10px] leading-snug text-muted-foreground">
            {t("autofight.annotation.hpBarRuleHint")}
          </p>
        </div>

        {/* Global YOLO class selector & append-only register */}
        <div className="flex items-center gap-1.5 pt-1">
          <Select
            value={String(activeClassId)}
            onValueChange={(val) => handleSelectOrRelabelClass(Number(val))}
          >
            <SelectTrigger size="sm" className="w-full text-xs">
              <SelectValue placeholder={t("autofight.annotation.selectYoloClassPlaceholder")} />
            </SelectTrigger>
            <SelectContent>
              {yoloClasses.map((cls) => (
                <SelectItem key={cls.id} value={String(cls.id)}>
                  {"#"}
                  {cls.id}
                  {" · "}
                  {cls.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="flex items-center gap-1.5">
          <Input
            value={newClassName}
            onChange={(e) => setNewClassName(e.target.value)}
            placeholder={t("autofight.annotation.newClassPlaceholder")}
            aria-label={t("autofight.annotation.newClassPlaceholder")}
            className="h-7 text-xs"
          />
          <Button
            variant="outline"
            size="sm"
            disabled={!newClassName.trim() || busyClass !== null}
            onClick={() => void handleRegisterStudent(newClassName)}
            className="h-7 px-2 text-xs"
          >
            <Plus className="size-3" aria-hidden="true" />
            <span>{t("autofight.annotation.addClassBtn")}</span>
          </Button>
        </div>
      </div>

      {/* 3. Objects & AI QA Review Tabs */}
      <Tabs defaultValue="objects" className="flex min-h-0 flex-1 flex-col p-3">
        <TabsList className="w-full">
          <TabsTrigger value="objects" className="flex-1 text-xs">
            {t("autofight.annotation.tabObjects", { count: currentBoxes.length })}
          </TabsTrigger>
          <TabsTrigger value="qa" className="flex-1 text-xs">
            {t("autofight.annotation.tabQaProposals", { count: openIssues.length })}
          </TabsTrigger>
        </TabsList>

        {/* Current Frame Objects List */}
        <TabsContent value="objects" className="min-h-0 flex-1 overflow-y-auto pt-2">
          {actionableProposals.length > 0 ? (
            <div
              data-testid="mcp-staged-proposals-banner"
              className="mb-2 space-y-1.5 rounded-lg border border-sky-500/40 bg-sky-500/10 p-2 text-xs"
            >
              <div className="flex items-center justify-between gap-1.5 font-medium text-sky-800 dark:text-sky-200">
                <span className="inline-flex items-center gap-1">
                  <Sparkles className="size-3.5 shrink-0 text-sky-500" aria-hidden="true" />
                  <span>
                    {t("autofight.annotation.batchProposalsHeading", {
                      count: actionableProposals.length,
                    })}
                  </span>
                </span>
              </div>
              {currentFrameProposals.filter(isSingleFrameProposal).map((issue) => (
                <Button
                  key={issue.id}
                  variant="default"
                  size="sm"
                  className="w-full text-xs"
                  disabled={!canReview || pendingCount > 0}
                  onClick={() => inspect(issue)}
                >
                  <ScanSearch className="size-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">
                    {t("autofight.annotation.reviewProposal")} · {issue.rule_id}
                  </span>
                </Button>
              ))}
              {pendingCount > 0 && <p>{t("autofight.annotation.calibrationLocked")}</p>}
            </div>
          ) : null}

          {currentBoxes.length === 0 ? (
            <p className="py-6 text-center text-xs text-muted-foreground">
              {t("autofight.annotation.emptyBoxesHint")}
            </p>
          ) : (
            <div className="space-y-1.5">
              {currentBoxes.map((box) => {
                const isSelected = box.id === selectedBoxId;
                const isHovered = box.id === hoveredBoxId;
                const clsInfo = classMap.get(box.cls);
                const isHpBarBox = isHpBarClassName(clsInfo?.name);
                const wPx = Math.round(box.w * frameWidth);
                const hPx = Math.round(box.h * frameHeight);
                const confPct = Math.round((box.conf ?? 1) * 100);
                return (
                  <div
                    key={box.id}
                    data-box-kind={isHpBarBox ? "hp-bar" : "character"}
                    onMouseEnter={() => hoverBox(box.id)}
                    onMouseLeave={() => hoverBox(null)}
                    onClick={() => selectBox(isSelected ? null : box.id)}
                    className={`flex cursor-pointer flex-col gap-1 rounded-lg border p-2 text-xs transition-colors ${
                      isSelected
                        ? isHpBarBox
                          ? "border-lime-500 bg-lime-500/15"
                          : "border-sky-500 bg-sky-500/10"
                        : isHovered
                          ? isHpBarBox
                            ? "border-lime-500/50 bg-lime-500/10"
                            : "border-border bg-secondary/70"
                          : isHpBarBox
                            ? "border-lime-500/35 bg-lime-500/5 hover:bg-lime-500/10"
                            : "border-border bg-background/50 hover:bg-secondary/40"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <div className="flex min-w-0 items-center gap-1.5">
                        {isHpBarBox ? (
                          <span className="shrink-0 rounded bg-lime-500/20 px-1 py-0.5 font-mono text-[10px] font-semibold text-lime-700 dark:text-lime-300">
                            {t("autofight.annotation.hpBarAnchorBadge")}
                          </span>
                        ) : null}
                        <span className="truncate font-mono text-[11px] font-semibold">
                          {"#"}
                          {box.id}
                          {" · "}
                          {clsInfo?.name ?? `#${box.cls}`}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <span className="font-mono text-[10px] text-muted-foreground">
                          {wPx}
                          {"×"}
                          {hPx}
                          {" · "}
                          {confPct}
                          {"%"}
                        </span>
                        <button
                          type="button"
                          disabled={lockedByMcp}
                          aria-label={t("autofight.annotation.deleteBoxAria")}
                          onClick={(e) => {
                            e.stopPropagation();
                            deleteBox(box.id);
                          }}
                          className="rounded p-0.5 text-muted-foreground hover:bg-destructive/15 hover:text-destructive disabled:opacity-40"
                        >
                          <Trash2 className="size-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>

                    {isSelected && !lockedByMcp ? (
                      <div onClick={(e) => e.stopPropagation()}>
                        <Select
                          value={String(box.cls)}
                          onValueChange={(val) => relabelBox(box.id, Number(val))}
                        >
                          <SelectTrigger size="sm" className="h-7 w-full text-xs">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {yoloClasses.map((cls) => (
                              <SelectItem key={cls.id} value={String(cls.id)}>
                                {"#"}
                                {cls.id}
                                {" · "}
                                {cls.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </TabsContent>

        {/* AI QA Issues & Proposal Cards */}
        <TabsContent value="qa" className="flex min-h-0 flex-1 flex-col gap-2 pt-2">
          <div className="flex items-center justify-between gap-1">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setShowResolvedIssues((v) => !v)}
              className="h-7 px-2 text-[11px]"
            >
              {showResolvedIssues
                ? t("autofight.annotation.filterOpenIssuesOnly")
                : t("autofight.annotation.showAllIssuesBtn")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={lockedByMcp || pendingCount > 0}
              onClick={() => void handleClearStaleReviews()}
              className="h-7 px-2 text-[11px]"
            >
              {t("autofight.annotation.clearStaleBtn")}
            </Button>
          </div>

          {pendingCount > 0 && (
            <p className="text-xs">{t("autofight.annotation.calibrationLocked")}</p>
          )}
          <Separator />

          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto">
            {displayedIssues.length === 0 ? (
              <p className="py-6 text-center text-xs text-muted-foreground">
                {t("autofight.annotation.noQaIssuesHint")}
              </p>
            ) : (
              displayedIssues.map((issue) => {
                const isAtFrame = frameIdx >= issue.start_frame && frameIdx <= issue.end_frame;
                return (
                  <div
                    key={issue.id}
                    className={`space-y-1.5 rounded-lg border p-2.5 text-xs ${
                      isAtFrame
                        ? "border-amber-500/60 bg-amber-500/10"
                        : "border-border bg-background/60"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <button
                        type="button"
                        onClick={() => setFrame(issue.anchor_frame ?? issue.start_frame)}
                        className="inline-flex items-center gap-1 text-left font-mono text-[11px] font-semibold hover:underline"
                      >
                        <AlertTriangle
                          className={`size-3.5 shrink-0 ${
                            issue.severity === "error" ? "text-destructive" : "text-amber-500"
                          }`}
                          aria-hidden="true"
                        />
                        <span>{issue.rule_id}</span>
                      </button>
                      <span className="font-mono text-[10px] text-muted-foreground">
                        {issue.start_frame + 1}
                        {"–"}
                        {issue.end_frame + 1}
                      </span>
                    </div>

                    <p className="text-[11px] leading-relaxed text-foreground">{issue.message}</p>

                    {issue.stale ? (
                      <span className="inline-block rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-700 dark:text-amber-300">
                        {t("autofight.annotation.staleProposalBadge")}
                      </span>
                    ) : null}

                    {issue.status === "open" ? (
                      <div className="flex items-center gap-1.5 pt-1">
                        {isSingleFrameProposal(issue) ? (
                          <Button
                            variant="default"
                            size="sm"
                            disabled={lockedByMcp || pendingCount > 0 || (isAtFrame && !canReview)}
                            onClick={() => inspect(issue)}
                            className="h-7 flex-1 text-xs"
                          >
                            <Check className="size-3.5" aria-hidden="true" />
                            <span>
                              {isAtFrame
                                ? t("autofight.annotation.reviewProposal")
                                : t("autofight.annotation.calibrationOpen")}
                            </span>
                          </Button>
                        ) : issue.proposed_patch && !issue.stale ? (
                          <span className="text-xs text-muted-foreground">
                            {t("autofight.annotation.reviewRange")}
                          </span>
                        ) : null}
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={lockedByMcp || pendingCount > 0}
                          onClick={() => void handleDismissIssue(issue)}
                          className="h-7 flex-1 text-xs"
                        >
                          <X className="size-3.5" aria-hidden="true" />
                          <span>{t("autofight.annotation.dismissProposalBtn")}</span>
                        </Button>
                      </div>
                    ) : (
                      <span className="inline-block font-mono text-[10px] text-muted-foreground">
                        {issue.status}
                      </span>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </TabsContent>
      </Tabs>
    </aside>
  );
};

export default AnnotationRightPanel;
