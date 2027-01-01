#!/usr/bin/env python3
"""Real-browser full-stack E2E test suite & video capture driver for BAAS Annotation Workbench.

Runs under system Python with Playwright (`channel="chrome"`), drives the unmodified real
AnnotationWorkbench rendered by Vite (`tests/browser/annotation.html`) against a real
`baas_annotator` HTTP/WS backend:
  - Phase `baseline`: Read-only navigation, flicker capture, and 4-point Ctrl+Z probe on
    real http://127.0.0.1:8765 (ZERO writes/saves to D:/github/datasets/baas_autofight_v2).
  - Phase `full`: Complete end-to-end verification suite covering:
      1. Real dataset sample opening & canvas rendering (27 local samples on 8765);
      2. Slow step, rapid tap burst, held scrub, sudden reverse stop, 100-frame & 256-frame
         window boundary crossing, Shift±10, and 100k timeline click/jump with strict OpenCV
         frame-by-frame anti-flicker assertions (0 blank/dark-grid flashes, 0 box-on-blank
         desyncs, 0 double-step desyncs, plus viewport zoom preservation across frame steps);
      3. 4-point draft per-point Undo (`Ctrl+Z`, `Backspace`, right-click) + Redo (`Ctrl+Y`,
         `Ctrl+Shift+Z`) + toolbar Undo/Redo enabled state + seamless fallback to committed
         frame history stack + `Escape` cancel;
      4. Committed box CRUD (4-point & 2-point create, select, drag-move, corner-handle resize,
         relabel via `H`/squad hotkeys, delete) with full Undo/Redo round-trip;
      5. Core keyboard shortcuts (navigation, zoom/fit, draw modes, verify, unverified/issue
         jumps, Space playback single-clock check, layers/tabs) + input/modal focus protection;
      6. Isolated sandbox copy (`127.0.0.1:8766`, hard-linked `.mcap`) save -> page reload ->
         re-read persistence verification + cryptographic proof that real
         `D:/github/datasets/baas_autofight_v2` has ZERO mutations.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import io
import json
import math
import os
import shutil
import subprocess
import sys
import time
import urllib.request
from pathlib import Path
from typing import Any

from PIL import Image, ImageChops, ImageDraw, ImageFont, ImageStat
from playwright.sync_api import CDPSession, Page, sync_playwright


DEFAULT_VITE_ORIGIN = "http://127.0.0.1:8193"
DEFAULT_READONLY_BACKEND = "http://127.0.0.1:8765"
DEFAULT_SANDBOX_BACKEND = "http://127.0.0.1:8766"
DEFAULT_REAL_DATASET = Path("D:/github/datasets/baas_autofight_v2")
DEFAULT_BAAS_VENV_PYTHON = Path("D:/github/blue_archive_auto_script/.venv/Scripts/python.exe")
DEFAULT_ANNOTATOR_VENV_PYTHON = Path(
    "D:/github/BAAS_Cpp/apps/tools/battle_recorder/python/.venv/Scripts/python.exe"
)
ANALYZER_SCRIPT = Path(__file__).resolve().parent / "video_flicker_analyzer.py"

SAMPLE_WITH_BOXES = "legacy_cvat_yolo_v1_cn_741f"
SAMPLE_BATTLE_LIVE = "20261223_cn_nemu_yesod_b01_hina_dress_mika_costred_30fps"


def wait_for_http_ok(url: str, timeout_s: float = 20.0) -> None:
    deadline = time.monotonic() + timeout_s
    last_err: Exception | None = None
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=2.0) as resp:
                if 200 <= resp.status < 400:
                    return
        except Exception as exc:
            last_err = exc
        time.sleep(0.2)
    raise RuntimeError(f"Service not ready at {url}: {last_err}")


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while True:
            chunk = f.read(1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def snapshot_dataset_fingerprints(dataset_root: Path, sample_ids: list[str]) -> dict[str, Any]:
    """Record SHA-256 and mtime/size of critical files in the real dataset to prove zero mutation."""
    files_to_check: list[Path] = []
    for name in (
        "yolo_classes.yaml",
        "annotation_tasks.json",
        "manifest.parquet",
        "dataset_index.pb",
    ):
        p = dataset_root / name
        if p.exists():
            files_to_check.append(p)
    for sid in sample_ids:
        sdir = dataset_root / "samples" / sid
        if not sdir.exists():
            continue
        for fname in ("metadata.yaml", "labels.pb", "ai_review.json"):
            p = sdir / fname
            if p.exists():
                files_to_check.append(p)
        for mcap in sdir.glob("*.mcap"):
            files_to_check.append(mcap)

    out: dict[str, Any] = {}
    for p in files_to_check:
        st = p.stat()
        rel = str(p.relative_to(dataset_root)).replace("\\", "/")
        entry: dict[str, Any] = {"size": st.st_size, "mtime_ns": st.st_mtime_ns}
        if st.st_size <= 50 * 1024 * 1024:
            entry["sha256"] = sha256_file(p)
        out[rel] = entry
    return out


def build_sandbox_dataset(
    real_root: Path,
    sandbox_root: Path,
    sample_ids: list[str],
) -> None:
    """Create an isolated copy of real samples with NTFS hard-linked .mcap files."""
    if sandbox_root.exists():
        shutil.rmtree(sandbox_root)
    sandbox_root.mkdir(parents=True, exist_ok=True)

    for fname in (
        "yolo_classes.yaml",
        "annotation_tasks.json",
        "manifest.parquet",
        "dataset_index.pb",
    ):
        src = real_root / fname
        if src.exists():
            shutil.copy2(src, sandbox_root / fname)

    for dname in ("tables", "schema"):
        src_dir = real_root / dname
        if src_dir.exists() and src_dir.is_dir():
            shutil.copytree(src_dir, sandbox_root / dname)

    for sid in sample_ids:
        src_sdir = real_root / "samples" / sid
        dst_sdir = sandbox_root / "samples" / sid
        dst_sdir.mkdir(parents=True, exist_ok=True)
        for item in src_sdir.iterdir():
            dst = dst_sdir / item.name
            if item.is_dir():
                shutil.copytree(item, dst)
            elif item.suffix.lower() == ".mcap":
                try:
                    os.link(item, dst)
                except OSError:
                    shutil.copy2(item, dst)
            else:
                shutil.copy2(item, dst)


def start_sandbox_backend(
    sandbox_root: Path,
    port: int = 8766,
    log_path: Path | None = None,
) -> tuple[subprocess.Popen[bytes], Any]:
    cmd = [
        str(DEFAULT_ANNOTATOR_VENV_PYTHON),
        "-m",
        "baas_annotator.mcp_cli",
        "serve",
        "--battle-root",
        str(sandbox_root),
        "--host",
        "127.0.0.1",
        "--port",
        str(port),
    ]
    log_file = open(log_path, "wb") if log_path else None
    proc = subprocess.Popen(
        cmd,
        stdout=log_file if log_file else subprocess.DEVNULL,
        stderr=subprocess.STDOUT,
    )
    try:
        wait_for_http_ok(f"http://127.0.0.1:{port}/api/v1/health", timeout_s=30.0)
    except Exception:
        stop_sandbox_backend(proc, log_file)
        raise
    return proc, log_file


def stop_sandbox_backend(proc: subprocess.Popen[bytes] | None, log_file: Any = None) -> None:
    if proc is not None and proc.poll() is None:
        proc.terminate()
        try:
            proc.wait(timeout=8.0)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=5.0)
    if log_file is not None:
        try:
            log_file.close()
        except Exception:
            pass


def get_store_state(page: Page) -> dict[str, Any]:
    return page.evaluate("() => window.__BAAS_ANNOTATION_E2E__.getState()")


def get_canvas_box(page: Page) -> dict[str, float]:
    canvas = page.locator("canvas").nth(1)
    box = canvas.bounding_box()
    if not box:
        raise RuntimeError("Could not locate annotation canvas bounding box")
    return box


def get_timeline_canvas_box(page: Page) -> dict[str, float]:
    # Canvas 0 = scene, Canvas 1 = interaction overlay, Canvas 2 = CanvasTimeline100k.
    canvas = page.locator("canvas").nth(2)
    box = canvas.bounding_box()
    if not box:
        raise RuntimeError("Could not locate timeline canvas bounding box")
    return box


def get_zoom_percent_from_hud(page: Page) -> int | None:
    text = page.evaluate(
        """() => {
            const btns = Array.from(document.querySelectorAll('button'));
            for (const b of btns) {
                const m = (b.textContent || '').match(/(\\d+)%\\s*·/);
                if (m) return Number(m[1]);
            }
            return null;
        }"""
    )
    return int(text) if text is not None else None


def get_toolbar_undo_redo_disabled(page: Page) -> dict[str, bool]:
    """Read actual DOM `disabled` state of left-rail Undo2 and Redo2 buttons."""
    return page.evaluate(
        """() => {
            const undoSvg = document.querySelector('svg.lucide-undo-2');
            const redoSvg = document.querySelector('svg.lucide-redo-2');
            const undoBtn = undoSvg ? undoSvg.closest('button') : null;
            const redoBtn = redoSvg ? redoSvg.closest('button') : null;
            return {
                undoFound: Boolean(undoBtn),
                redoFound: Boolean(redoBtn),
                undoDisabled: undoBtn ? Boolean(undoBtn.disabled) : true,
                redoDisabled: redoBtn ? Boolean(redoBtn.disabled) : true,
            };
        }"""
    )


def click_left_tool_by_icon(page: Page, icon_class: str) -> None:
    btn = page.locator(f"button:has(svg.{icon_class})").first
    btn.wait_for(state="visible", timeout=10_000)
    btn.click()
    page.wait_for_timeout(100)


def open_sample_via_ui(page: Page, sample_id: str, timeout_ms: int = 30_000) -> dict[str, Any]:
    row = page.get_by_text(sample_id, exact=True).first
    row.wait_for(state="visible", timeout=timeout_ms)
    row.scroll_into_view_if_needed()
    clicked = page.evaluate(
        """(sid) => {
            const nodes = Array.from(document.querySelectorAll('*'));
            for (const el of nodes) {
                if (el.children.length === 0 && el.textContent && el.textContent.trim() === sid) {
                    let cur = el.parentElement;
                    for (let i = 0; i < 6 && cur; i++, cur = cur.parentElement) {
                        const btns = Array.from(cur.querySelectorAll('button'));
                        if (btns.length > 0 && cur.textContent && cur.textContent.includes(sid)) {
                            const playBtn = btns.find(b => b.querySelector('svg.lucide-play')) || btns[0];
                            if (playBtn) {
                                playBtn.click();
                                return true;
                            }
                        }
                    }
                    el.click();
                    return true;
                }
            }
            return false;
        }""",
        sample_id,
    )
    if not clicked:
        raise RuntimeError(f"Could not find UI control to open sample {sample_id}")

    page.wait_for_function(
        """(sid) => {
            const s = window.__BAAS_ANNOTATION_E2E__?.getState();
            return s && s.sampleId === sid && s.hasCurrentBitmap && s.currentFrameLoaded;
        }""",
        arg=sample_id,
        timeout=timeout_ms,
    )
    page.wait_for_timeout(300)
    return get_store_state(page)


def jump_to_frame_via_ui(page: Page, target_frame_idx_0based: int) -> dict[str, Any]:
    jump_input = page.locator("header form input").first
    jump_input.click()
    jump_input.fill(str(target_frame_idx_0based + 1))
    jump_input.press("Enter")
    page.evaluate(
        "() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); }"
    )
    page.wait_for_function(
        """(target) => {
            const s = window.__BAAS_ANNOTATION_E2E__?.getState();
            return s && s.frameIdx === target && s.hasCurrentBitmap && s.currentFrameLoaded;
        }""",
        arg=target_frame_idx_0based,
        timeout=15_000,
    )
    page.wait_for_timeout(250)
    return get_store_state(page)


class ScreencastRecorder:
    """Captures every real Chrome compositor frame via CDP Page.startScreencast."""

    def __init__(self, page: Page, cdp: CDPSession, out_dir: Path, sample_id: str) -> None:
        self.page = page
        self.cdp = cdp
        self.out_dir = out_dir
        self.frames_dir = out_dir / "frames"
        self.sample_id = sample_id
        self.t0 = 0.0
        self.raw_frames: list[tuple[float, bytes]] = []
        self.events: list[dict[str, Any]] = []
        self.canvas_box: dict[str, float] | None = None
        self.dpr: float = 1.0
        self._active = False
        self._handler = self._on_frame

    def _on_frame(self, params: dict[str, Any]) -> None:
        if not self._active:
            return
        t_ms = (time.perf_counter() - self.t0) * 1000.0
        sid = params.get("sessionId")
        data_b64 = params.get("data", "")
        try:
            self.cdp.send("Page.screencastFrameAck", {"sessionId": sid})
        except Exception:
            pass
        if data_b64:
            self.raw_frames.append((t_ms, base64.b64decode(data_b64)))

    def mark(self, kind: str, label: str, extra: dict[str, Any] | None = None) -> None:
        ev = {
            "t_ms": round((time.perf_counter() - self.t0) * 1000.0, 2),
            "kind": kind,
            "label": label,
        }
        if extra:
            ev.update(extra)
        self.events.append(ev)

    def start(self) -> None:
        self.out_dir.mkdir(parents=True, exist_ok=True)
        self.frames_dir.mkdir(parents=True, exist_ok=True)
        self.canvas_box = get_canvas_box(self.page)
        self.dpr = float(self.page.evaluate("() => window.devicePixelRatio || 1"))
        self.page.evaluate(
            """() => {
                window.__E2E_RAF_LOG__ = [];
                window.__E2E_RAF_T0__ = performance.now();
                window.__E2E_RAF_STOP__ = false;
                const tick = () => {
                    const s = window.__BAAS_ANNOTATION_E2E__?.getState();
                    if (s) {
                        window.__E2E_RAF_LOG__.push({
                            t_ms: performance.now() - window.__E2E_RAF_T0__,
                            frameIdx: s.frameIdx,
                            hasBitmap: s.hasCurrentBitmap,
                            frameLoaded: s.currentFrameLoaded,
                            boxesCount: s.currentBoxesCount,
                        });
                    }
                    if (!window.__E2E_RAF_STOP__) requestAnimationFrame(tick);
                };
                requestAnimationFrame(tick);
            }"""
        )
        self.raw_frames.clear()
        self.events.clear()
        self.t0 = time.perf_counter()
        self._active = True
        self.cdp.on("Page.screencastFrame", self._handler)
        self.cdp.send(
            "Page.startScreencast",
            {
                "format": "jpeg",
                "quality": 96,
                "everyNthFrame": 1,
            },
        )
        self.page.wait_for_timeout(150)

    def stop(self) -> Path:
        self.page.wait_for_timeout(200)
        self._active = False
        try:
            self.cdp.send("Page.stopScreencast")
        except Exception:
            pass
        try:
            self.cdp.remove_listener("Page.screencastFrame", self._handler)
        except Exception:
            pass

        raf_log: list[dict[str, Any]] = self.page.evaluate(
            """() => {
                window.__E2E_RAF_STOP__ = true;
                return window.__E2E_RAF_LOG__ || [];
            }"""
        )

        frame_records: list[dict[str, Any]] = []
        raf_idx = 0
        for i, (t_ms, img_bytes) in enumerate(self.raw_frames):
            fname = f"frames/f_{i:05d}.jpg"
            (self.out_dir / fname).write_bytes(img_bytes)
            while raf_idx + 1 < len(raf_log) and raf_log[raf_idx + 1]["t_ms"] <= t_ms:
                raf_idx += 1
            rs = raf_log[raf_idx] if raf_log else {}
            frame_records.append(
                {
                    "seq": i,
                    "t_ms": round(t_ms, 2),
                    "file": fname,
                    "store_frame_idx": rs.get("frameIdx"),
                    "store_has_bitmap": rs.get("hasBitmap"),
                    "store_frame_loaded": rs.get("frameLoaded"),
                    "store_boxes_count": rs.get("boxesCount"),
                }
            )

        meta = {
            "segment": self.out_dir.name,
            "sample_id": self.sample_id,
            "canvas_box": self.canvas_box,
            "dpr": self.dpr,
            "captured_frames": len(frame_records),
            "raf_samples": len(raf_log),
            "raf_null_bitmap_ticks": sum(1 for r in raf_log if not r.get("hasBitmap")),
            "raf_unloaded_ticks": sum(1 for r in raf_log if not r.get("frameLoaded")),
            "events": self.events,
            "frames": frame_records,
        }
        (self.out_dir / "metadata.json").write_text(
            json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        return self.out_dir


def run_analyzer(target_dir: Path) -> list[dict[str, Any]]:
    proc = subprocess.run(
        [str(DEFAULT_BAAS_VENV_PYTHON), str(ANALYZER_SCRIPT), str(target_dir)],
        capture_output=True,
        text=True,
        check=True,
    )
    return json.loads(proc.stdout)


def make_step_montage(
    shots: list[tuple[Path, str]],
    out_png: Path,
    title: str,
    cols: int = 4,
    tile_w: int = 420,
) -> str:
    loaded = [(Image.open(p).convert("RGB"), cap) for p, cap in shots if p.exists()]
    if not loaded:
        return ""
    sw, sh = loaded[0][0].size
    tile_h = int(round(tile_w * (sh / float(sw))))
    cap_h = 44
    pad = 8
    header_h = 36
    rows = (len(loaded) + cols - 1) // cols
    sheet = Image.new(
        "RGB",
        (cols * (tile_w + pad) + pad, header_h + rows * (tile_h + cap_h + pad) + pad),
        (18, 20, 26),
    )
    draw = ImageDraw.Draw(sheet)
    try:
        font = ImageFont.truetype("C:/Windows/Fonts/consola.ttf", 13)
        tfont = ImageFont.truetype("C:/Windows/Fonts/consolab.ttf", 16)
    except Exception:
        font = ImageFont.load_default()
        tfont = font
    draw.text((pad, 9), title, fill=(240, 245, 255), font=tfont)
    for idx, (im, cap) in enumerate(loaded):
        r, c = divmod(idx, cols)
        x = pad + c * (tile_w + pad)
        y = header_h + pad + r * (tile_h + cap_h + pad)
        sheet.paste(im.resize((tile_w, tile_h), Image.Resampling.LANCZOS), (x, y))
        draw.rectangle([x, y, x + tile_w - 1, y + tile_h - 1], outline=(90, 120, 165), width=2)
        draw.rectangle([x, y + tile_h, x + tile_w - 1, y + tile_h + cap_h - 1], fill=(28, 32, 42))
        for li, line in enumerate(cap.split("\n")[:2]):
            draw.text((x + 6, y + tile_h + 5 + li * 17), line, fill=(238, 242, 248), font=font)
    out_png.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out_png)
    return str(out_png)


def count_overlay_nonempty_pixels(page: Page) -> int:
    """Count non-transparent pixels currently drawn on the interaction overlay canvas."""
    return int(
        page.evaluate(
            """() => {
                const c = document.querySelectorAll('canvas')[1];
                if (!c) return -1;
                const ctx = c.getContext('2d');
                if (!ctx) return -1;
                const data = ctx.getImageData(0, 0, c.width, c.height).data;
                let count = 0;
                for (let i = 3; i < data.length; i += 4) {
                    if (data[i] > 20) count++;
                }
                return count;
            }"""
        )
    )


def canvas_point_for_norm(
    canvas_box: dict[str, float], nx: float, ny: float
) -> tuple[float, float]:
    """Map normalized frame coordinates (0..1) inside the fitted 16:9 frame to page coordinates."""
    pad = 18.0
    avail_w = max(32.0, canvas_box["width"] - 2 * pad)
    avail_h = max(32.0, canvas_box["height"] - 2 * pad)
    scale = min(avail_w / 1280.0, avail_h / 720.0)
    fw = 1280.0 * scale
    fh = 720.0 * scale
    fx = canvas_box["x"] + (canvas_box["width"] - fw) * 0.5
    fy = canvas_box["y"] + (canvas_box["height"] - fh) * 0.5
    return (fx + nx * fw, fy + ny * fh)


def record_navigation_segments(
    page: Page,
    cdp: CDPSession,
    out_root: Path,
    sample_id: str,
    prefix: str = "",
    include_timeline_and_100: bool = False,
) -> list[Path]:
    """Record slow step, rapid/held scrub + reverse stop, window boundaries, and timeline jumps."""
    seg_dirs: list[Path] = []

    # 1. Slow step A / D and ArrowLeft / ArrowRight
    jump_to_frame_via_ui(page, 10)
    seg1 = out_root / f"{prefix}01_slow_step"
    rec = ScreencastRecorder(page, cdp, seg1, sample_id)
    rec.start()
    for i in range(6):
        rec.mark("step", f"D #{i + 1}")
        page.keyboard.press("d")
        page.wait_for_timeout(320)
    for i in range(4):
        rec.mark("step", f"A #{i + 1}")
        page.keyboard.press("a")
        page.wait_for_timeout(320)
    for i in range(6):
        rec.mark("step", f"ArrowRight #{i + 1}")
        page.keyboard.press("ArrowRight")
        page.wait_for_timeout(320)
    for i in range(4):
        rec.mark("step", f"ArrowLeft #{i + 1}")
        page.keyboard.press("ArrowLeft")
        page.wait_for_timeout(320)
    rec.stop()
    seg_dirs.append(seg1)

    # 2. Rapid tap burst + held scrub + sudden reverse stop
    jump_to_frame_via_ui(page, 40)
    seg2 = out_root / f"{prefix}02_fast_and_hold_scrub"
    rec = ScreencastRecorder(page, cdp, seg2, sample_id)
    rec.start()
    for i in range(14):
        rec.mark("step", f"rapid_D #{i + 1}")
        page.keyboard.press("d")
        page.wait_for_timeout(65)
    page.wait_for_timeout(250)
    rec.mark("hold_start", "hold ArrowRight")
    page.keyboard.down("ArrowRight")
    page.wait_for_timeout(1200)
    page.keyboard.up("ArrowRight")
    rec.mark("hold_end", "release ArrowRight")
    page.wait_for_timeout(120)
    rec.mark("hold_start", "reverse hold ArrowLeft")
    page.keyboard.down("ArrowLeft")
    page.wait_for_timeout(900)
    page.keyboard.up("ArrowLeft")
    rec.mark("hold_end", "release ArrowLeft")
    page.wait_for_timeout(300)
    for i in range(8):
        rec.mark("step", f"rapid_A #{i + 1}")
        page.keyboard.press("a")
        page.wait_for_timeout(70)
    rec.stop()
    seg_dirs.append(seg2)

    # 3. Cross 256-frame window boundary (and 100-frame mark if enabled) + Shift±10
    jump_to_frame_via_ui(page, 252)
    seg3 = out_root / f"{prefix}03_cross_window_boundary"
    rec = ScreencastRecorder(page, cdp, seg3, sample_id)
    rec.start()
    for i in range(10):
        rec.mark("step", f"cross256_right #{i + 1}")
        page.keyboard.press("ArrowRight")
        page.wait_for_timeout(240)
    for i in range(6):
        rec.mark("step", f"cross256_left #{i + 1}")
        page.keyboard.press("ArrowLeft")
        page.wait_for_timeout(240)
    for i in range(3):
        rec.mark("step", f"shift_right #{i + 1}")
        page.keyboard.press("Shift+ArrowRight")
        page.wait_for_timeout(320)
    for i in range(2):
        rec.mark("step", f"shift_left #{i + 1}")
        page.keyboard.press("Shift+ArrowLeft")
        page.wait_for_timeout(320)
    rec.stop()
    seg_dirs.append(seg3)

    if include_timeline_and_100:
        # 4. Cross 100-frame boundary + CanvasTimeline100k click/scrub jumps
        jump_to_frame_via_ui(page, 96)
        seg4 = out_root / f"{prefix}04_boundary100_and_timeline"
        tbox = get_timeline_canvas_box(page)
        rec = ScreencastRecorder(page, cdp, seg4, sample_id)
        rec.start()
        for i in range(8):
            rec.mark("step", f"cross100_right #{i + 1}")
            page.keyboard.press("d")
            page.wait_for_timeout(220)
        for i in range(4):
            rec.mark("step", f"cross100_left #{i + 1}")
            page.keyboard.press("a")
            page.wait_for_timeout(220)
        # Click distinct positions across the 100k timeline bar
        for frac in (0.18, 0.48, 0.78, 0.32, 0.88):
            tx = tbox["x"] + tbox["width"] * frac
            ty = tbox["y"] + tbox["height"] * 0.5
            rec.mark("jump", f"timeline_click_{int(frac * 100)}pct")
            page.mouse.click(tx, ty)
            page.wait_for_timeout(380)
        rec.stop()
        seg_dirs.append(seg4)

    return seg_dirs


def run_four_point_ctrl_z_probe(
    page: Page, out_dir: Path, expect_fixed: bool
) -> dict[str, Any]:
    """Verify 4-point draft per-point Undo (Ctrl+Z / Backspace / right-click), Redo
    (Ctrl+Y / Ctrl+Shift+Z), toolbar button states, and seamless fallback to frame undoStack."""
    out_dir.mkdir(parents=True, exist_ok=True)
    st0 = jump_to_frame_via_ui(page, 5)
    cbox = get_canvas_box(page)

    if st0["drawMode"] != "4points":
        click_left_tool_by_icon(page, "lucide-crosshair")
        page.wait_for_timeout(120)

    hover_x, hover_y = canvas_point_for_norm(cbox, 0.62, 0.45)

    # Check A (only strict when expect_fixed): with undoDepth == 0, placing 1 point enables toolbar Undo,
    # Ctrl+Z undoes that 1st point and enables toolbar Redo, Ctrl+Y restores it, Escape cancels.
    solo_pt_check: dict[str, Any] = {}
    if expect_fixed:
        p1x, p1y = canvas_point_for_norm(cbox, 0.52, 0.32)
        page.mouse.move(hover_x, hover_y)
        page.wait_for_timeout(80)
        ov_empty = count_overlay_nonempty_pixels(page)
        btns_before = get_toolbar_undo_redo_disabled(page)
        page.mouse.move(p1x, p1y)
        page.mouse.click(p1x, p1y)
        page.mouse.move(hover_x, hover_y)
        page.wait_for_timeout(120)
        ov_1pt = count_overlay_nonempty_pixels(page)
        btns_1pt = get_toolbar_undo_redo_disabled(page)
        page.keyboard.press("Control+z")
        page.wait_for_timeout(120)
        ov_after_u = count_overlay_nonempty_pixels(page)
        btns_after_u = get_toolbar_undo_redo_disabled(page)
        page.keyboard.press("Control+y")
        page.wait_for_timeout(120)
        ov_after_r = count_overlay_nonempty_pixels(page)
        btns_after_r = get_toolbar_undo_redo_disabled(page)
        page.keyboard.press("Escape")
        page.wait_for_timeout(120)
        ov_after_esc = count_overlay_nonempty_pixels(page)
        solo_pt_check = {
            "ov_empty": ov_empty,
            "ov_1pt": ov_1pt,
            "ov_after_undo": ov_after_u,
            "ov_after_redo": ov_after_r,
            "ov_after_esc": ov_after_esc,
            "btns_before": btns_before,
            "btns_1pt": btns_1pt,
            "btns_after_undo": btns_after_u,
            "btns_after_redo": btns_after_r,
        }
        # Re-arm 4points if Escape exited draw mode
        if get_store_state(page)["drawMode"] != "4points":
            page.keyboard.press("n")
            page.wait_for_timeout(100)

    # Step B: Commit 1 temporary in-memory 4-point box so frame undoStack has depth=1.
    pts_box1 = [
        canvas_point_for_norm(cbox, 0.25, 0.25),
        canvas_point_for_norm(cbox, 0.35, 0.25),
        canvas_point_for_norm(cbox, 0.35, 0.42),
        canvas_point_for_norm(cbox, 0.25, 0.42),
    ]
    for x, y in pts_box1:
        page.mouse.move(x, y)
        page.mouse.click(x, y)
        page.wait_for_timeout(80)
    page.wait_for_timeout(150)
    st_after_box1 = get_store_state(page)
    shots: list[tuple[Path, str]] = []
    p0 = out_dir / "step0_after_box1.png"
    page.screenshot(path=str(p0))
    shots.append(
        (
            p0,
            f"0: committed temp box1\nboxes={st_after_box1['currentBoxesCount']} undo={st_after_box1['undoDepth']} redo={st_after_box1['redoDepth']}",
        )
    )

    # Step C: Place 3/4 draft points of a 2nd 4-point box
    pts_draft = [
        canvas_point_for_norm(cbox, 0.55, 0.30),
        canvas_point_for_norm(cbox, 0.70, 0.32),
        canvas_point_for_norm(cbox, 0.68, 0.55),
    ]
    for idx, (x, y) in enumerate(pts_draft, start=1):
        page.mouse.move(x, y)
        page.mouse.click(x, y)
        page.wait_for_timeout(100)
        page.mouse.move(hover_x, hover_y)
        page.wait_for_timeout(100)
        if idx == 3:
            p3 = out_dir / "step1_draft_3pts.png"
            page.screenshot(path=str(p3))
            ov_3pts = count_overlay_nonempty_pixels(page)
            st_3pts = get_store_state(page)
            shots.append(
                (
                    p3,
                    f"1: 4pt draft placed 3/4 pts\nboxes={st_3pts['currentBoxesCount']} undo={st_3pts['undoDepth']} ovPx={ov_3pts}",
                )
            )

    # Step D: 3 consecutive Ctrl+Z presses should pop pt3 -> pt2 -> pt1 WITHOUT touching box1!
    page.keyboard.press("Control+z")
    page.wait_for_timeout(160)
    st_cz1 = get_store_state(page)
    ov_cz1 = count_overlay_nonempty_pixels(page)
    p_cz1 = out_dir / "step2_after_ctrl_z_1.png"
    page.screenshot(path=str(p_cz1))
    shots.append(
        (
            p_cz1,
            f"2: after 1st Ctrl+Z (2/4 pts)\nboxes={st_cz1['currentBoxesCount']} undo={st_cz1['undoDepth']} ovPx={ov_cz1}",
        )
    )

    page.keyboard.press("Control+z")
    page.wait_for_timeout(140)
    st_cz2 = get_store_state(page)
    ov_cz2 = count_overlay_nonempty_pixels(page)
    p_cz2 = out_dir / "step3_after_ctrl_z_2.png"
    page.screenshot(path=str(p_cz2))
    shots.append(
        (
            p_cz2,
            f"3: after 2nd Ctrl+Z (1/4 pt)\nboxes={st_cz2['currentBoxesCount']} undo={st_cz2['undoDepth']} ovPx={ov_cz2}",
        )
    )

    page.keyboard.press("Control+z")
    page.wait_for_timeout(140)
    st_cz3 = get_store_state(page)
    ov_cz3 = count_overlay_nonempty_pixels(page)
    p_cz3 = out_dir / "step4_after_ctrl_z_3.png"
    page.screenshot(path=str(p_cz3))
    shots.append(
        (
            p_cz3,
            f"4: after 3rd Ctrl+Z (0/4 draft)\nboxes={st_cz3['currentBoxesCount']} undo={st_cz3['undoDepth']} ovPx={ov_cz3}",
        )
    )

    # Step E: Redo draft points with Ctrl+Y and Ctrl+Shift+Z!
    page.keyboard.press("Control+y")
    page.wait_for_timeout(140)
    ov_rd1 = count_overlay_nonempty_pixels(page)
    st_rd1 = get_store_state(page)
    p_rd1 = out_dir / "step5_after_ctrl_y_redo1.png"
    page.screenshot(path=str(p_rd1))
    shots.append(
        (
            p_rd1,
            f"5: after Ctrl+Y (redo pt1)\nboxes={st_rd1['currentBoxesCount']} redo={st_rd1['redoDepth']} ovPx={ov_rd1}",
        )
    )

    page.keyboard.press("Control+Shift+Z")
    page.wait_for_timeout(140)
    ov_rd2 = count_overlay_nonempty_pixels(page)
    st_rd2 = get_store_state(page)
    p_rd2 = out_dir / "step6_after_ctrl_shift_z_redo2.png"
    page.screenshot(path=str(p_rd2))
    shots.append(
        (
            p_rd2,
            f"6: after Ctrl+Shift+Z (redo pt2)\nboxes={st_rd2['currentBoxesCount']} redo={st_rd2['redoDepth']} ovPx={ov_rd2}",
        )
    )

    # Step F: Undo those 2 restored draft points back to 0, then 1 MORE Ctrl+Z undoes committed box1!
    page.keyboard.press("Control+z")
    page.wait_for_timeout(110)
    page.keyboard.press("Control+z")
    page.wait_for_timeout(110)
    st_before_box1_undo = get_store_state(page)
    ov_before_box1_undo = count_overlay_nonempty_pixels(page)
    page.keyboard.press("Control+z")
    page.wait_for_timeout(160)
    st_after_box1_undo = get_store_state(page)
    p_fin = out_dir / "step7_undo_committed_box1.png"
    page.screenshot(path=str(p_fin))
    shots.append(
        (
            p_fin,
            f"7: draft empty + Ctrl+Z -> undo box1\nboxes={st_after_box1_undo['currentBoxesCount']} undo={st_after_box1_undo['undoDepth']} redo={st_after_box1_undo['redoDepth']}",
        )
    )

    # Step G (when expect_fixed): Also verify Backspace & right-click undo 1 draft point + 4th point finalizes restored draft.
    extra_draft_ops: dict[str, Any] = {}
    if expect_fixed:
        # Place 2 points, Backspace -> 1 point, place 2nd, right-click -> 1 point, then finish 4 points -> commits box!
        b_start = get_store_state(page)["currentBoxesCount"]
        p_a = canvas_point_for_norm(cbox, 0.50, 0.25)
        p_b = canvas_point_for_norm(cbox, 0.65, 0.25)
        p_c = canvas_point_for_norm(cbox, 0.65, 0.45)
        p_d = canvas_point_for_norm(cbox, 0.50, 0.45)
        for pt in (p_a, p_b):
            page.mouse.move(*pt)
            page.mouse.click(*pt)
            page.wait_for_timeout(80)
        page.mouse.move(hover_x, hover_y)
        page.wait_for_timeout(80)
        ov_2a = count_overlay_nonempty_pixels(page)
        page.keyboard.press("Backspace")
        page.wait_for_timeout(100)
        ov_after_bs = count_overlay_nonempty_pixels(page)
        # Re-add p_b, then right-click undo -> back to 1 point, then click p_b, p_c, p_d -> commits box!
        page.mouse.move(*p_b)
        page.mouse.click(*p_b)
        page.wait_for_timeout(80)
        page.mouse.click(hover_x, hover_y, button="right")
        page.wait_for_timeout(100)
        ov_after_rc = count_overlay_nonempty_pixels(page)
        for pt in (p_b, p_c, p_d):
            page.mouse.move(*pt)
            page.mouse.click(*pt)
            page.wait_for_timeout(80)
        page.wait_for_timeout(140)
        b_end = get_store_state(page)["currentBoxesCount"]
        extra_draft_ops = {
            "boxes_before": b_start,
            "boxes_after_bs_rc_complete": b_end,
            "ov_2a": ov_2a,
            "ov_after_bs": ov_after_bs,
            "ov_after_rc": ov_after_rc,
        }
        # Clean up this temp box via Ctrl+Z
        page.keyboard.press("Control+z")
        page.wait_for_timeout(120)

    montage = make_step_montage(
        shots,
        out_dir / "four_point_ctrl_z_montage.png",
        title=f"4-Point Draft Ctrl+Z / Redo Probe ({'AFTER' if expect_fixed else 'BEFORE'})",
        cols=4,
        tile_w=420,
    )

    result = {
        "initial_boxes": st0["currentBoxesCount"],
        "after_box1_boxes": st_after_box1["currentBoxesCount"],
        "after_box1_undo_depth": st_after_box1["undoDepth"],
        "solo_pt_check": solo_pt_check,
        "overlay_px_at_3pts": ov_3pts,
        "after_ctrl_z_1": {
            "boxes": st_cz1["currentBoxesCount"],
            "undo_depth": st_cz1["undoDepth"],
            "redo_depth": st_cz1["redoDepth"],
            "overlay_px": ov_cz1,
            "wrongly_undid_committed_box1": st_cz1["currentBoxesCount"] < st_after_box1["currentBoxesCount"],
            "overlay_changed": ov_cz1 != ov_3pts,
        },
        "after_ctrl_z_2": {
            "boxes": st_cz2["currentBoxesCount"],
            "undo_depth": st_cz2["undoDepth"],
            "overlay_px": ov_cz2,
        },
        "after_ctrl_z_3": {
            "boxes": st_cz3["currentBoxesCount"],
            "undo_depth": st_cz3["undoDepth"],
            "overlay_px": ov_cz3,
        },
        "after_ctrl_y_redo1": {
            "boxes": st_rd1["currentBoxesCount"],
            "redo_depth": st_rd1["redoDepth"],
            "overlay_px": ov_rd1,
        },
        "after_ctrl_shift_z_redo2": {
            "boxes": st_rd2["currentBoxesCount"],
            "redo_depth": st_rd2["redoDepth"],
            "overlay_px": ov_rd2,
        },
        "before_committed_box1_undo": {
            "boxes": st_before_box1_undo["currentBoxesCount"],
            "undo_depth": st_before_box1_undo["undoDepth"],
            "overlay_px": ov_before_box1_undo,
        },
        "after_committed_box1_undo": {
            "boxes": st_after_box1_undo["currentBoxesCount"],
            "undo_depth": st_after_box1_undo["undoDepth"],
            "redo_depth": st_after_box1_undo["redoDepth"],
        },
        "extra_draft_ops": extra_draft_ops,
        "montage": montage,
    }
    (out_dir / "four_point_probe.json").write_text(
        json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    if expect_fixed:
        errors: list[str] = []
        # 1. Solo 1-point draft enables toolbar Undo, Ctrl+Z enables Redo, Ctrl+Y restores it.
        if solo_pt_check["btns_1pt"]["undoDisabled"]:
            errors.append("Toolbar Undo stayed disabled after placing 1st 4-point draft anchor")
        if solo_pt_check["btns_after_undo"]["redoDisabled"]:
            errors.append("Toolbar Redo stayed disabled after undoing 1st 4-point draft anchor")
        if solo_pt_check["ov_1pt"] <= solo_pt_check["ov_empty"]:
            errors.append(f"1st draft point did not render on overlay ({solo_pt_check})")
        if solo_pt_check["ov_after_undo"] >= solo_pt_check["ov_1pt"]:
            errors.append(f"Ctrl+Z did not remove 1st draft point ({solo_pt_check})")
        if solo_pt_check["ov_after_redo"] <= solo_pt_check["ov_after_undo"]:
            errors.append(f"Ctrl+Y did not restore 1st draft point ({solo_pt_check})")
        # 2. 3-point draft: 3x Ctrl+Z must NOT undo committed box1, and overlay must shrink cleanly.
        if result["after_ctrl_z_1"]["wrongly_undid_committed_box1"]:
            errors.append("1st Ctrl+Z during 3/4 draft wrongly undid committed box1!")
        if st_cz2["currentBoxesCount"] != st_after_box1["currentBoxesCount"]:
            errors.append("2nd Ctrl+Z during draft wrongly undid committed box1!")
        if st_cz3["currentBoxesCount"] != st_after_box1["currentBoxesCount"]:
            errors.append("3rd Ctrl+Z during draft wrongly undid committed box1!")
        if not (ov_3pts > ov_cz3 and ov_cz1 < ov_3pts):
            errors.append(
                f"3-point Ctrl+Z did not step down overlay pixels: 3pt={ov_3pts}, cz1={ov_cz1}, cz2={ov_cz2}, cz3={ov_cz3}"
            )
        # 3. Redo (Ctrl+Y and Ctrl+Shift+Z) restores draft points without altering box count
        if st_rd1["currentBoxesCount"] != st_after_box1["currentBoxesCount"]:
            errors.append("Ctrl+Y changed committed box count instead of redoing draft point")
        if ov_rd1 <= ov_cz3 or ov_rd2 <= ov_rd1:
            errors.append(
                f"Draft redo did not restore points on overlay: cz3={ov_cz3}, rd1={ov_rd1}, rd2={ov_rd2}"
            )
        # 4. After undoing restored 2 draft points, next Ctrl+Z seamlessly undoes committed box1!
        if st_before_box1_undo["currentBoxesCount"] != st_after_box1["currentBoxesCount"]:
            errors.append("Undoing restored draft points prematurely undid committed box1")
        if st_after_box1_undo["currentBoxesCount"] != st0["currentBoxesCount"]:
            errors.append(
                f"Ctrl+Z after draft emptied did not undo committed box1: expected {st0['currentBoxesCount']}, got {st_after_box1_undo['currentBoxesCount']}"
            )
        # 5. Backspace + right-click + complete 4 points
        if extra_draft_ops["boxes_after_bs_rc_complete"] != extra_draft_ops["boxes_before"] + 1:
            errors.append(f"Backspace/right-click + 4th point failed to finalize box: {extra_draft_ops}")
        result["passed"] = len(errors) == 0
        result["errors"] = errors
        (out_dir / "four_point_probe.json").write_text(
            json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8"
        )
    return result


def test_committed_box_crud_and_undo_redo(page: Page, out_dir: Path) -> dict[str, Any]:
    """Test 2-point & 4-point box add, select, drag-move, handle-resize, relabel, delete + Undo/Redo."""
    out_dir.mkdir(parents=True, exist_ok=True)
    errors: list[str] = []
    st_init = jump_to_frame_via_ui(page, 12)
    cbox = get_canvas_box(page)
    init_count = st_init["currentBoxesCount"]

    # 1. Create a box via 2-point mode (click-drag-release) in clear top-left area (no overlap with existing boxes)
    click_left_tool_by_icon(page, "lucide-square")
    p1 = canvas_point_for_norm(cbox, 0.06, 0.14)
    p2 = canvas_point_for_norm(cbox, 0.18, 0.30)
    page.mouse.move(*p1)
    page.mouse.down()
    page.mouse.move(*p2, steps=8)
    page.mouse.up()
    page.wait_for_timeout(160)
    st_2p = get_store_state(page)
    if st_2p["currentBoxesCount"] != init_count + 1:
        errors.append(f"2-point box draw failed: {init_count} -> {st_2p['currentBoxesCount']}")
    new_box = st_2p["currentBoxes"][-1]
    new_box_id = new_box["id"]

    # Undo & Redo 2-point box creation
    page.keyboard.press("Control+z")
    page.wait_for_timeout(120)
    if get_store_state(page)["currentBoxesCount"] != init_count:
        errors.append("Ctrl+Z failed to undo 2-point created box")
    page.keyboard.press("Control+y")
    page.wait_for_timeout(120)
    st_2p_redo = get_store_state(page)
    if st_2p_redo["currentBoxesCount"] != init_count + 1:
        errors.append("Ctrl+Y failed to redo 2-point created box")
    target_box = st_2p_redo["currentBoxes"][-1]

    # 2. Switch to Select mode, select the new box, drag MOVE it within open top-left region
    click_left_tool_by_icon(page, "lucide-mouse-pointer")
    center_pt = canvas_point_for_norm(cbox, target_box["cx"], target_box["cy"])
    move_dst = canvas_point_for_norm(cbox, target_box["cx"] + 0.06, target_box["cy"] + 0.04)
    page.mouse.move(*center_pt)
    page.mouse.down()
    page.mouse.move(*move_dst, steps=8)
    page.mouse.up()
    page.wait_for_timeout(160)
    st_moved = get_store_state(page)
    moved_box = next((b for b in st_moved["currentBoxes"] if b["id"] == target_box["id"]), None)
    if not moved_box or abs(moved_box["cx"] - target_box["cx"]) < 0.03:
        errors.append(f"Box drag-move failed: before={target_box}, after={moved_box}")

    # Undo & Redo move
    page.keyboard.press("Control+z")
    page.wait_for_timeout(120)
    u_box = next((b for b in get_store_state(page)["currentBoxes"] if b["id"] == target_box["id"]), None)
    if not u_box or abs(u_box["cx"] - target_box["cx"]) > 0.01:
        errors.append(f"Ctrl+Z failed to undo box move: expected cx~{target_box['cx']}, got {u_box}")
    page.keyboard.press("Control+Shift+Z")
    page.wait_for_timeout(120)
    r_box = next((b for b in get_store_state(page)["currentBoxes"] if b["id"] == target_box["id"]), None)
    if not r_box or (moved_box and abs(r_box["cx"] - moved_box["cx"]) > 0.01):
        errors.append(f"Ctrl+Shift+Z failed to redo box move: expected cx~{moved_box}, got {r_box}")

    # 3. Ensure the moved box is selected & drag SE resize handle
    cur_box = r_box or moved_box or target_box
    if get_store_state(page)["selectedBoxId"] != cur_box["id"]:
        c_pt = canvas_point_for_norm(cbox, cur_box["cx"], cur_box["cy"])
        page.mouse.click(*c_pt)
        page.wait_for_timeout(120)
    se_pt = canvas_point_for_norm(
        cbox, cur_box["cx"] + cur_box["w"] * 0.5, cur_box["cy"] + cur_box["h"] * 0.5
    )
    se_dst = canvas_point_for_norm(
        cbox, cur_box["cx"] + cur_box["w"] * 0.5 + 0.06, cur_box["cy"] + cur_box["h"] * 0.5 + 0.05
    )
    page.mouse.move(*se_pt)
    page.mouse.down()
    page.mouse.move(*se_dst, steps=8)
    page.mouse.up()
    page.wait_for_timeout(160)
    st_resized = get_store_state(page)
    resized_box = next((b for b in st_resized["currentBoxes"] if b["id"] == cur_box["id"]), None)
    if not resized_box or resized_box["w"] <= cur_box["w"] + 0.02:
        errors.append(f"SE handle resize failed: before={cur_box}, after={resized_box}")

    # Undo & Redo resize
    page.keyboard.press("Control+z")
    page.wait_for_timeout(120)
    ur_box = next((b for b in get_store_state(page)["currentBoxes"] if b["id"] == cur_box["id"]), None)
    if not ur_box or abs(ur_box["w"] - cur_box["w"]) > 0.01:
        errors.append(f"Ctrl+Z failed to undo resize: expected w~{cur_box['w']}, got {ur_box}")
    page.keyboard.press("Control+y")
    page.wait_for_timeout(120)
    rr_box = next((b for b in get_store_state(page)["currentBoxes"] if b["id"] == cur_box["id"]), None)
    if not rr_box or (resized_box and abs(rr_box["w"] - resized_box["w"]) > 0.01):
        errors.append(f"Ctrl+Y failed to redo resize: expected w~{resized_box}, got {rr_box}")

    # 4. Relabel selected box via 'H' hotkey (stu_h_bar) + Alt+Arrow nudge + Undo/Redo
    cur_box2 = rr_box or cur_box
    old_cls = cur_box2["cls"]
    if get_store_state(page)["selectedBoxId"] != cur_box2["id"]:
        page.mouse.click(*canvas_point_for_norm(cbox, cur_box2["cx"], cur_box2["cy"]))
        page.wait_for_timeout(100)
    # Test Alt+ArrowRight nudge + Ctrl+Z / Ctrl+Y
    cx_before_nudge = cur_box2["cx"]
    page.keyboard.press("Alt+ArrowRight")
    page.wait_for_timeout(120)
    nudged = next((b for b in get_store_state(page)["currentBoxes"] if b["id"] == cur_box2["id"]), None)
    if not nudged or nudged["cx"] <= cx_before_nudge:
        errors.append(f"Alt+ArrowRight nudge failed: before={cx_before_nudge}, after={nudged}")
    page.keyboard.press("Control+z")
    page.wait_for_timeout(120)
    if get_store_state(page)["selectedBoxId"] != cur_box2["id"]:
        page.mouse.click(*canvas_point_for_norm(cbox, cur_box2["cx"], cur_box2["cy"]))
        page.wait_for_timeout(100)
    page.keyboard.press("h")
    page.wait_for_timeout(140)
    relabeled = next((b for b in get_store_state(page)["currentBoxes"] if b["id"] == cur_box2["id"]), None)
    hp_cls = next((c["id"] for c in get_store_state(page)["yoloClasses"] if c["name"] == "stu_h_bar"), None)
    if not relabeled or (hp_cls is not None and relabeled["cls"] != hp_cls):
        errors.append(f"Hotkey H relabel failed: expected cls={hp_cls}, got {relabeled}")
    page.keyboard.press("Control+z")
    page.wait_for_timeout(120)
    u_rel = next((b for b in get_store_state(page)["currentBoxes"] if b["id"] == cur_box2["id"]), None)
    if not u_rel or u_rel["cls"] != old_cls:
        errors.append(f"Ctrl+Z failed to undo relabel: expected cls={old_cls}, got {u_rel}")
    page.keyboard.press("Control+y")
    page.wait_for_timeout(120)

    # 5. Delete selected box via Delete key + Undo/Redo
    if get_store_state(page)["selectedBoxId"] != cur_box2["id"]:
        page.mouse.click(*canvas_point_for_norm(cbox, cur_box2["cx"], cur_box2["cy"]))
        page.wait_for_timeout(100)
    page.keyboard.press("Delete")
    page.wait_for_timeout(140)
    if get_store_state(page)["currentBoxesCount"] != init_count:
        errors.append("Delete key failed to delete selected box")
    page.keyboard.press("Control+z")
    page.wait_for_timeout(120)
    if get_store_state(page)["currentBoxesCount"] != init_count + 1:
        errors.append("Ctrl+Z failed to restore deleted box")
    page.keyboard.press("Control+y")
    page.wait_for_timeout(120)
    if get_store_state(page)["currentBoxesCount"] != init_count:
        errors.append("Ctrl+Y failed to redo box deletion")

    # 6. Cross-frame Undo/Redo check: undo deletion from another frame should jump back or restore frame 12 cleanly
    page.keyboard.press("d")
    page.wait_for_timeout(200)
    page.keyboard.press("d")
    page.wait_for_timeout(200)
    page.keyboard.press("Control+z")
    page.wait_for_timeout(200)
    st_cross_undo = get_store_state(page)
    if st_cross_undo["frameIdx"] == 12 and st_cross_undo["currentBoxesCount"] != init_count + 1:
        errors.append(f"Cross-frame Ctrl+Z jumped to frame 12 but box count was {st_cross_undo['currentBoxesCount']}")
    page.keyboard.press("Control+y")
    page.wait_for_timeout(150)

    page.screenshot(path=str(out_dir / "box_crud_final.png"))
    return {
        "passed": len(errors) == 0,
        "errors": errors,
        "new_box_id": new_box_id,
        "init_count": init_count,
    }


def test_shortcuts_zoom_and_focus_protection(
    page: Page, out_dir: Path, battle_sample_loaded: bool
) -> dict[str, Any]:
    """Test zoom preservation on frame switch/hover, Fit(F), Space playback clock,
    N/V/U/J/H/1..4/Escape, outsideDim/repeatDraw/tabs, and input/modal focus protection."""
    out_dir.mkdir(parents=True, exist_ok=True)
    errors: list[str] = []
    details: dict[str, Any] = {}

    st0 = jump_to_frame_via_ui(page, 20)
    cbox = get_canvas_box(page)
    zoom_fit = get_zoom_percent_from_hud(page)

    # 1. Zoom in (toolbar ZoomIn x2 + wheel zoom in) -> step frames -> hover canvas -> MUST preserve zoom!
    for _ in range(2):
        click_left_tool_by_icon(page, "lucide-zoom-in")
    page.mouse.move(cbox["x"] + cbox["width"] * 0.5, cbox["y"] + cbox["height"] * 0.5)
    page.mouse.wheel(0, -240)
    page.wait_for_timeout(150)
    zoom_in = get_zoom_percent_from_hud(page)
    if not zoom_in or not zoom_fit or zoom_in <= zoom_fit + 20:
        errors.append(f"ZoomIn did not increase zoom: fit={zoom_fit}, zoomed={zoom_in}")

    # Step 4 frames right & 2 frames left while zoomed in + move mouse across canvas
    for k in ("d", "d", "ArrowRight", "ArrowRight", "a", "ArrowLeft"):
        page.keyboard.press(k)
        page.wait_for_timeout(200)
        page.mouse.move(cbox["x"] + cbox["width"] * 0.45, cbox["y"] + cbox["height"] * 0.45)
        page.wait_for_timeout(80)
    zoom_after_steps = get_zoom_percent_from_hud(page)
    details["zoom"] = {"fit": zoom_fit, "zoom_in": zoom_in, "after_steps": zoom_after_steps}
    if zoom_after_steps != zoom_in:
        errors.append(
            f"Viewport zoom reset unexpectedly during frame switching/hover! zoomed={zoom_in} -> after_steps={zoom_after_steps}"
        )

    # Press 'F' -> must fit viewport back
    page.keyboard.press("f")
    page.wait_for_timeout(150)
    zoom_after_f = get_zoom_percent_from_hud(page)
    details["zoom"]["after_F"] = zoom_after_f
    if zoom_fit is not None and zoom_after_f is not None and abs(zoom_after_f - zoom_fit) > 3:
        errors.append(f"Hotkey F did not restore fit zoom: fit={zoom_fit}, after_F={zoom_after_f}")

    # 2. Space playback toggle + single-clock rate sanity (should NOT run at 2x 60fps!)
    st_pre_play = jump_to_frame_via_ui(page, 30)
    page.keyboard.press(" ")
    page.wait_for_timeout(600)
    st_mid_play = get_store_state(page)
    page.keyboard.press(" ")
    page.wait_for_timeout(150)
    st_post_play = get_store_state(page)
    advanced = st_post_play["frameIdx"] - st_pre_play["frameIdx"]
    details["playback"] = {
        "mid_playing": st_mid_play["isPlaying"],
        "post_playing": st_post_play["isPlaying"],
        "advanced_in_600ms": advanced,
    }
    if not st_mid_play["isPlaying"] or st_post_play["isPlaying"]:
        errors.append(f"Space playback toggle malfunction: {details['playback']}")
    if advanced < 3 or advanced > 30:
        # At 30fps, 600ms should advance ~14-20 frames (definitely not 0, and not 2x=36+ frames).
        errors.append(f"Playback speed out of single-clock 30fps range (600ms -> {advanced} frames)")

    # 3. Draw mode shortcuts: Escape -> select, N -> 4points/lastBoxDrawMode
    page.keyboard.press("Escape")
    page.wait_for_timeout(100)
    if get_store_state(page)["drawMode"] != "select":
        errors.append(f"Escape did not return to select mode: {get_store_state(page)['drawMode']}")
    page.keyboard.press("n")
    page.wait_for_timeout(100)
    if get_store_state(page)["drawMode"] not in ("4points", "2points"):
        errors.append(f"Hotkey N did not arm draw mode: {get_store_state(page)['drawMode']}")

    # 4. Squad hotkeys 1..4 and H (especially rich on battle sample with formationRoles)
    if battle_sample_loaded:
        roles = get_store_state(page)["formationRoles"]
        squad_results: list[dict[str, Any]] = []
        for idx in range(min(4, len(roles))):
            if roles[idx]["cls_id"] is None:
                continue
            page.keyboard.press(str(idx + 1))
            page.wait_for_timeout(80)
            got = get_store_state(page)["activeClassId"]
            squad_results.append({"key": str(idx + 1), "expected": roles[idx]["cls_id"], "got": got})
            if got != roles[idx]["cls_id"]:
                errors.append(f"Squad hotkey {idx + 1} mismatch: expected {roles[idx]['cls_id']}, got {got}")
        details["squad_hotkeys"] = squad_results

    page.keyboard.press("h")
    page.wait_for_timeout(80)
    hp_cls = next((c["id"] for c in get_store_state(page)["yoloClasses"] if c["name"] == "stu_h_bar"), None)
    if hp_cls is not None and get_store_state(page)["activeClassId"] != hp_cls:
        errors.append(f"Hotkey H failed to select stu_h_bar ({hp_cls})")

    # 5. Jump hotkeys: U (next unverified) & J (next issue), plus V (verify frame in-memory)
    if battle_sample_loaded:
        f_before_u = get_store_state(page)["frameIdx"]
        page.keyboard.press("u")
        page.wait_for_timeout(150)
        f_after_u = get_store_state(page)["frameIdx"]
        if f_after_u == f_before_u:
            errors.append(f"Hotkey U did not jump to next unverified frame (stayed at {f_before_u})")
        f_before_j = f_after_u
        page.keyboard.press("j")
        page.wait_for_timeout(150)
        f_after_j = get_store_state(page)["frameIdx"]
        if f_after_j == f_before_j:
            errors.append(f"Hotkey J did not jump to next open issue frame (stayed at {f_before_j})")
        details["jumps"] = {"u": [f_before_u, f_after_u], "j": [f_before_j, f_after_j]}

        # Press V -> opens the real pixel-verification FrameReviewDialog modal!
        # Verify modal opens, blocks background canvas shortcuts while open, and closes cleanly.
        f_before_v = get_store_state(page)["frameIdx"]
        page.keyboard.press("v")
        page.wait_for_timeout(200)
        review_modal_open = page.locator("[data-modal-backdrop], [aria-modal='true']").count() > 0
        details["verify_v_opens_review_dialog"] = review_modal_open
        if not review_modal_open:
            errors.append("Hotkey V did not open FrameReviewDialog pixel-review modal")
        else:
            page.keyboard.press("d")
            page.keyboard.press("ArrowRight")
            page.wait_for_timeout(120)
            if get_store_state(page)["frameIdx"] != f_before_v:
                errors.append("Canvas navigation leaked while FrameReviewDialog was open")
            page.keyboard.press("Escape")
            page.wait_for_timeout(200)
            if page.locator("[data-modal-backdrop]").count() > 0:
                cancel_btn = page.locator("[data-modal-backdrop] button").last
                if cancel_btn.count() > 0:
                    cancel_btn.click()
                    page.wait_for_timeout(150)
            page.locator("[data-modal-backdrop]").wait_for(state="hidden", timeout=5_000)

    # 6. Layer/tool toggles (outsideDim Eye, repeatDraw Repeat, QA tab)
    dim0 = get_store_state(page)["outsideDim"]
    click_left_tool_by_icon(page, "lucide-eye")
    if get_store_state(page)["outsideDim"] == dim0:
        errors.append("Outside-dim Eye toggle button failed")
    click_left_tool_by_icon(page, "lucide-eye")

    rep0 = get_store_state(page)["repeatDraw"]
    click_left_tool_by_icon(page, "lucide-repeat")
    if get_store_state(page)["repeatDraw"] == rep0:
        errors.append("Repeat-draw toggle button failed")
    click_left_tool_by_icon(page, "lucide-repeat")

    qa_tab = page.get_by_role("tab", name="AI 质检").first
    if qa_tab.count() > 0:
        qa_tab.click()
        page.wait_for_timeout(120)
        obj_tab = page.get_by_role("tab", name="当前帧目标").first
        if obj_tab.count() > 0:
            obj_tab.click()
            page.wait_for_timeout(100)

    # 7. INPUT FOCUS PROTECTION: top-bar frame input + right-panel newClassName input + Assist modal!
    st_guard = jump_to_frame_via_ui(page, 25)
    # Focus frame jump input and type shortcut keys
    jump_input = page.locator("header form input").first
    jump_input.click()
    for key in ("d", "a", "ArrowRight", "ArrowLeft", "n", "v", "f", "h", "1", " ", "Control+z", "Control+y"):
        page.keyboard.press(key)
        page.wait_for_timeout(30)
    st_after_jump_input = get_store_state(page)
    jump_input.fill("")
    page.evaluate(
        "() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); }"
    )
    if (
        st_after_jump_input["frameIdx"] != st_guard["frameIdx"]
        or st_after_jump_input["isPlaying"] != st_guard["isPlaying"]
        or st_after_jump_input["drawMode"] != st_guard["drawMode"]
        or st_after_jump_input["activeClassId"] != st_guard["activeClassId"]
        or st_after_jump_input["undoDepth"] != st_guard["undoDepth"]
    ):
        errors.append(
            f"Shortcuts leaked while frame-jump <input> was focused! before={st_guard}, after={st_after_jump_input}"
        )

    # Focus right-panel newClassName input
    class_input = page.locator("aside input").first
    if class_input.count() > 0:
        class_input.click()
        for key in ("d", "n", "v", "h", "1", " ", "Control+z"):
            page.keyboard.press(key)
            page.wait_for_timeout(30)
        st_after_cls_input = get_store_state(page)
        class_input.fill("")
        page.evaluate(
            "() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); }"
        )
        if (
            st_after_cls_input["frameIdx"] != st_guard["frameIdx"]
            or st_after_cls_input["isPlaying"] != st_guard["isPlaying"]
            or st_after_cls_input["activeClassId"] != st_guard["activeClassId"]
        ):
            errors.append(
                f"Shortcuts leaked while newClassName <input> was focused! before={st_guard}, after={st_after_cls_input}"
            )

    # Open AI Assist modal and verify modal blocks canvas shortcuts
    assist_btn = page.locator("header button:has(svg.lucide-sparkles)").first
    if assist_btn.count() > 0:
        assist_btn.click()
        page.wait_for_timeout(250)
        for key in ("d", "ArrowRight", " ", "h", "Control+z"):
            page.keyboard.press(key)
            page.wait_for_timeout(40)
        st_after_modal = get_store_state(page)
        if (
            st_after_modal["frameIdx"] != st_guard["frameIdx"]
            or st_after_modal["isPlaying"] != st_guard["isPlaying"]
        ):
            errors.append(
                f"Shortcuts leaked while AI Assist modal was open! before={st_guard}, after={st_after_modal}"
            )
        # Close modal
        page.keyboard.press("Escape")
        page.wait_for_timeout(200)
        close_btn = page.locator('[role="dialog"] button:has(svg.lucide-x), [aria-modal="true"] button').last
        if page.locator('[aria-modal="true"], [role="dialog"]').count() > 0 and close_btn.count() > 0:
            try:
                close_btn.click(timeout=2000)
            except Exception:
                pass
        page.wait_for_timeout(150)

    page.screenshot(path=str(out_dir / "shortcuts_and_focus_final.png"))
    return {"passed": len(errors) == 0, "errors": errors, "details": details}


def get_canvas_cursor(page: Page) -> str:
    """Read computed/inline CSS cursor on the interaction overlay canvas."""
    return str(
        page.evaluate(
            """() => {
                const c = document.querySelectorAll('canvas')[1];
                if (!c) return '';
                return c.style.cursor || getComputedStyle(c).cursor || '';
            }"""
        )
    )


def get_draft_points_count(page: Page) -> int:
    return int(
        page.evaluate(
            """() => {
                const c = document.querySelectorAll('canvas')[1];
                return c ? Number(c.dataset.draftPoints || '0') : -1;
            }"""
        )
    )


def capture_scene_canvas_image(page: Page) -> Image.Image:
    """Capture actual rendered pixels of the scene canvas (image + boxes) for shift verification."""
    png_bytes = page.locator("canvas").nth(0).screenshot(type="png")
    return Image.open(io.BytesIO(png_bytes)).convert("RGB")


def measure_image_translation(
    img_before: Image.Image,
    img_after: Image.Image,
    max_shift_x: int = 160,
    max_shift_y: int = 120,
) -> dict[str, float]:
    """Blindly estimate 2D pixel shift (dx, dy) between two same-size canvas screenshots using PIL MAD.

    Returns measured_dx, measured_dy (such that img_after[x+dx, y+dy] ~= img_before[x, y]),
    unshifted MAD (mad_zero), and best-aligned MAD (mad_best).
    """
    w, h = img_before.size
    # Avoid edges and bottom-right HUD pill when selecting the central reference patch.
    pad_x = max(max_shift_x + 12, w // 5)
    pad_y = max(max_shift_y + 12, h // 5)
    rx1, ry1 = pad_x, pad_y
    rx2, ry2 = max(rx1 + 64, w - pad_x), max(ry1 + 64, h - pad_y)
    ref_full = img_before.crop((rx1, ry1, rx2, ry2))

    def mad_at(dx: int, dy: int, im_ref: Image.Image, im_after: Image.Image, ox: int, oy: int, rw: int, rh: int) -> float:
        cand = im_after.crop((ox + dx, oy + dy, ox + dx + rw, oy + dy + rh))
        diff = ImageChops.difference(im_ref, cand)
        return float(sum(ImageStat.Stat(diff).mean) / 3.0)

    rw_full, rh_full = rx2 - rx1, ry2 - ry1
    mad_zero = mad_at(0, 0, ref_full, img_after, rx1, ry1, rw_full, rh_full)

    # Coarse 2x-downsampled blind search across [-max_shift_x..+max_shift_x] x [-max_shift_y..+max_shift_y].
    ds = 2
    b_small = img_before.resize((w // ds, h // ds), Image.Resampling.BILINEAR)
    a_small = img_after.resize((w // ds, h // ds), Image.Resampling.BILINEAR)
    sx1, sy1 = rx1 // ds, ry1 // ds
    sx2, sy2 = rx2 // ds, ry2 // ds
    ref_small = b_small.crop((sx1, sy1, sx2, sy2))
    sw, sh = sx2 - sx1, sy2 - sy1
    lim_x = min(max_shift_x // ds, sx1 - 1, (w // ds) - sx2 - 1)
    lim_y = min(max_shift_y // ds, sy1 - 1, (h // ds) - sy2 - 1)

    best_s_mad = float("inf")
    best_sx, best_sy = 0, 0
    for sdy in range(-lim_y, lim_y + 1, 3):
        for sdx in range(-lim_x, lim_x + 1, 3):
            m = mad_at(sdx, sdy, ref_small, a_small, sx1, sy1, sw, sh)
            if m < best_s_mad:
                best_s_mad = m
                best_sx, best_sy = sdx, sdy

    # Full-resolution local refinement around coarse optimum (and check (0, 0) explicitly).
    cx0, cy0 = best_sx * ds, best_sy * ds
    best_mad = mad_zero
    best_dx, best_dy = 0, 0
    max_fx = min(max_shift_x, rx1 - 1, w - rx2 - 1)
    max_fy = min(max_shift_y, ry1 - 1, h - ry2 - 1)
    for dy in range(max(-max_fy, cy0 - 8), min(max_fy, cy0 + 8) + 1):
        for dx in range(max(-max_fx, cx0 - 8), min(max_fx, cx0 + 8) + 1):
            m = mad_at(dx, dy, ref_full, img_after, rx1, ry1, rw_full, rh_full)
            if m < best_mad:
                best_mad = m
                best_dx, best_dy = dx, dy

    return {
        "measured_dx": float(best_dx),
        "measured_dy": float(best_dy),
        "mad_zero": round(mad_zero, 3),
        "mad_best": round(best_mad, 3),
    }


def test_canvas_pan_interactions(page: Page, out_dir: Path) -> dict[str, Any]:
    """Verify all canvas left-drag pan, click-deselect, mid-draft middle-pan, Space+drag vs Space-tap,
    and read-only MCP lease left-drag pan behaviors against real rendered pixels."""
    out_dir.mkdir(parents=True, exist_ok=True)
    errors: list[str] = []
    details: dict[str, Any] = {}

    st0 = jump_to_frame_via_ui(page, 2)
    cbox = get_canvas_box(page)
    page.keyboard.press("f")
    page.wait_for_timeout(160)
    zoom_fit = get_zoom_percent_from_hud(page)

    if not st0["currentBoxes"]:
        return {
            "passed": False,
            "errors": ["Frame 2 has no boxes to test select-mode pan & preservation"],
            "details": {},
        }

    box0 = st0["currentBoxes"][0]
    box0_id = box0["id"]
    center_x = cbox["x"] + cbox["width"] * 0.5
    center_y = cbox["y"] + cbox["height"] * 0.5
    # Upper-right region on frame 2 is clear of all 4 boxes (clustered in x=0.27..0.53, y=0.40..0.83).
    blank_x, blank_y = canvas_point_for_norm(cbox, 0.80, 0.22)

    # --- 1. Select mode: hover cursors + wheel zoom + blank left-drag pans & preserves selection ---
    click_left_tool_by_icon(page, "lucide-mouse-pointer")
    page.wait_for_timeout(100)

    box0_center = canvas_point_for_norm(cbox, box0["cx"], box0["cy"])
    box0_nw = canvas_point_for_norm(
        cbox, box0["cx"] - box0["w"] * 0.5, box0["cy"] - box0["h"] * 0.5
    )

    page.mouse.move(*box0_center)
    page.mouse.click(*box0_center)
    page.wait_for_timeout(140)
    if get_store_state(page)["selectedBoxId"] != box0_id:
        errors.append(
            f"Failed to select box #{box0_id} in select mode: got {get_store_state(page)['selectedBoxId']}"
        )

    # Hover cursor checks at fit zoom
    page.mouse.move(blank_x, blank_y)
    page.wait_for_timeout(80)
    cur_blank = get_canvas_cursor(page)
    page.mouse.move(*box0_center)
    page.wait_for_timeout(80)
    cur_box = get_canvas_cursor(page)
    page.mouse.move(*box0_nw)
    page.wait_for_timeout(80)
    cur_nw = get_canvas_cursor(page)
    details["select_hover_cursors"] = {"blank": cur_blank, "box": cur_box, "nw_handle": cur_nw}
    if cur_blank != "grab":
        errors.append(f"Expected blank hover cursor 'grab' in select mode, got '{cur_blank}'")
    if cur_box != "move":
        errors.append(f"Expected box hover cursor 'move' in select mode, got '{cur_box}'")
    if cur_nw != "nwse-resize":
        errors.append(f"Expected NW handle cursor 'nwse-resize', got '{cur_nw}'")

    # Mouse wheel zoom in centered on canvas
    page.mouse.move(center_x, center_y)
    for _ in range(4):
        page.mouse.wheel(0, -120)
        page.wait_for_timeout(60)
    page.wait_for_timeout(150)
    zoom_in = get_zoom_percent_from_hud(page)
    details["wheel_zoom"] = {"fit": zoom_fit, "zoom_in": zoom_in}
    if zoom_fit is not None and zoom_in is not None and zoom_in <= zoom_fit + 20:
        errors.append(f"Wheel zoom in did not noticeably zoom: fit={zoom_fit}, zoom_in={zoom_in}")

    # Blank left-drag pan (-100, +70) while box0 is selected
    pan1_dx, pan1_dy = -100, 70
    pan1_start = (cbox["x"] + cbox["width"] * 0.78, cbox["y"] + cbox["height"] * 0.24)
    page.mouse.move(*pan1_start)
    page.wait_for_timeout(80)
    p1_before_path = out_dir / "01_select_pan_before.png"
    page.screenshot(path=str(p1_before_path))
    scene1_before = capture_scene_canvas_image(page)

    page.mouse.down(button="left")
    page.mouse.move(pan1_start[0] + pan1_dx * 0.5, pan1_start[1] + pan1_dy * 0.5, steps=5)
    page.wait_for_timeout(60)
    cur_select_dragging = get_canvas_cursor(page)
    page.mouse.move(pan1_start[0] + pan1_dx, pan1_start[1] + pan1_dy, steps=5)
    page.mouse.up(button="left")
    page.wait_for_timeout(160)

    p1_after_path = out_dir / "02_select_pan_after.png"
    page.screenshot(path=str(p1_after_path))
    scene1_after = capture_scene_canvas_image(page)
    shift1 = measure_image_translation(scene1_before, scene1_after)
    st_after_pan1 = get_store_state(page)
    shift1_err = math.hypot(shift1["measured_dx"] - pan1_dx, shift1["measured_dy"] - pan1_dy)
    details["select_blank_pan"] = {
        "expected": [pan1_dx, pan1_dy],
        "shift": shift1,
        "shift_error_px": round(shift1_err, 2),
        "dragging_cursor": cur_select_dragging,
        "selected_after": st_after_pan1["selectedBoxId"],
        "pending_after": st_after_pan1["pendingCount"],
    }
    if cur_select_dragging != "grabbing":
        errors.append(f"Expected 'grabbing' cursor during select blank drag, got '{cur_select_dragging}'")
    if shift1["mad_zero"] < 4.0 or shift1_err > 4.0 or shift1["mad_best"] > 4.0:
        errors.append(f"Select blank left-drag did not cleanly pan canvas pixels: {details['select_blank_pan']}")
    if st_after_pan1["selectedBoxId"] != box0_id:
        errors.append(
            f"Select blank left-drag wrongly cleared selection: expected {box0_id}, got {st_after_pan1['selectedBoxId']}"
        )
    if st_after_pan1["pendingCount"] != 0:
        errors.append(f"Select blank left-drag mutated frame: pendingCount={st_after_pan1['pendingCount']}")

    # --- 2. Select mode: light blank left-click (< 2px jitter) deselects current box without panning ---
    light_pt = (cbox["x"] + cbox["width"] * 0.80, cbox["y"] + cbox["height"] * 0.24)
    scene2_before = capture_scene_canvas_image(page)
    page.mouse.move(*light_pt)
    page.mouse.down(button="left")
    page.mouse.move(light_pt[0] + 1.0, light_pt[1] + 0.5, steps=2)
    page.mouse.up(button="left")
    page.wait_for_timeout(150)

    p2_desel_path = out_dir / "03_select_light_click_deselect.png"
    page.screenshot(path=str(p2_desel_path))
    scene2_after = capture_scene_canvas_image(page)
    shift2 = measure_image_translation(scene2_before, scene2_after, max_shift_x=40, max_shift_y=40)
    st_after_desel = get_store_state(page)
    details["select_light_click_deselect"] = {
        "selected_after": st_after_desel["selectedBoxId"],
        "shift": shift2,
    }
    if st_after_desel["selectedBoxId"] is not None:
        errors.append(
            f"Light blank click in select mode did not clear selection: got {st_after_desel['selectedBoxId']}"
        )
    if abs(shift2["measured_dx"]) > 1.0 or abs(shift2["measured_dy"]) > 1.0:
        errors.append(f"Light blank click unexpectedly panned canvas: {shift2}")

    # --- 3. Select mode: interior box drag-move & corner handle resize still intact ---
    page.keyboard.press("f")
    page.wait_for_timeout(150)
    orig_b0 = next(b for b in get_store_state(page)["currentBoxes"] if b["id"] == box0_id)
    b0_c = canvas_point_for_norm(cbox, orig_b0["cx"], orig_b0["cy"])
    b0_dst = canvas_point_for_norm(cbox, orig_b0["cx"] + 0.06, orig_b0["cy"] - 0.05)
    page.mouse.move(*b0_c)
    page.mouse.down(button="left")
    page.mouse.move(*b0_dst, steps=8)
    page.mouse.up(button="left")
    page.wait_for_timeout(150)
    moved_b0 = next(b for b in get_store_state(page)["currentBoxes"] if b["id"] == box0_id)
    if abs(moved_b0["cx"] - orig_b0["cx"]) < 0.03:
        errors.append(f"Select mode box move regressed: before={orig_b0}, after={moved_b0}")

    se_pt = canvas_point_for_norm(
        cbox, moved_b0["cx"] + moved_b0["w"] * 0.5, moved_b0["cy"] + moved_b0["h"] * 0.5
    )
    se_dst = canvas_point_for_norm(
        cbox, moved_b0["cx"] + moved_b0["w"] * 0.5 + 0.05, moved_b0["cy"] + moved_b0["h"] * 0.5 + 0.05
    )
    page.mouse.move(*se_pt)
    page.mouse.down(button="left")
    page.mouse.move(*se_dst, steps=8)
    page.mouse.up(button="left")
    page.wait_for_timeout(150)
    resized_b0 = next(b for b in get_store_state(page)["currentBoxes"] if b["id"] == box0_id)
    p3_mr_path = out_dir / "04_select_move_and_resize.png"
    page.screenshot(path=str(p3_mr_path))
    details["select_move_resize"] = {
        "orig": orig_b0,
        "moved": moved_b0,
        "resized": resized_b0,
    }
    if resized_b0["w"] <= moved_b0["w"] + 0.02 or resized_b0["h"] <= moved_b0["h"] + 0.02:
        errors.append(f"Select mode corner resize regressed: moved={moved_b0}, resized={resized_b0}")

    # Restore frame 2 cleanly via 2x Ctrl+Z (zero pending changes!)
    page.keyboard.press("Control+z")
    page.wait_for_timeout(100)
    page.keyboard.press("Control+z")
    page.wait_for_timeout(120)
    if get_store_state(page)["pendingCount"] != 0:
        errors.append(
            f"Expected pendingCount=0 after undoing move/resize, got {get_store_state(page)['pendingCount']}"
        )

    # --- 4. 4-point mode: place 2 draft points -> middle-button drag pans canvas & preserves 2 points ---
    click_left_tool_by_icon(page, "lucide-crosshair")
    page.wait_for_timeout(120)
    page.mouse.move(center_x, center_y)
    for _ in range(3):
        page.mouse.wheel(0, -120)
        page.wait_for_timeout(50)
    page.wait_for_timeout(140)
    cur_4pt_idle = get_canvas_cursor(page)

    pt4_1 = (cbox["x"] + cbox["width"] * 0.58, cbox["y"] + cbox["height"] * 0.30)
    pt4_2 = (cbox["x"] + cbox["width"] * 0.72, cbox["y"] + cbox["height"] * 0.42)
    for pt in (pt4_1, pt4_2):
        page.mouse.move(*pt)
        page.mouse.click(*pt)
        page.wait_for_timeout(90)
    page.mouse.move(cbox["x"] + cbox["width"] * 0.65, cbox["y"] + cbox["height"] * 0.52)
    page.wait_for_timeout(120)

    draft_before_mid = get_draft_points_count(page)
    ov_before_mid = count_overlay_nonempty_pixels(page)
    p4_before_path = out_dir / "05_4pt_mid_pan_before.png"
    page.screenshot(path=str(p4_before_path))
    scene4_before = capture_scene_canvas_image(page)

    mid_dx, mid_dy = 95, -65
    mid_start = (cbox["x"] + cbox["width"] * 0.45, cbox["y"] + cbox["height"] * 0.55)
    page.mouse.move(*mid_start)
    page.mouse.down(button="middle")
    page.mouse.move(mid_start[0] + mid_dx * 0.5, mid_start[1] + mid_dy * 0.5, steps=5)
    page.wait_for_timeout(60)
    cur_mid_dragging = get_canvas_cursor(page)
    page.mouse.move(mid_start[0] + mid_dx, mid_start[1] + mid_dy, steps=5)
    page.mouse.up(button="middle")
    page.wait_for_timeout(160)

    p4_after_path = out_dir / "06_4pt_mid_pan_after.png"
    page.screenshot(path=str(p4_after_path))
    scene4_after = capture_scene_canvas_image(page)
    shift4 = measure_image_translation(scene4_before, scene4_after)
    shift4_err = math.hypot(shift4["measured_dx"] - mid_dx, shift4["measured_dy"] - mid_dy)
    draft_after_mid = get_draft_points_count(page)
    ov_after_mid = count_overlay_nonempty_pixels(page)
    cur_4pt_after_mid = get_canvas_cursor(page)
    details["four_point_middle_pan"] = {
        "idle_cursor": cur_4pt_idle,
        "dragging_cursor": cur_mid_dragging,
        "after_cursor": cur_4pt_after_mid,
        "draft_before": draft_before_mid,
        "draft_after": draft_after_mid,
        "ov_before": ov_before_mid,
        "ov_after": ov_after_mid,
        "expected": [mid_dx, mid_dy],
        "shift": shift4,
        "shift_error_px": round(shift4_err, 2),
    }
    if cur_4pt_idle != "crosshair" or cur_mid_dragging != "grabbing" or cur_4pt_after_mid != "crosshair":
        errors.append(f"Unexpected cursor sequence during 4pt middle-pan: {details['four_point_middle_pan']}")
    if draft_before_mid != 2 or draft_after_mid != 2 or ov_after_mid <= 100:
        errors.append(f"4-point draft points lost during middle-button pan: {details['four_point_middle_pan']}")
    if shift4["mad_zero"] < 4.0 or shift4_err > 4.0 or shift4["mad_best"] > 4.0:
        errors.append(f"Middle-button drag in 4-point mode did not cleanly pan pixels: {details['four_point_middle_pan']}")

    # Finish 3rd & 4th point to confirm preserved draft still commits cleanly, then undo back to clean state
    boxes_before_4p_fin = get_store_state(page)["currentBoxesCount"]
    for pt in (
        (cbox["x"] + cbox["width"] * 0.78, cbox["y"] + cbox["height"] * 0.56),
        (cbox["x"] + cbox["width"] * 0.62, cbox["y"] + cbox["height"] * 0.58),
    ):
        page.mouse.move(*pt)
        page.mouse.click(*pt)
        page.wait_for_timeout(80)
    page.wait_for_timeout(140)
    boxes_after_4p_fin = get_store_state(page)["currentBoxesCount"]
    details["four_point_middle_pan"]["completed_after_pan"] = boxes_after_4p_fin == boxes_before_4p_fin + 1
    if boxes_after_4p_fin != boxes_before_4p_fin + 1:
        errors.append(
            f"Preserved 2 draft points failed to complete box after middle-pan: {boxes_before_4p_fin} -> {boxes_after_4p_fin}"
        )
    page.keyboard.press("Control+z")
    page.wait_for_timeout(120)

    # --- 5. Space + Left-Drag pans without triggering playback; Single Space tap toggles playback ---
    page.keyboard.press("f")
    page.wait_for_timeout(140)
    # Keep toolbar button recently clicked (focus-safety check!)
    click_left_tool_by_icon(page, "lucide-mouse-pointer")
    page.wait_for_timeout(80)
    page.mouse.move(center_x, center_y)
    for _ in range(3):
        page.mouse.wheel(0, -120)
        page.wait_for_timeout(50)
    page.wait_for_timeout(140)

    st_before_space = get_store_state(page)
    p5_before_path = out_dir / "07_space_pan_before.png"
    page.screenshot(path=str(p5_before_path))
    scene5_before = capture_scene_canvas_image(page)

    sp_dx, sp_dy = -90, -60
    sp_start = (cbox["x"] + cbox["width"] * 0.50, cbox["y"] + cbox["height"] * 0.55)
    page.mouse.move(*sp_start)
    page.keyboard.down(" ")
    page.wait_for_timeout(120)
    cur_space_held = get_canvas_cursor(page)
    playing_while_space_held = get_store_state(page)["isPlaying"]

    page.mouse.down(button="left")
    page.mouse.move(sp_start[0] + sp_dx * 0.5, sp_start[1] + sp_dy * 0.5, steps=5)
    page.wait_for_timeout(60)
    cur_space_dragging = get_canvas_cursor(page)
    page.mouse.move(sp_start[0] + sp_dx, sp_start[1] + sp_dy, steps=5)
    page.mouse.up(button="left")
    page.wait_for_timeout(80)
    page.keyboard.up(" ")
    page.wait_for_timeout(350)

    p5_after_path = out_dir / "08_space_pan_after.png"
    page.screenshot(path=str(p5_after_path))
    scene5_after = capture_scene_canvas_image(page)
    shift5 = measure_image_translation(scene5_before, scene5_after)
    shift5_err = math.hypot(shift5["measured_dx"] - sp_dx, shift5["measured_dy"] - sp_dy)
    st_after_space_pan = get_store_state(page)

    # Single Space tap -> playback starts and advances frames; second tap -> stops playback
    frame_pre_tap = st_after_space_pan["frameIdx"]
    page.keyboard.press(" ")
    page.wait_for_timeout(500)
    st_space_playing = get_store_state(page)
    page.keyboard.press(" ")
    page.wait_for_timeout(160)
    st_space_stopped = get_store_state(page)

    details["space_pan_vs_tap"] = {
        "cursor_held": cur_space_held,
        "cursor_dragging": cur_space_dragging,
        "playing_while_held": playing_while_space_held,
        "playing_after_space_pan": st_after_space_pan["isPlaying"],
        "frame_before": st_before_space["frameIdx"],
        "frame_after_space_pan": st_after_space_pan["frameIdx"],
        "pending_after_space_pan": st_after_space_pan["pendingCount"],
        "expected": [sp_dx, sp_dy],
        "shift": shift5,
        "shift_error_px": round(shift5_err, 2),
        "single_tap_playing": st_space_playing["isPlaying"],
        "single_tap_advanced_frames": st_space_stopped["frameIdx"] - frame_pre_tap,
        "second_tap_stopped": not st_space_stopped["isPlaying"],
    }
    if cur_space_held != "grab" or cur_space_dragging != "grabbing":
        errors.append(f"Space hold/drag cursor mismatch: {details['space_pan_vs_tap']}")
    if playing_while_space_held or st_after_space_pan["isPlaying"]:
        errors.append(f"Space+left-drag accidentally triggered playback: {details['space_pan_vs_tap']}")
    if st_after_space_pan["frameIdx"] != st_before_space["frameIdx"]:
        errors.append(f"Frame advanced during Space+left-drag: {details['space_pan_vs_tap']}")
    if st_after_space_pan["pendingCount"] != 0:
        errors.append(f"Space+left-drag over canvas mutated a box: pendingCount={st_after_space_pan['pendingCount']}")
    if shift5["mad_zero"] < 4.0 or shift5_err > 4.0 or shift5["mad_best"] > 4.0:
        errors.append(f"Space+left-drag did not cleanly pan pixels: {details['space_pan_vs_tap']}")
    if not st_space_playing["isPlaying"] or st_space_stopped["isPlaying"] or (st_space_stopped["frameIdx"] - frame_pre_tap) < 2:
        errors.append(f"Single Space tap playback toggle malfunctioned: {details['space_pan_vs_tap']}")

    # --- 6. Read-only mode (writerLease === "mcp"): left-drag pans even in 4points mode, grab/grabbing cursor, zero writes ---
    jump_to_frame_via_ui(page, 2)
    page.keyboard.press("f")
    page.wait_for_timeout(120)
    click_left_tool_by_icon(page, "lucide-crosshair")
    page.wait_for_timeout(100)
    page.mouse.move(center_x, center_y)
    for _ in range(3):
        page.mouse.wheel(0, -120)
        page.wait_for_timeout(50)
    page.wait_for_timeout(140)

    # Intercept ONLY /lease in browser so real UI button switches to read-only without mutating 8765 state.
    def _mock_lease_route(route: Any) -> None:
        req = route.request
        body = json.loads(req.post_data or "{}")
        lease_val = body.get("writer_lease", "mcp")
        sample_id_val = get_store_state(page)["sampleId"] or SAMPLE_WITH_BOXES
        route.fulfill(
            status=200,
            content_type="application/json",
            body=json.dumps({"sample_id": sample_id_val, "writer_lease": lease_val}),
        )

    page.route("**/api/v1/samples/*/lease", _mock_lease_route)
    try:
        lease_btn = page.locator("header button:has(svg.lucide-bot)").first
        lease_btn.click()
        page.wait_for_function(
            "() => window.__BAAS_ANNOTATION_E2E__?.getState()?.writerLease === 'mcp'",
            timeout=10_000,
        )
        page.wait_for_timeout(160)

        ro_start = (cbox["x"] + cbox["width"] * 0.45, cbox["y"] + cbox["height"] * 0.55)
        page.mouse.move(*ro_start)
        page.wait_for_timeout(80)
        cur_ro_hover = get_canvas_cursor(page)

        p6_before_path = out_dir / "09_readonly_pan_before.png"
        page.screenshot(path=str(p6_before_path))
        scene6_before = capture_scene_canvas_image(page)

        ro_dx, ro_dy = 100, 65
        page.mouse.down(button="left")
        page.mouse.move(ro_start[0] + ro_dx * 0.5, ro_start[1] + ro_dy * 0.5, steps=5)
        page.wait_for_timeout(60)
        cur_ro_dragging = get_canvas_cursor(page)
        page.mouse.move(ro_start[0] + ro_dx, ro_start[1] + ro_dy, steps=5)
        page.mouse.up(button="left")
        page.wait_for_timeout(160)

        p6_after_path = out_dir / "10_readonly_pan_after.png"
        page.screenshot(path=str(p6_after_path))
        scene6_after = capture_scene_canvas_image(page)
        shift6 = measure_image_translation(scene6_before, scene6_after)
        shift6_err = math.hypot(shift6["measured_dx"] - ro_dx, shift6["measured_dy"] - ro_dy)
        st_after_ro = get_store_state(page)
        draft_after_ro = get_draft_points_count(page)
        cur_ro_after = get_canvas_cursor(page)

        details["readonly_mcp_pan"] = {
            "writer_lease": st_after_ro["writerLease"],
            "hover_cursor": cur_ro_hover,
            "dragging_cursor": cur_ro_dragging,
            "after_cursor": cur_ro_after,
            "draft_points_after": draft_after_ro,
            "pending_after": st_after_ro["pendingCount"],
            "expected": [ro_dx, ro_dy],
            "shift": shift6,
            "shift_error_px": round(shift6_err, 2),
        }
        if cur_ro_hover != "grab" or cur_ro_dragging != "grabbing" or cur_ro_after != "grab":
            errors.append(f"Read-only cursor mismatch (must be grab/grabbing): {details['readonly_mcp_pan']}")
        if shift6["mad_zero"] < 4.0 or shift6_err > 4.0 or shift6["mad_best"] > 4.0:
            errors.append(f"Read-only left-drag did not cleanly pan pixels: {details['readonly_mcp_pan']}")
        if draft_after_ro != 0 or st_after_ro["pendingCount"] != 0:
            errors.append(f"Read-only left-drag mutated draft or frame: {details['readonly_mcp_pan']}")

        # Switch back to UI lease cleanly
        lease_btn.click()
        page.wait_for_function(
            "() => window.__BAAS_ANNOTATION_E2E__?.getState()?.writerLease === 'ui'",
            timeout=10_000,
        )
        page.wait_for_timeout(120)
    finally:
        page.unroute("**/api/v1/samples/*/lease", _mock_lease_route)

    # Build before/after visual comparison montages for human/reviewer pixel inspection
    montage_select = make_step_montage(
        [
            (p1_before_path, f"1a: Select blank pan BEFORE\nzoom={zoom_in}% sel=#{box0_id} cur={cur_blank}"),
            (
                p1_after_path,
                f"1b: Select blank pan AFTER (-100,+70)\nshift=({int(shift1['measured_dx'])},{int(shift1['measured_dy'])}) sel=#{st_after_pan1['selectedBoxId']}",
            ),
            (
                p2_desel_path,
                f"2: Select light blank click\nsel={st_after_desel['selectedBoxId']} shift=({int(shift2['measured_dx'])},{int(shift2['measured_dy'])})",
            ),
            (
                p3_mr_path,
                f"3: Select move + SE resize intact\nbox#{box0_id} w:{orig_b0['w']:.3f}->{resized_b0['w']:.3f}",
            ),
        ],
        out_dir / "pan_montage_select_mode.png",
        title="Canvas Pan E2E (1/2): Select Blank Drag Pan, Light-Click Deselect, Move & Resize",
        cols=2,
        tile_w=640,
    )
    montage_modes = make_step_montage(
        [
            (p4_before_path, f"4a: 4-pt 2/4 draft BEFORE mid-pan\ndraft={draft_before_mid} ovPx={ov_before_mid}"),
            (
                p4_after_path,
                f"4b: 4-pt 2/4 AFTER mid-pan (+95,-65)\nshift=({int(shift4['measured_dx'])},{int(shift4['measured_dy'])}) draft={draft_after_mid}",
            ),
            (p5_before_path, f"5a: Space+Left-Drag BEFORE\nf={st_before_space['frameIdx']} play={st_before_space['isPlaying']}"),
            (
                p5_after_path,
                f"5b: Space+Left-Drag AFTER (-90,-60)\nshift=({int(shift5['measured_dx'])},{int(shift5['measured_dy'])}) play={st_after_space_pan['isPlaying']}",
            ),
            (p6_before_path, f"6a: Read-Only MCP BEFORE\ncur={cur_ro_hover} mode=4points"),
            (
                p6_after_path,
                f"6b: Read-Only MCP AFTER (+100,+65)\nshift=({int(shift6['measured_dx'])},{int(shift6['measured_dy'])}) draft={draft_after_ro}",
            ),
        ],
        out_dir / "pan_montage_mid_space_readonly.png",
        title="Canvas Pan E2E (2/2): 4-Point Mid-Draft Pan, Space+Drag vs Tap, Read-Only MCP Pan",
        cols=2,
        tile_w=640,
    )

    result = {
        "passed": len(errors) == 0,
        "errors": errors,
        "details": details,
        "montages": {
            "select_mode": montage_select,
            "mid_space_readonly": montage_modes,
        },
    }
    (out_dir / "canvas_pan_report.json").write_text(
        json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    return result


def complete_frame_review_via_ui(page: Page) -> None:
    """Walk through the real FrameReviewDialog pixel-inspection modal required by verified_pixel_review."""
    page.keyboard.press("v")
    modal = page.locator("[data-modal-backdrop]").first
    modal.wait_for(state="visible", timeout=10_000)
    box_btns = modal.locator("button[aria-pressed]")
    count = box_btns.count()
    for i in range(count):
        box_btns.nth(i).click()
        # Wait for crop inspection to finish loading so `viewed` marks this box checked.
        page.wait_for_function(
            """() => {
                const btn = document.querySelector('[data-testid="review-exclude"]');
                return btn && !btn.disabled;
            }""",
            timeout=15_000,
        )
        page.wait_for_timeout(120)
    body_cb = modal.locator('[data-testid="review-body"]')
    bars_cb = modal.locator('[data-testid="review-bars"]')
    body_cb.wait_for(state="visible", timeout=10_000)
    page.wait_for_function(
        "() => { const el = document.querySelector('[data-testid=\"review-body\"]'); return el && !el.disabled; }",
        timeout=15_000,
    )
    body_cb.check()
    bars_cb.check()
    confirm_btn = modal.locator('[data-testid="review-confirm"]')
    confirm_btn.click()
    modal.wait_for(state="hidden", timeout=15_000)
    page.wait_for_timeout(150)


def test_sandbox_save_and_reload(
    vite_origin: str,
    sandbox_root: Path,
    sandbox_port: int,
    out_dir: Path,
) -> dict[str, Any]:
    """Build isolated real-sample sandbox, serve on 8766, perform real UI edits + save + reload
    and verify disk persistence matches 100%, then stop 8766 cleanly."""
    out_dir.mkdir(parents=True, exist_ok=True)
    errors: list[str] = []
    sandbox_samples = [SAMPLE_WITH_BOXES, SAMPLE_BATTLE_LIVE]
    build_sandbox_dataset(DEFAULT_REAL_DATASET, sandbox_root, sandbox_samples)
    proc, log_file = start_sandbox_backend(
        sandbox_root, port=sandbox_port, log_path=out_dir / "sandbox_8766.log"
    )
    sandbox_url = f"http://127.0.0.1:{sandbox_port}"
    details: dict[str, Any] = {"sandbox_url": sandbox_url}
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(channel="chrome", headless=True)
            context = browser.new_context(viewport={"width": 1440, "height": 900})
            page = context.new_page()
            page_errors: list[str] = []
            page.on("pageerror", lambda e: page_errors.append(str(e)))

            app_url = f"{vite_origin}/tests/browser/annotation.html?baseUrl={sandbox_url}&lang=zh&theme=dark"
            page.goto(app_url, wait_until="domcontentloaded", timeout=30_000)
            page.wait_for_function(
                "() => window.__BAAS_ANNOTATION_E2E__?.getState()?.daemonOnline === true",
                timeout=20_000,
            )
            page.wait_for_timeout(300)

            # --- Part A: legacy_cvat_yolo_v1_cn_741f frame 10: add box, relabel box, delete box, Ctrl+S, reload ---
            open_sample_via_ui(page, SAMPLE_WITH_BOXES)
            st0 = jump_to_frame_via_ui(page, 10)
            cbox = get_canvas_box(page)

            # Add 4-point box
            if st0["drawMode"] != "4points":
                click_left_tool_by_icon(page, "lucide-crosshair")
            for nx, ny in ((0.60, 0.25), (0.72, 0.25), (0.72, 0.45), (0.60, 0.45)):
                pt = canvas_point_for_norm(cbox, nx, ny)
                page.mouse.move(*pt)
                page.mouse.click(*pt)
                page.wait_for_timeout(70)
            page.wait_for_timeout(150)

            # Select newly added box (in open area) and relabel to stu_h_bar via 'H'
            click_left_tool_by_icon(page, "lucide-mouse-pointer")
            st_added = get_store_state(page)
            if len(st_added["currentBoxes"]) < 2:
                errors.append(f"Expected >=2 boxes on frame 10 after add, got {len(st_added['currentBoxes'])}")
            else:
                b_new = st_added["currentBoxes"][-1]
                page.mouse.click(*canvas_point_for_norm(cbox, b_new["cx"], b_new["cy"]))
                page.wait_for_timeout(100)
                page.keyboard.press("h")
                page.wait_for_timeout(120)

                # Select first existing box in right-panel objects list and delete it via Delete key
                first_row = page.locator("aside [data-box-kind]").first
                if first_row.count() > 0:
                    first_row.click()
                    page.wait_for_timeout(100)
                    page.keyboard.press("Delete")
                    page.wait_for_timeout(120)

            st_pre_save = get_store_state(page)
            expected_boxes = sorted(
                [
                    (b["cls"], round(b["cx"], 4), round(b["cy"], 4), round(b["w"], 4), round(b["h"], 4))
                    for b in st_pre_save["currentBoxes"]
                ]
            )
            if st_pre_save["pendingCount"] < 1:
                errors.append("Expected pendingCount >= 1 before Ctrl+S save")

            # Complete real FrameReviewDialog pixel-review check before saving HUMAN_VERIFIED frame
            complete_frame_review_via_ui(page)

            # Save with Ctrl+S!
            page.keyboard.press("Control+s")
            page.wait_for_function(
                "() => window.__BAAS_ANNOTATION_E2E__?.getState()?.pendingCount === 0 && !window.__BAAS_ANNOTATION_E2E__?.getState()?.saving",
                timeout=15_000,
            )
            page.wait_for_timeout(250)
            page.screenshot(path=str(out_dir / "sandbox_after_save.png"))

            # Hard reload page and re-open sample + frame 10!
            page.reload(wait_until="domcontentloaded", timeout=30_000)
            page.wait_for_function(
                "() => window.__BAAS_ANNOTATION_E2E__?.getState()?.daemonOnline === true",
                timeout=20_000,
            )
            page.wait_for_timeout(250)
            open_sample_via_ui(page, SAMPLE_WITH_BOXES)
            st_reloaded = jump_to_frame_via_ui(page, 10)
            reloaded_boxes = sorted(
                [
                    (b["cls"], round(b["cx"], 4), round(b["cy"], 4), round(b["w"], 4), round(b["h"], 4))
                    for b in st_reloaded["currentBoxes"]
                ]
            )
            page.screenshot(path=str(out_dir / "sandbox_after_reload.png"))

            # Cross-check with direct HTTP window query to 8766
            win_json = json.loads(
                urllib.request.urlopen(
                    f"{sandbox_url}/api/v1/samples/{SAMPLE_WITH_BOXES}/window?start=0&count=32"
                ).read()
            )
            f10_entry = next(f for f in win_json["frames"] if f.get("f", f.get("frame_idx")) == 10)
            api_boxes = sorted(
                [
                    (
                        b.get("cls", b.get("cls_id")),
                        round(b["cx"], 4),
                        round(b["cy"], 4),
                        round(b["w"], 4),
                        round(b["h"], 4),
                    )
                    for b in f10_entry["boxes"]
                ]
            )

            details["legacy_save_reload"] = {
                "expected_count": len(expected_boxes),
                "reloaded_count": len(reloaded_boxes),
                "api_count": len(api_boxes),
                "exact_ui_match": expected_boxes == reloaded_boxes,
                "exact_api_match": expected_boxes == api_boxes,
            }
            if expected_boxes != reloaded_boxes:
                errors.append(
                    f"Reloaded UI boxes mismatch saved boxes: expected={expected_boxes}, reloaded={reloaded_boxes}"
                )
            if expected_boxes != api_boxes:
                errors.append(
                    f"Sandbox API boxes mismatch saved boxes: expected={expected_boxes}, api={api_boxes}"
                )

            # --- Part B: Battle sample squad hotkey '1' + 4-point box + Save button + reload ---
            page.goto(app_url, wait_until="domcontentloaded", timeout=30_000)
            page.wait_for_function(
                "() => window.__BAAS_ANNOTATION_E2E__?.getState()?.daemonOnline === true",
                timeout=20_000,
            )
            open_sample_via_ui(page, SAMPLE_BATTLE_LIVE)
            jump_to_frame_via_ui(page, 5)
            cbox2 = get_canvas_box(page)
            page.keyboard.press("1")
            page.wait_for_timeout(80)
            expected_cls_b = get_store_state(page)["activeClassId"]
            if get_store_state(page)["drawMode"] != "4points":
                click_left_tool_by_icon(page, "lucide-crosshair")
            for nx, ny in ((0.40, 0.35), (0.50, 0.35), (0.50, 0.55), (0.40, 0.55)):
                pt = canvas_point_for_norm(cbox2, nx, ny)
                page.mouse.move(*pt)
                page.mouse.click(*pt)
                page.wait_for_timeout(70)
            page.wait_for_timeout(150)
            # Complete real FrameReviewDialog pixel review, then click real Save button in header
            complete_frame_review_via_ui(page)
            save_btn = page.locator("header button:has(svg.lucide-save)").first
            save_btn.click()
            page.wait_for_function(
                "() => window.__BAAS_ANNOTATION_E2E__?.getState()?.pendingCount === 0 && !window.__BAAS_ANNOTATION_E2E__?.getState()?.saving",
                timeout=15_000,
            )
            page.wait_for_timeout(200)
            page.reload(wait_until="domcontentloaded", timeout=30_000)
            page.wait_for_function(
                "() => window.__BAAS_ANNOTATION_E2E__?.getState()?.daemonOnline === true",
                timeout=20_000,
            )
            open_sample_via_ui(page, SAMPLE_BATTLE_LIVE)
            st_b_reload = jump_to_frame_via_ui(page, 5)
            details["battle_save_reload"] = {
                "expected_cls": expected_cls_b,
                "reloaded_boxes": st_b_reload["currentBoxes"],
                "reloaded_source": st_b_reload["currentLabelSource"],
            }
            if (
                len(st_b_reload["currentBoxes"]) < 1
                or st_b_reload["currentBoxes"][0]["cls"] != expected_cls_b
                or st_b_reload["currentLabelSource"] != 2
            ):
                errors.append(
                    f"Battle sample save+reload persistence failed: {details['battle_save_reload']}"
                )
            if page_errors:
                errors.append(f"Sandbox page errors: {page_errors}")

            context.close()
            browser.close()
    finally:
        stop_sandbox_backend(proc, log_file)

    return {"passed": len(errors) == 0, "errors": errors, "details": details}


def run_baseline_phase(args: argparse.Namespace) -> None:
    out_root = Path(args.out_dir)
    out_root.mkdir(parents=True, exist_ok=True)
    pre_fp = snapshot_dataset_fingerprints(
        DEFAULT_REAL_DATASET, [SAMPLE_WITH_BOXES, SAMPLE_BATTLE_LIVE]
    )

    page_errors: list[str] = []
    console_errors: list[str] = []

    with sync_playwright() as p:
        browser = p.chromium.launch(channel="chrome", headless=True)
        context = browser.new_context(viewport={"width": 1440, "height": 900})
        page = context.new_page()
        page.on("pageerror", lambda e: page_errors.append(str(e)))
        page.on(
            "console",
            lambda m: console_errors.append(m.text) if m.type == "error" else None,
        )
        cdp = context.new_cdp_session(page)

        url = f"{args.vite_origin}/tests/browser/annotation.html?baseUrl={args.readonly_backend}&lang=zh&theme=dark"
        page.goto(url, wait_until="domcontentloaded", timeout=30_000)
        page.wait_for_function(
            "() => window.__BAAS_ANNOTATION_E2E__?.getState()?.daemonOnline === true",
            timeout=20_000,
        )
        page.wait_for_timeout(400)
        page.screenshot(path=str(out_root / "00_dashboard.png"))

        open_sample_via_ui(page, SAMPLE_WITH_BOXES)
        page.screenshot(path=str(out_root / "00_editor_legacy_741f.png"))
        record_navigation_segments(page, cdp, out_root, SAMPLE_WITH_BOXES, prefix="legacy_")

        fp_result = run_four_point_ctrl_z_probe(
            page, out_root / "04_four_point_ctrl_z", expect_fixed=False
        )

        page.goto(url, wait_until="domcontentloaded", timeout=30_000)
        page.wait_for_function(
            "() => window.__BAAS_ANNOTATION_E2E__?.getState()?.daemonOnline === true",
            timeout=20_000,
        )
        page.wait_for_timeout(300)
        open_sample_via_ui(page, SAMPLE_BATTLE_LIVE)
        record_navigation_segments(page, cdp, out_root, SAMPLE_BATTLE_LIVE, prefix="battle_")

        context.close()
        browser.close()

    post_fp = snapshot_dataset_fingerprints(
        DEFAULT_REAL_DATASET, [SAMPLE_WITH_BOXES, SAMPLE_BATTLE_LIVE]
    )
    dataset_untouched = pre_fp == post_fp
    video_summaries = run_analyzer(out_root)

    summary = {
        "phase": "baseline",
        "real_dataset_untouched": dataset_untouched,
        "page_errors": page_errors,
        "console_errors": console_errors,
        "video_segments": video_summaries,
        "four_point_ctrl_z": fp_result,
    }
    (out_root / "baseline_report.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    if not dataset_untouched:
        raise SystemExit("CRITICAL: Real dataset fingerprint changed!")


def run_full_phase(args: argparse.Namespace) -> None:
    out_root = Path(args.out_dir)
    out_root.mkdir(parents=True, exist_ok=True)
    sandbox_root = Path(args.sandbox_dir)

    pre_fp = snapshot_dataset_fingerprints(
        DEFAULT_REAL_DATASET, [SAMPLE_WITH_BOXES, SAMPLE_BATTLE_LIVE]
    )

    page_errors: list[str] = []
    console_errors: list[str] = []
    failures: list[str] = []

    with sync_playwright() as p:
        browser = p.chromium.launch(channel="chrome", headless=True)
        context = browser.new_context(viewport={"width": 1440, "height": 900})
        page = context.new_page()
        page.on("pageerror", lambda e: page_errors.append(str(e)))
        page.on(
            "console",
            lambda m: console_errors.append(m.text) if m.type == "error" else None,
        )
        cdp = context.new_cdp_session(page)

        url = f"{args.vite_origin}/tests/browser/annotation.html?baseUrl={args.readonly_backend}&lang=zh&theme=dark"
        page.goto(url, wait_until="domcontentloaded", timeout=30_000)
        page.wait_for_function(
            "() => window.__BAAS_ANNOTATION_E2E__?.getState()?.daemonOnline === true",
            timeout=20_000,
        )
        page.wait_for_timeout(400)
        page.screenshot(path=str(out_root / "00_dashboard.png"))

        # 1. Open legacy_cvat_yolo_v1_cn_741f & record all 4 navigation video segments
        open_sample_via_ui(page, SAMPLE_WITH_BOXES)
        page.screenshot(path=str(out_root / "00_editor_legacy_741f.png"))
        record_navigation_segments(
            page,
            cdp,
            out_root,
            SAMPLE_WITH_BOXES,
            prefix="legacy_",
            include_timeline_and_100=True,
        )

        # 2. 4-point draft per-point Undo/Redo + seamless fallback to committed history
        fp_result = run_four_point_ctrl_z_probe(
            page, out_root / "05_four_point_ctrl_z", expect_fixed=True
        )
        if not fp_result.get("passed"):
            failures.extend([f"[4pt-undo] {e}" for e in fp_result.get("errors", [])])

        # 3. Committed box CRUD (2pt/4pt add, select, move, resize, relabel, delete) + Undo/Redo
        crud_result = test_committed_box_crud_and_undo_redo(page, out_root / "06_box_crud")
        if not crud_result["passed"]:
            failures.extend([f"[box-crud] {e}" for e in crud_result["errors"]])

        # 3b. Reload cleanly -> open legacy sample -> Canvas Pan interactions (select, middle, Space, read-only)
        page.goto(url, wait_until="domcontentloaded", timeout=30_000)
        page.wait_for_function(
            "() => window.__BAAS_ANNOTATION_E2E__?.getState()?.daemonOnline === true",
            timeout=20_000,
        )
        page.wait_for_timeout(300)
        open_sample_via_ui(page, SAMPLE_WITH_BOXES)
        pan_result = test_canvas_pan_interactions(page, out_root / "06b_canvas_pan")
        if not pan_result["passed"]:
            failures.extend([f"[canvas-pan] {e}" for e in pan_result["errors"]])

        # 4. Reload cleanly -> open battle sample -> record navigation + test all shortcuts & focus protection
        page.goto(url, wait_until="domcontentloaded", timeout=30_000)
        page.wait_for_function(
            "() => window.__BAAS_ANNOTATION_E2E__?.getState()?.daemonOnline === true",
            timeout=20_000,
        )
        page.wait_for_timeout(300)
        open_sample_via_ui(page, SAMPLE_BATTLE_LIVE)
        page.screenshot(path=str(out_root / "00_editor_battle.png"))
        record_navigation_segments(
            page,
            cdp,
            out_root,
            SAMPLE_BATTLE_LIVE,
            prefix="battle_",
            include_timeline_and_100=True,
        )

        shortcut_result = test_shortcuts_zoom_and_focus_protection(
            page, out_root / "07_shortcuts_and_focus", battle_sample_loaded=True
        )
        if not shortcut_result["passed"]:
            failures.extend([f"[shortcuts] {e}" for e in shortcut_result["errors"]])

        context.close()
        browser.close()

    # 5. Isolated sandbox (8766) save -> reload -> persistence verification
    sandbox_result = test_sandbox_save_and_reload(
        args.vite_origin, sandbox_root, args.sandbox_port, out_root / "08_sandbox_save_reload"
    )
    if not sandbox_result["passed"]:
        failures.extend([f"[sandbox] {e}" for e in sandbox_result["errors"]])

    # 6. Run OpenCV video flicker analysis on all recorded segments
    video_summaries = run_analyzer(out_root)
    for vs in video_summaries:
        seg = vs["segment"]
        if vs["blank_or_dark_flash_frames"] > 0:
            failures.append(
                f"[video:{seg}] blank_or_dark_flash_frames={vs['blank_or_dark_flash_frames']} (expected 0)"
            )
        if vs["mp4_blank_frames"] > 0:
            failures.append(
                f"[video:{seg}] mp4_blank_frames={vs['mp4_blank_frames']} (expected 0)"
            )
        if vs["boxes_on_blank_grid_frames"] > 0:
            failures.append(
                f"[video:{seg}] boxes_on_blank_grid_frames={vs['boxes_on_blank_grid_frames']} (expected 0)"
            )
        if vs["luma_spike_flicker_frames"] > 0:
            failures.append(
                f"[video:{seg}] luma_spike_flicker_frames={vs['luma_spike_flicker_frames']} (expected 0)"
            )
        if vs["double_step_desync_count"] > 0:
            failures.append(
                f"[video:{seg}] double_step_desync_count={vs['double_step_desync_count']} (expected 0)"
            )

    if page_errors:
        failures.append(f"[pageerror] {page_errors}")

    # 7. Verify real dataset ZERO mutation
    post_fp = snapshot_dataset_fingerprints(
        DEFAULT_REAL_DATASET, [SAMPLE_WITH_BOXES, SAMPLE_BATTLE_LIVE]
    )
    dataset_untouched = pre_fp == post_fp
    if not dataset_untouched:
        failures.append("[CRITICAL] Real dataset D:/github/datasets/baas_autofight_v2 was mutated!")

    # Optional BEFORE vs AFTER comparison if --compare-before is provided
    comparison: dict[str, Any] | None = None
    if args.compare_before and Path(args.compare_before).exists():
        comp_proc = subprocess.run(
            [
                str(DEFAULT_BAAS_VENV_PYTHON),
                str(ANALYZER_SCRIPT),
                str(args.compare_before),
                "--compare",
                str(out_root / "video_analysis_summary.json"),
                "--out",
                str(out_root / "before_vs_after_comparison.json"),
            ],
            capture_output=True,
            text=True,
            check=True,
        )
        comparison = json.loads(comp_proc.stdout)

    report = {
        "phase": "full",
        "passed": len(failures) == 0,
        "real_dataset_untouched": dataset_untouched,
        "failures": failures,
        "page_errors": page_errors,
        "console_errors": console_errors,
        "video_segments": video_summaries,
        "four_point_ctrl_z": fp_result,
        "box_crud": crud_result,
        "canvas_pan": pan_result,
        "shortcuts_and_focus": shortcut_result,
        "sandbox_save_reload": sandbox_result,
        "before_vs_after": comparison,
    }
    (out_root / "full_e2e_report.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(json.dumps(report, ensure_ascii=False, indent=2))
    if not report["passed"]:
        raise SystemExit(1)


def run_pan_phase(args: argparse.Namespace) -> None:
    """Standalone read-only real-UI canvas pan E2E phase (saves evidence to --out-dir)."""
    out_root = Path(args.out_dir)
    out_root.mkdir(parents=True, exist_ok=True)
    pre_fp = snapshot_dataset_fingerprints(
        DEFAULT_REAL_DATASET, [SAMPLE_WITH_BOXES, SAMPLE_BATTLE_LIVE]
    )
    page_errors: list[str] = []
    console_errors: list[str] = []

    with sync_playwright() as p:
        browser = p.chromium.launch(channel="chrome", headless=True)
        context = browser.new_context(viewport={"width": 1440, "height": 900})
        page = context.new_page()
        page.on("pageerror", lambda e: page_errors.append(str(e)))
        page.on(
            "console",
            lambda m: console_errors.append(m.text) if m.type == "error" else None,
        )

        url = f"{args.vite_origin}/tests/browser/annotation.html?baseUrl={args.readonly_backend}&lang=zh&theme=dark"
        page.goto(url, wait_until="domcontentloaded", timeout=30_000)
        page.wait_for_function(
            "() => window.__BAAS_ANNOTATION_E2E__?.getState()?.daemonOnline === true",
            timeout=20_000,
        )
        page.wait_for_timeout(350)
        open_sample_via_ui(page, SAMPLE_WITH_BOXES)
        pan_result = test_canvas_pan_interactions(page, out_root)

        context.close()
        browser.close()

    post_fp = snapshot_dataset_fingerprints(
        DEFAULT_REAL_DATASET, [SAMPLE_WITH_BOXES, SAMPLE_BATTLE_LIVE]
    )
    dataset_untouched = pre_fp == post_fp
    failures = list(pan_result["errors"])
    if page_errors:
        failures.append(f"[pageerror] {page_errors}")
    if not dataset_untouched:
        failures.append("[CRITICAL] Real dataset D:/github/datasets/baas_autofight_v2 was mutated!")

    report = {
        "phase": "pan",
        "passed": len(failures) == 0,
        "real_dataset_untouched": dataset_untouched,
        "failures": failures,
        "page_errors": page_errors,
        "console_errors": console_errors,
        "canvas_pan": pan_result,
    }
    (out_root / "pan_e2e_report.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(json.dumps(report, ensure_ascii=False, indent=2))
    if not report["passed"]:
        raise SystemExit(1)


def main() -> None:
    parser = argparse.ArgumentParser(description="BAAS Annotation Real-UI E2E & Video Analyzer")
    parser.add_argument("--phase", choices=["baseline", "full", "pan"], default="full")
    parser.add_argument("--vite-origin", default=DEFAULT_VITE_ORIGIN)
    parser.add_argument("--readonly-backend", default=DEFAULT_READONLY_BACKEND)
    parser.add_argument("--sandbox-port", type=int, default=8766)
    parser.add_argument(
        "--sandbox-dir",
        default=r"C:\Users\Administrator\.gemini\antigravity\brain\6aea9735-1d41-42ca-838b-874787ad15d5\scratch\e2e_annotation\sandbox_dataset",
    )
    parser.add_argument(
        "--out-dir",
        default=r"C:\Users\Administrator\.gemini\antigravity\brain\6aea9735-1d41-42ca-838b-874787ad15d5\scratch\e2e_annotation\after",
    )
    parser.add_argument(
        "--compare-before",
        default=r"C:\Users\Administrator\.gemini\antigravity\brain\6aea9735-1d41-42ca-838b-874787ad15d5\scratch\e2e_annotation\before\video_analysis_summary.json",
    )
    args = parser.parse_args()

    wait_for_http_ok(f"{args.vite_origin}/tests/browser/annotation.html", timeout_s=15.0)
    wait_for_http_ok(f"{args.readonly_backend}/api/v1/health", timeout_s=10.0)

    if args.phase == "baseline":
        run_baseline_phase(args)
    elif args.phase == "pan":
        run_pan_phase(args)
    else:
        run_full_phase(args)


if __name__ == "__main__":
    main()
