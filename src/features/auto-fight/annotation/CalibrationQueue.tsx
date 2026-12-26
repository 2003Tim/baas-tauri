import { useEffect, useState } from "react";
import { Check, ClipboardCheck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { useAppTranslation } from "@/shared/useAppTranslation";
import { useAutoFightAnnotationStore as useStore } from "@/store/useAutoFightAnnotationStore";
import { buildFramePngUrl, requestJson } from "./api/annotatorClient";

type Split = "calibration" | "regression" | "blind_random";
interface Entry {
  split: Split;
  sample_id: string;
  frame_idx: number;
  available: boolean;
  confirmed: boolean;
}

type Queue = { entries: Entry[]; confirmed: number };
const keyOf = (entry: Entry) => entry.sample_id + "/" + entry.frame_idx;

export function CalibrationQueue() {
  const { t } = useAppTranslation();
  const [open, setOpen] = useState(false);
  const [queue, setQueue] = useState<Queue | null>(null);
  const [error, setError] = useState(false);
  const [selected, setSelected] = useState<Entry | null>(null);
  const baseUrl = useStore((s) => s.baseUrl);
  const online = useStore((s) => s.daemonOnline);
  const title = t("autofight.annotation.calibrationTitle");
  const groups = {
    calibration: t("autofight.annotation.calibrationSet"),
    regression: t("autofight.annotation.calibrationRegression"),
    blind_random: t("autofight.annotation.calibrationBlind"),
  };
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const { signal } = controller;
    setSelected(null);
    setQueue(null);
    setError(false);
    requestJson<Queue>("/api/v1/calibration", {}, { baseUrl, signal })
      .then((data) => {
        if (signal.aborted) return;
        const s = useStore.getState();
        setQueue(data);
        setSelected(
          data.entries.find((e) => e.sample_id === s.sampleId && e.frame_idx === s.frameIdx) ??
            data.entries.find((e) => e.available && !e.confirmed) ??
            data.entries.find((e) => e.available) ??
            null
        );
      })
      .catch(() => {
        if (!signal.aborted) setError(true);
      });
    return () => controller.abort();
  }, [open, baseUrl]);
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        disabled={!online}
        data-testid="calibration-open"
        onClick={() => {
          useStore.getState().setPlaying(false);
          setOpen(true);
        }}
      >
        <ClipboardCheck aria-hidden="true" />
        {title}
      </Button>
      {open && (
        <Modal isOpen title={title} width={72} onClose={() => setOpen(false)}>
          {error ? (
            <div role="alert">{t("autofight.annotation.calibrationUnavailable")}</div>
          ) : !queue ? (
            <span aria-busy>…</span>
          ) : (
            <div className="grid gap-4 lg:grid-cols-[16rem_minmax(0,1fr)]">
              <aside className="max-h-[28vh] space-y-3 overflow-y-auto pr-2 lg:max-h-[68vh]">
                <div className="text-sm font-medium tabular-nums">
                  {title} · {queue.confirmed} / {queue.entries.length}
                </div>
                {(Object.keys(groups) as Split[]).map((split) => {
                  const entries = queue.entries.filter((e) => e.split === split);
                  const samples = [...new Set(entries.map((e) => e.sample_id))];
                  return (
                    <section key={split} className="space-y-2">
                      <h4 className="text-xs font-semibold text-primary">
                        {groups[split]} · {entries.length}
                      </h4>
                      {samples.map((sid) => (
                        <div key={sid}>
                          <div className="break-all text-xs text-muted-foreground">{sid}</div>
                          <div className="mt-1 flex flex-wrap gap-1">
                            {entries
                              .filter((e) => e.sample_id === sid)
                              .map((e) => (
                                <Button
                                  type="button"
                                  size="sm"
                                  key={keyOf(e)}
                                  variant={selected === e ? "default" : "outline"}
                                  aria-pressed={selected === e}
                                  disabled={!e.available}
                                  title={
                                    !e.available
                                      ? t("autofight.annotation.calibrationMissing")
                                      : t("autofight.annotation.pixelFrame", { frame: e.frame_idx })
                                  }
                                  onClick={() => setSelected(e)}
                                >
                                  {e.confirmed && <Check className="size-3" />}
                                  {t("autofight.annotation.pixelFrame", { frame: e.frame_idx })}
                                </Button>
                              ))}
                          </div>
                        </div>
                      ))}
                    </section>
                  );
                })}
              </aside>
              {selected ? (
                <CalibrationFrame
                  key={keyOf(selected)}
                  entry={selected}
                  close={() => setOpen(false)}
                />
              ) : (
                <div>{t("autofight.annotation.calibrationMissing")}</div>
              )}
            </div>
          )}
        </Modal>
      )}
    </>
  );
}

