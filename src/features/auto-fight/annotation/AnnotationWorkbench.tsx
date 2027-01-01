import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Bot,
  Crosshair,
  Database,
  Eye,
  FastForward,
  Maximize2,
  MousePointer,
  Pause,
  Play,
  Redo2,
  Repeat,
  Rewind,
  Save,
  SkipBack,
  SkipForward,
  Sparkles,
  Square,
  Undo2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { IconTooltip } from "@/components/ui/Tooltip";
import { CalibrationQueue } from "./CalibrationQueue";
import AssistAndModelsModal from "@/features/auto-fight/annotation/assist/AssistAndModelsModal";
import { CanvasTimeline100k } from "@/features/auto-fight/annotation/canvas/CanvasTimeline100k";
import {
  CvatAnnotationCanvas,
  type CvatAnnotationCanvasHandle,
} from "@/features/auto-fight/annotation/canvas/CvatAnnotationCanvas";
import DatasetManagerView from "@/features/auto-fight/annotation/dashboard/DatasetManagerView";
import AnnotationRightPanel from "@/features/auto-fight/annotation/inspector/AnnotationRightPanel";
import {
  INITIAL_SPACE_HOLD_STATE,
  isSpaceShortcutKey,
  markSpaceHoldPanned,
  resolveAnnotationShortcutAction,
  transitionSpaceKeyDown,
  transitionSpaceKeyUp,
  type SpaceHoldState,
} from "@/features/auto-fight/annotation/perf/annotationShortcuts";
import { useHeldScrubbing } from "@/features/auto-fight/annotation/perf/useHeldScrubbing";
import type {
  CanvasTimelineLabels,
  CvatCanvasLabels,
} from "@/features/auto-fight/annotation/types";
import { useAppTranslation } from "@/shared/useAppTranslation";
import {
  canRedoAnnotation,
  canUndoAnnotation,
  hasActiveAnnotationDraft,
  useAutoFightAnnotationStore,
} from "@/store/useAutoFightAnnotationStore";
import { useAutoFightWorkbenchStore } from "@/store/useAutoFightWorkbenchStore";

export interface AnnotationWorkbenchProps {
  readonly onSwitchToWorkflows?: () => void;
}

type WorkbenchView = "dataset" | "editor";

