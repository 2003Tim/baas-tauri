// Development-only browser E2E harness for the real AnnotationWorkbench.
// Mounts the unmodified AnnotationWorkbench with real providers, styles, i18n, and real HTTP/WS
// communication to a real baas_annotator backend (default http://127.0.0.1:8765, overridable via ?baseUrl=).
import React from "react";
import { createRoot } from "react-dom/client";

import { Toaster } from "../../src/components/ui/Sonner";
import { ThemeProvider } from "../../src/context/ThemeProvider";
import { UISettingsProvider } from "../../src/context/UISettingsProvider";
import AnnotationWorkbench from "../../src/features/auto-fight/annotation/AnnotationWorkbench";
import { initI18n } from "../../src/shared/I18nTranslator";
import { useAutoFightAnnotationStore } from "../../src/store/useAutoFightAnnotationStore";
import "../../src/styles/index.css";

if (!import.meta.env.DEV) {
  throw new Error("Annotation E2E harness requires Vite dev mode");
}

const query = new URLSearchParams(location.search);
const baseUrl = query.get("baseUrl") || "http://127.0.0.1:8765";
const lang = query.get("lang") || "zh";
const theme = query.get("theme") || "dark";

localStorage.setItem(
  "uiSettings",
  JSON.stringify({
    lang,
    theme,
    lowPerformanceMode: false,
    enableBAComet: false,
    enableBACursors: false,
  })
);
localStorage.setItem("theme", theme);
document.documentElement.dataset.themePreference = theme;

await initI18n();

// Point the real annotation store to the requested real baas_annotator server before mounting.
useAutoFightAnnotationStore.getState().setBaseUrl(baseUrl);

// Expose read-only observability handle for E2E assertions (never used to bypass real UI input).
(window as unknown as Record<string, unknown>).__BAAS_ANNOTATION_E2E__ = {
  baseUrl,
  getState: () => {
    const s = useAutoFightAnnotationStore.getState();
    return {
      baseUrl: s.baseUrl,
      daemonOnline: s.daemonOnline,
      wsConnected: s.wsConnected,
      sampleId: s.sampleId,
      frameCount: s.frameCount,
      frameIdx: s.frameIdx,
      currentEntityId: s.currentEntityId,
      hasCurrentBitmap: s.currentBitmap !== null,
      currentFrameLoaded: s.currentFrameLoaded,
      currentBoxesCount: s.currentBoxes.length,
      currentBoxes: s.currentBoxes.map((b) => ({
        id: b.id,
        cls: b.cls,
        cx: b.cx,
        cy: b.cy,
        w: b.w,
        h: b.h,
      })),
      currentLabelSource: s.currentLabelSource,
      drawMode: s.drawMode,
      activeClassId: s.activeClassId,
      selectedBoxId: s.selectedBoxId,
      outsideDim: s.outsideDim,
      repeatDraw: s.repeatDraw,
      pendingCount: s.pendingCount,
      undoDepth: s.undoStack.length,
      redoDepth: s.redoStack.length,
      isPlaying: s.isPlaying,
      isScrubbing: s.isScrubbing,
      writerLease: s.writerLease,
      saving: s.saving,
      lastError: s.lastError,
      imageWidth: s.imageWidth,
      imageHeight: s.imageHeight,
      formationRoles: s.formationRoles.map((r) => ({ name: r.name, cls_id: r.cls_id })),
      yoloClasses: s.yoloClasses.map((c) => ({ id: c.id, name: c.name })),
      openIssuesCount: (s.reviewReport?.issues ?? []).filter((i) => i.status === "open").length,
    };
  },
};

function HarnessApp() {
  return (
    <ThemeProvider>
      <UISettingsProvider>
        <div className="flex h-screen w-screen flex-col overflow-hidden bg-background p-2 text-foreground">
          <AnnotationWorkbench />
        </div>
        <Toaster />
      </UISettingsProvider>
    </ThemeProvider>
  );
}

createRoot(document.getElementById("root")!).render(<HarnessApp />);