function CalibrationFrame({ entry, close }: { entry: Entry; close: () => void }) {
  const { t } = useAppTranslation();
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [reveal, setReveal] = useState(false);
  const [body, setBody] = useState(false);
  const [bars, setBars] = useState(false);
  const [busy, setBusy] = useState(false);
  const { sample_id: sid, frame_idx: f } = entry;
  const baseUrl = useStore((s) => s.baseUrl);
  const pending = useStore((s) => s.pendingCount > 0);
  const labels = useStore((s) => s.labelsSha256);
  const boxes = useStore((s) => s.currentBoxes);
  const names = useStore((s) => s.yoloClasses);
  const saved = useStore(
    (s) =>
      s.sampleId === sid &&
      s.frameIdx === f &&
      s.currentFrameLoaded &&
      s.currentLabelSource === 2 &&
      s.writerLease === "ui" &&
      !s.conflictState
  );
  const ready = loaded && saved && !pending && !failed;
  useEffect(() => {
    setReveal(false);
    setBody(false);
    setBars(false);
  }, [ready, labels, boxes]);

  async function navigate() {
    if (useStore.getState().pendingCount) return;
    setBusy(true);
    try {
      if (await useStore.getState().openSample(sid, f)) close();
      else toast.error(t("autofight.annotation.calibrationUnavailable"));
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    if (!ready || !reveal || !body || !bars || busy) return;
    setBusy(true);
    try {
      const res = await requestJson<{ confirmed: boolean }>(
        "/api/v1/samples/" + encodeURIComponent(sid) + "/review",
        {
          method: "POST",
          body: JSON.stringify({
            op: "confirm_calibration",
            actor: "human_ui",
            frame_idx: f,
            expected_labels_sha256: labels,
            body_checked: body,
            hp_checked: bars,
          }),
        },
        { baseUrl }
      );
      if (!res.confirmed) throw new Error(t("autofight.annotation.calibrationUnavailable"));
      close();
    } catch (err) {
      setBody(false);
      setBars(false);
      toast.error(
        err instanceof Error ? err.message : t("autofight.annotation.calibrationUnavailable")
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="min-w-0 space-y-3">
      <p className="break-all text-xs font-medium">
        {sid} · {t("autofight.annotation.pixelFrame", { frame: f })} / #{f + 1}
      </p>
      <p className="text-xs text-muted-foreground">{t("autofight.annotation.calibrationHint")}</p>
      <div className="relative w-full">
        <img
          className="block w-full rounded"
          src={buildFramePngUrl(sid, f, baseUrl)}
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
          alt={
            t("autofight.annotation.calibrationInspect") +
            " " +
            t("autofight.annotation.pixelFrame", { frame: f })
          }
        />
        {ready && reveal && (
          <svg
            className="pointer-events-none absolute inset-0 size-full"
            viewBox="0 0 1280 720"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            {boxes.map((b, i) => {
              const name = names.find((c) => c.id === b.cls)?.name ?? String(b.cls);
              const left = (b.cx - b.w / 2) * 1280,
                top = (b.cy - b.h / 2) * 720;
              return (
                <g key={i}>
                  <rect
                    x={left}
                    y={top}
                    width={b.w * 1280}
                    height={b.h * 720}
                    fill="none"
                    stroke={name === "stu_h_bar" ? "#facc15" : "#38bdf8"}
                    strokeWidth={1.5}
                  />
                  <text
                    x={left}
                    y={Math.max(top - 4, 15)}
                    fill="white"
                    stroke="black"
                    strokeWidth={3}
                    paintOrder="stroke"
                    fontSize={16}
                  >
                    {name}
                  </text>
                </g>
              );
            })}
          </svg>
        )}
      </div>
      {failed && <p role="alert">{t("autofight.annotation.calibrationMissing")}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={busy || !loaded || pending || failed}
          onClick={() => void navigate()}
        >
          {t("autofight.annotation.calibrationOpen")}
        </Button>
        {ready && (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              setReveal(!reveal);
              setBody(false);
              setBars(false);
            }}
          >
            {reveal
              ? t("autofight.annotation.calibrationInspect")
              : t("autofight.annotation.calibrationShow")}
          </Button>
        )}
        {!ready && (
          <span className="text-xs text-muted-foreground">
            {pending
              ? t("autofight.annotation.calibrationLocked")
              : t("autofight.annotation.calibrationNeedVerified")}
          </span>
        )}
      </div>
      {ready && reveal && (
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <label className="flex items-center gap-1">
            <input type="checkbox" checked={body} onChange={(e) => setBody(e.target.checked)} />
            {t("autofight.annotation.calibrationBody")}
          </label>
          <label className="flex items-center gap-1">
            <input type="checkbox" checked={bars} onChange={(e) => setBars(e.target.checked)} />
            {t("autofight.annotation.calibrationBars")}
          </label>
          <Button
            size="sm"
            disabled={!body || !bars || busy || entry.confirmed}
            onClick={() => void confirm()}
          >
            {entry.confirmed && <Check />}
            {t("autofight.annotation.calibrationConfirm")}
          </Button>
        </div>
      )}
    </section>
  );
}
