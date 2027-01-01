import { describe, expect, it } from "vitest";

import { drawSceneCanvas } from "@/features/auto-fight/annotation/canvas/CvatAnnotationCanvas";
import {
  CLASS_PALETTE,
  classColorForId,
  computeFitViewport,
  getGhostBoxKey,
  hitTestGhostBoxes,
  imageToCanvasPoint,
  resolveGhostBoxColor,
  resolveGhostBoxVisualMeta,
  resolveYoloClassColor,
} from "@/features/auto-fight/annotation/canvas/cvatBoxMath";
import {
  DIMMED_NON_FOCUS_OPACITY,
  resolveCanvasFocusTarget,
  resolveGhostBoxRenderStyle,
  resolveHoverCanvasState,
  resolveRealBoxRenderStyle,
} from "@/features/auto-fight/annotation/canvas/cvatCanvasInteraction";
import {
  STU_H_BAR_CLASS_NAME,
  STU_H_BAR_COLOR,
  type AnnotationBox,
  type GhostProposalBox,
  type YoloClassEntry,
} from "@/features/auto-fight/annotation/types";

const CLASSES: readonly YoloClassEntry[] = [
  { id: 1, name: "Aru" },
  { id: 7, name: "Hoshino (Swimsuit)" },
  { id: 9, name: "Mika" },
  { id: 12, name: STU_H_BAR_CLASS_NAME },
  { id: 15, name: "Yuuka" },
  { id: 17, name: "Hina (Dress)" },
];

const REAL_BOXES: readonly AnnotationBox[] = [
  // Box #1: x=[200..320], y=[240..420] on 1280x720
  { id: 1, cls: 9, cx: 260 / 1280, cy: 330 / 720, w: 120 / 1280, h: 180 / 720, conf: 1.0 },
  // Box #2: x=[480..600], y=[240..420] on 1280x720
  { id: 2, cls: 7, cx: 540 / 1280, cy: 330 / 720, w: 120 / 1280, h: 180 / 720, conf: 0.95 },
];

const GHOST_BOXES: readonly GhostProposalBox[] = [
  // Ghost 0 (Mika): x=[700..840], y=[220..440] (large, area=30800)
  {
    issueId: "assist-joint-f0",
    ruleId: "ASSIST_JOINT",
    cls: 9,
    clsName: "Mika",
    cx: 770 / 1280,
    cy: 330 / 720,
    w: 140 / 1280,
    h: 220 / 720,
    conf: 0.91,
  },
  // Ghost 1 (Hoshino (Swimsuit)): overlaps Ghost 0 at x=[760..860], y=[260..420] (smaller, area=16000)
  {
    issueId: "assist-joint-f0",
    ruleId: "ASSIST_JOINT",
    cls: 7,
    clsName: "Hoshino (Swimsuit)",
    cx: 810 / 1280,
    cy: 340 / 720,
    w: 100 / 1280,
    h: 160 / 720,
    conf: 0.89,
  },
  // Ghost 2 (stu_h_bar): thin bar inside/above overlap x=[740..810], y=[210..218]
  {
    issueId: "assist-joint-f0",
    ruleId: "ASSIST_JOINT",
    cls: 12,
    clsName: STU_H_BAR_CLASS_NAME,
    cx: 775 / 1280,
    cy: 214 / 720,
    w: 70 / 1280,
    h: 8 / 720,
    conf: 0.97,
  },
  // Ghost 3 (unregistered student with cls=null): x=[920..1040], y=[240..420]
  {
    issueId: "assist-joint-f0",
    ruleId: "ASSIST_JOINT",
    cls: null,
    clsName: "Shiroko*Terror",
    cx: 980 / 1280,
    cy: 330 / 720,
    w: 120 / 1280,
    h: 180 / 720,
    conf: 0.84,
  },
];

