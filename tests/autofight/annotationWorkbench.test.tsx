import { readFileSync } from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { beforeEach, describe, expect, it } from "vitest";

import WorkspaceSwitcher from "@/components/layout/WorkspaceSwitcher";
import {
  AnnotationRightPanel,
  AnnotationWorkbench,
  AssistAndModelsModalBody,
  DatasetManagerView,
  ExportYoloModalBody,
  exportYoloDataset,
  groundSampleHpBars,
  LABEL_SOURCE,
  normalizeAssistCommitMode,
  runSampleAssist,
  STU_H_BAR_CLASS_NAME,
  STU_H_BAR_COLOR,
  trackSampleBoxes4Dof,
  type ExportYoloDatasetResponse,
  type SampleDetailResponse,
  type SampleWindowResponse,
} from "@/features/auto-fight/annotation";
import {
  applyResizeHandleDrag,
  beginCvat2Point,
  completeCvat2PointOnRelease,
  createEmpty4PointDraft,
  placeCvat4Point,
  resolveYoloClassColor,
} from "@/features/auto-fight/annotation/canvas/cvatBoxMath";
import { useAutoFightAnnotationStore } from "@/store/useAutoFightAnnotationStore";
import { useAutoFightWorkbenchStore } from "@/store/useAutoFightWorkbenchStore";

function flattenLocale(
  value: unknown,
  prefix = "",
  output: Record<string, string> = {}
): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return output;
  for (const [key, child] of Object.entries(value)) {
    if (key === "$self") {
      if (prefix) output[prefix] = String(child);
      continue;
    }
    const nextKey = prefix ? `${prefix}.${key}` : key;
    if (child && typeof child === "object" && !Array.isArray(child)) {
      flattenLocale(child, nextKey, output);
    } else {
      output[nextKey] = String(child);
    }
  }
  return output;
}

const repoRoot = process.cwd();
const enFlat = flattenLocale(
  JSON.parse(readFileSync(path.join(repoRoot, "public/locales/en.json"), "utf8"))
);
const zhFlat = flattenLocale(
  JSON.parse(readFileSync(path.join(repoRoot, "public/locales/zh.json"), "utf8"))
);

async function makeTestI18n(lng: "en" | "zh" = "en") {
  const inst = createInstance();
  await inst.init({
    lng,
    fallbackLng: "en",
    keySeparator: false,
    interpolation: { escapeValue: false },
    resources: {
      en: { translation: enFlat },
      zh: { translation: zhFlat },
    },
  });
  return inst;
}

function encodeBytesBase64(bytes: readonly number[]): string {
  return Buffer.from(Uint8Array.from(bytes)).toString("base64");
}

const SAMPLE_DETAIL_FIXTURE: SampleDetailResponse = {
  sample_id: "20261224_cn_nemu_yesod_b01_30fps",
  frame_count: 8,
  unique_png_count: 6,
  width: 1280,
  height: 720,
  target_fps: 30,
  battle_type: "normal",
  slot_count: 3,
  max_cost: 10,
  boss: "Yesod_Extreme_Mock",
  server: "CN",
  mcap_cached: true,
  formation: ["Mika", "Hoshino (Swimsuit)", "Shiroko*Terror", "Kisaki"],
  formation_roles: [
    { name: "Mika", role: "main", cls_id: 9, schaledb_id: 10059 },
    { name: "Hoshino (Swimsuit)", role: "main", cls_id: 7, schaledb_id: 10045 },
    { name: "Shiroko*Terror", role: "main", cls_id: null, schaledb_id: 10100 },
    { name: "Kisaki", role: "support", cls_id: null, schaledb_id: 20038 },
  ],
  yolo_classes: [
    { id: 7, name: "Hoshino (Swimsuit)" },
    { id: 9, name: "Mika" },
    { id: 12, name: "stu_h_bar" },
  ],
  labels_sha256: "a".repeat(64),
  review_sha256: "b".repeat(64),
  writer_lease: "ui",
  timeline: {
    encoding: "u8_b64",
    label_source_b64: encodeBytesBase64([2, 2, 1, 1, 0, 0, 3, 0]),
    box_count_b64: encodeBytesBase64([2, 2, 1, 1, 0, 0, 0, 0]),
    ref_frame_rle: [
      [0, 2, 0],
      [2, 2, 1],
      [4, 1, 2],
      [5, 1, 3],
      [6, 1, 4],
      [7, 1, 5],
    ],
  },
};

const SAMPLE_WINDOW_FIXTURE: SampleWindowResponse = {
  sample_id: SAMPLE_DETAIL_FIXTURE.sample_id,
  start: 0,
  end: 8,
  labels_sha256: "a".repeat(64),
  frames: [
    {
      f: 0,
      e: 0,
      s: LABEL_SOURCE.HUMAN_VERIFIED,
      m: 0x10,
      boxes: [
        { id: 1, cls: 9, cx: 0.35, cy: 0.52, w: 0.065, h: 0.17, conf: 1.0 },
        { id: 2, cls: 7, cx: 0.55, cy: 0.48, w: 0.07, h: 0.18, conf: 0.94 },
      ],
    },
  ],
};

const INITIAL_WORKBENCH_SNAPSHOT = { ...useAutoFightWorkbenchStore.getInitialState() };
const INITIAL_ANNOTATION_SNAPSHOT = { ...useAutoFightAnnotationStore.getInitialState() };

function syncZustandSsrSnapshot() {
  Object.assign(
    useAutoFightWorkbenchStore.getInitialState() as unknown as Record<string, unknown>,
    useAutoFightWorkbenchStore.getState()
  );
  Object.assign(
    useAutoFightAnnotationStore.getInitialState() as unknown as Record<string, unknown>,
    useAutoFightAnnotationStore.getState()
  );
}

