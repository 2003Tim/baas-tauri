#!/usr/bin/env python3
"""OpenCV frame-by-frame video encoder, flicker analyzer & BEFORE/AFTER comparator
for BAAS Annotation Workbench E2E recordings.

Runs under a Python environment with cv2, numpy, and Pillow (e.g. BAAS .venv).
Reads captured Chrome compositor screencast frames + event metadata, encodes playable MP4
recordings, analyzes every frame inside the annotation canvas ROI for:
  - dark / blank / empty-grid flash frames (#131b2e, #0b101b, #020617)
  - abnormal luminance / background transient V-shaped flicker frames
  - box-on-blank-grid & split/double-paint desync frames
  - frame-switch visual settle latency (p50 / p95 ms)
and produces high-resolution annotated contact-sheet PNG montages for human visual inspection.
"""

from __future__ import annotations

import argparse
import json
import math
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont


# Canvas dark backdrop / unloaded-frame surface colors in BGR.
# #131b2e (frame surface background) -> RGB (19, 27, 46) -> BGR (46, 27, 19)
# #0b101b (workspace backdrop)       -> RGB (11, 16, 27) -> BGR (27, 16, 11)
# #020617 (bg-slate-950 container)   -> RGB (2, 6, 23)   -> BGR (23, 6, 2)
DARK_SURFACES_BGR = np.array(
    [
        [46, 27, 19],
        [27, 16, 11],
        [23, 6, 2],
    ],
    dtype=np.int16,
)


def compute_canvas_inner_roi(
    img_w: int,
    img_h: int,
    canvas_box: dict[str, float] | None,
    dpr: float = 1.0,
) -> tuple[int, int, int, int]:
    """Return (x1, y1, x2, y2) covering the inner game-frame region inside the canvas."""
    if canvas_box:
        cx = int(round(canvas_box["x"] * dpr))
        cy = int(round(canvas_box["y"] * dpr))
        cw = int(round(canvas_box["width"] * dpr))
        ch = int(round(canvas_box["height"] * dpr))
    else:
        cx, cy, cw, ch = int(img_w * 0.08), int(img_h * 0.12), int(img_w * 0.65), int(img_h * 0.72)

    cx = max(0, min(img_w - 1, cx))
    cy = max(0, min(img_h - 1, cy))
    cw = max(32, min(img_w - cx, cw))
    ch = max(32, min(img_h - cy, ch))

    pad = int(round(18 * dpr))
    avail_w = max(32, cw - 2 * pad)
    avail_h = max(32, ch - 2 * pad)
    scale = min(avail_w / 1280.0, avail_h / 720.0)
    fw = int(round(1280.0 * scale))
    fh = int(round(720.0 * scale))
    fx = cx + (cw - fw) // 2
    fy = cy + (ch - fh) // 2

    inset_x = max(8, int(fw * 0.08))
    inset_y = max(8, int(fh * 0.08))
    x1 = max(cx, fx + inset_x)
    y1 = max(cy, fy + inset_y)
    x2 = min(cx + cw, fx + fw - inset_x)
    y2 = min(cy + ch, fy + fh - inset_y)
    if x2 <= x1 + 16 or y2 <= y1 + 16:
        return (cx, cy, cx + cw, cy + ch)
    return (x1, y1, x2, y2)