describe("Ghost Proposal Per-Class Coloring & Hover/Selection Focus Isolation", () => {
  it("assigns stable per-class colors aligned with the real-box palette and distinct from stu_h_bar", () => {
    const classById = new Map(CLASSES.map((c) => [c.id, c]));
    const classByName = new Map(CLASSES.map((c) => [c.name, c]));

    const mikaGhostColor = resolveGhostBoxColor(GHOST_BOXES[0]!, CLASSES);
    const hoshinoGhostColor = resolveGhostBoxColor(GHOST_BOXES[1]!, CLASSES);
    const hpBarGhostMeta = resolveGhostBoxVisualMeta(GHOST_BOXES[2]!, classById, classByName);
    const unregisteredColorA = resolveGhostBoxColor(GHOST_BOXES[3]!, CLASSES);
    const unregisteredColorB = resolveGhostBoxColor(
      { ...GHOST_BOXES[3]!, clsName: "Kisaki" },
      CLASSES
    );

    // Matches real-box class palette colors deterministically.
    expect(mikaGhostColor).toBe(resolveYoloClassColor(9, classById.get(9)));
    expect(hoshinoGhostColor).toBe(resolveYoloClassColor(7, classById.get(7)));
    expect(mikaGhostColor).not.toBe(hoshinoGhostColor);

    // Ghost proposals are no longer all forced to uniform cyan (#22d3ee).
    expect(new Set([mikaGhostColor, hoshinoGhostColor, hpBarGhostMeta.color]).size).toBe(3);

    // stu_h_bar proposals always get dedicated HP bar lime color + [HP] badge prefix.
    expect(hpBarGhostMeta.isHpBar).toBe(true);
    expect(hpBarGhostMeta.color).toBe(STU_H_BAR_COLOR);
    expect(hpBarGhostMeta.badgeText).toBe("[HP] ASSIST_JOINT: stu_h_bar");

    // stu_h_bar identified by clsName alone (cls: null) still gets STU_H_BAR_COLOR.
    expect(
      resolveGhostBoxColor({ ...GHOST_BOXES[2]!, cls: null, clsName: "stu_h_bar" }, CLASSES)
    ).toBe(STU_H_BAR_COLOR);

    // Name-only ghost matching a registered class inherits that class's palette color.
    expect(
      resolveGhostBoxColor({ ...GHOST_BOXES[0]!, cls: null, clsName: "Mika" }, CLASSES)
    ).toBe(mikaGhostColor);

    // Unregistered students (cls: null) get deterministic, non-empty palette colors.
    expect(unregisteredColorA).toBe(resolveGhostBoxColor(GHOST_BOXES[3]!, CLASSES));
    expect(unregisteredColorA).toMatch(/^#[0-9a-f]{6}$/i);
    expect(unregisteredColorB).toMatch(/^#[0-9a-f]{6}$/i);
    expect(unregisteredColorA).not.toBe(STU_H_BAR_COLOR);
    expect(unregisteredColorB).not.toBe(STU_H_BAR_COLOR);

    // Every character class ID in the palette stays visually distinct from STU_H_BAR_COLOR.
    for (let id = 0; id < 40; id++) {
      expect(classColorForId(id)).not.toBe(STU_H_BAR_COLOR);
    }
  });

  it("enforces strong perceptual separation across CLASS_PALETTE, vs stu_h_bar, and across m3 f=0 roles (cls=23/31/36/41)", () => {
    const hexToRgb = (hex: string): readonly [number, number, number] => {
      const n = Number.parseInt(hex.slice(1), 16);
      return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
    };
    const toLinear = (c: number): number => {
      const v = c / 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    };
    const rgbToLab = ([r, g, b]: readonly [number, number, number]): readonly [
      number,
      number,
      number,
    ] => {
      const R = toLinear(r);
      const G = toLinear(g);
      const B = toLinear(b);
      const X = (R * 0.4124564 + G * 0.3575761 + B * 0.1804375) / 0.95047;
      const Y = (R * 0.2126729 + G * 0.7151522 + B * 0.072175) / 1.0;
      const Z = (R * 0.0193339 + G * 0.119192 + B * 0.9503041) / 1.08883;
      const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
      const fx = f(X);
      const fy = f(Y);
      const fz = f(Z);
      return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
    };
    const rgbToHue = ([r, g, b]: readonly [number, number, number]): number => {
      const rn = r / 255;
      const gn = g / 255;
      const bn = b / 255;
      const max = Math.max(rn, gn, bn);
      const min = Math.min(rn, gn, bn);
      const d = max - min;
      if (d === 0) return 0;
      let h = 0;
      if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
      else if (max === gn) h = (bn - rn) / d + 2;
      else h = (rn - gn) / d + 4;
      return h * 60;
    };
    const labDist = (a: string, b: string): number => {
      const la = rgbToLab(hexToRgb(a));
      const lb = rgbToLab(hexToRgb(b));
      return Math.hypot(la[0] - lb[0], la[1] - lb[1], la[2] - lb[2]);
    };
    const rgbDist = (a: string, b: string): number => {
      const ra = hexToRgb(a);
      const rb = hexToRgb(b);
      return Math.hypot(ra[0] - rb[0], ra[1] - rb[1], ra[2] - rb[2]);
    };
    const hueDist = (a: string, b: string): number => {
      const diff = Math.abs(rgbToHue(hexToRgb(a)) - rgbToHue(hexToRgb(b)));
      return Math.min(diff, 360 - diff);
    };
    const contrastRatio = (a: string, b: string): number => {
      const lum = (hex: string) => {
        const [r, g, bl] = hexToRgb(hex);
        return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(bl);
      };
      const la = lum(a);
      const lb = lum(b);
      return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
    };

    // 1. Every palette swatch is unique, WCAG-AA readable on `#0b101b`, and far from `STU_H_BAR_COLOR`.
    expect(new Set(CLASS_PALETTE).size).toBe(CLASS_PALETTE.length);
    for (let i = 0; i < CLASS_PALETTE.length; i++) {
      const swatch = CLASS_PALETTE[i]!;
      expect(contrastRatio(swatch, "#0b101b")).toBeGreaterThanOrEqual(4.5);
      expect(labDist(swatch, STU_H_BAR_COLOR)).toBeGreaterThanOrEqual(45);
      expect(rgbDist(swatch, STU_H_BAR_COLOR)).toBeGreaterThanOrEqual(90);

      for (let j = i + 1; j < CLASS_PALETTE.length; j++) {
        const other = CLASS_PALETTE[j]!;
        expect(labDist(swatch, other)).toBeGreaterThanOrEqual(25);
        expect(rgbDist(swatch, other)).toBeGreaterThanOrEqual(58);
      }
    }

    // 2. Real #11 normal_ch_m3 f=0 squad (`cls=23, 31, 36, 41`) must map to 4 strongly separated hues.
    const m3Classes: readonly YoloClassEntry[] = [
      { id: 23, name: "Hanako (Swimsuit)" },
      { id: 31, name: "Mari (Pop Idol)" },
      { id: 36, name: "Shiroko*Terror" },
      { id: 41, name: "Mutsuki (New Year)" },
    ];
    const m3Colors = m3Classes.map((entry) =>
      resolveGhostBoxColor(
        {
          issueId: "m3-f0-assist",
          ruleId: "ASSIST_JOINT",
          cls: entry.id,
          clsName: entry.name,
          cx: 0.5,
          cy: 0.5,
          w: 0.1,
          h: 0.2,
        },
        m3Classes
      )
    );

    expect(new Set(m3Colors).size).toBe(4);
    for (let i = 0; i < m3Colors.length; i++) {
      expect(labDist(m3Colors[i]!, STU_H_BAR_COLOR)).toBeGreaterThanOrEqual(50);
      for (let j = i + 1; j < m3Colors.length; j++) {
        expect(labDist(m3Colors[i]!, m3Colors[j]!)).toBeGreaterThanOrEqual(45);
        expect(rgbDist(m3Colors[i]!, m3Colors[j]!)).toBeGreaterThanOrEqual(120);
        expect(hueDist(m3Colors[i]!, m3Colors[j]!)).toBeGreaterThanOrEqual(50);
      }
    }
  });

  it("hit-tests overlapping ghost boxes smallest-area-first and preserves real-box, draw-mode, and pan-cursor rules", () => {
    const viewport = computeFitViewport(960, 540, 1280, 720, 18);
    const key0 = getGhostBoxKey(GHOST_BOXES[0]!, 0);
    const key1 = getGhostBoxKey(GHOST_BOXES[1]!, 1);
    const key2 = getGhostBoxKey(GHOST_BOXES[2]!, 2);

    // Overlapping area of Ghost 0 & Ghost 1 -> picks smaller Ghost 1.
    expect(hitTestGhostBoxes(GHOST_BOXES, { x: 800, y: 340 }, 1280, 720)).toBe(key1);
    // Non-overlapping left slice of Ghost 0 -> picks Ghost 0.
    expect(hitTestGhostBoxes(GHOST_BOXES, { x: 720, y: 340 }, 1280, 720)).toBe(key0);
    // Thin HP bar ghost -> hits Ghost 2 cleanly.
    expect(hitTestGhostBoxes(GHOST_BOXES, { x: 775, y: 214 }, 1280, 720)).toBe(key2);
    // Blank point -> null.
    expect(hitTestGhostBoxes(GHOST_BOXES, { x: 60, y: 60 }, 1280, 720)).toBeNull();

    // Select mode: real box takes priority (`move` cursor), ghost box gets `hoveredGhostKey` with `grab` cursor.
    const hoverRealSelect = resolveHoverCanvasState({
      canvasPt: imageToCanvasPoint(260, 330, viewport),
      viewport,
      boxes: REAL_BOXES,
      ghostBoxes: GHOST_BOXES,
      imageWidth: 1280,
      imageHeight: 720,
      selectedBoxId: null,
      writerLease: "ui",
      drawMode: "select",
      spaceDown: false,
      targetReady: true,
    });
    expect(hoverRealSelect).toEqual({
      cursor: "move",
      hoveredBoxId: 1,
      hoveredGhostKey: null,
      updateHover: true,
    });

    const hoverGhostSelect = resolveHoverCanvasState({
      canvasPt: imageToCanvasPoint(800, 340, viewport),
      viewport,
      boxes: REAL_BOXES,
      ghostBoxes: GHOST_BOXES,
      imageWidth: 1280,
      imageHeight: 720,
      selectedBoxId: null,
      writerLease: "ui",
      drawMode: "select",
      spaceDown: false,
      targetReady: true,
    });
    expect(hoverGhostSelect).toEqual({
      cursor: "grab",
      hoveredBoxId: null,
      hoveredGhostKey: key1,
      updateHover: true,
    });

    // 4-point mode before placing any draft point: detects ghost hover while keeping `crosshair` cursor.
    const hoverGhostDrawIdle = resolveHoverCanvasState({
      canvasPt: imageToCanvasPoint(720, 340, viewport),
      viewport,
      boxes: [],
      ghostBoxes: GHOST_BOXES,
      imageWidth: 1280,
      imageHeight: 720,
      selectedBoxId: null,
      writerLease: "ui",
      drawMode: "4points",
      spaceDown: false,
      targetReady: true,
      hasActiveDraft: false,
    });
    expect(hoverGhostDrawIdle).toEqual({
      cursor: "crosshair",
      hoveredBoxId: null,
      hoveredGhostKey: key0,
      updateHover: true,
    });

    // 4-point mode once a draft point is placed: clears hover so drawing is unobstructed.
    const hoverGhostDrawing = resolveHoverCanvasState({
      canvasPt: imageToCanvasPoint(720, 340, viewport),
      viewport,
      boxes: [],
      ghostBoxes: GHOST_BOXES,
      imageWidth: 1280,
      imageHeight: 720,
      selectedBoxId: null,
      writerLease: "ui",
      drawMode: "4points",
      spaceDown: false,
      targetReady: true,
      hasActiveDraft: true,
    });
    expect(hoverGhostDrawing).toEqual({
      cursor: "crosshair",
      hoveredBoxId: null,
      hoveredGhostKey: null,
      updateHover: true,
    });

    // Read-only MCP lease still supports ghost hover inspection with `grab` cursor.
    const hoverGhostReadonly = resolveHoverCanvasState({
      canvasPt: imageToCanvasPoint(775, 214, viewport),
      viewport,
      boxes: REAL_BOXES,
      ghostBoxes: GHOST_BOXES,
      imageWidth: 1280,
      imageHeight: 720,
      selectedBoxId: null,
      writerLease: "mcp",
      drawMode: "4points",
      spaceDown: false,
      targetReady: true,
    });
    expect(hoverGhostReadonly).toEqual({
      cursor: "grab",
      hoveredBoxId: null,
      hoveredGhostKey: key2,
      updateHover: true,
    });
  });

  it("resolves highlight/dimming styles cleanly across no-focus, hovered real box, hovered ghost box, and selected box states", () => {
    const totalCount = REAL_BOXES.length + GHOST_BOXES.length;
    const key0 = getGhostBoxKey(GHOST_BOXES[0]!, 0);
    const key1 = getGhostBoxKey(GHOST_BOXES[1]!, 1);

    // Dimmed opacity stays strictly in the 0.28..0.35 range.
    expect(DIMMED_NON_FOCUS_OPACITY).toBeGreaterThanOrEqual(0.28);
    expect(DIMMED_NON_FOCUS_OPACITY).toBeLessThanOrEqual(0.35);

    // 1. No focus (or pointer left canvas): all boxes and ghost proposals stay at full opacity.
    const noFocus = resolveCanvasFocusTarget({
      boxes: REAL_BOXES,
      ghostBoxes: GHOST_BOXES,
      selectedBoxId: null,
      hoveredBoxId: null,
      hoveredGhostKey: null,
    });
    expect(noFocus).toBeNull();

    const realIdle = resolveRealBoxRenderStyle({
      boxId: 1,
      isSelected: false,
      isHovered: false,
      isHpBar: false,
      focusTarget: noFocus,
      totalBoxCount: totalCount,
    });
    const ghostIdle = resolveGhostBoxRenderStyle({
      ghostKey: key0,
      isHpBar: false,
      focusTarget: noFocus,
      totalBoxCount: totalCount,
    });
    expect(realIdle.opacity).toBe(1);
    expect(realIdle.labelOpacity).toBe(1);
    expect(realIdle.dimmed).toBe(false);
    expect(realIdle.focused).toBe(false);
    expect(ghostIdle.opacity).toBe(1);
    expect(ghostIdle.labelOpacity).toBe(1);
    expect(ghostIdle.dimmed).toBe(false);
    expect(ghostIdle.focused).toBe(false);

    // 2. Hovered real box #2: bold highlight on #2, dim #1 and all ghost boxes.
    const hoverRealFocus = resolveCanvasFocusTarget({
      boxes: REAL_BOXES,
      ghostBoxes: GHOST_BOXES,
      selectedBoxId: null,
      hoveredBoxId: 2,
      hoveredGhostKey: null,
    });
    expect(hoverRealFocus).toEqual({ kind: "box", id: 2 });

    const real2Hovered = resolveRealBoxRenderStyle({
      boxId: 2,
      isSelected: false,
      isHovered: true,
      isHpBar: false,
      focusTarget: hoverRealFocus,
      totalBoxCount: totalCount,
    });
    const real1Dimmed = resolveRealBoxRenderStyle({
      boxId: 1,
      isSelected: false,
      isHovered: false,
      isHpBar: false,
      focusTarget: hoverRealFocus,
      totalBoxCount: totalCount,
    });
    const ghost0DimmedByReal = resolveGhostBoxRenderStyle({
      ghostKey: key0,
      isHpBar: false,
      focusTarget: hoverRealFocus,
      totalBoxCount: totalCount,
    });
    expect(real2Hovered.focused).toBe(true);
    expect(real2Hovered.dimmed).toBe(false);
    expect(real2Hovered.opacity).toBe(1);
    expect(real2Hovered.labelOpacity).toBe(1);
    expect(real2Hovered.strokeLineWidth).toBeGreaterThan(realIdle.strokeLineWidth);
    expect(real2Hovered.drawFocusOutline).toBe(true);

    expect(real1Dimmed.focused).toBe(false);
    expect(real1Dimmed.dimmed).toBe(true);
    expect(real1Dimmed.opacity).toBe(DIMMED_NON_FOCUS_OPACITY);
    expect(real1Dimmed.labelOpacity).toBe(DIMMED_NON_FOCUS_OPACITY);

    expect(ghost0DimmedByReal.dimmed).toBe(true);
    expect(ghost0DimmedByReal.opacity).toBe(DIMMED_NON_FOCUS_OPACITY);
    expect(ghost0DimmedByReal.labelOpacity).toBe(DIMMED_NON_FOCUS_OPACITY);

    // 3. Hovered ghost proposal box key1: bold highlight on key1, dim peer ghosts & all real boxes.
    const hoverGhostFocus = resolveCanvasFocusTarget({
      boxes: REAL_BOXES,
      ghostBoxes: GHOST_BOXES,
      selectedBoxId: null,
      hoveredBoxId: null,
      hoveredGhostKey: key1,
    });
    expect(hoverGhostFocus).toEqual({ kind: "ghost", key: key1 });

    const ghost1Focused = resolveGhostBoxRenderStyle({
      ghostKey: key1,
      isHpBar: false,
      focusTarget: hoverGhostFocus,
      totalBoxCount: totalCount,
    });
    const ghost0Dimmed = resolveGhostBoxRenderStyle({
      ghostKey: key0,
      isHpBar: false,
      focusTarget: hoverGhostFocus,
      totalBoxCount: totalCount,
    });
    const real1DimmedByGhost = resolveRealBoxRenderStyle({
      boxId: 1,
      isSelected: false,
      isHovered: false,
      isHpBar: false,
      focusTarget: hoverGhostFocus,
      totalBoxCount: totalCount,
    });
    expect(ghost1Focused.focused).toBe(true);
    expect(ghost1Focused.dimmed).toBe(false);
    expect(ghost1Focused.opacity).toBe(1);
    expect(ghost1Focused.labelOpacity).toBe(1);
    expect(ghost1Focused.strokeLineWidth).toBeGreaterThan(ghostIdle.strokeLineWidth);
    expect(ghost1Focused.drawFocusOutline).toBe(true);

    expect(ghost0Dimmed.dimmed).toBe(true);
    expect(ghost0Dimmed.opacity).toBe(DIMMED_NON_FOCUS_OPACITY);
    expect(ghost0Dimmed.labelOpacity).toBe(DIMMED_NON_FOCUS_OPACITY);

    expect(real1DimmedByGhost.dimmed).toBe(true);
    expect(real1DimmedByGhost.opacity).toBe(DIMMED_NON_FOCUS_OPACITY);
    expect(real1DimmedByGhost.labelOpacity).toBe(DIMMED_NON_FOCUS_OPACITY);

    // 4. Selected real box #1 takes focus precedence over hover and dims all non-selected boxes/ghosts.
    const selectedFocus = resolveCanvasFocusTarget({
      boxes: REAL_BOXES,
      ghostBoxes: GHOST_BOXES,
      selectedBoxId: 1,
      hoveredBoxId: 2,
      hoveredGhostKey: key1,
    });
    expect(selectedFocus).toEqual({ kind: "box", id: 1 });

    const real1Selected = resolveRealBoxRenderStyle({
      boxId: 1,
      isSelected: true,
      isHovered: false,
      isHpBar: false,
      focusTarget: selectedFocus,
      totalBoxCount: totalCount,
    });
    const real2DimmedBySelection = resolveRealBoxRenderStyle({
      boxId: 2,
      isSelected: false,
      isHovered: true,
      isHpBar: false,
      focusTarget: selectedFocus,
      totalBoxCount: totalCount,
    });
    const ghost1DimmedBySelection = resolveGhostBoxRenderStyle({
      ghostKey: key1,
      isHpBar: false,
      focusTarget: selectedFocus,
      totalBoxCount: totalCount,
    });
    expect(real1Selected.focused).toBe(true);
    expect(real1Selected.dimmed).toBe(false);
    expect(real1Selected.opacity).toBe(1);
    expect(real1Selected.strokeLineWidth).toBeGreaterThan(realIdle.strokeLineWidth);
    expect(real2DimmedBySelection.dimmed).toBe(true);
    expect(real2DimmedBySelection.opacity).toBe(DIMMED_NON_FOCUS_OPACITY);
    expect(ghost1DimmedBySelection.dimmed).toBe(true);
    expect(ghost1DimmedBySelection.opacity).toBe(DIMMED_NON_FOCUS_OPACITY);

    // 5. Active draft suppresses dimming; stale focus keys never dim anything.
    expect(
      resolveCanvasFocusTarget({
        boxes: REAL_BOXES,
        ghostBoxes: GHOST_BOXES,
        selectedBoxId: 1,
        hoveredBoxId: 2,
        hoveredGhostKey: key1,
        hasActiveDraft: true,
      })
    ).toBeNull();

    expect(
      resolveCanvasFocusTarget({
        boxes: REAL_BOXES,
        ghostBoxes: GHOST_BOXES,
        selectedBoxId: 999,
        hoveredBoxId: null,
        hoveredGhostKey: "stale-issue:0:9",
      })
    ).toBeNull();

    // 6. Single box on canvas never dims anything.
    const singleFocus = resolveCanvasFocusTarget({
      boxes: [REAL_BOXES[0]!],
      ghostBoxes: [],
      selectedBoxId: 1,
      hoveredBoxId: null,
      hoveredGhostKey: null,
    });
    const singleStyle = resolveRealBoxRenderStyle({
      boxId: 1,
      isSelected: true,
      isHovered: false,
      isHpBar: false,
      focusTarget: singleFocus,
      totalBoxCount: 1,
    });
    expect(singleStyle.focused).toBe(true);
    expect(singleStyle.dimmed).toBe(false);
    expect(singleStyle.opacity).toBe(1);
  });

  it("renders per-class ghost colors, dims non-focused overlays & labels, and paints the focused ghost box last on top", () => {
    interface RecordedTextCall {
      readonly text: string;
      readonly alpha: number;
      readonly fillStyle: string;
    }
    interface RecordedStrokeCall {
      readonly strokeStyle: string;
      readonly lineWidth: number;
      readonly alpha: number;
      readonly dashed: boolean;
    }

    function createMockCanvas2d() {
      const stateStack: { globalAlpha: number; lineDash: number[] }[] = [];
      const textCalls: RecordedTextCall[] = [];
      const strokeCalls: RecordedStrokeCall[] = [];
      let currentDash: number[] = [];

      const ctx = {
        globalAlpha: 1,
        fillStyle: "#000000",
        strokeStyle: "#000000",
        lineWidth: 1,
        font: "",
        imageSmoothingEnabled: true,
        setTransform() {},
        clearRect() {},
        fillRect() {},
        drawImage() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        stroke() {},
        save() {
          stateStack.push({ globalAlpha: ctx.globalAlpha, lineDash: [...currentDash] });
        },
        restore() {
          const prev = stateStack.pop();
          if (prev) {
            ctx.globalAlpha = prev.globalAlpha;
            currentDash = prev.lineDash;
          }
        },
        setLineDash(segments: number[]) {
          currentDash = [...segments];
        },
        measureText(text: string) {
          return { width: text.length * 7 };
        },
        strokeRect() {
          strokeCalls.push({
            strokeStyle: String(ctx.strokeStyle),
            lineWidth: ctx.lineWidth,
            alpha: ctx.globalAlpha,
            dashed: currentDash.length > 0,
          });
        },
        fillText(text: string) {
          textCalls.push({
            text,
            alpha: ctx.globalAlpha,
            fillStyle: String(ctx.fillStyle),
          });
        },
      };

      return {
        ctx: ctx as unknown as CanvasRenderingContext2D,
        textCalls,
        strokeCalls,
      };
    }

    const viewport = computeFitViewport(960, 540, 1280, 720, 18);
    const key1 = getGhostBoxKey(GHOST_BOXES[1]!, 1);
    const mikaColor = resolveGhostBoxColor(GHOST_BOXES[0]!, CLASSES);
    const hoshinoColor = resolveGhostBoxColor(GHOST_BOXES[1]!, CLASSES);

    // 1. Unfocused render: all boxes & ghosts paint at full opacity with distinct per-class dashed strokes.
    const idleMock = createMockCanvas2d();
    drawSceneCanvas(
      idleMock.ctx,
      960,
      540,
      1,
      viewport,
      1280,
      720,
      null,
      REAL_BOXES,
      GHOST_BOXES,
      CLASSES,
      null,
      null,
      null,
      false,
      false,
      null
    );

    const idleDashedColors = new Set(
      idleMock.strokeCalls.filter((c) => c.dashed).map((c) => c.strokeStyle)
    );
    expect(idleDashedColors.has(mikaColor)).toBe(true);
    expect(idleDashedColors.has(hoshinoColor)).toBe(true);
    expect(idleDashedColors.has(STU_H_BAR_COLOR)).toBe(true);
    expect(idleMock.textCalls.every((c) => c.alpha === 1)).toBe(true);

    // 2. Hovered ghost box key1 (Hoshino): non-focused labels dim to 0.3, focused ghost renders LAST at alpha=1.
    const focusedMock = createMockCanvas2d();
    drawSceneCanvas(
      focusedMock.ctx,
      960,
      540,
      1,
      viewport,
      1280,
      720,
      null,
      REAL_BOXES,
      GHOST_BOXES,
      CLASSES,
      null,
      null,
      key1,
      false,
      false,
      null
    );

    expect(focusedMock.textCalls.length).toBe(REAL_BOXES.length + GHOST_BOXES.length);
    const lastLabel = focusedMock.textCalls[focusedMock.textCalls.length - 1]!;
    expect(lastLabel.text).toBe("ASSIST_JOINT: Hoshino (Swimsuit)");
    expect(lastLabel.alpha).toBe(1);

    const earlierLabels = focusedMock.textCalls.slice(0, -1);
    expect(earlierLabels.every((c) => c.alpha === DIMMED_NON_FOCUS_OPACITY)).toBe(true);

    const focusedHoshinoStroke = focusedMock.strokeCalls.find(
      (c) => c.dashed && c.strokeStyle === hoshinoColor && c.alpha === 1
    );
    const dimmedMikaStroke = focusedMock.strokeCalls.find(
      (c) => c.dashed && c.strokeStyle === mikaColor && c.alpha === DIMMED_NON_FOCUS_OPACITY
    );
    expect(focusedHoshinoStroke).toBeDefined();
    expect(dimmedMikaStroke).toBeDefined();
    expect(focusedHoshinoStroke!.lineWidth).toBeGreaterThan(dimmedMikaStroke!.lineWidth);
  });
});