describe("AnnotationWorkbench, DatasetManagerView, WorkspaceSwitcher & 7-Locale i18n", () => {
  beforeEach(() => {
    Object.assign(
      useAutoFightWorkbenchStore.getInitialState() as unknown as Record<string, unknown>,
      INITIAL_WORKBENCH_SNAPSHOT
    );
    Object.assign(
      useAutoFightAnnotationStore.getInitialState() as unknown as Record<string, unknown>,
      INITIAL_ANNOTATION_SNAPSHOT
    );
    useAutoFightAnnotationStore.getState().resetStore();
    useAutoFightWorkbenchStore.setState({
      raidSubMode: "workflow",
      requestedWorkflowSlug: null,
      requestedAnnotationSampleId: null,
    });
    syncZustandSsrSnapshot();
  });

  it("switches raidSubMode and consumes deep-linked annotation sample IDs once", () => {
    const wb = useAutoFightWorkbenchStore.getState();
    expect(wb.raidSubMode).toBe("workflow");

    wb.requestOpenAnnotationSample("20261224_cn_nemu_yesod_b01_30fps");
    expect(useAutoFightWorkbenchStore.getState().raidSubMode).toBe("annotation");
    expect(wb.consumeRequestedAnnotationSample()).toBe("20261224_cn_nemu_yesod_b01_30fps");
    expect(wb.consumeRequestedAnnotationSample()).toBeNull();

    wb.requestOpenWorkflow("hovercraft_insane_demo");
    expect(useAutoFightWorkbenchStore.getState().raidSubMode).toBe("workflow");
    expect(wb.consumeRequestedWorkflow()).toBe("hovercraft_insane_demo");
  });

  it("renders WorkspaceSwitcher label for BAAS, BAAS Raid, and BAAS Dataset sub-modes", async () => {
    const i18nZh = await makeTestI18n("zh");

    const htmlBaas = renderToStaticMarkup(
      <I18nextProvider i18n={i18nZh}>
        <WorkspaceSwitcher activeWorkspace="baas" />
      </I18nextProvider>
    );
    expect(htmlBaas).toContain("BAAS");

    useAutoFightWorkbenchStore.getState().setRaidSubMode("annotation");
    syncZustandSsrSnapshot();
    const htmlDataset = renderToStaticMarkup(
      <I18nextProvider i18n={i18nZh}>
        <WorkspaceSwitcher activeWorkspace="raid" />
      </I18nextProvider>
    );
    expect(htmlDataset).toContain("BAAS 数据集标注");
    expect(htmlDataset).toContain('data-raid-submode="annotation"');
  });

  it("renders DatasetManagerView KPIs, ModelScope repo status, sessions, and live pull progress", async () => {
    const i18nEn = await makeTestI18n("en");
    useAutoFightAnnotationStore.setState({
      daemonOnline: true,
      wsConnected: true,
      overview: {
        battle_root: "D:\\github\\datasets\\baas_autofight_v2",
        disk: {
          cache_bytes: 4 * 1024 * 1024 * 1024,
          free_bytes: 120 * 1024 * 1024 * 1024,
          evictable_bytes: 1024 * 1024 * 1024,
          evictable_count: 2,
        },
        yolo_classes: SAMPLE_DETAIL_FIXTURE.yolo_classes,
        samples: [
          {
            sample_id: SAMPLE_DETAIL_FIXTURE.sample_id,
            battle_type: "normal",
            boss: "Yesod_Extreme_Mock",
            frame_count: 958,
            unique_png_count: 954,
            formation: ["Mika", "Shiroko*Terror"],
            unregistered_formation_members: ["Shiroko*Terror"],
            mcap_cached: true,
            mcap_size_mb: 812,
            verified_frames: 240,
            prelabeled_frames: 500,
            box_count: 2912,
            open_issues_count: 3,
            synced_with_remote: true,
          },
        ],
        class_stats: [
          { cls_id: 9, name: "Mika", registered: true, verified_boxes: 410 },
          { cls_id: null, name: "Shiroko*Terror", registered: false, verified_boxes: 0 },
        ],
        mode_stats: [
          {
            server: "CN",
            battle_type: "normal",
            sample_count: 11,
            frame_count: 11294,
            verified_frames: 741,
            total_boxes: 2912,
          },
        ],
      },
      remoteStatus: {
        repo_id: "Pur1fy/BAAS-Dataset",
        revision: "master",
        connected: true,
        token_configured: true,
        synced_at: "2026-12-25T01:00:00Z",
        samples: [],
        class_stats: [],
        mode_stats: [],
      },
      pullProgressBySample: {
        [SAMPLE_DETAIL_FIXTURE.sample_id]: {
          sample_id: SAMPLE_DETAIL_FIXTURE.sample_id,
          downloaded_bytes: 200 * 1024 * 1024,
          total_bytes: 800 * 1024 * 1024,
          speed_bps: 6.4 * 1024 * 1024,
          status: "downloading",
        },
      },
    });

    syncZustandSsrSnapshot();
    const html = renderToStaticMarkup(
      <I18nextProvider i18n={i18nEn}>
        <DatasetManagerView onOpenSample={() => undefined} onOpenAssistModal={() => undefined} />
      </I18nextProvider>
    );

    expect(html).toContain("Pur1fy/BAAS-Dataset@master");
    expect(html).toContain("Export YOLO Dataset");
    expect(html).toContain("Pull 161KB Skeleton");
    expect(html).toContain("Push Labels to ModelScope");
    expect(html).toContain("Evict 2 Synced MCAPs");
    expect(html).toContain("20261224_cn_nemu_yesod_b01_30fps");
    expect(html).toContain("Shiroko*Terror");
    expect(html).toContain("200.0 / 800.0 MB (6.4 MB/s)");
    expect(html).not.toContain("autofight.annotation.");
  });

  it("renders AnnotationWorkbench editor toolbar, CVAT 4-point tools, squad presets, dirty save counter, and conflict banners", async () => {
    const i18nEn = await makeTestI18n("en");
    const store = useAutoFightAnnotationStore.getState();
    store.hydrateSampleDirectly(SAMPLE_DETAIL_FIXTURE, 0);
    store.hydrateWindowDirectly(SAMPLE_WINDOW_FIXTURE);

    // Add a new bounding box on frame 0 so pendingCount increments.
    const mut = store.addBoxFromPixels({ x1: 120, y1: 200, x2: 210, y2: 330 }, 9);
    expect(mut.ok).toBe(true);
    expect(useAutoFightAnnotationStore.getState().pendingCount).toBeGreaterThan(0);

    useAutoFightAnnotationStore.setState({
      dirtyLeasePrompt: true,
      conflictState: {
        sampleId: SAMPLE_DETAIL_FIXTURE.sample_id,
        expectedSha256: "a".repeat(64),
        remoteSha256: "deadbeefcafe1234" + "0".repeat(48),
        message: "REVISION_CONFLICT",
      },
      reviewReport: {
        sample_id: SAMPLE_DETAIL_FIXTURE.sample_id,
        issues: [
          {
            id: "qa-001",
            rule_id: "QA-01_OUT_OF_FORMATION",
            severity: "error",
            status: "open",
            start_frame: 0,
            end_frame: 3,
            anchor_frame: 0,
            message: "Out-of-formation class detected",
            proposed_patch: null,
          },
        ],
      },
    });

    syncZustandSsrSnapshot();
    const html = renderToStaticMarkup(
      <I18nextProvider i18n={i18nEn}>
        <AnnotationWorkbench onSwitchToWorkflows={() => undefined} />
      </I18nextProvider>
    );

    expect(html).toContain("20261224_cn_nemu_yesod_b01_30fps");
    expect(html).toContain("Human UI Lease");
    expect(html).toContain("Save &amp; Enable AI MCP");
    expect(html).toContain("deadbeefcafe");
    expect(html).toContain("Formation Squad (1–9)");
    expect(html).toContain("Mika");
    expect(html).toContain("Shiroko*Terror");
    expect(html).toContain("Kisaki");
    expect(html).toContain("Boxes (3)");
    expect(html).toContain("AI QA (1)");
    expect(html).not.toContain("autofight.annotation.");

    const rightPanelZh = renderToStaticMarkup(
      <I18nextProvider i18n={await makeTestI18n("zh")}>
        <AnnotationRightPanel />
      </I18nextProvider>
    );
    expect(rightPanelZh).toContain("本场配队快捷栏 (1–9)");
    expect(rightPanelZh).toContain("人工已核验");
    expect(rightPanelZh).toContain("主战");
    expect(rightPanelZh).toContain("支援");
  });

  it("calls POST /api/v1/export/yolo with BAAS YOLO Dataset Rule defaults and renders compact 0..K-1 manifest report", async () => {
    let capturedUrl = "";
    let capturedBody: Record<string, unknown> = {};

    const mockFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          ok: true,
          output_dir: "D:/tmp/yolo_export_compact",
          data_yaml: "D:/tmp/yolo_export_compact/data.yaml",
          export_manifest_path: "D:/tmp/yolo_export_compact/export_manifest.json",
          min_boxes: 50,
          min_frames: 0,
          excluded_box_policy: "drop_frame",
          included_classes: [
            { train_id: 0, global_id: 0, name: "Aris (Maid)", boxes: 184, frames: 180 },
            { train_id: 1, global_id: 9, name: "Mika", boxes: 410, frames: 398 },
          ],
          excluded_classes: [
            { global_id: 10, name: "Kayoko (New Year)", boxes: 0, frames: 0 },
            { global_id: 12, name: "stu_h_bar", boxes: 0, frames: 0 },
            { global_id: 17, name: "Shiroko*Terror", boxes: 12, frames: 12 },
          ],
          exported_train_frames: 618,
          exported_val_frames: 109,
          exported_boxes: 2890,
          exported_negative_frames: 1,
          dropped_contaminated_frames: 14,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    const exportRes: ExportYoloDatasetResponse = await exportYoloDataset(
      { output_dir: "D:/tmp/yolo_export_compact" },
      { baseUrl: "http://127.0.0.1:8765", fetchImpl: mockFetch }
    );

    expect(capturedUrl).toBe("http://127.0.0.1:8765/api/v1/export/yolo");
    expect(capturedBody).toEqual({
      output_dir: "D:/tmp/yolo_export_compact",
      min_boxes: 50,
      min_frames: 0,
      val_ratio: 0.15,
      only_verified: true,
      excluded_box_policy: "drop_frame",
    });
    expect(exportRes.included_classes.map((c) => [c.train_id, c.global_id, c.name])).toEqual([
      [0, 0, "Aris (Maid)"],
      [1, 9, "Mika"],
    ]);
    expect(exportRes.excluded_classes).toHaveLength(3);
    expect(exportRes.dropped_contaminated_frames).toBe(14);
    expect(exportRes.exported_negative_frames).toBe(1);
    expect(exportRes.export_manifest_path).toBe("D:/tmp/yolo_export_compact/export_manifest.json");

    const modalHtmlZh = renderToStaticMarkup(
      <I18nextProvider i18n={await makeTestI18n("zh")}>
        <ExportYoloModalBody
          daemonOnline={true}
          busy={false}
          outputDir="D:/tmp/yolo_export_compact"
          minBoxes={50}
          minFrames={0}
          valRatio="0.15"
          policy="drop_frame"
          result={exportRes}
          onChangeOutputDir={() => undefined}
          onChangeMinBoxes={() => undefined}
          onChangeMinFrames={() => undefined}
          onChangeValRatio={() => undefined}
          onChangePolicy={() => undefined}
          onRunExport={() => undefined}
          onClose={() => undefined}
        />
      </I18nextProvider>
    );

    expect(modalHtmlZh).toContain("D:/tmp/yolo_export_compact/export_manifest.json");
    expect(modalHtmlZh).toContain("已拦截防污染帧：14");
    expect(modalHtmlZh).toContain("纯 0 框负样本：1");
    expect(modalHtmlZh).toContain("Aris (Maid)");
    expect(modalHtmlZh).toContain("Kayoko (New Year)");
    expect(modalHtmlZh).toContain("Shiroko*Terror");
    expect(modalHtmlZh).not.toContain("autofight.annotation.");
  });

  it("maintains 100% key and placeholder parity across all 7 locale files", () => {
    const locales = ["en", "zh", "ja", "ko", "de", "fr", "ru"] as const;
    const catalogs = Object.fromEntries(
      locales.map((lang) => [
        lang,
        flattenLocale(
          JSON.parse(readFileSync(path.join(repoRoot, `public/locales/${lang}.json`), "utf8"))
        ),
      ])
    );
    const annotKeys = Object.keys(catalogs.en).filter((k) => k.startsWith("autofight.annotation."));
    expect(annotKeys.length).toBeGreaterThanOrEqual(150);

    const extractPlaceholders = (s: string) =>
      [...new Set([...s.matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)].map((m) => m[1]))].sort();

    for (const key of annotKeys) {
      const enVars = extractPlaceholders(catalogs.en[key]!);
      for (const lang of locales) {
        const val = catalogs[lang]![key];
        expect(val, `${lang} missing ${key}`).toBeTruthy();
        expect(val).not.toBe(key);
        expect(extractPlaceholders(val!), `${lang}.${key} placeholder mismatch`).toEqual(enVars);
      }
    }
  });

  it("renders #12 stu_h_bar pinned pill + [H] hotkey badge, distinct hp-bar box styling, and Skip Frame vs 0-Box Negative occlusion hints", async () => {
    const store = useAutoFightAnnotationStore.getState();
    store.hydrateSampleDirectly(SAMPLE_DETAIL_FIXTURE, 0);
    store.hydrateWindowDirectly(SAMPLE_WINDOW_FIXTURE);

    // Hotkey H selects #12 (stu_h_bar) when no box is selected.
    const selectRes = store.applyHpBarHotkey();
    expect(selectRes).toEqual({ ok: true, selectedClassId: 12 });
    expect(useAutoFightAnnotationStore.getState().activeClassId).toBe(12);

    // Add a thin 62x5 px allied HP bar box on 1280x720 frame 0.
    const addHpBar = store.addBoxFromPixels({ x1: 580, y1: 312, x2: 642, y2: 317 }, 12);
    expect(addHpBar.ok).toBe(true);

    syncZustandSsrSnapshot();
    const panelEn = renderToStaticMarkup(
      <I18nextProvider i18n={await makeTestI18n("en")}>
        <AnnotationRightPanel />
      </I18nextProvider>
    );
    expect(panelEn).toContain('data-testid="stu-hbar-quick-pill"');
    expect(panelEn).toContain('aria-pressed="true"');
    expect(panelEn).toContain(">H</kbd>");
    expect(panelEn).toContain("stu_h_bar (Allied HP Bar)");
    expect(panelEn).toContain("HP Anchor");
    expect(panelEn).toContain("#12");
    expect(panelEn).toContain("[left..right white rim]");
    expect(panelEn).toContain('data-box-kind="hp-bar"');
    expect(panelEn).toContain("62×5 · 100%");
    expect(panelEn).toContain("NO_HUD_ANIM");
    expect(panelEn).toContain("HUMAN_SKIP (3)");
    expect(panelEn).not.toContain("autofight.annotation.");

    // Jump to empty frame 4 to verify 0-box smoke occlusion vs EX cut-in emptyBoxesHint in zh.
    store.setFrame(4);
    syncZustandSsrSnapshot();
    const panelZhEmpty = renderToStaticMarkup(
      <I18nextProvider i18n={await makeTestI18n("zh")}>
        <AnnotationRightPanel />
      </I18nextProvider>
    );
    expect(panelZhEmpty).toContain("stu_h_bar（友方血条外框）");
    expect(panelZhEmpty).toContain("血条锚点");
    expect(panelZhEmpty).toContain("[左白边..右白边]");
    expect(panelZhEmpty).toContain("100% 浓烟遮挡帧请仅标可见 stu_h_bar 或点“跳过本帧”");
    expect(panelZhEmpty).toContain("0 框负样本仅限无角色且无血条的 EX 动画/转场");
    expect(panelZhEmpty).not.toContain("autofight.annotation.");
  });

  it("applies [H] shortcut to relabel selected box to stu_h_bar (#12) and guards MCP lease / missing class", () => {
    const store = useAutoFightAnnotationStore.getState();
    store.hydrateSampleDirectly(SAMPLE_DETAIL_FIXTURE, 0);
    store.hydrateWindowDirectly(SAMPLE_WINDOW_FIXTURE);

    // Select box #1 (initially cls 9 Mika) and press H -> relabels box #1 to cls 12 stu_h_bar.
    store.selectBox(1);
    const relabelRes = store.applyHpBarHotkey();
    expect(relabelRes.ok).toBe(true);
    expect(useAutoFightAnnotationStore.getState().activeClassId).toBe(12);
    const frame0Boxes = useAutoFightAnnotationStore.getState().currentBoxes;
    expect(frame0Boxes.find((b) => b.id === 1)?.cls).toBe(12);

    // When locked by MCP writer lease, relabeling via H is blocked with MCP_LEASE_ACTIVE.
    useAutoFightAnnotationStore.setState({ writerLease: "mcp", activeClassId: 9 });
    store.selectBox(2);
    expect(store.applyHpBarHotkey()).toEqual({ ok: false, reason: "MCP_LEASE_ACTIVE" });
    expect(useAutoFightAnnotationStore.getState().currentBoxes.find((b) => b.id === 2)?.cls).toBe(
      7
    );

    // When stu_h_bar is absent from yoloClasses, returns CLASS_NOT_FOUND cleanly.
    useAutoFightAnnotationStore.setState({
      writerLease: "ui",
      selectedBoxId: null,
      yoloClasses: [{ id: 9, name: "Mika" }],
      sampleDetail: {
        ...SAMPLE_DETAIL_FIXTURE,
        yolo_classes: [{ id: 9, name: "Mika" }],
      },
    });
    expect(store.applyHpBarHotkey()).toEqual({ ok: false, reason: "CLASS_NOT_FOUND" });
  });

  it("accepts thin 45-72x3-7px HP-bar boxes in 4-point, 2-point, resize & store while rejecting 0-1px accidental clicks", () => {
    // Distinct lime styling for stu_h_bar (#12) instead of cyan #22d3ee ghost collision.
    expect(resolveYoloClassColor(12, { name: STU_H_BAR_CLASS_NAME })).toBe(STU_H_BAR_COLOR);
    expect(STU_H_BAR_COLOR).not.toBe("#22d3ee");

    // 1. CVAT 4-point drawing of a thin 58x4 px allied HP bar at 1280x720 succeeds.
    let draft4 = createEmpty4PointDraft();
    const pts = [
      { x: 520, y: 292 }, // left white rim
      { x: 578, y: 292 }, // right white rim (w = 58 px)
      { x: 548, y: 290 }, // top border
      { x: 548, y: 294 }, // bottom border (h = 4 px)
    ];
    let last4 = placeCvat4Point(draft4, pts[0]!, 1280, 720);
    draft4 = last4.draft;
    last4 = placeCvat4Point(draft4, pts[1]!, 1280, 720);
    draft4 = last4.draft;
    last4 = placeCvat4Point(draft4, pts[2]!, 1280, 720);
    draft4 = last4.draft;
    last4 = placeCvat4Point(draft4, pts[3]!, 1280, 720);
    expect(last4.status).toBe("finalized");
    if (last4.status === "finalized") {
      expect(last4.rect).toEqual({ x1: 520, y1: 290, x2: 578, y2: 294 });
    }

    // Accidental 1x1 px 4-point click cluster is rejected as degenerate.
    let deg4 = createEmpty4PointDraft();
    for (const p of [
      { x: 300, y: 300 },
      { x: 301, y: 300 },
      { x: 300, y: 301 },
    ]) {
      deg4 = placeCvat4Point(deg4, p, 1280, 720).draft;
    }
    const deg4Out = placeCvat4Point(deg4, { x: 301, y: 301 }, 1280, 720);
    expect(deg4Out.status).toBe("rejected_degenerate");

    // 2. CVAT 2-point drag of a thin 48x3 px HP bar finalizes, whereas a 50x1 px line is rejected.
    const draft2Thin = beginCvat2Point({ x: 400, y: 260 }, 1280, 720);
    const out2Thin = completeCvat2PointOnRelease(draft2Thin, { x: 448, y: 263 }, 1280, 720);
    expect(out2Thin.status).toBe("finalized");

    const draft2OnePx = beginCvat2Point({ x: 400, y: 260 }, 1280, 720);
    const out2OnePx = completeCvat2PointOnRelease(draft2OnePx, { x: 450, y: 261 }, 1280, 720);
    expect(out2OnePx.status).toBe("rejected_degenerate");

    // 3. Resize handle allows tightening an HP bar height down to 3-5 px (clamping <2 px to 2 px).
    const resized5px = applyResizeHandleDrag(
      { x1: 500, y1: 300, x2: 564, y2: 312 },
      "s",
      { x: 532, y: 305 },
      1280,
      720
    );
    expect(resized5px).toEqual({ x1: 500, y1: 300, x2: 564, y2: 305 });

    const clampedMinH = applyResizeHandleDrag(
      { x1: 500, y1: 300, x2: 564, y2: 305 },
      "s",
      { x: 532, y: 300.5 },
      1280,
      720
    );
    expect(clampedMinH.y2 - clampedMinH.y1).toBe(2);

    // 4. Store addBoxFromPixels / updateBoxFromPixels accepts 64x5 px HP bars and rejects 0-1 px clicks.
    const store = useAutoFightAnnotationStore.getState();
    store.hydrateSampleDirectly(SAMPLE_DETAIL_FIXTURE, 0);
    store.hydrateWindowDirectly(SAMPLE_WINDOW_FIXTURE);

    expect(store.addBoxFromPixels({ x1: 100, y1: 100, x2: 101, y2: 101 }, 12)).toEqual({
      ok: false,
      reason: "INVALID_BOX",
    });
    expect(store.addBoxFromPixels({ x1: 500, y1: 280, x2: 564, y2: 285 }, 12).ok).toBe(true);
    const addedId = useAutoFightAnnotationStore.getState().currentBoxes.at(-1)!.id;
    expect(store.updateBoxFromPixels(addedId, { x1: 500, y1: 280, x2: 564, y2: 280.5 })).toEqual({
      ok: false,
      reason: "INVALID_BOX",
    });
    expect(store.updateBoxFromPixels(addedId, { x1: 500, y1: 280, x2: 564, y2: 284 }).ok).toBe(
      true
    );
  });

  it("renders AssistAndModelsModalBody ground_hp_bars & smoke-only 4-DoF tracking presets and posts canonical assist payloads", async () => {
    const store = useAutoFightAnnotationStore.getState();
    store.hydrateSampleDirectly(SAMPLE_DETAIL_FIXTURE, 2);
    useAutoFightAnnotationStore.setState({ daemonOnline: true });
    syncZustandSsrSnapshot();

    const hpTabEn = renderToStaticMarkup(
      <I18nextProvider i18n={await makeTestI18n("en")}>
        <AssistAndModelsModalBody isOpen={true} initialTab="hpbar" />
      </I18nextProvider>
    );
    expect(hpTabEn).toContain("MCP: 127.0.0.1:8765/mcp");
    expect(hpTabEn).toContain("HP-Bar Snap (stu_h_bar)");
    expect(hpTabEn).toContain('data-testid="run-ground-hp-bars-btn"');
    expect(hpTabEn).toContain('data-testid="run-backfill-hp-bars-proposals-btn"');
    expect(hpTabEn).toContain('data-testid="run-ground-current-hp-bars-btn"');
    expect(hpTabEn).toContain("ground_hp_bars");
    expect(hpTabEn).toContain('data-testid="run-joint-prelabel"');
    expect(hpTabEn).toContain("stage_proposals");
    expect(hpTabEn).not.toContain("autofight.annotation.");

    const trackerTabZh = renderToStaticMarkup(
      <I18nextProvider i18n={await makeTestI18n("zh")}>
        <AssistAndModelsModalBody isOpen={true} initialTab="tracker" />
      </I18nextProvider>
    );
    expect(trackerTabZh).toContain("血条补标 (stu_h_bar)");
    expect(trackerTabZh).toContain('data-testid="run-4dof-hpbar-smoke-btn"');
    expect(trackerTabZh).toContain("only_classes=[&#x27;stu_h_bar&#x27;]");
    expect(trackerTabZh).toContain("仅追踪 stu_h_bar 穿过浓烟");
    expect(trackerTabZh).not.toContain("autofight.annotation.");

    // Verify commit_mode alias normalization and typed client calls for ground_hp_bars & track_boxes_4dof.
    expect(normalizeAssistCommitMode("write_prelabel")).toBe("apply_prelabel");
    expect(normalizeAssistCommitMode("stage_review_issues")).toBe("stage_proposals");
    expect(normalizeAssistCommitMode("preview")).toBe("preview");

    const calls: { url: string; body: Record<string, unknown> }[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      calls.push({ url, body });
      return new Response(
        JSON.stringify({
          sample_id: SAMPLE_DETAIL_FIXTURE.sample_id,
          task: String(body.task ?? ""),
          status: "ok",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    await groundSampleHpBars(
      SAMPLE_DETAIL_FIXTURE.sample_id,
      { frame_range: [0, 740], stride: 1, commit_mode: "stage_proposals" },
      { baseUrl: "http://127.0.0.1:8765", fetchImpl: mockFetch }
    );
    await trackSampleBoxes4Dof(
      SAMPLE_DETAIL_FIXTURE.sample_id,
      { frame_range: [25, 55], only_classes: ["stu_h_bar"], commit_mode: "apply_prelabel" },
      { baseUrl: "http://127.0.0.1:8765", fetchImpl: mockFetch }
    );
    await runSampleAssist(
      SAMPLE_DETAIL_FIXTURE.sample_id,
      { task: "onnx_prelabel", params: { commit_mode: "write_prelabel" } },
      { baseUrl: "http://127.0.0.1:8765", fetchImpl: mockFetch }
    );

    expect(calls).toEqual([
      {
        url: `http://127.0.0.1:8765/api/v1/samples/${SAMPLE_DETAIL_FIXTURE.sample_id}/assist`,
        body: {
          task: "ground_hp_bars",
          params: { frame_range: [0, 740], stride: 1, commit_mode: "stage_proposals" },
        },
      },
      {
        url: `http://127.0.0.1:8765/api/v1/samples/${SAMPLE_DETAIL_FIXTURE.sample_id}/assist`,
        body: {
          task: "track_boxes_4dof",
          params: {
            frame_range: [25, 55],
            only_classes: ["stu_h_bar"],
            commit_mode: "apply_prelabel",
          },
        },
      },
      {
        url: `http://127.0.0.1:8765/api/v1/samples/${SAMPLE_DETAIL_FIXTURE.sample_id}/assist`,
        body: {
          task: "onnx_prelabel",
          params: { commit_mode: "apply_prelabel" },
        },
      },
    ]);
  });

  it("requires both checks, current pixels and a fresh token before accepting a single-frame proposal", async () => {
    const store = useAutoFightAnnotationStore.getState();
    store.hydrateSampleDirectly(SAMPLE_DETAIL_FIXTURE, 0);
    store.hydrateWindowDirectly(SAMPLE_WINDOW_FIXTURE);

    useAutoFightAnnotationStore.setState({
      reviewSha256: "b".repeat(64),
      reviewReport: {
        sample_id: SAMPLE_DETAIL_FIXTURE.sample_id,
        review_sha256: "b".repeat(64),
        issues: [
          {
            id: "hp-prop-f0",
            rule_id: "ASSIST_HP_BAR_GROUNDING",
            severity: "info",
            status: "open",
            start_frame: 0,
            end_frame: 0,
            anchor_frame: 0,
            message: "Snapped stu_h_bar outer border on frame 0",
            proposed_patch: {
              op: "upsert_box",
              frame_idx: 0,
              box: { cls_id: 12, cls_name: "stu_h_bar", cx: 0.35, cy: 0.41, w: 0.048, h: 0.008 },
            },
            proposed_boxes: [
              { cls_id: 12, cls_name: "stu_h_bar", cx: 0.35, cy: 0.41, w: 0.048, h: 0.008 },
            ],
            stale: false,
          },
          {
            id: "hp-prop-f3",
            rule_id: "ASSIST_HP_BAR_GROUNDING",
            severity: "info",
            status: "open",
            start_frame: 3,
            end_frame: 3,
            anchor_frame: 3,
            message: "Snapped stu_h_bar outer border on frame 3",
            proposed_patch: {
              op: "replace_frame_boxes",
              frame_idx: 3,
              boxes: [
                { cls_id: 9, cls_name: "Mika", cx: 0.36, cy: 0.52, w: 0.065, h: 0.17 },
                { cls_id: 12, cls_name: "stu_h_bar", cx: 0.36, cy: 0.41, w: 0.048, h: 0.008 },
              ],
            },
            stale: false,
          },
          {
            id: "char-prop-f5",
            rule_id: "ASSIST_ONNX_PROPOSAL",
            severity: "info",
            status: "open",
            start_frame: 5,
            end_frame: 5,
            anchor_frame: 5,
            message: "Pre-labeled Mika on frame 5",
            proposed_patch: {
              op: "upsert_box",
              frame_idx: 5,
              box: { cls_id: 9, cls_name: "Mika", cx: 0.4, cy: 0.53, w: 0.065, h: 0.17 },
            },
            stale: false,
          },
          {
            id: "qa-alert-nopatch",
            rule_id: "QA-01_OUT_OF_FORMATION",
            severity: "error",
            status: "open",
            start_frame: 0,
            end_frame: 2,
            anchor_frame: 0,
            message: "Diagnostic QA alert without auto-patch",
            proposed_patch: null,
            stale: false,
          },
          {
            id: "stale-prop-f2",
            rule_id: "ASSIST_HP_BAR_GROUNDING",
            severity: "info",
            status: "open",
            start_frame: 2,
            end_frame: 2,
            anchor_frame: 2,
            message: "Stale proposal should be ignored by batch accept",
            proposed_patch: {
              op: "upsert_box",
              frame_idx: 2,
              box: { cls_id: 12, cls_name: "stu_h_bar", cx: 0.5, cy: 0.4, w: 0.048, h: 0.008 },
            },
            stale: true,
          },
        ],
      },
    });

    syncZustandSsrSnapshot();
    const wbEn = renderToStaticMarkup(
      <I18nextProvider i18n={await makeTestI18n("en")}>
        <AnnotationWorkbench onSwitchToWorkflows={() => undefined} />
      </I18nextProvider>
    );
    expect(wbEn).toContain("http://127.0.0.1:8765/mcp");
    expect(wbEn).toContain("skip_and_propose / stage_proposals");
    expect(wbEn).toContain('data-testid="mcp-staged-proposals-banner"');
    expect(wbEn).toContain("Staged AI / MCP Proposals (3)");
    expect(wbEn).not.toContain("batch-accept");
    expect(wbEn).toContain("Compare box edges");
    expect(wbEn).not.toContain("autofight.annotation.");
    // No bitmap or a prior frame's bitmap can grant approval.
    expect(store.openFrameReview("hp-prop-f0")).toBe(false);
    expect(store.verifyCurrentFrame()).toBe(false);
    expect(store.markCurrentFrameNegative()).toBe(false);
    store.setFrame(3);
    expect(useAutoFightAnnotationStore.getState().currentBitmap).toBeNull();
    store.hydrateWindowDirectly({
      ...SAMPLE_WINDOW_FIXTURE,
      frames: [
        { f: 3, e: 1, s: 1, m: 16, boxes: SAMPLE_WINDOW_FIXTURE.frames[0]!.boxes.slice(0, 1) },
      ],
    });
    useAutoFightAnnotationStore.setState({ currentBitmap: { width: 1280, height: 720 } });
    expect(store.openFrameReview("stale-prop-f2")).toBe(false);
    expect(store.openFrameReview("hp-prop-f3")).toBe(true);
    const review = useAutoFightAnnotationStore.getState().frameReview!;
    expect(review.boxes).toHaveLength(2);
    const calls: Record<string, unknown>[] = [];
    store.setApiOptions({
      fetchImpl: (async (url, init) => {
        if (init?.method === "POST") {
          expect(String(url)).toContain("/review");
          const payload = JSON.parse(String(init.body));
          calls.push(payload);
          return Response.json({
            review_sha256: "b".repeat(64),
            labels_sha256: "a".repeat(64),
            verification_token: "verified-f3",
            report: { issues: [{ id: review.issueId, status: "accepted" }] },
          });
        }
        return Response.json(SAMPLE_DETAIL_FIXTURE);
      }) as typeof fetch,
    });
    expect(await store.confirmFrameReview(review, review.boxes, true, false)).toBe(false);
    expect(await store.confirmFrameReview(review, review.boxes, false, true)).toBe(false);
    useAutoFightAnnotationStore.setState({ reviewSha256: "changed" });
    expect(await store.confirmFrameReview(review, review.boxes, true, true)).toBe(false);
    useAutoFightAnnotationStore.setState({ reviewSha256: review.reviewSha, writerLease: "mcp" });
    expect(await store.confirmFrameReview(review, review.boxes, true, true)).toBe(false);
    expect(calls).toHaveLength(0);
    useAutoFightAnnotationStore.setState({ writerLease: "ui" });
    expect(await store.confirmFrameReview(review, review.boxes, true, true)).toBe(true);
    const base = {
      actor: "human_ui",
      issue_id: "hp-prop-f3",
      expected_labels_sha256: "a".repeat(64),
      expected_review_sha256: "b".repeat(64),
    };
    expect(calls).toEqual([
      { ...base, op: "verify_proposal", body_checked: true, hp_checked: true },
      { ...base, op: "resolve", action: "accept", verification_token: "verified-f3" },
    ]);
    store.setApiOptions();
  });

  it("supports a read-only pixel preview without any path to acceptance", async () => {
    const store = useAutoFightAnnotationStore.getState();
    store.hydrateSampleDirectly(SAMPLE_DETAIL_FIXTURE, 0);
    store.hydrateWindowDirectly(SAMPLE_WINDOW_FIXTURE);
    useAutoFightAnnotationStore.setState({ currentBitmap: { width: 1280, height: 720 } });
    const boxes = [{ cls_id: 12, cx: 0.4, cy: 0.33, w: 0.05, h: 0.01 }];
    expect(store.previewFrameBoxes(0, boxes, "old")).toBe(false);
    expect(store.previewFrameBoxes(1, boxes, SAMPLE_DETAIL_FIXTURE.labels_sha256)).toBe(false);
    expect(store.previewFrameBoxes(0, boxes, SAMPLE_DETAIL_FIXTURE.labels_sha256)).toBe(true);
    const view = useAutoFightAnnotationStore.getState().frameReview!;
    expect(view.preview).toBe(true);
    expect(await store.confirmFrameReview(view, view.boxes, true, true)).toBe(false);
    expect(useAutoFightAnnotationStore.getState().pendingCount).toBe(0);
  });

  it("keeps excluded candidates in a correction draft and requires a separate review before replacing human labels", async () => {
    const store = useAutoFightAnnotationStore.getState();
    store.hydrateSampleDirectly(SAMPLE_DETAIL_FIXTURE, 0);
    store.hydrateWindowDirectly(SAMPLE_WINDOW_FIXTURE);
    const boxes = [
      { cls_id: 9, cx: 0.4, cy: 0.4, w: 0.08, h: 0.13 },
      { cls_id: 12, cx: 0.4, cy: 0.33, w: 0.05, h: 0.01 },
    ];
    useAutoFightAnnotationStore.setState({
      currentBitmap: { width: 1280, height: 720 },
      reviewReport: {
        sample_id: SAMPLE_DETAIL_FIXTURE.sample_id,
        issues: [
          {
            id: "p",
            rule_id: "ASSIST_JOINT",
            message: "review",
            status: "open",
            severity: "info",
            anchor_frame: 0,
            start_frame: 0,
            end_frame: 0,
            proposed_patch: {
              op: "replace_frame_boxes",
              frame_idx: 0,
              expand_duplicate_run: false,
              boxes,
            },
          },
        ],
      },
    });
    expect(store.openFrameReview("p")).toBe(true);
    const view = useAutoFightAnnotationStore.getState().frameReview!;
    expect(await store.confirmFrameReview(view, [], true, true)).toBe(false);
    expect(await store.confirmFrameReview(view, view.boxes.slice(0, 1), true, true)).toBe(true);
    const draft = useAutoFightAnnotationStore.getState();
    expect(draft.currentLabelSource).toBe(1);
    expect(draft.currentBoxes).toHaveLength(1);
    expect(draft.pendingFrames.has(1)).toBe(false);
    expect(draft.reviewReport?.issues[0].status).toBe("open");
    expect(await store.savePending()).toMatchObject({ ok: false, conflict: false });
    expect(store.verifyCurrentFrame()).toBe(true);
    const fixed = useAutoFightAnnotationStore.getState().frameReview!;
    expect(await store.confirmFrameReview(fixed, fixed.boxes, true, true)).toBe(true);
    expect(useAutoFightAnnotationStore.getState().pendingFrames.get(0)).toMatchObject({
      labelSource: 2,
      checked: true,
    });
  });

  it("keeps edits to prelabels unverified until a complete manual review of this exact entity", async () => {
    const store = useAutoFightAnnotationStore.getState();
    store.hydrateSampleDirectly(SAMPLE_DETAIL_FIXTURE, 2);
    store.hydrateWindowDirectly({
      ...SAMPLE_WINDOW_FIXTURE,
      frames: [
        { f: 2, e: 1, s: 1, m: 16, boxes: SAMPLE_WINDOW_FIXTURE.frames[0]!.boxes.slice(0, 1) },
      ],
    });
    useAutoFightAnnotationStore.setState({ currentBitmap: { width: 1280, height: 720 } });
    store.updateBoxFromPixels(1, { x1: 43, y1: 320, x2: 100, y2: 415 });
    let state = useAutoFightAnnotationStore.getState();
    expect(state.pendingFrames.get(2)?.labelSource).toBe(1);
    expect(state.pendingFrames.has(3)).toBe(false);
    expect(store.verifyCurrentFrame()).toBe(true);
    const review = useAutoFightAnnotationStore.getState().frameReview!;
    expect(await store.confirmFrameReview(review, review.boxes, true, true)).toBe(true);
    state = useAutoFightAnnotationStore.getState();
    expect(state.pendingFrames.get(2)).toMatchObject({ labelSource: 2, checked: true });
    expect(state.pendingFrames.has(3)).toBe(false);
    store.setApiOptions({
      fetchImpl: (async (_url, init) => {
        const req = JSON.parse(String(init?.body));
        expect(req.checked_frames).toEqual([2]);
        expect(req.operations).toMatchObject([
          {
            op: "replace_frame_boxes",
            frame_idx: 2,
            expand_duplicate_run: false,
            target_label_source: 2,
          },
        ]);
        return Response.json({ applied: true, labels_sha256: "d".repeat(64), mutated_frames: 1 });
      }) as typeof fetch,
    });
    expect((await store.savePending()).ok).toBe(true);
    store.setApiOptions();
  });

  it("enables toolbar Undo/Redo buttons with shortcut tooltips during 4-point draft placement", async () => {
    const store = useAutoFightAnnotationStore.getState();
    store.hydrateSampleDirectly(SAMPLE_DETAIL_FIXTURE, 0);
    store.hydrateWindowDirectly(SAMPLE_WINDOW_FIXTURE);
    store.setDrawMode("4points");

    // Place 2 draft points (0 committed history yet) -> Undo enabled, Redo disabled
    store.placeFourPointDraftPoint({ x: 300, y: 200 });
    store.placeFourPointDraftPoint({ x: 420, y: 310 });
    syncZustandSsrSnapshot();

    const htmlWithDraftEn = renderToStaticMarkup(
      <I18nextProvider i18n={await makeTestI18n("en")}>
        <AnnotationWorkbench onSwitchToWorkflows={() => undefined} />
      </I18nextProvider>
    );
    expect(htmlWithDraftEn).toContain('data-testid="annotation-undo-btn"');
    expect(htmlWithDraftEn).toContain('aria-label="Undo [Ctrl+Z]"');
    expect(htmlWithDraftEn).toContain('aria-label="Redo [Ctrl+Shift+Z / Ctrl+Y]"');
    expect(htmlWithDraftEn).not.toMatch(/data-testid="annotation-undo-btn"[^>]*\sdisabled=""/);
    expect(htmlWithDraftEn).toMatch(/data-testid="annotation-redo-btn"[^>]*\sdisabled=""/);

    // Undo 1 draft point -> Redo button becomes enabled too, and zh tooltips render cleanly
    expect(store.undo()).toBe(true);
    syncZustandSsrSnapshot();
    const htmlAfterUndoZh = renderToStaticMarkup(
      <I18nextProvider i18n={await makeTestI18n("zh")}>
        <AnnotationWorkbench onSwitchToWorkflows={() => undefined} />
      </I18nextProvider>
    );
    expect(htmlAfterUndoZh).toContain('aria-label="撤销 [Ctrl+Z]"');
    expect(htmlAfterUndoZh).toContain('aria-label="重做 [Ctrl+Shift+Z / Ctrl+Y]"');
    expect(htmlAfterUndoZh).not.toMatch(/data-testid="annotation-undo-btn"[^>]*\sdisabled=""/);
    expect(htmlAfterUndoZh).not.toMatch(/data-testid="annotation-redo-btn"[^>]*\sdisabled=""/);
    expect(htmlAfterUndoZh).not.toContain("autofight.annotation.");
  });

  it("renders grab cursor in select and read-only MCP modes and crosshair in drawing modes", async () => {
    const i18nEn = await makeTestI18n("en");
    const store = useAutoFightAnnotationStore.getState();
    store.hydrateSampleDirectly(SAMPLE_DETAIL_FIXTURE, 0);
    store.hydrateWindowDirectly(SAMPLE_WINDOW_FIXTURE);

    // Select mode -> grab cursor on blank canvas
    store.setDrawMode("select");
    syncZustandSsrSnapshot();
    const htmlSelect = renderToStaticMarkup(
      <I18nextProvider i18n={i18nEn}>
        <AnnotationWorkbench onSwitchToWorkflows={() => undefined} />
      </I18nextProvider>
    );
    expect(htmlSelect).toContain("cursor:grab");
    expect(htmlSelect).not.toContain("cursor:not-allowed");

    // 4-point mode under UI lease -> crosshair cursor
    store.setDrawMode("4points");
    syncZustandSsrSnapshot();
    const html4p = renderToStaticMarkup(
      <I18nextProvider i18n={i18nEn}>
        <AnnotationWorkbench onSwitchToWorkflows={() => undefined} />
      </I18nextProvider>
    );
    expect(html4p).toContain("cursor:crosshair");

    // Read-only MCP lease (even while drawMode is 4points) -> grab cursor, never not-allowed
    useAutoFightAnnotationStore.setState({ writerLease: "mcp" });
    syncZustandSsrSnapshot();
    const htmlReadonly = renderToStaticMarkup(
      <I18nextProvider i18n={i18nEn}>
        <AnnotationWorkbench onSwitchToWorkflows={() => undefined} />
      </I18nextProvider>
    );
    expect(htmlReadonly).toContain("cursor:grab");
    expect(htmlReadonly).not.toContain("cursor:not-allowed");
  });
});
