import type { CvatDrawMode, WriterLease } from "@/features/auto-fight/annotation/types";

const OVERLAY_SELECTOR = [
  "[aria-modal='true']",
  "[role='dialog']",
  "[role='alertdialog']",
  "[role='menu']",
  "[role='listbox']",
].join(",");

export function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as {
    readonly tagName?: string;
    readonly isContentEditable?: boolean;
    readonly getAttribute?: (attr: string) => string | null;
    readonly closest?: (selector: string) => unknown;
  };
  const tag = (el.tagName ?? "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  if (el.isContentEditable) return true;
  if (typeof el.getAttribute === "function") {
    const attr = el.getAttribute("contenteditable");
    if (attr === "" || attr === "true" || attr === "plaintext-only") {
      return true;
    }
  }
  if (
    typeof el.closest === "function" &&
    el.closest('input,textarea,select,[contenteditable="true"],[contenteditable=""],[contenteditable="plaintext-only"]')
  ) {
    return true;
  }
  return false;
}

export function hasOpenAnnotationOverlay(): boolean {
  if (typeof document === "undefined" || typeof document.querySelector !== "function") {
    return false;
  }
  return document.querySelector(OVERLAY_SELECTOR) !== null;
}

export interface ShortcutKeyboardEventLike {
  readonly key: string;
  readonly code?: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly repeat?: boolean;
  readonly defaultPrevented?: boolean;
  readonly isComposing?: boolean;
  readonly target?: EventTarget | null;
}

export interface AnnotationShortcutContext {
  readonly drawMode: CvatDrawMode;
  readonly writerLease: WriterLease;
  readonly selectedBoxId: number | null;
  readonly hasActiveDraft: boolean;
  readonly hasOpenOverlay?: boolean;
}

export type AnnotationShortcutAction =
  | { readonly type: "save" }
  | { readonly type: "undo" }
  | { readonly type: "redo" }
  | { readonly type: "undo_draft_point" }
  | { readonly type: "escape" }
  | { readonly type: "delete_selected_box" }
  | { readonly type: "nudge_selected_box"; readonly dx: number; readonly dy: number }
  | { readonly type: "arm_draw" }
  | { readonly type: "verify_frame" }
  | { readonly type: "toggle_playback" }
  | { readonly type: "jump_unverified"; readonly direction: -1 | 1 }
  | { readonly type: "jump_issue"; readonly direction: -1 | 1 }
  | { readonly type: "fit_viewport" }
  | { readonly type: "apply_hp_bar" }
  | { readonly type: "apply_squad_slot"; readonly slotIndex: number };

/**
 * Resolves a letter key resiliently across CapsLock and IME (e.g. Chinese/Japanese/Korean
 * IME emits `key === "Process"` while `code === "KeyZ"`). Respects keyboard layouts when
 * `event.key` is an ASCII letter, and falls back to `event.code` otherwise.
 */
export function normalizeShortcutLetter(
  event: Pick<ShortcutKeyboardEventLike, "key" | "code">
): string | null {
  if (typeof event.key === "string" && /^[a-zA-Z]$/.test(event.key)) {
    return event.key.toLowerCase();
  }
  if (typeof event.code === "string") {
    const m = /^Key([A-Z])$/.exec(event.code);
    if (m) return m[1]!.toLowerCase();
  }
  return null;
}

function normalizeShortcutDigit(
  event: Pick<ShortcutKeyboardEventLike, "key" | "code">
): number | null {
  if (typeof event.key === "string" && event.key >= "1" && event.key <= "9") {
    return Number(event.key);
  }
  if (typeof event.code === "string") {
    const m = /^Digit([1-9])$/.exec(event.code);
    if (m) return Number(m[1]);
  }
  return null;
}

/**
 * Pure dispatcher for all annotation editor keyboard shortcuts.
 * Follows `data_cleanup_ui` Undo/Redo conventions (`Ctrl/Cmd+Z`, `Ctrl/Cmd+Shift+Z`, `Ctrl/Cmd+Y`)
 * with strict editable-target and overlay focus guards.
 */
