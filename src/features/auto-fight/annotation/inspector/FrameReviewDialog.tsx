import { useEffect, useMemo, useRef, useState } from "react";
import { RotateCcw, ScanSearch } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { useAppTranslation } from "@/shared/useAppTranslation";
import {
  canReviewFrame,
  useAutoFightAnnotationStore,
  type FrameReview,
} from "@/store/useAutoFightAnnotationStore";
import { runSampleAssist } from "../api/annotatorClient";
import { LABEL_SOURCE, type AnnotationBox, type BoxInspection, type PixelBounds } from "../types";

function bounds(box: AnnotationBox, width: number, height: number): PixelBounds {
  return [
    Math.round((box.cx - box.w / 2) * width),
    Math.round((box.cy - box.h / 2) * height),
    Math.round((box.cx + box.w / 2) * width),
    Math.round((box.cy + box.h / 2) * height),
  ];
}

const original = "#38bdf8";
const estimate = "#fbbf24";
const revision = "#e879f9";

function Outline({
  rect,
  color,
  dotted = false,
}: {
  rect: PixelBounds;
  color: string;
  dotted?: boolean;
}) {
  return (
    <rect
      x={rect[0]}
      y={rect[1]}
      width={rect[2] - rect[0]}
      height={rect[3] - rect[1]}
      stroke={color}
      strokeWidth={2}
      strokeDasharray={dotted ? "6 4" : undefined}
      fill="none"
      vectorEffect="non-scaling-stroke"
    />
  );
}