def analyze_roi_frame(roi_bgr: np.ndarray) -> dict[str, Any]:
    """Compute dark-backdrop/blank-grid ratio, luminance, saturation, and vivid-overlay metrics."""
    small = roi_bgr[::2, ::2]
    hsv = cv2.cvtColor(small, cv2.COLOR_BGR2HSV)
    gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)

    pix = small.astype(np.int16)
    min_l1 = None
    for ref in DARK_SURFACES_BGR:
        dist = np.abs(pix - ref).sum(axis=2)
        min_l1 = dist if min_l1 is None else np.minimum(min_l1, dist)

    is_dark_surface = (min_l1 <= 26) | (gray < 28)
    dark_ratio = float(np.mean(is_dark_surface))

    dist_grid_bg = np.abs(pix - DARK_SURFACES_BGR[0]).sum(axis=2)
    grid_surface_ratio = float(np.mean(dist_grid_bg <= 24))

    vivid_mask = (hsv[:, :, 1] >= 120) & (hsv[:, :, 2] >= 130)
    vivid_ratio = float(np.mean(vivid_mask))

    mean_luma = float(np.mean(gray))
    median_luma = float(np.median(gray))
    std_luma = float(np.std(gray))

    is_blank_or_dark_flash = (dark_ratio >= 0.52) or (grid_surface_ratio >= 0.45)
    is_boxes_on_blank_grid = is_blank_or_dark_flash and (vivid_ratio >= 0.0025)

    return {
        "dark_ratio": round(dark_ratio, 4),
        "grid_surface_ratio": round(grid_surface_ratio, 4),
        "vivid_ratio": round(vivid_ratio, 5),
        "mean_luma": round(mean_luma, 2),
        "median_luma": round(median_luma, 2),
        "std_luma": round(std_luma, 2),
        "is_blank_or_dark_flash": bool(is_blank_or_dark_flash),
        "is_boxes_on_blank_grid": bool(is_boxes_on_blank_grid),
    }


def encode_mp4(frame_paths: list[Path], out_mp4: Path, fps: float = 30.0) -> dict[str, Any]:
    """Encode a list of image frames into an MP4 video via OpenCV."""
    if not frame_paths:
        return {"path": str(out_mp4), "frames": 0, "ok": False}
    first = cv2.imread(str(frame_paths[0]))
    if first is None:
        return {"path": str(out_mp4), "frames": 0, "ok": False}
    h, w = first.shape[:2]
    out_mp4.parent.mkdir(parents=True, exist_ok=True)
    fourcc = cv2.VideoWriter_fourcc(*"mp4v")
    writer = cv2.VideoWriter(str(out_mp4), fourcc, fps, (w, h))
    written = 0
    for p in frame_paths:
        img = cv2.imread(str(p))
        if img is None:
            continue
        if img.shape[0] != h or img.shape[1] != w:
            img = cv2.resize(img, (w, h))
        writer.write(img)
        written += 1
    writer.release()
    return {
        "path": str(out_mp4),
        "frames": written,
        "width": w,
        "height": h,
        "fps": fps,
        "bytes": out_mp4.stat().st_size if out_mp4.exists() else 0,
        "ok": written > 0 and out_mp4.exists() and out_mp4.stat().st_size > 0,
    }


def make_contact_sheet(
    items: list[tuple[Path, str, bool]],
    out_png: Path,
    cols: int = 4,
    tile_w: int = 420,
    title: str = "",
) -> str | None:
    """Create a crisp annotated contact sheet PNG of key sequential frames."""
    if not items:
        return None
    loaded: list[tuple[Image.Image, str, bool]] = []
    for path, caption, highlight in items:
        if not path.exists():
            continue
        im = Image.open(path).convert("RGB")
        loaded.append((im, caption, highlight))
    if not loaded:
        return None

    src_w, src_h = loaded[0][0].size
    tile_h = int(round(tile_w * (src_h / float(src_w))))
    cap_h = 44
    pad = 8
    header_h = 36 if title else 0
    rows = math.ceil(len(loaded) / cols)
    sheet_w = cols * (tile_w + pad) + pad
    sheet_h = header_h + rows * (tile_h + cap_h + pad) + pad

    sheet = Image.new("RGB", (sheet_w, sheet_h), (18, 20, 26))
    draw = ImageDraw.Draw(sheet)
    try:
        font = ImageFont.truetype("C:/Windows/Fonts/consola.ttf", 13)
        title_font = ImageFont.truetype("C:/Windows/Fonts/consolab.ttf", 16)
    except Exception:
        font = ImageFont.load_default()
        title_font = font

    if title:
        draw.text((pad, 9), title, fill=(240, 245, 255), font=title_font)

    for idx, (im, caption, highlight) in enumerate(loaded):
        r = idx // cols
        c = idx % cols
        x = pad + c * (tile_w + pad)
        y = header_h + pad + r * (tile_h + cap_h + pad)
        resized = im.resize((tile_w, tile_h), Image.Resampling.LANCZOS)
        sheet.paste(resized, (x, y))
        border_color = (255, 70, 70) if highlight else (70, 85, 110)
        border_w = 3 if highlight else 1
        draw.rectangle([x, y, x + tile_w - 1, y + tile_h - 1], outline=border_color, width=border_w)
        cap_bg = (90, 20, 20) if highlight else (28, 32, 42)
        draw.rectangle([x, y + tile_h, x + tile_w - 1, y + tile_h + cap_h - 1], fill=cap_bg)
        lines = caption.split("\n")[:2]
        for li, line in enumerate(lines):
            draw.text((x + 6, y + tile_h + 5 + li * 17), line, fill=(238, 242, 248), font=font)

    out_png.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out_png)
    return str(out_png)


