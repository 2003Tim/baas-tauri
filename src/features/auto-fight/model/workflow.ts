export type TransitionKind = "condition" | "default" | "action-fail";

export type LayoutDirection = "left-to-right" | "top-to-bottom";

export type DiagnosticSeverity = "error" | "warning";

export interface WorkflowDiagnostic {
  readonly severity: DiagnosticSeverity;
  readonly code: string;
  readonly ruleId: string;
  readonly path: string;
  readonly message: string;
  readonly relatedPaths?: readonly string[];
}

export interface ActionStepViewModel {
  readonly type: string;
  readonly summary: string;
  readonly raw: Readonly<Record<string, unknown>>;
}

export interface ActionViewModel {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
  readonly steps: readonly ActionStepViewModel[];
  readonly raw: Readonly<unknown>;
}

export interface ConditionViewModel {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
  readonly type: string;
  readonly expression: string;
  readonly timeout?: number;
  readonly andRefs: readonly string[];
  readonly orRefs: readonly string[];
  readonly raw: Readonly<unknown>;
}

export interface ConditionTransitionViewModel {
  readonly conditionId: string;
  readonly nextStateId: string;
}

export interface StateViewModel {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
  readonly actionId?: string;
  readonly actionFailTransition?: string;
  readonly transitions: readonly ConditionTransitionViewModel[];
  readonly defaultTransition?: string;
  readonly raw: Readonly<unknown>;
}

export interface FormationViewModel {
  readonly front: readonly string[];
  readonly back: readonly string[];
  readonly slotCount: number;
  readonly allAppearedSkills: readonly string[];
}

export interface YoloSettingViewModel {
  readonly model: string;
  readonly nmsType: string;
  readonly updateInterval: number;
}

export interface RecognitionViewModel {
  readonly ocrModelName?: string;
  readonly region?: readonly number[];
  readonly currentRegion?: readonly number[];
  readonly maxRegion?: readonly number[];
  readonly timeFormat?: number;
}

export interface WorkflowViewModel {
  readonly validationProfile?: { readonly server: string; readonly language: string };
  readonly id: string;
  readonly name: string;
  readonly summary: string;
  readonly videoLink?: string;
  readonly battleType: string;
  readonly startStateId: string;
  readonly formation?: FormationViewModel;
  readonly yoloSetting?: YoloSettingViewModel;
  readonly bossHealth?: RecognitionViewModel;
  readonly battleTime?: RecognitionViewModel;
  readonly states: Readonly<Record<string, StateViewModel>>;
  readonly actions: Readonly<Record<string, ActionViewModel>>;
  readonly conditions: Readonly<Record<string, ConditionViewModel>>;
  readonly diagnostics: readonly WorkflowDiagnostic[];
  readonly rawJsonText: string;
  readonly sourceJson: Readonly<unknown>;
}