/** The overview always shows the full replacement, never just the new ghost boxes. */
export function FrameReviewDialog({ review }: { review: FrameReview }) {
  const { t } = useAppTranslation();
  const close = useAutoFightAnnotationStore((s) => s.closeFrameReview);
  const submit = useAutoFightAnnotationStore((s) => s.confirmFrameReview);
  const classes = useAutoFightAnnotationStore((s) => s.yoloClasses);
  const bitmap = useAutoFightAnnotationStore((s) => s.currentBitmap);
  const width = useAutoFightAnnotationStore((s) => s.imageWidth);
  const height = useAutoFightAnnotationStore((s) => s.imageHeight);
  const focus = useAutoFightAnnotationStore((s) => s.selectedBoxId);
  const saving = useAutoFightAnnotationStore((s) => s.saving);
  const source = useAutoFightAnnotationStore((s) => s.currentLabelSource);
  const valid = useAutoFightAnnotationStore(
    (s) =>
      canReviewFrame(s) &&
      s.sampleId === review.sample &&
      s.frameIdx === review.frame &&
      s.currentEntityId === review.entity &&
      s.labelsSha256 === review.labelsSha &&
      s.reviewSha256 === review.reviewSha &&
      s.currentBoxes === review.oldBoxes
  );
  const canvas = useRef<HTMLCanvasElement>(null);
  const [viewed, setViewed] = useState<ReadonlySet<number>>(new Set());
  const [index, setIndex] = useState(() =>
    review.issueId
      ? 0
      : Math.max(
          0,
          review.boxes.findIndex((b) => b.id === focus)
        )
  );
  const [boxes, setBoxes] = useState(review.boxes);
  const [showOld, setShowOld] = useState(false);
  const [showBoxes, setShowBoxes] = useState(true);
  const [showEstimate, setShowEstimate] = useState(true);
  const [overviewReady, setOverviewReady] = useState(false);
  const [bodyChecked, setBodyChecked] = useState(false);
  const [hpChecked, setHpChecked] = useState(false);
  const [zoom, setZoom] = useState(6);
  const [inspection, setInspection] = useState<BoxInspection | null>(null);
  const [inspectionReady, setInspectionReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const box = review.boxes[index];
  const current = boxes[index];
  const nameOf = (b: AnnotationBox) => classes.find((c) => c.id === b.cls)?.name ?? "#" + b.cls;
  const targetClass = box && nameOf(box);
  const [excluded, setExcluded] = useState<ReadonlySet<number>>(new Set());
  const included = boxes.filter((_, i) => !excluded.has(i));
  const modified = boxes !== review.boxes || excluded.size > 0;
  const correctedDraft = review.issueId && modified;
  const allExcluded = boxes.length > 0 && included.length === 0;
  const changed = useMemo(() => boxes.map((b, i) => b !== review.boxes[i]), [boxes, review]);
  const finalRect = current ? bounds(current, width, height) : null;

  useEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx || !bitmap) return;
    ctx.drawImage(bitmap as CanvasImageSource, 0, 0);
    setOverviewReady(true);
  }, [bitmap]);

  useEffect(() => {
    setInspection(null);
    setInspectionReady(false);
    setFailed(false);
    if (!box || !targetClass) return;
    const controller = new AbortController();
    void runSampleAssist(
      review.sample,
      {
        task: "inspect_box_edges",
        params: {
          frame_idx: review.frame,
          expected_labels_sha256: review.labelsSha,
          commit_mode: "preview",
          box: {
            cls_name: targetClass,
            cls_id: box.cls,
            cx: box.cx,
            cy: box.cy,
            w: box.w,
            h: box.h,
          },
          zoom,
          padding: 16,
        },
      },
      { signal: controller.signal }
    )
      .then((res) => {
        if (controller.signal.aborted) return;
        if (
          res.sample_id !== review.sample ||
          res.frame_idx !== review.frame ||
          res.entity_id !== review.entity ||
          res.labels_sha256 !== review.labelsSha ||
          !res.inspection?.png_base64
        ) {
          setFailed(true);
          return;
        }
        setInspection(res.inspection);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [review, box, targetClass, zoom]);

  function update(rect: PixelBounds | null) {
    if (!box) return;
    const [x1, y1, x2, y2] = rect ?? bounds(box, width, height);
    if (x1 < 0 || y1 < 0 || x2 > width || y2 > height || x2 - x1 < 4 || y2 - y1 < 2) return;
    const next = boxes.map((b, i) =>
      i === index
        ? rect
          ? {
              ...box,
              cx: (x1 + x2) / (2 * width),
              cy: (y1 + y2) / (2 * height),
              w: (x2 - x1) / width,
              h: (y2 - y1) / height,
            }
          : box
        : b
    );
    setBoxes(next.every((b, i) => b === review.boxes[i]) ? review.boxes : next);
    setShowBoxes(true);
    setBodyChecked(false);
    setHpChecked(false);
  }

  async function confirm() {
    if (!(await submit(review, included, bodyChecked, hpChecked))) {
      toast.error(t("autofight.annotation.reviewUnavailable"));
      return;
    }
    toast.success(
      review.issueId && !modified
        ? t("autofight.annotation.toastProposalAccepted")
        : correctedDraft
          ? t("autofight.annotation.reviewDraftSaved")
          : t("autofight.annotation.reviewSaveHint")
    );
  }

  const roi = inspection?.roi_xyxy;
  const requiresEveryCrop =
    !!review.issueId || review.preview || source === LABEL_SOURCE.AUTO_PRELABEL;
  const canConfirm =
    valid &&
    overviewReady &&
    (!box || (inspectionReady && !failed)) &&
    showBoxes &&
    !allExcluded &&
    (!requiresEveryCrop || viewed.size === boxes.length);
  const old = review.oldBoxes;
  return (
    <Modal
      isOpen
      onClose={() => {
        if (!saving) close();
      }}
      width={85}
      title={
        t("autofight.annotation.reviewTitle") +
        " · " +
        t("autofight.annotation.pixelFrame", { frame: review.frame }) +
        " / " +
        (review.frame + 1)
      }
    >
      <div className="space-y-4 p-4 text-xs">
        {review.preview && (
          <p className="rounded-md bg-secondary p-2">{t("autofight.annotation.previewReadOnly")}</p>
        )}
        <div className="grid min-w-0 gap-4 lg:grid-cols-2">
          <div className="min-w-0 space-y-2">
            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={showOld}
                  onChange={(e) => setShowOld(e.target.checked)}
                />
                {t("autofight.annotation.reviewBefore")} ({old.length})
              </label>
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={showBoxes}
                  onChange={(e) => setShowBoxes(e.target.checked)}
                />
                {review.preview
                  ? t("autofight.annotation.commitPreviewOnly")
                  : t("autofight.annotation.reviewAfter")}{" "}
                ({included.length})
              </label>
            </div>
            <div className="relative overflow-hidden rounded-md border border-border">
              <canvas ref={canvas} width={width} height={height} className="block w-full" />
              <svg
                viewBox={[0, 0, width, height].join(" ")}
                className="pointer-events-none absolute inset-0 size-full"
              >
                {showOld &&
                  old.map((b) => (
                    <Outline key={b.id} rect={bounds(b, width, height)} color={estimate} dotted />
                  ))}
                {showBoxes &&
                  boxes.map(
                    (b, i) =>
                      !excluded.has(i) && (
                        <Outline
                          key={b.id}
                          rect={bounds(b, width, height)}
                          color={index === i ? revision : original}
                        />
                      )
                  )}
              </svg>
            </div>
            {review.issueId && (
              <p className="text-muted-foreground">{t("autofight.annotation.reviewReplacement")}</p>
            )}
            {boxes.length === 0 && (
              <p className="font-medium text-amber-600 dark:text-amber-400">
                {t("autofight.annotation.zeroBoxNegativeTip")}
              </p>
            )}
            {requiresEveryCrop && boxes.length > 0 && (
              <div className="font-medium" aria-live="polite">
                {t("autofight.annotation.reviewProgress", {
                  count: viewed.size,
                  total: boxes.length,
                })}
              </div>
            )}
            <div className="max-h-44 space-y-1 overflow-y-auto">
              {boxes.map((b, i) => (
                <button
                  type="button"
                  key={b.id}
                  aria-pressed={i === index}
                  style={excluded.has(i) ? { textDecoration: "line-through" } : undefined}
                  onClick={() => {
                    if (i !== index) {
                      setInspection(null);
                      setInspectionReady(false);
                      setIndex(i);
                    }
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded border border-border px-2 py-1.5 text-left hover:bg-secondary aria-pressed:border-primary aria-pressed:bg-primary/10"
                >
                  <span>
                    {excluded.has(i) ? "× " : viewed.has(i) ? "✓ " : ""}
                    {i + 1} · {nameOf(b)} {changed[i] ? "*" : ""}
                  </span>
                  <span className="font-mono">{bounds(b, width, height).join(" ")}</span>
                </button>
              ))}
            </div>
            {(review.issueId || review.preview) && old.length > 0 && (
              <details>
                <summary className="cursor-pointer">
                  {t("autofight.annotation.reviewBefore")} ({old.length})
                </summary>
                {old.map((b) => (
                  <div className="flex justify-between gap-2 py-1" key={b.id}>
                    {nameOf(b)}
                    <span className="font-mono">{bounds(b, width, height).join(" ")}</span>
                  </div>
                ))}
              </details>
            )}
          </div>
          {box && finalRect && (
            <div className="min-w-0 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <ScanSearch className="size-4" aria-hidden />
                <strong>{targetClass}</strong>
                {([2, 4, 6, 8] as const).map((n) => (
                  <Button
                    type="button"
                    key={n}
                    variant={zoom === n ? "default" : "outline"}
                    size="sm"
                    onClick={() => {
                      if (zoom !== n) {
                        setInspectionReady(false);
                        setInspection(null);
                        setZoom(n);
                      }
                    }}
                  >
                    {n}×
                  </Button>
                ))}
              </div>
              {failed ? (
                <p role="alert">{t("autofight.annotation.reviewUnavailable")}</p>
              ) : inspection && roi ? (
                <>
                  <div className="max-h-[38vh] overflow-auto rounded-md border border-border bg-secondary">
                    <div
                      className="relative mx-auto"
                      style={{
                        width: (roi[2] - roi[0]) * inspection.zoom,
                        height: (roi[3] - roi[1]) * inspection.zoom,
                      }}
                    >
                      <img
                        key={index + "-" + zoom}
                        className="block size-full max-w-none"
                        style={{ imageRendering: "pixelated" }}
                        alt={targetClass}
                        src={"data:image/png;base64," + inspection.png_base64}
                        onLoad={(e) => {
                          const img = e.currentTarget;
                          const ok =
                            img.naturalWidth === (roi[2] - roi[0]) * inspection.zoom &&
                            img.naturalHeight === (roi[3] - roi[1]) * inspection.zoom;
                          setInspectionReady(ok);
                          setFailed(!ok);
                          if (ok) setViewed((prev) => new Set(prev).add(index));
                        }}
                        onError={() => setFailed(true)}
                      />
                      <svg
                        className="pointer-events-none absolute inset-0 size-full"
                        viewBox={[roi[0], roi[1], roi[2] - roi[0], roi[3] - roi[1]].join(" ")}
                      >
                        {showBoxes && <Outline rect={inspection.original_xyxy} color={original} />}
                        {showEstimate && inspection.estimated_xyxy && (
                          <Outline rect={inspection.estimated_xyxy} color={estimate} dotted />
                        )}
                        {showBoxes && !excluded.has(index) && changed[index] && (
                          <Outline rect={finalRect} color={revision} />
                        )}
                      </svg>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                    <label className="flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={showBoxes}
                        onChange={(ev) => setShowBoxes(ev.target.checked)}
                      />
                      <span className="w-5 border-t-2" style={{ borderColor: original }} />
                      {t("autofight.annotation.reviewOriginal")} · {inspection.zoom}×
                    </label>
                    <label className="flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={showEstimate}
                        onChange={(ev) => setShowEstimate(ev.target.checked)}
                      />
                      <span
                        className="w-5 border-t-2 border-dashed"
                        style={{ borderColor: estimate }}
                      />
                      {inspection.kind === "hp_bar"
                        ? t("autofight.annotation.reviewRim")
                        : t("autofight.annotation.reviewBody")}
                    </label>
                  </div>
                  {inspection.status === "suggested" && inspection.estimated_xyxy ? (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono">
                        {inspection.estimated_xyxy.join(" ")}
                        {inspection.evidence.delta_xyxy &&
                          " → " + inspection.evidence.delta_xyxy.join(" ")}
                      </span>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={
                          review.preview || !inspectionReady || saving || excluded.has(index)
                        }
                        onClick={() => update(inspection.estimated_xyxy)}
                      >
                        {t("autofight.annotation.reviewUseEstimate")}
                      </Button>
                    </div>
                  ) : (
                    <p className="text-amber-700 dark:text-amber-400">
                      {t("autofight.annotation.reviewUncertain")} · {inspection.reason}
                    </p>
                  )}
                  <div className="flex flex-wrap items-center gap-1 font-mono">
                    {(["left", "top", "right", "bottom"] as const).map((side, i) => {
                      const value =
                        inspection.evidence[(side + "_support") as keyof BoxInspection["evidence"]];
                      return (
                        <label className="min-w-14 flex-1" key={side}>
                          <span className="block">
                            {" "}
                            {
                              [
                                t("autofight.annotation.pixelLeft"),
                                t("autofight.annotation.pixelTop"),
                                t("autofight.annotation.pixelRight"),
                                t("autofight.annotation.pixelBottom"),
                              ][i]
                            }
                            {typeof value === "number" && " · " + Math.round(100 * value) + "%"}
                          </span>
                          <input
                            type="number"
                            step={1}
                            value={finalRect[i]}
                            disabled={review.preview || saving || excluded.has(index)}
                            onChange={(e) => {
                              const val = e.target.valueAsNumber;
                              if (Number.isInteger(val)) {
                                const next: [number, number, number, number] = [...finalRect];
                                next[i] = val;
                                update(next);
                              }
                            }}
                            className="mt-1 h-8 w-full rounded border border-input bg-background px-1"
                          />
                        </label>
                      );
                    })}
                    <Button
                      variant="ghost"
                      size="sm"
                      className="self-end"
                      aria-label={t("autofight.annotation.reviewOriginal")}
                      disabled={!changed[index] || saving}
                      onClick={() => update(null)}
                    >
                      <RotateCcw className="size-4" />
                    </Button>
                  </div>
                  <div className="text-muted-foreground">
                    {t("autofight.annotation.reviewPixelHint")}
                  </div>
                  <div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-testid="review-exclude"
                      hidden={review.preview}
                      disabled={saving || !inspectionReady}
                      onClick={() => {
                        const next = new Set(excluded);
                        if (next.has(index)) next.delete(index);
                        else next.add(index);
                        setExcluded(next);
                        setBodyChecked(false);
                        setHpChecked(false);
                        setShowBoxes(true);
                      }}
                    >
                      {excluded.has(index)
                        ? t("autofight.annotation.reviewRestore")
                        : t("autofight.annotation.reviewExclude")}
                    </Button>
                    {allExcluded && (
                      <p role="alert" className="mt-1 text-amber-600 dark:text-amber-400">
                        {t("autofight.annotation.reviewAllExcluded")}
                      </p>
                    )}
                  </div>
                </>
              ) : (
                <div role="status" className="h-32 animate-pulse rounded bg-muted" />
              )}
            </div>
          )}
        </div>
        {!review.preview && (
          <div className="space-y-2 border-t border-border pt-3">
            {!valid && !saving && (
              <p role="alert" className="text-destructive">
                {t("autofight.annotation.reviewUnavailable")}
              </p>
            )}
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                data-testid="review-body"
                disabled={!canConfirm}
                checked={bodyChecked}
                onChange={(e) => setBodyChecked(e.target.checked)}
              />
              {t("autofight.annotation.calibrationBody")}
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                data-testid="review-bars"
                disabled={!canConfirm}
                checked={hpChecked}
                onChange={(e) => setHpChecked(e.target.checked)}
              />
              {t("autofight.annotation.calibrationBars")}
            </label>
            <Button
              disabled={!canConfirm || !hpChecked || !bodyChecked || saving}
              data-testid="review-confirm"
              onClick={() => void confirm()}
            >
              {review.issueId && !modified
                ? t("autofight.annotation.reviewAccept")
                : correctedDraft
                  ? t("autofight.annotation.reviewDraft")
                  : t("autofight.annotation.reviewConfirm")}
            </Button>
          </div>
        )}
      </div>
    </Modal>
  );
}