def percentile(values: list[float], p: float) -> float | None:
    if not values:
        return None
    arr = sorted(values)
    k = (len(arr) - 1) * (p / 100.0)
    f = math.floor(k)
    c = math.ceil(k)
    if f == c:
        return round(arr[int(k)], 2)
    return round(arr[f] * (c - k) + arr[c] * (k - f), 2)


def analyze_segment(segment_dir: Path, make_montages: bool = True) -> dict[str, Any]:
    """Analyze a single recorded screencast segment directory containing metadata.json and frames/."""
    meta_path = segment_dir / "metadata.json"
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    frame_records: list[dict[str, Any]] = meta.get("frames", [])
    events: list[dict[str, Any]] = meta.get("events", [])
    canvas_box = meta.get("canvas_box")
    dpr = float(meta.get("dpr", 1.0))

    frame_paths = [segment_dir / rec["file"] for rec in frame_records]
    mp4_info = encode_mp4(frame_paths, segment_dir / f"{segment_dir.name}.mp4", fps=30.0)

    raw_rois_gray: list[np.ndarray] = []
    per_frame: list[dict[str, Any]] = []
    roi_rect: tuple[int, int, int, int] | None = None

    for idx, (rec, fpath) in enumerate(zip(frame_records, frame_paths)):
        img = cv2.imread(str(fpath))
        if img is None:
            continue
        if roi_rect is None:
            roi_rect = compute_canvas_inner_roi(img.shape[1], img.shape[0], canvas_box, dpr)
        x1, y1, x2, y2 = roi_rect
        roi = img[y1:y2, x1:x2]
        metrics = analyze_roi_frame(roi)
        small_gray = cv2.cvtColor(cv2.resize(roi, (320, 180)), cv2.COLOR_BGR2GRAY)
        raw_rois_gray.append(small_gray)

        if idx > 0:
            mad_prev = float(
                np.mean(
                    np.abs(small_gray.astype(np.float32) - raw_rois_gray[-2].astype(np.float32))
                )
            )
        else:
            mad_prev = 0.0

        entry = {
            "seq": idx,
            "t_ms": round(float(rec["t_ms"]), 2),
            "file": rec["file"],
            "store_frame_idx": rec.get("store_frame_idx"),
            "store_has_bitmap": rec.get("store_has_bitmap"),
            "store_frame_loaded": rec.get("store_frame_loaded"),
            "store_boxes_count": rec.get("store_boxes_count"),
            "mad_prev": round(mad_prev, 2),
            **metrics,
        }
        per_frame.append(entry)

    # Verify the encoded MP4 itself can be decoded cleanly and count blank frames directly in MP4.
    mp4_blank_frames = 0
    mp4_decoded_frames = 0
    if mp4_info.get("ok") and roi_rect is not None:
        cap = cv2.VideoCapture(mp4_info["path"])
        x1, y1, x2, y2 = roi_rect
        while True:
            ok, vframe = cap.read()
            if not ok:
                break
            mp4_decoded_frames += 1
            if analyze_roi_frame(vframe[y1:y2, x1:x2])["is_blank_or_dark_flash"]:
                mp4_blank_frames += 1
        cap.release()

    # Detect V-shaped transient luminance/pixel flicker spikes across consecutive frames.
    # Exclude intentional user step reversals where prev & next have the exact same store_frame_idx
    # separated by >=2 deliberate step events over >350ms, while ALWAYS flagging any blank/dark
    # flash or any rapid (<350ms) transient jump-and-revert spike.
    step_times = [float(e["t_ms"]) for e in events if e.get("kind") in ("step", "jump")]
    nav_transition_times = [
        float(e["t_ms"]) for e in events if e.get("kind") in ("hold_start", "hold_end", "jump")
    ]
    luma_spike_indices: list[int] = []
    double_step_desync_events: list[dict[str, Any]] = []

    for i in range(1, len(per_frame) - 1):
        prev_f = per_frame[i - 1]
        cur_f = per_frame[i]
        next_f = per_frame[i + 1]
        dt_span = next_f["t_ms"] - prev_f["t_ms"]
        if dt_span > 800.0:
            cur_f["is_luma_spike_flicker"] = False
            continue
        steps_in_span = sum(1 for st in step_times if prev_f["t_ms"] <= st <= next_f["t_ms"])
        has_hold_or_jump_in_span = any(
            (prev_f["t_ms"] - 80.0) <= nt <= (next_f["t_ms"] + 20.0)
            for nt in nav_transition_times
        )
        # Exclude intentional direction reversals (e.g. A->B->A via deliberate reverse step or
        # release+reverse hold, or explicit timeline click jumps to distant frames) when NO frame
        # in the triplet is blank/dark and frame indices genuinely changed as commanded.
        no_blank_in_triplet = (
            not cur_f["is_blank_or_dark_flash"]
            and not prev_f["is_blank_or_dark_flash"]
            and not next_f["is_blank_or_dark_flash"]
        )
        intentional_reverse = no_blank_in_triplet and (
            (
                dt_span > 350.0
                and steps_in_span >= 2
                and prev_f["store_frame_idx"] == next_f["store_frame_idx"]
                and cur_f["store_frame_idx"] != prev_f["store_frame_idx"]
            )
            or (
                has_hold_or_jump_in_span
                and cur_f["store_frame_idx"] != next_f["store_frame_idx"]
                and (
                    cur_f["store_frame_idx"] != prev_f["store_frame_idx"]
                    or prev_f["store_frame_idx"] != next_f["store_frame_idx"]
                )
            )
        )
        if intentional_reverse:
            cur_f["is_luma_spike_flicker"] = False
            continue

        dl1 = cur_f["mean_luma"] - prev_f["mean_luma"]
        dl2 = next_f["mean_luma"] - cur_f["mean_luma"]
        mad_12 = float(
            np.mean(
                np.abs(raw_rois_gray[i - 1].astype(np.float32) - raw_rois_gray[i].astype(np.float32))
            )
        )
        mad_23 = float(
            np.mean(
                np.abs(raw_rois_gray[i].astype(np.float32) - raw_rois_gray[i + 1].astype(np.float32))
            )
        )
        mad_13 = float(
            np.mean(
                np.abs(
                    raw_rois_gray[i - 1].astype(np.float32) - raw_rois_gray[i + 1].astype(np.float32)
                )
            )
        )

        is_luma_v = (dl1 * dl2 < 0) and (abs(dl1) >= 18.0) and (abs(dl2) >= 18.0)
        is_transient_revert = (
            mad_12 >= 18.0
            and mad_23 >= 18.0
            and mad_13 <= 0.65 * min(mad_12, mad_23)
        )
        cur_f["is_luma_spike_flicker"] = bool(is_luma_v or is_transient_revert)
        if cur_f["is_luma_spike_flicker"]:
            luma_spike_indices.append(i)

    # Compute per-step switch latency and detect split/double-paint transitions after each step event.
    step_events = [e for e in events if e.get("kind") in ("step", "jump")]
    switch_latencies_ms: list[float] = []
    for ei, ev in enumerate(step_events):
        t0 = float(ev["t_ms"])
        # Only inspect single-step settle window up to next event (or 1500ms if final step).
        next_ev_t = None
        for other in events:
            ot = float(other["t_ms"])
            if ot > t0 + 1.0:
                next_ev_t = ot
                break
        window_end = min(next_ev_t if next_ev_t is not None else t0 + 1500.0, t0 + 1500.0)
        post_frames = [f for f in per_frame if t0 <= f["t_ms"] < window_end]
        if not post_frames:
            continue

        pre_candidates = [f for f in per_frame if f["t_ms"] < t0]
        pre_seq = pre_candidates[-1]["seq"] if pre_candidates else 0
        pre_gray = raw_rois_gray[pre_seq]

        changed_frames: list[dict[str, Any]] = []
        first_non_blank_changed: dict[str, Any] | None = None
        saw_blank_before_settle = False

        for pf in post_frames:
            mad_from_pre = float(
                np.mean(
                    np.abs(raw_rois_gray[pf["seq"]].astype(np.float32) - pre_gray.astype(np.float32))
                )
            )
            if pf["is_blank_or_dark_flash"]:
                saw_blank_before_settle = True
            if mad_from_pre >= 2.0:
                changed_frames.append(pf)
                if not pf["is_blank_or_dark_flash"] and first_non_blank_changed is None:
                    first_non_blank_changed = pf

        if first_non_blank_changed is not None:
            settled = first_non_blank_changed
            for pf in changed_frames:
                if pf["seq"] > first_non_blank_changed["seq"] and pf["mad_prev"] >= 1.8:
                    settled = pf
            switch_latencies_ms.append(max(0.0, settled["t_ms"] - t0))

            if saw_blank_before_settle or (
                settled["seq"] > first_non_blank_changed["seq"]
                and any(
                    pf["mad_prev"] >= 2.5
                    for pf in changed_frames
                    if pf["seq"] > first_non_blank_changed["seq"]
                )
            ):
                double_step_desync_events.append(
                    {
                        "event_t_ms": round(t0, 2),
                        "label": ev.get("label", ""),
                        "saw_blank_before_settle": saw_blank_before_settle,
                        "first_non_blank_seq": first_non_blank_changed["seq"],
                        "settled_seq": settled["seq"],
                        "settle_ms": round(settled["t_ms"] - t0, 2),
                    }
                )

    blank_indices = [f["seq"] for f in per_frame if f["is_blank_or_dark_flash"]]
    boxes_on_blank_indices = [f["seq"] for f in per_frame if f["is_boxes_on_blank_grid"]]

    montage_paths: list[str] = []
    if make_montages and per_frame:
        if blank_indices or luma_spike_indices:
            anchor = blank_indices[0] if blank_indices else luma_spike_indices[0]
            start_i = max(0, anchor - 2)
            end_i = min(len(per_frame), start_i + 12)
            title_tag = f"{segment_dir.name} - Flicker Sequence (frames {start_i}..{end_i - 1})"
        else:
            trans_indices = [f["seq"] for f in per_frame if f["mad_prev"] >= 2.5]
            if trans_indices:
                start_i = max(0, trans_indices[0] - 1)
                end_i = min(len(per_frame), start_i + 12)
            else:
                start_i = 0
                end_i = min(len(per_frame), 12)
            title_tag = f"{segment_dir.name} - Clean Transition Sequence (frames {start_i}..{end_i - 1})"

        seq_items: list[tuple[Path, str, bool]] = []
        for idx in range(start_i, end_i):
            f = per_frame[idx]
            flag = bool(f["is_blank_or_dark_flash"] or f.get("is_luma_spike_flicker"))
            tag = (
                "FLASH!"
                if f["is_blank_or_dark_flash"]
                else ("SPIKE!" if f.get("is_luma_spike_flicker") else "OK")
            )
            cap = (
                f"seq={f['seq']} t={f['t_ms']:.0f}ms fIdx={f['store_frame_idx']} [{tag}]\n"
                f"dark={f['dark_ratio']:.2f} luma={f['mean_luma']:.1f} mad={f['mad_prev']:.1f} boxes={f['store_boxes_count']}"
            )
            seq_items.append((segment_dir / f["file"], cap, flag))

        m1 = make_contact_sheet(
            seq_items,
            segment_dir / f"{segment_dir.name}_montage_sequence.png",
            cols=4,
            tile_w=420,
            title=title_tag,
        )
        if m1:
            montage_paths.append(m1)

        if len(per_frame) > 16:
            sample_idxs = sorted(
                set(int(round(i * (len(per_frame) - 1) / 11.0)) for i in range(12))
            )
            ov_items: list[tuple[Path, str, bool]] = []
            for idx in sample_idxs:
                f = per_frame[idx]
                flag = bool(f["is_blank_or_dark_flash"] or f.get("is_luma_spike_flicker"))
                tag = (
                    "FLASH!"
                    if f["is_blank_or_dark_flash"]
                    else ("SPIKE!" if f.get("is_luma_spike_flicker") else "OK")
                )
                cap = (
                    f"seq={f['seq']} t={f['t_ms']:.0f}ms fIdx={f['store_frame_idx']} [{tag}]\n"
                    f"dark={f['dark_ratio']:.2f} luma={f['mean_luma']:.1f} mad={f['mad_prev']:.1f}"
                )
                ov_items.append((segment_dir / f["file"], cap, flag))
            m2 = make_contact_sheet(
                ov_items,
                segment_dir / f"{segment_dir.name}_montage_overview.png",
                cols=4,
                tile_w=420,
                title=f"{segment_dir.name} - Full Segment Overview ({len(per_frame)} captured frames)",
            )
            if m2:
                montage_paths.append(m2)

    summary = {
        "segment": segment_dir.name,
        "sample_id": meta.get("sample_id"),
        "roi_rect": list(roi_rect) if roi_rect else None,
        "captured_frames": len(per_frame),
        "raf_null_bitmap_ticks": meta.get("raf_null_bitmap_ticks"),
        "raf_unloaded_ticks": meta.get("raf_unloaded_ticks"),
        "mp4_info": mp4_info,
        "mp4_decoded_frames": mp4_decoded_frames,
        "mp4_blank_frames": mp4_blank_frames,
        "blank_or_dark_flash_frames": len(blank_indices),
        "blank_or_dark_flash_ratio": round(len(blank_indices) / max(1, len(per_frame)), 4),
        "blank_frame_seqs": blank_indices[:30],
        "boxes_on_blank_grid_frames": len(boxes_on_blank_indices),
        "luma_spike_flicker_frames": len(luma_spike_indices),
        "luma_spike_seqs": luma_spike_indices[:30],
        "double_step_desync_count": len(double_step_desync_events),
        "double_step_desync_samples": double_step_desync_events[:10],
        "switch_count": len(switch_latencies_ms),
        "switch_latency_p50_ms": percentile(switch_latencies_ms, 50),
        "switch_latency_p95_ms": percentile(switch_latencies_ms, 95),
        "switch_latency_max_ms": round(max(switch_latencies_ms), 2) if switch_latencies_ms else None,
        "montages": montage_paths,
    }
    report = {"summary": summary, "frames": per_frame}
    (segment_dir / "analysis.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    return summary


def compare_reports(before_summary: Path, after_summary: Path, out_json: Path | None) -> dict[str, Any]:
    before_list = json.loads(before_summary.read_text(encoding="utf-8"))
    after_list = json.loads(after_summary.read_text(encoding="utf-8"))
    bmap = {item["segment"]: item for item in before_list}
    amap = {item["segment"]: item for item in after_list}
    rows: list[dict[str, Any]] = []
    for seg in sorted(set(bmap.keys()) | set(amap.keys())):
        b = bmap.get(seg)
        a = amap.get(seg)
        rows.append(
            {
                "segment": seg,
                "before_frames": b["captured_frames"] if b else None,
                "after_frames": a["captured_frames"] if a else None,
                "before_blank_flash": b["blank_or_dark_flash_frames"] if b else None,
                "after_blank_flash": a["blank_or_dark_flash_frames"] if a else None,
                "before_boxes_on_blank": b["boxes_on_blank_grid_frames"] if b else None,
                "after_boxes_on_blank": a["boxes_on_blank_grid_frames"] if a else None,
                "before_luma_spikes": b["luma_spike_flicker_frames"] if b else None,
                "after_luma_spikes": a["luma_spike_flicker_frames"] if a else None,
                "before_desync": b["double_step_desync_count"] if b else None,
                "after_desync": a["double_step_desync_count"] if a else None,
                "before_p50_ms": b["switch_latency_p50_ms"] if b else None,
                "after_p50_ms": a["switch_latency_p50_ms"] if a else None,
                "before_p95_ms": b["switch_latency_p95_ms"] if b else None,
                "after_p95_ms": a["switch_latency_p95_ms"] if a else None,
            }
        )
    comparison = {
        "before_total_blank_flash": sum(item["blank_or_dark_flash_frames"] for item in before_list),
        "after_total_blank_flash": sum(item["blank_or_dark_flash_frames"] for item in after_list),
        "before_total_boxes_on_blank": sum(item["boxes_on_blank_grid_frames"] for item in before_list),
        "after_total_boxes_on_blank": sum(item["boxes_on_blank_grid_frames"] for item in after_list),
        "before_total_luma_spikes": sum(item["luma_spike_flicker_frames"] for item in before_list),
        "after_total_luma_spikes": sum(item["luma_spike_flicker_frames"] for item in after_list),
        "before_total_desync": sum(item["double_step_desync_count"] for item in before_list),
        "after_total_desync": sum(item["double_step_desync_count"] for item in after_list),
        "segments": rows,
    }
    if out_json:
        out_json.parent.mkdir(parents=True, exist_ok=True)
        out_json.write_text(json.dumps(comparison, ensure_ascii=False, indent=2), encoding="utf-8")
    return comparison


def main() -> None:
    parser = argparse.ArgumentParser(description="Analyze recorded annotation screencast segments.")
    parser.add_argument("target", type=Path, help="Segment dir, parent dir, or BEFORE summary json with --compare")
    parser.add_argument("--no-montages", action="store_true")
    parser.add_argument("--compare", type=Path, default=None, help="Compare BEFORE summary JSON (target) vs AFTER summary JSON")
    parser.add_argument("--out", type=Path, default=None, help="Output JSON path for --compare")
    args = parser.parse_args()

    if args.compare is not None:
        comp = compare_reports(args.target, args.compare, args.out)
        print(json.dumps(comp, ensure_ascii=False, indent=2))
        return

    target: Path = args.target
    if (target / "metadata.json").exists():
        segments = [target]
    else:
        segments = sorted(
            [p for p in target.iterdir() if p.is_dir() and (p / "metadata.json").exists()]
        )

    results = [analyze_segment(seg, make_montages=not args.no_montages) for seg in segments]
    out_summary = target / "video_analysis_summary.json"
    out_summary.write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(results, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