export const AnnotationWorkbench: React.FC<AnnotationWorkbenchProps> = ({
  onSwitchToWorkflows,
}) => {
  const { t } = useAppTranslation();

  const consumeRequestedAnnotationSample = useAutoFightWorkbenchStore(
    (s) => s.consumeRequestedAnnotationSample
  );

  const sampleId = useAutoFightAnnotationStore((s) => s.sampleId);
  const frameCount = useAutoFightAnnotationStore((s) => s.frameCount);
  const frameIdx = useAutoFightAnnotationStore((s) => s.frameIdx);
  const pendingCount = useAutoFightAnnotationStore((s) => s.pendingCount);
  const canUndo = useAutoFightAnnotationStore(canUndoAnnotation);
  const canRedo = useAutoFightAnnotationStore(canRedoAnnotation);
  const drawMode = useAutoFightAnnotationStore((s) => s.drawMode);
  const repeatDraw = useAutoFightAnnotationStore((s) => s.repeatDraw);
  const outsideDim = useAutoFightAnnotationStore((s) => s.outsideDim);
  const isPlaying = useAutoFightAnnotationStore((s) => s.isPlaying);
  const writerLease = useAutoFightAnnotationStore((s) => s.writerLease);
  const dirtyLeasePrompt = useAutoFightAnnotationStore((s) => s.dirtyLeasePrompt);
  const conflictState = useAutoFightAnnotationStore((s) => s.conflictState);
  const saving = useAutoFightAnnotationStore((s) => s.saving);
  const lastError = useAutoFightAnnotationStore((s) => s.lastError);
  const sourceCounts = useAutoFightAnnotationStore((s) => s.sourceCounts);

  const refreshOverview = useAutoFightAnnotationStore((s) => s.refreshOverview);
  const refreshRemoteStatus = useAutoFightAnnotationStore((s) => s.refreshRemoteStatus);
  const openSample = useAutoFightAnnotationStore((s) => s.openSample);
  const setFrame = useAutoFightAnnotationStore((s) => s.setFrame);
  const stepFrame = useAutoFightAnnotationStore((s) => s.stepFrame);
  const jumpToNextUnverified = useAutoFightAnnotationStore((s) => s.jumpToNextUnverified);
  const jumpToNextKeyframe = useAutoFightAnnotationStore((s) => s.jumpToNextKeyframe);
  const jumpToNextIssue = useAutoFightAnnotationStore((s) => s.jumpToNextIssue);
  const setDrawMode = useAutoFightAnnotationStore((s) => s.setDrawMode);
  const setRepeatDraw = useAutoFightAnnotationStore((s) => s.setRepeatDraw);
  const setOutsideDim = useAutoFightAnnotationStore((s) => s.setOutsideDim);
  const undo = useAutoFightAnnotationStore((s) => s.undo);
  const redo = useAutoFightAnnotationStore((s) => s.redo);
  const savePending = useAutoFightAnnotationStore((s) => s.savePending);
  const toggleWriterLease = useAutoFightAnnotationStore((s) => s.toggleWriterLease);
  const saveAndEnableMcp = useAutoFightAnnotationStore((s) => s.saveAndEnableMcp);
  const discardAndEnableMcp = useAutoFightAnnotationStore((s) => s.discardAndEnableMcp);
  const dismissDirtyLeasePrompt = useAutoFightAnnotationStore((s) => s.dismissDirtyLeasePrompt);
  const dismissConflict = useAutoFightAnnotationStore((s) => s.dismissConflict);
  const reloadFromServer = useAutoFightAnnotationStore((s) => s.reloadFromServer);
  const setPlaying = useAutoFightAnnotationStore((s) => s.setPlaying);
  const togglePlayback = useAutoFightAnnotationStore((s) => s.togglePlayback);
  const connectLiveWs = useAutoFightAnnotationStore((s) => s.connectLiveWs);
  const disconnectLiveWs = useAutoFightAnnotationStore((s) => s.disconnectLiveWs);

  const [view, setView] = useState<WorkbenchView>(() => (sampleId ? "editor" : "dataset"));
  const [assistModalOpen, setAssistModalOpen] = useState(false);
  const [frameJumpInput, setFrameJumpInput] = useState("");
  const canvasRef = useRef<CvatAnnotationCanvasHandle>(null);
  const spaceHoldRef = useRef<SpaceHoldState>(INITIAL_SPACE_HOLD_STATE);

  const handleSpacePanActivity = useCallback(() => {
    spaceHoldRef.current = markSpaceHoldPanned(spaceHoldRef.current);
  }, []);

  useHeldScrubbing({
    enabled: view === "editor" && Boolean(sampleId) && !assistModalOpen,
    targetFps: 30,
  });

  // Bootstrap companion overview + ModelScope status + live WebSocket.
  useEffect(() => {
    void refreshOverview();
    void refreshRemoteStatus(false);
    connectLiveWs();
    return () => {
      disconnectLiveWs();
    };
  }, [connectLiveWs, disconnectLiveWs, refreshOverview, refreshRemoteStatus]);

  // Handle deep-link sample open requests.
  useEffect(() => {
    const requested = consumeRequestedAnnotationSample();
    if (requested) {
      void openSample(requested).then((ok) => {
        if (ok) setView("editor");
      });
    }
  }, [consumeRequestedAnnotationSample, openSample]);

  const handleOpenSampleFromDashboard = useCallback(
    async (targetSampleId: string) => {
      const ok = await openSample(targetSampleId);
      if (ok) {
        setView("editor");
      } else {
        toast.error(t("autofight.annotation.toastActionFailed"));
      }
    },
    [openSample, t]
  );

  const handleSave = useCallback(async () => {
    const outcome = await savePending();
    if (outcome.ok) {
      toast.success(t("autofight.annotation.toastSavedLabels"));
    } else {
      toast.error(t("autofight.annotation.toastActionFailed"), {
        description: outcome.message,
      });
    }
  }, [savePending, t]);

  // Unified, IME-safe CVAT & Annotation keyboard shortcut dispatcher inside editor view.
  useEffect(() => {
    if (view !== "editor" || !sampleId || assistModalOpen) return;
    const resetSpaceHold = () => {
      if (!spaceHoldRef.current.held) return;
      spaceHoldRef.current = INITIAL_SPACE_HOLD_STATE;
      canvasRef.current?.setSpacePanHeld(false);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      const store = useAutoFightAnnotationStore.getState();
      if (!store.sampleId) return;

      // Defer Space playback toggle until keyup so Space+left-drag pans cleanly without toggling playback.
      if (isSpaceShortcutKey(event)) {
        const spaceRes = transitionSpaceKeyDown(spaceHoldRef.current, event);
        spaceHoldRef.current = spaceRes.state;
        if (spaceRes.spaceHeldChanged) {
          canvasRef.current?.setSpacePanHeld(spaceRes.state.held);
        }
        if (spaceRes.consumeEvent) {
          event.preventDefault();
        }
        return;
      }

      const action = resolveAnnotationShortcutAction(event, {
        drawMode: store.drawMode,
        writerLease: store.writerLease,
        selectedBoxId: store.selectedBoxId,
        hasActiveDraft: hasActiveAnnotationDraft(store),
      });
      if (!action) return;

      event.preventDefault();
      switch (action.type) {
        case "save":
          if (!store.saving) {
            void handleSave();
          }
          break;
        case "undo":
          store.undo();
          break;
        case "redo":
          store.redo();
          break;
        case "undo_draft_point":
          store.undoDraftPoint();
          break;
        case "escape":
          if (hasActiveAnnotationDraft(store)) {
            canvasRef.current?.cancelDraft();
          } else if (store.drawMode !== "select") {
            canvasRef.current?.cancelDraft();
            store.setDrawMode("select");
          } else if (store.selectedBoxId !== null) {
            store.selectBox(null);
          }
          break;
        case "delete_selected_box":
          store.deleteSelectedBox();
          break;
        case "nudge_selected_box":
          store.nudgeSelectedBox(action.dx, action.dy);
          break;
        case "arm_draw":
          store.armDrawingShortcut();
          break;
        case "verify_frame":
          store.verifyCurrentFrame();
          break;
        case "toggle_playback":
          store.togglePlayback();
          break;
        case "jump_unverified":
          store.jumpToNextUnverified(action.direction);
          break;
        case "jump_issue":
          store.jumpToNextIssue(action.direction);
          break;
        case "fit_viewport":
          canvasRef.current?.fitViewport();
          break;
        case "apply_hp_bar":
          store.applyHpBarHotkey();
          break;
        case "apply_squad_slot":
          store.applySquadSlotHotkey(action.slotIndex);
          break;
      }
    };

    const onKeyUp = (event: KeyboardEvent) => {
      const spaceRes = transitionSpaceKeyUp(spaceHoldRef.current, event);
      if (!spaceRes.consumeEvent) return;
      spaceHoldRef.current = spaceRes.state;
      if (spaceRes.spaceHeldChanged) {
        canvasRef.current?.setSpacePanHeld(false);
      }
      event.preventDefault();
      if (spaceRes.shouldTogglePlayback) {
        const store = useAutoFightAnnotationStore.getState();
        if (store.sampleId) {
          store.togglePlayback();
        }
      }
    };

    const onVisibilityChange = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        resetSpaceHold();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", resetSpaceHold);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    return () => {
      resetSpaceHold();
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", resetSpaceHold);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
    };
  }, [assistModalOpen, handleSave, sampleId, view]);

  const canvasLabels: CvatCanvasLabels = useMemo(
    () => ({
      canvasAriaLabel: t("autofight.annotation.canvasAriaLabel"),
      emptyFrameHint: t("autofight.annotation.canvasEmptyFrameHint"),
      mcapNotCachedHint: t("autofight.annotation.canvasMcapNotCachedHint"),
      fitActionText: t("autofight.annotation.fitBtn"),
      modeSelectBadge: t("autofight.annotation.modeSelectBadge"),
      mode4PointsBadge: t("autofight.annotation.mode4PointsBadge"),
      mode2PointsBadge: t("autofight.annotation.mode2PointsBadge"),
      pointStepHint: t("autofight.annotation.pointStepHint"),
      mcpLockedBadge: t("autofight.annotation.mcpLeaseActiveBtn"),
    }),
    [t]
  );

  const timelineLabels: CanvasTimelineLabels = useMemo(
    () => ({
      timelineAriaLabel: t("autofight.annotation.timelineAriaLabel"),
      zoomResetText: t("autofight.annotation.fitBtn"),
    }),
    [t]
  );

  const lockedByMcp = writerLease === "mcp";

  return (
    <div className="auto-fight-workspace flex h-full min-h-[540px] min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card text-foreground">
      {view === "dataset" || !sampleId ? (
        <DatasetManagerView
          onOpenSample={(sid) => void handleOpenSampleFromDashboard(sid)}
          onOpenAssistModal={() => setAssistModalOpen(true)}
          onSwitchToWorkflows={onSwitchToWorkflows}
        />
      ) : (
        <>
          {/* Editor Top Command Bar */}
          <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-secondary/35 px-3 py-2">
            <div className="flex min-w-0 items-center gap-2">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setPlaying(false);
                  setView("dataset");
                }}
                className="h-8 px-2"
              >
                <ArrowLeft className="size-4" aria-hidden="true" />
                <span>{t("autofight.annotation.datasetNavBtn")}</span>
              </Button>

              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="truncate font-mono text-xs font-semibold">{sampleId}</span>
                  {pendingCount > 0 ? (
                    <span className="rounded-full bg-amber-500/20 px-2 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                      {t("autofight.annotation.dirtyFramesBadge", { count: pendingCount })}
                    </span>
                  ) : null}
                </div>
                <div className="truncate text-[11px] text-muted-foreground">
                  {t("autofight.annotation.editorProgressSummary", {
                    verified: sourceCounts.verified,
                    prelabeled: sourceCounts.prelabeled,
                    total: frameCount,
                  })}
                </div>
              </div>
            </div>

            {/* Frame Playback & Smart Jump Controls */}
            <div className="flex flex-wrap items-center gap-1">
              <IconTooltip content={t("autofight.annotation.prevKeyframeTip")}>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t("autofight.annotation.prevKeyframeTip")}
                  onClick={() => jumpToNextKeyframe(-1)}
                >
                  <Rewind className="size-3.5" aria-hidden="true" />
                </Button>
              </IconTooltip>
              <IconTooltip content={t("autofight.annotation.prevFrameTip")}>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t("autofight.annotation.prevFrameTip")}
                  onClick={() => stepFrame(-1)}
                >
                  <SkipBack className="size-3.5" aria-hidden="true" />
                </Button>
              </IconTooltip>
              <Button
                variant="secondary"
                size="icon"
                aria-label={
                  isPlaying ? t("autofight.annotation.pauseTip") : t("autofight.annotation.playTip")
                }
                onClick={togglePlayback}
              >
                {isPlaying ? (
                  <Pause className="size-3.5" aria-hidden="true" />
                ) : (
                  <Play className="size-3.5" aria-hidden="true" />
                )}
              </Button>
              <IconTooltip content={t("autofight.annotation.nextFrameTip")}>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t("autofight.annotation.nextFrameTip")}
                  onClick={() => stepFrame(1)}
                >
                  <SkipForward className="size-3.5" aria-hidden="true" />
                </Button>
              </IconTooltip>
              <IconTooltip content={t("autofight.annotation.nextKeyframeTip")}>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t("autofight.annotation.nextKeyframeTip")}
                  onClick={() => jumpToNextKeyframe(1)}
                >
                  <FastForward className="size-3.5" aria-hidden="true" />
                </Button>
              </IconTooltip>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const parsed = Number(frameJumpInput);
                  if (Number.isFinite(parsed) && parsed >= 1) {
                    setFrame(Math.min(frameCount - 1, Math.max(0, Math.floor(parsed) - 1)));
                    setFrameJumpInput("");
                  }
                }}
                className="flex items-center gap-1 px-1"
              >
                <Input
                  value={frameJumpInput}
                  onChange={(e) => setFrameJumpInput(e.target.value)}
                  placeholder={`${frameIdx + 1}`}
                  aria-label={t("autofight.annotation.jumpFrameAria")}
                  className="h-7 w-16 text-center font-mono text-xs"
                />
                <span className="font-mono text-xs text-muted-foreground">
                  {"/ "}
                  {frameCount}
                </span>
              </form>

              <Button
                variant="outline"
                size="sm"
                onClick={() => jumpToNextUnverified(1)}
                className="h-8 text-xs"
              >
                {t("autofight.annotation.nextUnverifiedBtn")}
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => jumpToNextIssue(1)}
                className="h-8 text-xs"
              >
                {t("autofight.annotation.nextIssueBtn")}
              </Button>
            </div>

            {/* Right Command Group: AI Assist, Writer Lease, Save */}
            <div className="flex flex-wrap items-center gap-1.5">
              {onSwitchToWorkflows ? (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={onSwitchToWorkflows}
                  className="h-8 text-xs"
                >
                  <Database className="size-3.5" aria-hidden="true" />
                  <span>{t("autofight.annotation.backToWorkflowsBtn")}</span>
                </Button>
              ) : null}

              <CalibrationQueue />
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setAssistModalOpen(true)}
                className="h-8 text-xs"
              >
                <Sparkles className="size-3.5 text-amber-500" aria-hidden="true" />
                <span>{t("autofight.annotation.aiAssistBtn")}</span>
              </Button>

              <IconTooltip
                content={
                  lockedByMcp
                    ? t("autofight.annotation.mcpLeaseActiveTip")
                    : t("autofight.annotation.uiLeaseTip")
                }
              >
                <button
                  type="button"
                  aria-pressed={lockedByMcp}
                  title={
                    lockedByMcp
                      ? t("autofight.annotation.mcpLeaseActiveTip")
                      : t("autofight.annotation.uiLeaseTip")
                  }
                  onClick={() => void toggleWriterLease(lockedByMcp ? "ui" : "mcp")}
                  className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors ${
                    lockedByMcp
                      ? "border-amber-500/60 bg-amber-500/15 text-amber-700 dark:text-amber-300"
                      : "border-border bg-background text-foreground hover:bg-secondary"
                  }`}
                >
                  <Bot className="size-3.5" aria-hidden="true" />
                  <span>
                    {lockedByMcp
                      ? t("autofight.annotation.mcpLeaseActiveBtn")
                      : t("autofight.annotation.uiLeaseBtn")}
                  </span>
                </button>
              </IconTooltip>

              <Button
                variant="default"
                size="sm"
                disabled={lockedByMcp || saving || pendingCount === 0}
                onClick={() => void handleSave()}
                className="h-8 text-xs"
              >
                <Save className="size-3.5" aria-hidden="true" />
                <span>
                  {pendingCount > 0
                    ? t("autofight.annotation.savePendingBtn", { count: pendingCount })
                    : t("autofight.annotation.saveBtn")}
                </span>
              </Button>
            </div>
          </header>

          {/* Dirty Draft Prompt before enabling AI MCP Lease */}
          {dirtyLeasePrompt ? (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200"
            >
              <div className="flex items-center gap-2">
                <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
                <span>{t("autofight.annotation.dirtyLeasePromptMsg")}</span>
              </div>
              <div className="flex items-center gap-1.5">
                <Button
                  variant="default"
                  size="sm"
                  onClick={() => void saveAndEnableMcp()}
                  className="h-7 text-xs"
                >
                  {t("autofight.annotation.saveAndEnableMcpBtn")}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void discardAndEnableMcp()}
                  className="h-7 text-xs"
                >
                  {t("autofight.annotation.discardAndEnableMcpBtn")}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={dismissDirtyLeasePrompt}
                  className="h-7 text-xs"
                >
                  {t("common.cancel")}
                </Button>
              </div>
            </div>
          ) : null}

          {/* 409 Revision Conflict Banner */}
          {conflictState ? (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 border-b border-destructive/40 bg-destructive/10 px-3 py-2 text-xs"
            >
              <div className="flex items-center gap-2 font-semibold text-destructive">
                <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
                <span>{t("autofight.annotation.conflictBannerTitle")}</span>
                <code className="font-mono text-[11px]">
                  {conflictState.remoteSha256.slice(0, 12)}
                </code>
              </div>
              <div className="flex items-center gap-1.5">
                <Button
                  variant="destructive"
                  size="sm"
                  onClick={() => void reloadFromServer()}
                  className="h-7 text-xs"
                >
                  {t("autofight.annotation.reloadServerBtn")}
                </Button>
                <Button variant="ghost" size="sm" onClick={dismissConflict} className="h-7 text-xs">
                  {t("common.cancel")}
                </Button>
              </div>
            </div>
          ) : null}

          {lastError ? (
            <div className="border-b border-destructive/30 bg-destructive/10 px-3 py-1.5 text-xs text-destructive">
              {lastError}
            </div>
          ) : null}

          {/* Main 3-Column Editor Workspace: Left CVAT Tool Rail | Center Canvas + 100k Timeline | Right Inspector */}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col lg:flex-row">
            {/* CVAT Left Vertical Drawing & View Toolbar */}
            <div className="flex shrink-0 flex-row items-center gap-1 border-b border-border bg-secondary/25 p-1.5 lg:w-12 lg:flex-col lg:border-r lg:border-b-0">
              <IconTooltip content={t("autofight.annotation.toolSelectTip")} side="right">
                <button
                  type="button"
                  aria-label={t("autofight.annotation.toolSelectTip")}
                  aria-pressed={drawMode === "select"}
                  onClick={() => setDrawMode("select")}
                  className={`flex size-9 items-center justify-center rounded-lg transition-colors ${
                    drawMode === "select"
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:bg-secondary hover:text-foreground"
                  }`}
                >
                  <MousePointer className="size-4" aria-hidden="true" />
                </button>
              </IconTooltip>

              <IconTooltip content={t("autofight.annotation.toolDraw4PointsTip")} side="right">
                <button
                  type="button"
                  disabled={lockedByMcp}
                  aria-label={t("autofight.annotation.toolDraw4PointsTip")}
                  aria-pressed={drawMode === "4points"}
                  onClick={() => setDrawMode("4points")}
                  className={`relative flex size-9 items-center justify-center rounded-lg transition-colors disabled:opacity-40 ${
                    drawMode === "4points"
                      ? "bg-sky-600 text-white"
                      : "text-muted-foreground hover:bg-secondary hover:text-foreground"
                  }`}
                >
                  <Crosshair className="size-4" aria-hidden="true" />
                  <span className="absolute right-0.5 bottom-0.5 font-mono text-[8px] font-bold">
                    {"4"}
                  </span>
                </button>
              </IconTooltip>

              <IconTooltip content={t("autofight.annotation.toolDraw2PointsTip")} side="right">
                <button
                  type="button"
                  disabled={lockedByMcp}
                  aria-label={t("autofight.annotation.toolDraw2PointsTip")}
                  aria-pressed={drawMode === "2points"}
                  onClick={() => setDrawMode("2points")}
                  className={`relative flex size-9 items-center justify-center rounded-lg transition-colors disabled:opacity-40 ${
                    drawMode === "2points"
                      ? "bg-sky-600 text-white"
                      : "text-muted-foreground hover:bg-secondary hover:text-foreground"
                  }`}
                >
                  <Square className="size-4" aria-hidden="true" />
                  <span className="absolute right-0.5 bottom-0.5 font-mono text-[8px] font-bold">
                    {"2"}
                  </span>
                </button>
              </IconTooltip>

              <IconTooltip content={t("autofight.annotation.toolRepeatDrawTip")} side="right">
                <button
                  type="button"
                  aria-label={t("autofight.annotation.toolRepeatDrawTip")}
                  aria-pressed={repeatDraw}
                  onClick={() => setRepeatDraw(!repeatDraw)}
                  className={`flex size-9 items-center justify-center rounded-lg transition-colors ${
                    repeatDraw
                      ? "bg-secondary text-sky-500"
                      : "text-muted-foreground hover:bg-secondary hover:text-foreground"
                  }`}
                >
                  <Repeat className="size-4" aria-hidden="true" />
                </button>
              </IconTooltip>

              <IconTooltip content={t("autofight.annotation.toolOutsideDimTip")} side="right">
                <button
                  type="button"
                  aria-label={t("autofight.annotation.toolOutsideDimTip")}
                  aria-pressed={outsideDim}
                  onClick={() => setOutsideDim(!outsideDim)}
                  className={`flex size-9 items-center justify-center rounded-lg transition-colors ${
                    outsideDim
                      ? "bg-secondary text-foreground"
                      : "text-muted-foreground hover:bg-secondary hover:text-foreground"
                  }`}
                >
                  <Eye className="size-4" aria-hidden="true" />
                </button>
              </IconTooltip>

              <IconTooltip content={t("autofight.annotation.zoomInTip")} side="right">
                <button
                  type="button"
                  aria-label={t("autofight.annotation.zoomInTip")}
                  onClick={() => canvasRef.current?.zoomIn()}
                  className="flex size-9 items-center justify-center rounded-lg text-muted-foreground hover:bg-secondary hover:text-foreground"
                >
                  <ZoomIn className="size-4" aria-hidden="true" />
                </button>
              </IconTooltip>

              <IconTooltip content={t("autofight.annotation.zoomOutTip")} side="right">
                <button
                  type="button"
                  aria-label={t("autofight.annotation.zoomOutTip")}
                  onClick={() => canvasRef.current?.zoomOut()}
                  className="flex size-9 items-center justify-center rounded-lg text-muted-foreground hover:bg-secondary hover:text-foreground"
                >
                  <ZoomOut className="size-4" aria-hidden="true" />
                </button>
              </IconTooltip>

              <IconTooltip content={t("autofight.annotation.fitBtn")} side="right">
                <button
                  type="button"
                  aria-label={t("autofight.annotation.fitBtn")}
                  onClick={() => canvasRef.current?.fitViewport()}
                  className="flex size-9 items-center justify-center rounded-lg text-muted-foreground hover:bg-secondary hover:text-foreground"
                >
                  <Maximize2 className="size-4" aria-hidden="true" />
                </button>
              </IconTooltip>

              <IconTooltip content={t("autofight.annotation.toolUndoTip")} side="right">
                <button
                  type="button"
                  data-testid="annotation-undo-btn"
                  disabled={!canUndo}
                  aria-label={t("autofight.annotation.toolUndoTip")}
                  title={t("autofight.annotation.toolUndoTip")}
                  onClick={() => undo()}
                  className="flex size-9 items-center justify-center rounded-lg text-muted-foreground hover:bg-secondary hover:text-foreground disabled:opacity-40"
                >
                  <Undo2 className="size-4" aria-hidden="true" />
                </button>
              </IconTooltip>

              <IconTooltip content={t("autofight.annotation.toolRedoTip")} side="right">
                <button
                  type="button"
                  data-testid="annotation-redo-btn"
                  disabled={!canRedo}
                  aria-label={t("autofight.annotation.toolRedoTip")}
                  title={t("autofight.annotation.toolRedoTip")}
                  onClick={() => redo()}
                  className="flex size-9 items-center justify-center rounded-lg text-muted-foreground hover:bg-secondary hover:text-foreground disabled:opacity-40"
                >
                  <Redo2 className="size-4" aria-hidden="true" />
                </button>
              </IconTooltip>
            </div>

            {/* Center CVAT Canvas + 100k Frame Canvas Timeline */}
            <div className="flex min-h-[360px] min-w-0 flex-1 flex-col bg-background">
              <div className="relative flex min-h-0 flex-1">
                <CvatAnnotationCanvas
                  ref={canvasRef}
                  className="h-full w-full flex-1"
                  labels={canvasLabels}
                  onSpacePanActivity={handleSpacePanActivity}
                />
              </div>
              <div className="border-t border-border bg-card px-2 py-1.5">
                <CanvasTimeline100k height={44} labels={timelineLabels} />
              </div>
            </div>

            {/* Right Squad Presets, Frame Status, Box Objects & AI QA Queue */}
            <AnnotationRightPanel />
          </div>
        </>
      )}

      {assistModalOpen ? (
        <AssistAndModelsModal isOpen={assistModalOpen} onClose={() => setAssistModalOpen(false)} />
      ) : null}
    </div>
  );
};

export default AnnotationWorkbench;