export interface WorkflowParseOutcome {
  readonly ok: boolean;
  readonly workflow: WorkflowViewModel | null;
  readonly diagnostics: readonly WorkflowDiagnostic[];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function asNumberTuple(value: unknown): readonly number[] | undefined {
  if (!Array.isArray(value) || value.length !== 4) return undefined;
  const nums = value.map((item) =>
    typeof item === "boolean" ? (item ? 1 : 0) : typeof item === "number" ? Math.trunc(item) : NaN
  );
  return nums.every(Number.isFinite) ? nums : undefined;
}

function summarizeActionStep(raw: Record<string, unknown>): ActionStepViewModel {
  const type = asString(raw.t) ?? asString(raw.type) ?? "unknown";
  const note = asString(raw.desc) ?? "";
  let detail = type;

  if (type === "acc") {
    detail = `acc -> ${asString(raw.op) ?? "?"}x`;
  } else if (type === "auto") {
    detail = `auto -> ${asString(raw.op) ?? "?"}`;
  } else if (type === "restart") {
    detail = "restart";
  } else if (type === "skip_animation") {
    const timeout = asNumber(raw.timeout) ?? 3;
    detail = `skip_animation (${timeout}s)`;
  } else if (type === "skill") {
    const op = asString(raw.op) ?? "auto";
    const skillName = asString(raw.skill_n);
    const relIdx = asNumber(raw.l_rel_idx);
    const target = isPlainRecord(raw.target) ? raw.target : undefined;
    const targetOp = target ? asString(target.op) : undefined;
    let targetSummary = "";
    if (targetOp === "fixed") {
      targetSummary = ` @ (${asNumber(target?.x) ?? 0}, ${asNumber(target?.y) ?? 0})`;
    } else if (targetOp) {
      const objs = asStringArray(target?.obj);
      targetSummary = objs.length > 0 ? ` -> [${objs.join(", ")}] (${targetOp})` : ` (${targetOp})`;
    }
    if (op === "name") {
      detail = `skill [${skillName ?? "?"}]${targetSummary}`;
    } else if (op === "l_rel_p") {
      detail = `skill slot#${relIdx ?? 0}${targetSummary}`;
    } else {
      detail = "skill (auto)";
    }
  }

  return {
    type,
    summary: note ? `${detail} — ${note}` : detail,
    raw,
  };
}

function summarizeConditionExpression(type: string, raw: Record<string, unknown>): string {
  const op = asString(raw.op);
  if (type === "and_combined") {
    const refs = asStringArray(raw.and);
    return refs.length > 0 ? refs.join(" && ") : "and([])";
  }
  if (type === "or_combined") {
    const refs = asStringArray(raw.or);
    return refs.length > 0 ? refs.join(" || ") : "or([])";
  }
  if (type === "skill_name") {
    const skillName = asString(raw.name) ?? "?";
    const pos = asNumber(raw.p);
    return pos !== undefined ? `${op ?? "at"}(${skillName}, slot=${pos})` : `${op ?? "appear"}(${skillName})`;
  }
  if (type === "cost" || type === "boss_health" || type === "battle_time") {
    if (Array.isArray(raw.range) && raw.range.length === 2) {
      return `${type}.${op ?? "in_range"} [${String(raw.range[0])}, ${String(raw.range[1])}]`;
    }
    if (raw.value !== undefined) {
      return `${type}.${op ?? "op"} ${String(raw.value)}`;
    }
    return `${type}.${op ?? "?"}`;
  }
  return asString(raw.expression) ?? type;
}

function parseRecognition(raw: unknown): RecognitionViewModel | undefined {
  if (!isPlainRecord(raw)) return undefined;
  return {
    ocrModelName: asString(raw.ocr_model_name),
    region: asNumberTuple(raw.ocr_region),
    currentRegion: asNumberTuple(raw.current_ocr_region),
    maxRegion: asNumberTuple(raw.max_ocr_region),
    timeFormat: asNumber(raw.time_format),
  };

}

/** Project the document for display. Validation diagnostics come from BAAS_Cpp. */
export function projectAxisJson(
  rawJsonText: string,
  workflowId: string,
  fallbackName: string,
  diagnostics: readonly WorkflowDiagnostic[] = [],
  validationProfile?: WorkflowViewModel["validationProfile"]
): WorkflowViewModel | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJsonText);
  } catch {
    return null;
  }
  if (!isPlainRecord(parsed)) return null;

  const battleType = asString(parsed.battle_type) ?? "normal";
  let formation: FormationViewModel | undefined;
  if (isPlainRecord(parsed.formation)) {
    formation = {
      front: asStringArray(parsed.formation.front),
      back: asStringArray(parsed.formation.back),
      slotCount: asNumber(parsed.formation.slot_count) ?? 3,
      allAppearedSkills: asStringArray(parsed.formation.all_appeared_skills),
    };
  }

  let yoloSetting: YoloSettingViewModel | undefined;
  if (isPlainRecord(parsed.yolo_setting)) {
    yoloSetting = {
      model: asString(parsed.yolo_setting.model) ?? "best.onnx",
      nmsType: asString(parsed.yolo_setting.nms_type) ?? "group",
      updateInterval: asNumber(parsed.yolo_setting.update_interval) ?? 100,
    };
  }

  const actions: Record<string, ActionViewModel> = Object.create(null);
  if (isPlainRecord(parsed.actions)) {
    for (const [actionId, rawAction] of Object.entries(parsed.actions)) {
      if (!Array.isArray(rawAction)) continue;
      const steps = rawAction.filter(isPlainRecord).map(summarizeActionStep);
      actions[actionId] = {
        id: actionId,
        name: actionId,
        summary: steps.map((step) => step.summary).join(" -> "),
        steps,
        raw: rawAction,
      };
    }
  }

  const conditions: Record<string, ConditionViewModel> = Object.create(null);
  if (isPlainRecord(parsed.conditions)) {
    for (const [condId, rawCond] of Object.entries(parsed.conditions)) {
      if (!isPlainRecord(rawCond)) continue;
      const type = asString(rawCond.type) ?? "unknown";
      const expression = summarizeConditionExpression(type, rawCond);
      const summary = asString(rawCond.desc) ?? expression;
      conditions[condId] = {
        id: condId,
        name: condId,
        summary,
        type,
        expression,
        timeout: asNumber(rawCond.timeout),
        andRefs: asStringArray(rawCond.and),
        orRefs: asStringArray(rawCond.or),
        raw: rawCond,
      };
    }
  }

  const states: Record<string, StateViewModel> = Object.create(null);
  if (isPlainRecord(parsed.states)) {
    for (const [stateId, rawState] of Object.entries(parsed.states)) {
      if (!isPlainRecord(rawState)) continue;
      const actionId = asString(rawState.action);
      const defaultTransition = asString(rawState.default_transition);
      const actionFailTransition = asString(rawState.action_fail_transition);
      const transitions: ConditionTransitionViewModel[] = [];

      if (Array.isArray(rawState.transitions)) {
        rawState.transitions.forEach((rawTr) => {
          if (!isPlainRecord(rawTr)) return;
          const conditionId = asString(rawTr.condition);
          const nextStateId = asString(rawTr.next);
          if (!conditionId || !nextStateId) return;
          transitions.push({ conditionId, nextStateId });
        });
      }

      states[stateId] = {
        id: stateId,
        name: stateId,
        summary: asString(rawState.desc) ?? "",
        actionId,
        actionFailTransition,
        transitions,
        defaultTransition,
        raw: rawState,
      };
    }
  }

  const startStateId = asString(parsed.start_state) ?? "";
  return {
    id: workflowId,
    validationProfile,
    name: asString(parsed.name) ?? fallbackName ?? workflowId,
    summary: asString(parsed.desc) ?? asString(parsed.comment) ?? "",
    videoLink: asString(parsed.video_link),
    battleType,
    startStateId,
    formation,
    yoloSetting,
    bossHealth: parseRecognition(parsed.BossHealth),
    battleTime: parseRecognition(parsed.BattleTime),
    states,
    actions,
    conditions,
    diagnostics,
    rawJsonText,
    sourceJson: parsed,
  };
}