export function resolveAnnotationShortcutAction(
  event: ShortcutKeyboardEventLike,
  ctx: AnnotationShortcutContext
): AnnotationShortcutAction | null {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    isEditableEventTarget(event.target ?? null) ||
    (ctx.hasOpenOverlay ?? hasOpenAnnotationOverlay())
  ) {
    return null;
  }

  const mod = event.ctrlKey || event.metaKey;
  const letter = normalizeShortcutLetter(event);

  // Modifier shortcuts: Save, Redo (check before Undo), Undo
  if (mod) {
    if (event.altKey) return null;
    if (letter === "s" && !event.shiftKey) {
      return event.repeat ? null : { type: "save" };
    }
    if ((letter === "z" && event.shiftKey) || (letter === "y" && !event.shiftKey)) {
      return { type: "redo" };
    }
    if (letter === "z" && !event.shiftKey) {
      return { type: "undo" };
    }
    return null;
  }

  // Alt+Arrow micro-nudge for selected box in Select mode (1px, or 5px with Shift)
  if (event.altKey) {
    if (ctx.writerLease === "ui" && ctx.drawMode === "select" && ctx.selectedBoxId !== null) {
      const step = event.shiftKey ? 5 : 1;
      if (event.key === "ArrowLeft") return { type: "nudge_selected_box", dx: -step, dy: 0 };
      if (event.key === "ArrowRight") return { type: "nudge_selected_box", dx: step, dy: 0 };
      if (event.key === "ArrowUp") return { type: "nudge_selected_box", dx: 0, dy: -step };
      if (event.key === "ArrowDown") return { type: "nudge_selected_box", dx: 0, dy: step };
    }
    return null;
  }

  if (event.key === "Escape") {
    return { type: "escape" };
  }

  if (event.key === "Backspace") {
    if (ctx.hasActiveDraft && ctx.writerLease === "ui") {
      return { type: "undo_draft_point" };
    }
    if (ctx.selectedBoxId !== null && ctx.writerLease === "ui") {
      return { type: "delete_selected_box" };
    }
    return null;
  }

  if (event.key === "Delete") {
    if (ctx.selectedBoxId !== null && ctx.writerLease === "ui") {
      return { type: "delete_selected_box" };
    }
    return null;
  }

  if (event.key === " " || event.code === "Space") {
    return event.repeat ? null : { type: "toggle_playback" };
  }

  if (letter === "n" && !event.shiftKey) {
    return { type: "arm_draw" };
  }
  if (letter === "v" && !event.shiftKey) {
    return { type: "verify_frame" };
  }
  if (letter === "u") {
    return { type: "jump_unverified", direction: event.shiftKey ? -1 : 1 };
  }
  if (letter === "j") {
    return { type: "jump_issue", direction: event.shiftKey ? -1 : 1 };
  }
  if (letter === "f" && !event.shiftKey) {
    return { type: "fit_viewport" };
  }
  if (letter === "h" && !event.shiftKey) {
    return { type: "apply_hp_bar" };
  }

  if (!event.shiftKey) {
    const digit = normalizeShortcutDigit(event);
    if (digit !== null) {
      return { type: "apply_squad_slot", slotIndex: digit - 1 };
    }
  }

  return null;
}

export interface SpaceHoldState {
  readonly held: boolean;
  readonly panned: boolean;
}

export const INITIAL_SPACE_HOLD_STATE: SpaceHoldState = Object.freeze({
  held: false,
  panned: false,
});

export interface SpaceKeyDownResult {
  readonly state: SpaceHoldState;
  readonly consumeEvent: boolean;
  readonly spaceHeldChanged: boolean;
}

export interface SpaceKeyUpResult {
  readonly state: SpaceHoldState;
  readonly consumeEvent: boolean;
  readonly shouldTogglePlayback: boolean;
  readonly spaceHeldChanged: boolean;
}

export function isSpaceShortcutKey(
  event: Pick<ShortcutKeyboardEventLike, "key" | "code">
): boolean {
  return event.key === " " || event.code === "Space";
}

/**
 * Transitions the Space hold state on `keydown`.
 * Defers playback toggling until `keyup` so holding Space + left-drag pans the canvas
 * without starting playback; still consumes repeats while held to block page scroll.
 */
export function transitionSpaceKeyDown(
  state: SpaceHoldState,
  event: ShortcutKeyboardEventLike,
  ctx?: Pick<AnnotationShortcutContext, "hasOpenOverlay">
): SpaceKeyDownResult {
  if (!isSpaceShortcutKey(event) || event.ctrlKey || event.metaKey || event.altKey) {
    return { state, consumeEvent: false, spaceHeldChanged: false };
  }
  if (
    event.defaultPrevented ||
    event.isComposing ||
    isEditableEventTarget(event.target ?? null) ||
    (ctx?.hasOpenOverlay ?? hasOpenAnnotationOverlay())
  ) {
    return { state, consumeEvent: false, spaceHeldChanged: false };
  }
  if (event.repeat) {
    return { state, consumeEvent: state.held, spaceHeldChanged: false };
  }
  if (state.held) {
    return { state, consumeEvent: true, spaceHeldChanged: false };
  }
  return {
    state: { held: true, panned: false },
    consumeEvent: true,
    spaceHeldChanged: true,
  };
}

/**
 * Marks an active Space hold as consumed by a canvas pan gesture so releasing Space
 * does not toggle playback.
 */
export function markSpaceHoldPanned(state: SpaceHoldState): SpaceHoldState {
  if (!state.held || state.panned) return state;
  return { held: true, panned: true };
}

/**
 * Transitions the Space hold state on `keyup`.
 * Toggles playback only when Space was armed on keydown, no pan occurred while held,
 * and focus is not inside an editable element or open overlay.
 */
export function transitionSpaceKeyUp(
  state: SpaceHoldState,
  event: Pick<
    ShortcutKeyboardEventLike,
    "key" | "code" | "defaultPrevented" | "isComposing" | "target"
  >,
  ctx?: Pick<AnnotationShortcutContext, "hasOpenOverlay">
): SpaceKeyUpResult {
  if (!state.held || !isSpaceShortcutKey(event)) {
    return {
      state,
      consumeEvent: false,
      shouldTogglePlayback: false,
      spaceHeldChanged: false,
    };
  }
  const blocked = Boolean(
    event.defaultPrevented ||
      event.isComposing ||
      isEditableEventTarget(event.target ?? null) ||
      (ctx?.hasOpenOverlay ?? hasOpenAnnotationOverlay())
  );
  return {
    state: INITIAL_SPACE_HOLD_STATE,
    consumeEvent: true,
    shouldTogglePlayback: !state.panned && !blocked,
    spaceHeldChanged: true,
  };
}
