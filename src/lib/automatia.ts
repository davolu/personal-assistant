/** Shared types and checks for the Automatia chat. No network, no secrets. */

import { sameApp } from "@/lib/connect-url";
import { isIdField } from "@/lib/automatia-live";

export const PLAN_TEXT_MAX = 4000;
export const ADD_TEXT_MAX = 500;
export const QUERY_MAX = 500;

const WORKFLOW_ACTIONS = ["accept", "remove", "add", "cancel"] as const;
export type WorkflowAction = (typeof WORKFLOW_ACTIONS)[number];

export type ArgField = {
  value: unknown;
  source?: string | null;
  confidence?: number | null;
  auto?: unknown;
};

export type StepApp = { slug?: string; name?: string; category?: string | null };

export type Step = {
  id: string;
  index?: number;
  kind?: string;
  text?: string;
  status?: string;
  link?: string | null;
  condition?: string | null;
  loop?: string | null;
  depends_on: string[];
  tool?: string | null;
  title?: string;
  description?: string | null;
  app?: StepApp | null;
  writes?: boolean;
  risky?: boolean;
  requires_approval?: boolean;
  args: Record<string, ArgField>;
  missing: string[];
  unavailable?: boolean;
};

export type PlanLink = { from: string; to: string };

export type Offer = {
  kind?: string;
  subject?: string;
  dropped: string[];
  notes: string[];
  needs_inputs: string[];
  actions: string[];
};

export type UiVariable = { token: string; field?: string; label: string; step_id?: string };
export type UiOption = { value: string; label: string };
export type UiApp = { slug?: string; name?: string; logo?: string | null };

export type UiSummaryStep = {
  step_id: string;
  kind?: string;
  app?: UiApp | null;
  title?: string;
  text?: string;
  status?: string;
  changes_things?: boolean;
};

export type UiSummary = {
  type: "summary";
  text: string;
  trigger_count: number;
  action_count: number;
  complete: boolean;
  steps: UiSummaryStep[];
};

export type UiTrigger = {
  type: "trigger";
  step_id: string;
  text: string;
  app?: UiApp | null;
  title?: string;
  variables: UiVariable[];
};

export type UiQuestion = {
  type: "question";
  id: string;
  step_id: string;
  field: string;
  kind: string;
  label: string;
  app?: string | null;
  help?: string | null;
  required?: boolean;
  suggestion?: string | null;
  options: UiOption[];
  variables: UiVariable[];
  current?: unknown;
  active: boolean;
  picker_note?: string | null;
  format?: string | null;
  subfields: UiSubfield[];
};

export type UiSubfield = {
  field: string;
  label: string;
  kind: string;
  required?: boolean;
  help?: string | null;
  suggestion?: string | null;
  options: UiOption[];
  current?: unknown;
};

export type UiOptionalField = {
  field: string;
  label: string;
  kind: string;
  help?: string | null;
  options: UiOption[];
  value: unknown;
  subfields: UiSubfield[];
};

export type UiOptional = {
  type: "optional_fields";
  step_id: string;
  title?: string;
  fields: UiOptionalField[];
};

export type UiButton = { id: string; label: string; enabled: boolean };

export type UiActionCard = {
  type: "action_card";
  text: string;
  changes_count: number;
  risky_steps: string[];
  missing_count: number;
  ready: boolean;
  buttons: UiButton[];
};

export type UiPiece = UiSummary | UiTrigger | UiQuestion | UiOptional | UiActionCard;

export type PlanEdit = { message?: string; removed?: string | null; changed: string[] };

export type RunResult = { step_id: string; status?: string; count?: number; name?: string };

export type Plan = {
  session_id?: string;
  reply?: string;
  status?: string;
  pending?: string | null;
  dry_run?: boolean;
  steps: Step[];
  links: PlanLink[];
  risky_steps: string[];
  write_steps: string[];
  requires_approval?: boolean;
  is_offer?: boolean;
  offer?: Offer;
  request?: string;
  ui: UiPiece[];
  next_question: string | null;
  edit?: PlanEdit;
  results: RunResult[];
};

export type SwapHit = {
  tool: string;
  title: string;
  app?: StepApp;
  writes?: boolean;
  risky?: boolean;
};

export type SwapList = {
  session_id?: string;
  step?: string;
  current?: string | null;
  alternatives: SwapHit[];
  search: SwapHit[];
};

export type UpstreamCall = { path: "/health" | "/plan" | "/suggest" | "/swap" | "/workflow" | "/answer" | "/optional" | "/edit" | "/run"; body?: Record<string, unknown> };

export const EDIT_TEXT_MAX = 500;

const VAGUE_START = /^\s*(?:(?:i|we)\s+(?:want|need|would like|wanna)|help me\b|how (?:do|can|could|should) (?:i|we)\b)/i;
const VAGUE_NOUN = /\b(?:an?|the|my|our)\s+(?:[\w'-]+\s+){0,4}(?:agents?|assistants?|bots?|chatbots?|copilots?|workflows?|pipelines?|systems?|automations?|apps?|applications?|tools?)\b/i;
const VAGUE_SOMETHING = /\b(?:something|a way|a setup)\s+(?:that|which|to)\b/i;

/** Capability-style requests are the ones /suggest turns into an offer. Concrete requests stay on /plan. */
/** A follow-up changes the open plan only when it points at a step. A finished run always starts fresh. */
export function isPlanEdit(text: string, finished = false): boolean {
  if (finished) return false;
  const message = text.trim();
  if (/\bstep\s+\d+\b/i.test(message)) return true;
  if (/\b(change|swap|replace|remove|delete|drop|skip)\b/i.test(message) && /\b(step|app|that|it|this)\b/i.test(message)) return true;
  if (/\binstead\b/i.test(message)) return true;
  if (/\balso\s+(send|post|add|include|share|save|email|forward)\b/i.test(message)) return true;
  if (/\bonly the last\b/i.test(message)) return true;
  return false;
}

export function prefersSuggest(text: string): boolean {
  const trimmed = text.trim();
  return VAGUE_START.test(trimmed) || VAGUE_NOUN.test(trimmed) || VAGUE_SOMETHING.test(trimmed);
}

export function detailMessage(data: unknown): string {
  if (!data || typeof data !== "object") return "";
  const record = data as { detail?: unknown; error?: unknown };
  if (typeof record.error === "string" && record.error.trim()) return clip(record.error.trim());
  const detail = record.detail;
  if (typeof detail === "string" && detail.trim()) return clip(detail.trim());
  if (!Array.isArray(detail)) return "";
  const messages = detail
    .map((item) => (item && typeof item === "object" && "msg" in item && typeof item.msg === "string" ? item.msg.trim() : ""))
    .filter(Boolean);
  return clip(messages.join(" "));
}

export function sessionExpired(status: number, data: unknown): boolean {
  if (status !== 404) return false;
  return /expired|session_id/i.test(detailMessage(data));
}

export function isOffer(plan: Plan): boolean {
  return plan.is_offer === true || plan.pending === "workflow" || Boolean(plan.offer);
}

export function asPlan(data: unknown): Plan | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const raw = data as Record<string, unknown>;
  if (!Array.isArray(raw.steps)) return null;
  const steps = raw.steps.filter(isRecord).map(normalizeStep).filter((step): step is Step => step !== null);
  if (steps.length !== raw.steps.length) return null;
  const offer = normalizeOffer(raw.offer);
  return {
    session_id: typeof raw.session_id === "string" ? raw.session_id : undefined,
    reply: typeof raw.reply === "string" ? raw.reply : undefined,
    status: typeof raw.status === "string" ? raw.status : undefined,
    pending: typeof raw.pending === "string" || raw.pending === null ? (raw.pending as string | null) : undefined,
    dry_run: raw.dry_run === true,
    steps,
    links: Array.isArray(raw.links) ? raw.links.filter(isLink) : [],
    risky_steps: stringList(raw.risky_steps),
    write_steps: stringList(raw.write_steps),
    requires_approval: raw.requires_approval === true,
    is_offer: raw.is_offer === true,
    offer,
    request: typeof raw.request === "string" ? raw.request : undefined,
    ui: parseUi(raw.ui),
    next_question: typeof raw.next_question === "string" ? raw.next_question : null,
    edit: parseEdit(raw.edit),
    results: parseResults(raw.results),
  };
}

export function asSwapList(data: unknown): SwapList | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const raw = data as Record<string, unknown>;
  if (!Array.isArray(raw.alternatives) && !Array.isArray(raw.search)) return null;
  if (Array.isArray(raw.steps)) return null;
  return {
    session_id: typeof raw.session_id === "string" ? raw.session_id : undefined,
    step: typeof raw.step === "string" ? raw.step : undefined,
    current: typeof raw.current === "string" || raw.current === null ? (raw.current as string | null) : undefined,
    alternatives: hitList(raw.alternatives),
    search: hitList(raw.search),
  };
}

export function upstreamCall(input: unknown): UpstreamCall | { error: string } {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { error: "Send the request as JSON." };
  const raw = input as Record<string, unknown>;
  if (raw.action === "plan" || raw.action === "suggest") {
    const text = cleanText(raw.text, PLAN_TEXT_MAX);
    if (!text.ok) return { error: text.error };
    if (raw.action === "suggest") return { path: "/suggest", body: { text: text.text, include_schema: false } };
    const body: Record<string, unknown> = { text: text.text, suggest_workflow: true, include_schema: false };
    const apps = cleanAppSlugs(raw.apps);
    if (apps.length) body.apps = apps;
    return { path: "/plan", body };
  }
  if (raw.action === "swap") return swapCall(raw);
  if (raw.action === "workflow") return workflowCall(raw);
  if (raw.action === "answer" || raw.action === "optional") return answerCall(raw, raw.action);
  if (raw.action === "edit") return editCall(raw);
  if (raw.action === "run") return runCall(raw);
  return { error: "That action is not available." };
}

export function dependencyIds(step: Step, links: PlanLink[]): string[] {
  const linked = links.filter((link) => link.to === step.id).map((link) => link.from);
  return [...new Set([...step.depends_on, ...linked].filter(Boolean))];
}

export function connectorLabel(link: string | null | undefined, usesPrevious: boolean): string {
  if (usesPrevious) return "Uses the step above";
  if (link === "and") return "And";
  if (link === "seq" || link === "then" || link === "start") return "Then";
  return "Next";
}

export function approvalLabel(step: Step, riskyIds: string[], writeIds: string[]): string | null {
  const risky = step.risky === true || riskyIds.includes(step.id);
  const writes = step.writes === true || writeIds.includes(step.id);
  if (!(step.requires_approval === true || risky || writes)) return null;
  return risky ? "Risky · needs approval" : "Needs approval";
}

export function paramLabel(name: string): string {
  const words = name
    .replace(/[_-]+/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  if (!words) return "Value";
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function isFilledIn(arg: ArgField): boolean {
  if (arg.auto === true) return true;
  if (typeof arg.auto === "string" && arg.auto.trim()) return true;
  return typeof arg.source === "string" && /^auto\b/i.test(arg.source);
}

export function formatArgValue(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "string") {
    const bound = value.match(/^\{\{\s*s(\d+)\b/i);
    if (bound) return `From step ${Number(bound[1])}`;
    const trimmed = value.trim();
    if (!trimmed) return null;
    return trimmed.length > 180 ? `${trimmed.slice(0, 177)}…` : trimmed;
  }
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value)) {
    const parts = value.map((item) => formatArgValue(item)).filter((item): item is string => Boolean(item));
    return parts.length ? parts.join(", ") : null;
  }
  if (typeof value === "object") return "Filled in";
  return null;
}

export function stepTitle(step: Step): string {
  const title = step.title?.trim();
  return title || "This step";
}

export function appName(step: Step): string {
  const name = step.app?.name?.trim();
  return name || "App";
}

export function planningLine(elapsed: number, waking: boolean): string {
  if (waking || elapsed >= 20) return "Still working. The first reply after a pause can take a minute.";
  if (elapsed >= 8) return "Laying the steps out in order.";
  return "Reading what you asked for.";
}

export function blocksSteps(plan: Plan): boolean {
  return plan.status === "cancelled" || plan.steps.length === 0;
}

export function blockedMessage(plan: Plan): string {
  if (plan.status === "cancelled") return "Cancelled. Nothing was run.";
  if (plan.pending === "no_tool") return "Nothing in the connected apps fits that. Name the apps and what each step should do.";
  if (plan.pending === "unavailable") return "That needs an app that is not available.";
  return "No steps came back. Try naming the apps and what each one should do.";
}

export function planNote(plan: Plan): string | null {
  if (plan.pending === "unavailable" && plan.steps.length > 0) return "Some of that needs an app that is not available. The steps below are the part I can set up.";
  if (plan.pending === "no_tool" && plan.steps.length > 0) return "Some parts had no matching action.";
  return null;
}

export type AppConnectionStatus = "connected" | "needed" | "unavailable" | "pending" | "signedout" | "secret";

export type AppConnection = {
  slug: string;
  name: string;
  status: AppConnectionStatus;
  fields?: { name: string; label: string }[];
  alternatives?: { slug: string; name: string }[];
};

export type FieldAsk = {
  stepId: string;
  field: string;
  label: string;
  pick: boolean;
  appName: string;
  appSlug: string;
  logo: string | null;
  options?: { id: string; label: string }[];
};

export type ChatContext = {
  connections?: AppConnection[];
  approving?: boolean;
  stepRunning?: boolean;
  /** ready shows the old confirmation path only when unset. gaps, confirm, run, done, fix, and choose hide it. */
  stage?: "ready" | "choose" | "gaps" | "confirm" | "run" | "done" | "fix";
  confirmText?: string;
  gap?: FieldAsk | null;
  fix?: FieldAsk | null;
  needs?: ChoiceNeed[];
  runBlock?: string;
  showRun?: boolean;
  streaming?: boolean;
  thinking?: boolean;
  highlighted?: string[];
  /** A card button failed. The thread shows this with a Retry control. */
  cardError?: string;
};

export type ChoiceNeed = { id: string; text: string; apps: { slug: string; name: string; connected?: boolean; signedOut?: boolean; builtIn?: boolean }[]; picked?: string };

export type PlanApp = { slug: string; name: string; logo: string | null };

export type ChatLogEntry =
  | { id: string; type: "user"; text: string; small?: boolean }
  | { id: string; type: "assistant"; text: string }
  | { id: string; type: "choices"; needs: ChoiceNeed[] }
  | { id: string; type: "question"; question: UiQuestion; state?: "open" | "answered" }
  | { id: string; type: "change"; text: string }
  | { id: string; type: "error"; text: string }
  | { id: string; type: "note"; text: string }
  | { id: string; type: "run"; results: RunView[] }
  | { id: string; type: "progress"; stepId: string; text: string; status: "running" | "done" | "failed"; items?: { title: string; subtitle: string }[]; link?: string | null };

export type ChatFrame =
  | { type: "user"; text: string; small?: boolean }
  | { type: "assistant"; text: string }
  | { type: "choices"; key: string; needs: ChoiceNeed[] }
  | { type: "connect"; name: string; slug: string; logo?: string | null; status: AppConnectionStatus; fields?: { name: string; label: string }[]; alternatives?: { slug: string; name: string }[] }
  | { type: "question"; key: string; question: UiQuestion; locked: boolean }
  | { type: "change"; text: string }
  | { type: "action" }
  | { type: "approve" }
  | { type: "run"; results: RunView[] }
  | { type: "progress"; text: string; status: "running" | "done" | "failed"; items?: { title: string; subtitle: string }[]; link?: string | null }
  | { type: "followup" }
  | { type: "gap"; ask: FieldAsk }
  | { type: "fix"; ask: FieldAsk }
  | { type: "error"; text: string; retry?: boolean }
  | { type: "note"; text: string }
  | { type: "typing" };

export type RunView = { step_id: string; app: string; title: string; logo?: string | null; ok: boolean; line: string };

export type StripModel = { text: string; complete: boolean; steps: UiSummaryStep[] };

export type FilledInput = { label: string; value: string };

export type StepDetail = {
  stepId: string;
  title: string;
  app: string;
  logo?: string | null;
  line: string;
  trigger: boolean;
  filled: FilledInput[];
  optional: UiOptionalField[];
  canSwap: boolean;
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function activeQuestion(plan: Plan): UiQuestion | null {
  const questions = plan.ui.filter((piece): piece is UiQuestion => piece.type === "question");
  return questions.find((question) => question.active) ?? (plan.next_question ? questions.find((question) => question.id === plan.next_question) ?? null : null);
}

export function summaryStrip(plan: Plan): StripModel | null {
  const summary = plan.ui.find((piece): piece is UiSummary => piece.type === "summary");
  if (summary && summary.steps.length > 0) return { text: summary.text, complete: summary.complete, steps: summary.steps };
  if (plan.steps.length === 0) return null;
  const steps = plan.steps.map(summaryStepFromPlan);
  const triggers = steps.filter((step) => step.kind === "trigger").length;
  return { text: countLine(triggers, steps.length - triggers), complete: steps.every((step) => step.status === "complete"), steps };
}

export function triggerLine(plan: Plan): string | null {
  const piece = plan.ui.find((item): item is UiTrigger => item.type === "trigger");
  const raw = piece?.text?.trim() || summaryStrip(plan)?.steps.find((step) => step.kind === "trigger")?.text?.trim();
  if (!raw) return null;
  return /^when\b/i.test(raw) ? raw.charAt(0).toUpperCase() + raw.slice(1) : `When ${raw}`;
}

export function actionCard(plan: Plan): UiActionCard | null {
  return plan.ui.find((piece): piece is UiActionCard => piece.type === "action_card") ?? null;
}

export function buttonEnabled(card: UiActionCard | null, id: string): boolean {
  return card?.buttons.find((button) => button.id === id)?.enabled === true;
}

export function changeMessage(plan: Plan): string | null {
  const message = plan.edit?.message?.trim();
  return message || null;
}

export function fieldLabel(plan: Plan, stepId: string, field: string): string {
  for (const piece of plan.ui) {
    if (piece.type === "question" && piece.step_id === stepId && piece.field === field && piece.label.trim()) return piece.label.trim();
    if (piece.type === "optional_fields" && piece.step_id === stepId) {
      const hit = piece.fields.find((item) => item.field === field && item.label.trim());
      if (hit) return hit.label.trim();
    }
  }
  return paramLabel(field);
}

export function planVariables(plan: Plan): UiVariable[] {
  const seen = new Set<string>();
  const variables: UiVariable[] = [];
  for (const piece of plan.ui) {
    const list = piece.type === "trigger" || piece.type === "question" ? piece.variables : [];
    for (const variable of list) {
      if (!variable.token || seen.has(variable.token)) continue;
      seen.add(variable.token);
      variables.push(variable);
    }
  }
  return variables;
}

export function isObjectQuestion(question: UiQuestion): boolean {
  return question.kind === "object" || question.format === "json" || question.subfields.length > 0;
}

export function questionPrefill(question: UiQuestion): string {
  if (question.kind === "boolean" || question.kind === "choice" || question.kind === "number" || question.kind === "date" || isObjectQuestion(question)) return "";
  if (typeof question.suggestion === "string" && question.suggestion.trim() && !looksLikeJson(question.suggestion)) return question.suggestion;
  if (typeof question.current === "string" && question.current.trim() && !looksLikeJson(question.current)) return question.current;
  return "";
}

export function plainSuggestion(question: UiQuestion): string {
  const suggestion = question.suggestion?.trim() ?? "";
  if (!suggestion || looksLikeJson(suggestion)) return "";
  return suggestion;
}

/** Schema and tool descriptions stay off the screen. The question itself is the hint. */
export function publicHelp(_help: string | null | undefined): string | null {
  return null;
}

export function friendlyBindings(text: string, plan: Plan): string {
  return text.replace(/\{\{\s*(trigger|s\d+)\.([A-Za-z0-9_]+)\s*\}\}|\{(trigger|s\d+)\.([A-Za-z0-9_]+)\}/g, (match, leftStep: string | undefined, leftField: string | undefined, rightStep: string | undefined, rightField: string | undefined) => {
    const label = variableLabel(plan, leftStep || rightStep || "", leftField || rightField || "");
    return label || "from an earlier step";
  });
}

export type AnswerPart = { type: "text"; text: string } | { type: "pill"; label: string };

const TOKEN_PATTERN = /\{\{\s*(trigger|s\d+)\.([A-Za-z0-9_]+)\s*\}\}|\{(trigger|s\d+)\.([A-Za-z0-9_]+)\}/g;

export function answerDisplay(value: unknown, plan: Plan): string {
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value !== "string") return "Set";
  const friendly = friendlyBindings(value.trim(), plan);
  if (!friendly) return "Set";
  return friendly.length > 180 ? `${friendly.slice(0, 177)}…` : friendly;
}

export function answerParts(value: string, plan: Plan): AnswerPart[] {
  const parts: AnswerPart[] = [];
  const pattern = new RegExp(TOKEN_PATTERN.source, "g");
  let cursor = 0;
  for (const match of value.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > cursor) parts.push({ type: "text", text: value.slice(cursor, index) });
    const step = match[1] || match[3] || "";
    const field = match[2] || match[4] || "";
    parts.push({ type: "pill", label: variableLabel(plan, step, field) || "from an earlier step" });
    cursor = index + match[0].length;
  }
  if (cursor < value.length) parts.push({ type: "text", text: value.slice(cursor) });
  return parts.length > 0 ? parts : [{ type: "text", text: value }];
}

export function insertToken(value: string, start: number, end: number, token: string): { value: string; caret: number } {
  const before = value.slice(0, start);
  const after = value.slice(end);
  const lead = before.length > 0 && !/\s$/.test(before) ? " " : "";
  const trail = after.length > 0 && !/^\s/.test(after) ? " " : "";
  const next = `${before}${lead}${token}${trail}${after}`;
  return { value: next, caret: before.length + lead.length + token.length + trail.length };
}

export type AppSuggestion = { name: string; slug: string; logo: string | null };

export function appsSearchPath(q: string, limit: number): string {
  const query = q.replace(/[\u0000-\u001f]/g, "").trim().slice(0, 80);
  const size = Number.isFinite(limit) ? Math.min(12, Math.max(1, Math.floor(limit))) : 6;
  return `/apps?q=${encodeURIComponent(query)}&limit=${size}`;
}

export function parseAppCatalog(data: unknown): AppSuggestion[] | null {
  if (!isRecord(data) || !Array.isArray(data.items)) return null;
  return data.items.flatMap((item) => {
    if (!isRecord(item) || typeof item.name !== "string" || typeof item.slug !== "string") return [];
    const slug = item.slug.trim().toLowerCase();
    if (!/^[a-z0-9_]{1,64}$/.test(slug) || !item.name.trim()) return [];
    const logo = typeof item.logo === "string" && item.logo.startsWith("https://") ? item.logo : null;
    return [{ name: item.name.trim(), slug, logo }];
  });
}

export function subfieldSeed(field: UiSubfield): string {
  const suggestion = typeof field.suggestion === "string" ? field.suggestion : "";
  if (field.kind === "date") return suggestion.match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? "";
  return suggestion;
}

export function orderedSubfields(fields: UiSubfield[]): { required: UiSubfield[]; extra: UiSubfield[] } {
  return { required: fields.filter((field) => field.required), extra: fields.filter((field) => !field.required) };
}

export function cleanAppSlugs(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const slugs = value.flatMap((item) => {
    if (typeof item !== "string") return [];
    const slug = item.trim().toLowerCase();
    return /^[a-z0-9_]{1,64}$/.test(slug) ? [slug] : [];
  });
  return [...new Set(slugs)].slice(0, 12);
}

export type ComposerPart =
  | { kind: "text"; value: string }
  | { kind: "chip"; name: string; slug: string; logo: string | null };

export function composerDocument(parts: ComposerPart[]): { text: string; apps: string[] } {
  let text = "";
  const apps: string[] = [];
  for (const part of parts) {
    if (part.kind === "text") {
      if (!part.value) continue;
      if (text && !/\s$/.test(text) && !/^\s/.test(part.value)) text += " ";
      text += part.value;
      continue;
    }
    if (text && !/\s$/.test(text)) text += " ";
    text += part.name;
    if (part.slug) apps.push(part.slug);
  }
  return { text, apps: [...new Set(apps)] };
}

export function wordBefore(value: string, caret: number): string {
  const end = Math.max(0, Math.min(caret, value.length));
  return value.slice(0, end).match(/[A-Za-z0-9]+$/)?.[0] ?? "";
}

export function insertComposerChip(
  parts: ComposerPart[],
  active: number,
  caret: number,
  app: { name: string; slug: string; logo: string | null },
): { parts: ComposerPart[]; active: number; caret: number } {
  const current = parts[active];
  const value = current?.kind === "text" ? current.value : "";
  const end = Math.max(0, Math.min(caret, value.length));
  const word = wordBefore(value, end);
  const before = value.slice(0, end - word.length);
  const after = value.slice(end);
  const next = [...parts];
  const inserted: ComposerPart[] = [];
  if (before) inserted.push({ kind: "text", value: before });
  inserted.push({ kind: "chip", name: app.name, slug: app.slug, logo: app.logo });
  inserted.push({ kind: "text", value: after });
  next.splice(active, current?.kind === "text" ? 1 : 0, ...inserted);
  return { parts: next, active: active + inserted.length - 1, caret: 0 };
}

export function deleteComposerChip(
  parts: ComposerPart[],
  active: number,
): { parts: ComposerPart[]; active: number; caret: number } | null {
  const current = parts[active];
  if (!current || current.kind !== "text" || active === 0) return null;
  const previous = parts[active - 1];
  if (!previous || previous.kind !== "chip") return null;
  const earlier = parts[active - 2];
  const merged = earlier?.kind === "text" ? earlier.value + current.value : current.value;
  const start = earlier?.kind === "text" ? active - 2 : active - 1;
  const next = [...parts];
  next.splice(start, active - start + 1, { kind: "text", value: merged });
  return { parts: next, active: start, caret: merged.length - current.value.length };
}

export function isImeKey(input: { isComposing: boolean; keyCode: number; key: string }): boolean {
  return input.isComposing || input.keyCode === 229 || input.key === "Unidentified" || input.key === "Process";
}

export function matchApps(word: string, apps: AppSuggestion[], limit = 6): AppSuggestion[] {
  const query = word.trim().toLowerCase();
  if (query.length < 2) return [];
  return apps
    .flatMap((app) => {
      const name = app.name.toLowerCase();
      const words = name.split(/[^a-z0-9]+/).filter(Boolean);
      const nameStart = name.startsWith(query);
      const wordStart = words.some((part) => part.startsWith(query));
      const slugStart = app.slug.toLowerCase().startsWith(query);
      if (!nameStart && !wordStart && !slugStart) return [];
      const rank = nameStart ? 0 : wordStart ? 1 : 2;
      return [{ app, rank }];
    })
    .sort((a, b) => a.rank - b.rank || a.app.name.localeCompare(b.app.name))
    .slice(0, limit)
    .map((item) => item.app);
}

export function publicPlannerError(data: unknown, fallback: string): string {
  const friendly = isRecord(data) && typeof data.error_text === "string" ? data.error_text.trim() : "";
  const raw = friendly || detailMessage(data);
  const text = raw.trim();
  if (!text) return fallback;
  if (/json object/i.test(text)) return "Say that in a short sentence. You don't need a special format.";
  return text.length > 300 ? `${text.slice(0, 297)}…` : text;
}

export function displayDate(value: string): string {
  const match = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return value.trim();
  const month = MONTHS[Number(match[2]) - 1];
  if (!month) return value.trim();
  return `${Number(match[3])} ${month} ${match[1]}`;
}

export function riskyNote(plan: Plan, card: UiActionCard): string | null {
  const names = card.risky_steps.flatMap((id) => {
    const step = plan.steps.find((item) => item.id === id);
    const strip = summaryStrip(plan)?.steps.find((item) => item.step_id === id);
    if (step?.kind === "trigger" || strip?.kind === "trigger") return [];
    const app = strip?.app?.name?.trim() || step?.app?.name?.trim() || "An app";
    const title = strip?.title?.trim() || step?.title?.trim() || "a step";
    return [`${app} · ${title}`];
  });
  if (names.length === 0) return null;
  return names.length === 1 ? `Needs a closer look: ${names[0]}.` : `Needs a closer look: ${names.join(", ")}.`;
}

export function stepDetail(plan: Plan, stepId: string): StepDetail | null {
  const strip = summaryStrip(plan)?.steps.find((step) => step.step_id === stepId);
  const step = plan.steps.find((item) => item.id === stepId);
  if (!strip && !step) return null;
  const trigger = strip?.kind === "trigger" || step?.kind === "trigger";
  const optional = plan.ui.find((piece): piece is UiOptional => piece.type === "optional_fields" && piece.step_id === stepId);
  const filled = Object.entries(step?.args ?? {}).flatMap(([field, arg]) => {
    const shown = plainArg(arg.value, plan);
    if (!shown) return [];
    return [{ label: fieldLabel(plan, stepId, field), value: shown }];
  });
  const line = sentence(strip?.text || (trigger ? triggerLine(plan) : step?.text) || step?.title || "This step");
  return {
    stepId,
    title: strip?.title?.trim() || step?.title?.trim() || (trigger ? "When this starts" : "This step"),
    app: strip?.app?.name?.trim() || step?.app?.name?.trim() || "App",
    logo: strip?.app?.logo,
    line,
    trigger,
    filled,
    optional: optional?.fields ?? [],
    canSwap: Boolean(step?.tool) && !trigger,
  };
}

export function runViews(plan: Plan): RunView[] {
  return plan.results.map((result) => {
    const strip = summaryStrip(plan)?.steps.find((step) => step.step_id === result.step_id);
    const step = plan.steps.find((item) => item.id === result.step_id);
    const count = result.count;
    const named = result.name && !/^item\b/i.test(result.name) ? result.name : "";
    const line = typeof count === "number" ? `${count} sample item${count === 1 ? "" : "s"}. Nothing was sent.` : named ? `${named}. Nothing was sent.` : "Sample only. Nothing was sent.";
    return {
      step_id: result.step_id,
      app: strip?.app?.name?.trim() || step?.app?.name?.trim() || "App",
      title: strip?.title?.trim() || step?.title?.trim() || "This step",
      logo: strip?.app?.logo,
      ok: result.status === "done" || result.status === "ok" || result.status === undefined,
      line,
    };
  });
}

export function assistantOpening(plan: Plan): string {
  const steps = summaryStrip(plan)?.steps ?? [];
  const trigger = steps.find((step) => step.kind === "trigger") ?? plan.steps.find((step) => step.kind === "trigger");
  const actions = steps.filter((step) => step.kind !== "trigger");
  const watch = watchLine(plan);
  const work = narrateSteps(actions.length ? actions : plan.steps.filter((step) => step.kind !== "trigger").map((step) => ({ title: step.title, text: step.text, app: step.app ? { name: step.app.name } : null })), plan.request);
  if (watch && work) return `Got it. ${watch} Then I'll ${work}.`;
  if (watch) return `Got it. ${watch}`;
  if (work) return `Got it. I'll ${work}.`;
  if (trigger) return "Got it. I'll set this up, then ask before anything runs.";
  return "Got it. I'll set this up, then ask before anything runs.";
}

function watchLine(plan: Plan): string {
  const trigger = plan.ui.find((piece): piece is UiTrigger => piece.type === "trigger");
  const app = trigger?.app?.name?.trim();
  const raw = (trigger?.text || triggerLine(plan) || "").replace(/^when\s+/i, "").trim();
  let detail = raw.replace(/\s+arrives\b/i, "").replace(/[.?!]+$/, "").trim();
  if (!app && !detail) return "";
  if (app) {
    const escaped = app.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    detail = detail.replace(new RegExp(`\\s+in\\s+${escaped}\\b`, "i"), "").replace(/\s+/g, " ").trim();
  }
  if (app && detail) return `I'll watch your ${app} for ${detail.charAt(0).toLowerCase()}${detail.slice(1)}.`;
  if (app) return `I'll watch your ${app}.`;
  return "";
}

function narrateSteps(steps: { title?: string; text?: string; app?: { name?: string } | null }[], request = ""): string {
  const parts: string[] = [];
  const called = quotedName(request);
  for (let index = 0; index < steps.length; index += 1) {
    const titleOnly = steps[index]?.title?.trim() ?? "";
    const title = `${titleOnly} ${steps[index]?.text ?? ""}`.trim();
    const app = steps[index]?.app?.name?.trim() || "an app";
    if (isPostStep(titleOnly)) {
      const apps = [app];
      while (index + 1 < steps.length && isPostStep(steps[index + 1]?.title ?? "")) {
        index += 1;
        apps.push(steps[index]?.app?.name?.trim() || "an app");
      }
      parts.push(`post it to ${andList(apps)}`);
      continue;
    }
    if (/\b(generat|render)\w*/i.test(titleOnly) && /\bvideo\b/i.test(titleOnly)) {
      parts.push(`make the video in ${app}`);
      continue;
    }
    if (/\b(generat|render)\w*/i.test(titleOnly) && /\bimage\b/i.test(titleOnly)) {
      parts.push(`make the image in ${app}`);
      continue;
    }
    if (/\b(creat|mak)\w*/i.test(titleOnly)) {
      const thing = madeThing(titleOnly);
      parts.push(called && thing !== "it" ? `create ${thing} "${called}" in ${app}` : `make ${thing} in ${app}`);
      continue;
    }
    if (/\b(fetch|check|read|get|list|search)\b/i.test(title)) {
      parts.push(`check ${app}`);
      continue;
    }
    const verb = (steps[index]?.title?.trim() || "use it").replace(/^\w/, (letter) => letter.toLowerCase());
    parts.push(`${verb} in ${app}`);
  }
  return parts.join(", then ");
}

function madeThing(title: string): string {
  const objects = ["page", "document", "spreadsheet", "sheet", "message", "event", "task", "note", "file", "folder", "database", "row"];
  const found = objects.find((word) => new RegExp(`\\b${word}s?\\b`, "i").test(title));
  return found ? `the ${found}` : "it";
}

function quotedName(text: string): string {
  const quoted = text.match(/["“]([^"”]{2,80})["”]/)?.[1]?.trim();
  if (quoted) return quoted;
  const called = text.match(/\b(?:called|named)\s+([^.\n]+)/i)?.[1]?.replace(/\s+in\s+\S.*$/i, "").trim();
  return called?.replace(/[.?!]+$/, "") ?? "";
}

function isPostStep(title: string): boolean {
  return /\b(upload|post|publish|share)\b/i.test(title);
}

function andList(apps: string[]): string {
  const unique = [...new Set(apps.filter(Boolean))];
  if (unique.length <= 1) return unique[0] || "that app";
  if (unique.length === 2) return `${unique[0]} and ${unique[1]}`;
  return `${unique.slice(0, -1).join(", ")} and ${unique[unique.length - 1]}`;
}

export function questionLine(question: UiQuestion): string {
  const label = question.label.trim();
  if (!label) return "What should I use?";
  const text = label.charAt(0).toUpperCase() + label.slice(1);
  return /[?]$/.test(text) ? text : `${text.replace(/[.]$/, "")}?`;
}

export function connectLine(name: string): string {
  return `Let's connect ${name} first.`;
}

export function unavailableLine(name: string): string {
  return `${name} isn't available to connect yet.`;
}

export function signedOutLine(name: string): string {
  return `Sign in to connect ${name}.`;
}

export function connectedLine(name: string): string {
  return `${name} is connected.`;
}

export function wantsPicker(question: UiQuestion): boolean {
  if (question.kind === "choice" || question.kind === "boolean" || question.kind === "date" || question.kind === "number") return false;
  if (isObjectQuestion(question) || question.options.length > 0) return false;
  return isIdField(question.field, question.label, question.help, question.picker_note);
}

export function planApps(plan: Plan): PlanApp[] {
  const apps: PlanApp[] = [];
  const seen = new Set<string>();
  const add = (slug?: string, name?: string, logo?: string | null) => {
    const cleanName = name?.trim() || "";
    const cleanSlug = (slug?.trim() || cleanName).toLowerCase();
    if (!cleanSlug) return;
    const key = cleanSlug.replace(/[^a-z0-9]/g, "");
    if (!key || seen.has(key)) return;
    seen.add(key);
    apps.push({ slug: slug?.trim() || cleanSlug, name: cleanName || slug?.trim() || cleanSlug, logo: logo && logo.startsWith("https://") ? logo : null });
  };
  for (const piece of plan.ui) {
    if (piece.type === "summary") for (const step of piece.steps) add(step.app?.slug, step.app?.name, step.app?.logo);
    if (piece.type === "trigger") add(piece.app?.slug, piece.app?.name, piece.app?.logo);
    if (piece.type === "question" && piece.app) add(undefined, piece.app, null);
  }
  for (const step of plan.steps) add(step.app?.slug, step.app?.name, null);
  return apps;
}

export function questionToolkit(plan: Plan, question: UiQuestion): PlanApp | null {
  const step = plan.steps.find((item) => item.id === question.step_id);
  const summary = plan.ui.find((piece): piece is UiSummary => piece.type === "summary");
  const fromUi = summary?.steps.find((item) => item.step_id === question.step_id);
  const name = question.app?.trim() || fromUi?.app?.name?.trim() || step?.app?.name?.trim() || "";
  const slug = fromUi?.app?.slug?.trim() || step?.app?.slug?.trim() || "";
  if (!name && !slug) return null;
  return { slug: slug || name, name: name || slug, logo: fromUi?.app?.logo && fromUi.app.logo.startsWith("https://") ? fromUi.app.logo : null };
}

export function connectionFor(connections: AppConnection[], app: PlanApp): AppConnection | null {
  return connections.find((item) => sameApp(item.slug, app.slug) || sameApp(item.name, app.name) || sameApp(item.slug, app.name) || sameApp(item.name, app.slug)) ?? null;
}

export function chatFrames(log: ChatLogEntry[], plan: Plan | null, loading: boolean, context?: ChatContext): ChatFrame[] {
  const frames: ChatFrame[] = [];
  const runs: ChatFrame[] = [];
  const active = plan ? activeQuestion(plan) : null;
  const lastOpenId = [...log].reverse().find((entry) => entry.type === "question" && (entry.state ?? "open") !== "answered")?.id;
  const hasAssistant = log.some((entry) => entry.type === "assistant");
  const waitingToConnect = Boolean(plan && connectFrameForRun(plan, context?.connections) && context?.stage !== "run" && context?.stage !== "done" && context?.stage !== "fix");
  let placed = false;
  for (const entry of log) {
    if (entry.type === "run") {
      runs.push({ type: "run", results: entry.results });
      continue;
    }
    if (entry.type === "progress") {
      frames.push({ type: "progress", text: entry.text, status: entry.status, items: entry.items, link: entry.link });
      continue;
    }
    if (entry.type === "user") {
      frames.push({ type: "user", text: entry.text, small: entry.small });
    if (!placed && plan && !entry.small && plan.steps.length > 0 && !hasAssistant && context?.stage !== "choose") {
      frames.push({ type: "assistant", text: assistantOpening(plan) });
      placed = true;
    }
      continue;
    }
    if (entry.type === "assistant") {
      frames.push({ type: "assistant", text: entry.text });
      placed = true;
      continue;
    }
    if (entry.type === "choices") {
      frames.push({ type: "choices", key: entry.id, needs: entry.needs });
      continue;
    }
    if (entry.type === "question") {
      const locked = entry.state === "answered" || entry.id !== lastOpenId;
      frames.push({ type: "question", key: entry.id, question: entry.question, locked });
      continue;
    }
    frames.push(entry);
  }
  if (plan && !placed && !hasAssistant) frames.push({ type: "assistant", text: plan.steps.length > 0 ? assistantOpening(plan) : blockedMessage(plan) });
  const cancelled = plan?.status === "cancelled";
  const hasChoices = frames.some((frame) => frame.type === "choices");
  const holdCard = hasChoices || context?.stage === "choose" || context?.stage === "gaps" || context?.stage === "confirm" || context?.stage === "run" || context?.stage === "done" || context?.stage === "fix";
  const gate = !hasChoices && plan && !cancelled && !blocksSteps(plan) ? connectFrameForRun(plan, context?.connections) : null;
  const alreadyConnectedPrompt = frames.some((frame) => frame.type === "connect");
  const showGate = Boolean(gate) && !alreadyConnectedPrompt && context?.stage !== "run" && context?.stage !== "done" && context?.stage !== "fix";
  if (showGate && gate && context?.stage !== "choose") frames.push(gate);
  else if (!hasChoices && plan && !active && !cancelled && !blocksSteps(plan) && !holdCard) frames.push({ type: "action" });
  else if (!hasChoices && plan && !active && !cancelled && !blocksSteps(plan) && (context?.stage === "confirm" || context?.approving) && !showGate) frames.push({ type: "approve" });
  frames.push(...runs);
  if (context?.fix) frames.push({ type: "fix", ask: context.fix });
  else if (context?.gap && !showGate && !waitingToConnect) frames.push({ type: "gap", ask: context.gap });
  if (context?.stage === "done") frames.push({ type: "followup" });
  if (context?.cardError) frames.push({ type: "error", text: context.cardError, retry: true });
  if (loading && !context?.stepRunning) frames.push({ type: "typing" });
  return frames;
}

function connectFrameForQuestion(plan: Plan, question: UiQuestion, connections?: AppConnection[]): Extract<ChatFrame, { type: "connect" }> | null {
  if (!connections || !wantsPicker(question)) return null;
  const app = questionToolkit(plan, question);
  if (!app) return null;
  const link = connectionFor(connections, app);
  if (!link || link.status === "connected") return null;
  return { type: "connect", name: app.name, slug: app.slug, logo: app.logo, status: link.status, fields: link.fields, alternatives: link.alternatives };
}

function connectFrameForRun(plan: Plan, connections?: AppConnection[]): Extract<ChatFrame, { type: "connect" }> | null {
  if (!connections?.length) return null;
  for (const app of planApps(plan)) {
    const link = connectionFor(connections, app);
    if (link && link.status !== "connected") return { type: "connect", name: app.name, slug: app.slug, logo: app.logo, status: link.status, fields: link.fields, alternatives: link.alternatives };
  }
  return null;
}

export function optionalInitial(field: UiOptionalField): string | boolean | null {
  if (field.value === null || field.value === undefined || field.value === "") return field.kind === "boolean" ? false : null;
  if (field.kind === "boolean") return field.value === true;
  if (typeof field.value === "number" && Number.isFinite(field.value)) return String(field.value);
  if (typeof field.value === "string") {
    if (field.kind === "date") return field.value.slice(0, 10);
    return field.value;
  }
  return null;
}

function summaryStepFromPlan(step: Step): UiSummaryStep {
  return {
    step_id: step.id,
    kind: step.kind,
    app: step.app ? { slug: step.app.slug, name: step.app.name } : null,
    title: step.title,
    text: step.text,
    status: step.missing.length > 0 ? "needs_input" : "complete",
    changes_things: step.writes === true,
  };
}

function countLine(triggers: number, actions: number): string {
  return `${triggers} trigger${triggers === 1 ? "" : "s"} and ${actions} action${actions === 1 ? "" : "s"}`;
}

function variableLabel(plan: Plan, stepRef: string, field: string): string | null {
  for (const variable of planVariables(plan)) {
    const sameField = variable.field === field;
    const triggerToken = stepRef === "trigger" && variable.token.startsWith("{trigger.");
    const sameStep = variable.step_id === stepRef;
    if (sameField && (sameStep || triggerToken)) return variable.label;
  }
  return null;
}

function plainArg(value: unknown, plan: Plan): string | null {
  if (typeof value === "string") {
    const friendly = friendlyBindings(value.trim(), plan);
    if (!friendly) return null;
    return /^\d{4}-\d{2}-\d{2}/.test(friendly) ? displayDate(friendly) : friendly;
  }
  if (isRecord(value)) {
    const named = typeof value.name === "string" ? value.name : null;
    if (named) return friendlyBindings(named, plan);
    return "Filled in";
  }
  return formatArgValue(value);
}

function sentence(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "This step";
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

function swapCall(raw: Record<string, unknown>): UpstreamCall | { error: string } {
  const step = token(raw.step, 40);
  if (!step) return { error: "Choose a step to swap." };
  const sessionId = token(raw.session_id, 80);
  const text = raw.text === undefined || raw.text === null || raw.text === "" ? null : cleanText(raw.text, PLAN_TEXT_MAX);
  if (text && !text.ok) return { error: text.error };
  if (!sessionId && !text?.text) return { error: "That chat expired. Describe it again." };
  const body: Record<string, unknown> = { step, include_schema: false };
  if (sessionId) body.session_id = sessionId;
  if (text?.text) body.text = text.text;
  const tool = token(raw.tool, 160);
  if (tool) body.tool = tool;
  const query = raw.query === undefined || raw.query === null || raw.query === "" ? null : cleanText(raw.query, QUERY_MAX);
  if (query && !query.ok) return { error: "Keep the search under 500 characters." };
  if (query?.text) body.query = query.text;
  return { path: "/swap", body };
}

function answerCall(raw: Record<string, unknown>, action: "answer" | "optional"): UpstreamCall | { error: string } {
  const sessionId = token(raw.session_id, 80);
  if (!sessionId) return { error: "That chat expired. Describe it again." };
  const stepId = token(raw.step_id, 40);
  if (!stepId) return { error: "Choose a step first." };
  const field = token(raw.field, 80);
  if (!field) return { error: "Choose what to fill in." };
  const value = answerValue(raw.value);
  if (!value.ok) return { error: value.error };
  return { path: action === "answer" ? "/answer" : "/optional", body: { session_id: sessionId, step_id: stepId, field, value: value.value, include_schema: false } };
}

function editCall(raw: Record<string, unknown>): UpstreamCall | { error: string } {
  const sessionId = token(raw.session_id, 80);
  if (!sessionId) return { error: "That chat expired. Describe it again." };
  const text = cleanText(raw.text, EDIT_TEXT_MAX);
  if (!text.ok) return { error: text.error.startsWith("Keep it under") ? "Keep the change under 500 characters." : "Say what to change." };
  return { path: "/edit", body: { session_id: sessionId, text: text.text, include_schema: false } };
}

function runCall(raw: Record<string, unknown>): UpstreamCall | { error: string } {
  const sessionId = token(raw.session_id, 80);
  if (!sessionId) return { error: "That chat expired. Describe it again." };
  return { error: "Nothing runs from here." };
}

function answerValue(value: unknown): { ok: true; value: string | number | boolean | Record<string, string | number | boolean> } | { ok: false; error: string } {
  if (isRecord(value)) return objectAnswer(value);
  if (typeof value === "boolean") return { ok: true, value };
  if (typeof value === "number" && Number.isFinite(value)) return { ok: true, value };
  if (typeof value === "string") {
    const text = value.trim();
    if (!text) return { ok: false, error: "Type an answer." };
    if (text.length > PLAN_TEXT_MAX) return { ok: false, error: `Keep it under ${PLAN_TEXT_MAX} characters.` };
    return { ok: true, value: text };
  }
  return { ok: false, error: "Type an answer." };
}

function objectAnswer(value: Record<string, unknown>): { ok: true; value: Record<string, string | number | boolean> } | { ok: false; error: string } {
  const clean: Record<string, string | number | boolean> = {};
  for (const [key, item] of Object.entries(value)) {
    if (!/^[A-Za-z0-9_.-]{1,80}$/.test(key)) return { ok: false, error: "Type an answer." };
    if (typeof item === "string") {
      const text = item.trim();
      if (text) clean[key] = text;
    } else if (typeof item === "boolean" || (typeof item === "number" && Number.isFinite(item))) {
      clean[key] = item;
    } else if (item !== null && item !== undefined && item !== "") {
      return { ok: false, error: "Type an answer." };
    }
  }
  if (Object.keys(clean).length === 0) return { ok: false, error: "Type an answer." };
  return { ok: true, value: clean };
}

function looksLikeJson(value: string): boolean {
  const text = value.trim();
  if (text.startsWith("[") && text.endsWith("]")) return true;
  return text.startsWith("{") && text.endsWith("}") && text.includes(":");
}

function workflowCall(raw: Record<string, unknown>): UpstreamCall | { error: string } {
  const sessionId = token(raw.session_id, 80);
  if (!sessionId) return { error: "That chat expired. Describe it again." };
  const op = raw.workflow_action;
  if (!isWorkflowAction(op)) return { error: "Choose what to do with the suggestion." };
  const body: Record<string, unknown> = { session_id: sessionId, action: op, include_schema: false };
  if (op === "remove") {
    if (typeof raw.index !== "number" || !Number.isInteger(raw.index) || raw.index < 0 || raw.index > 99) return { error: "Choose a step to remove." };
    body.index = raw.index;
  }
  if (op === "add") {
    const text = cleanText(raw.text, ADD_TEXT_MAX);
    if (!text.ok) return { error: text.error.startsWith("Keep it under") ? "Keep the new step under 500 characters." : "Say what the new step should do." };
    body.text = text.text;
    if (typeof raw.index === "number" && Number.isInteger(raw.index) && raw.index >= 0 && raw.index <= 99) body.index = raw.index;
  }
  return { path: "/workflow", body };
}

function cleanText(value: unknown, max: number): { ok: true; text: string } | { ok: false; error: string } {
  if (typeof value !== "string") return { ok: false, error: "Describe the automation in plain language." };
  const text = value.trim();
  if (!text) return { ok: false, error: "Describe the automation in plain language." };
  if (text.length > max) return { ok: false, error: `Keep it under ${max} characters.` };
  return { ok: true, text };
}

function token(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text || text.length > max || /\s/.test(text)) return null;
  return text;
}

function isWorkflowAction(value: unknown): value is WorkflowAction {
  return typeof value === "string" && (WORKFLOW_ACTIONS as readonly string[]).includes(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isLink(value: unknown): value is PlanLink {
  return isRecord(value) && typeof value.from === "string" && typeof value.to === "string";
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function normalizeStep(raw: Record<string, unknown>): Step | null {
  if (typeof raw.id !== "string" || !raw.id.trim()) return null;
  const args: Record<string, ArgField> = {};
  if (isRecord(raw.args)) {
    for (const [key, field] of Object.entries(raw.args)) {
      if (!isRecord(field) || !("value" in field)) continue;
      args[key] = {
        value: field.value,
        source: typeof field.source === "string" ? field.source : null,
        confidence: typeof field.confidence === "number" ? field.confidence : null,
        auto: field.auto,
      };
    }
  }
  const app = isRecord(raw.app) ? { slug: typeof raw.app.slug === "string" ? raw.app.slug : undefined, name: typeof raw.app.name === "string" ? raw.app.name : undefined, category: typeof raw.app.category === "string" ? raw.app.category : null } : null;
  return {
    id: raw.id,
    index: typeof raw.index === "number" ? raw.index : undefined,
    kind: typeof raw.kind === "string" ? raw.kind : undefined,
    text: typeof raw.text === "string" ? raw.text : undefined,
    status: typeof raw.status === "string" ? raw.status : undefined,
    link: typeof raw.link === "string" ? raw.link : null,
    condition: typeof raw.condition === "string" ? raw.condition : null,
    loop: typeof raw.loop === "string" ? raw.loop : null,
    depends_on: stringList(raw.depends_on),
    tool: typeof raw.tool === "string" ? raw.tool : null,
    title: typeof raw.title === "string" ? raw.title : undefined,
    description: typeof raw.description === "string" ? raw.description : null,
    app,
    writes: raw.writes === true,
    risky: raw.risky === true,
    requires_approval: raw.requires_approval === true,
    args,
    missing: stringList(raw.missing),
    unavailable: raw.unavailable === true,
  };
}

function normalizeOffer(value: unknown): Offer | undefined {
  if (!isRecord(value)) return undefined;
  return {
    kind: typeof value.kind === "string" ? value.kind : undefined,
    subject: typeof value.subject === "string" ? value.subject : undefined,
    dropped: stringList(value.dropped),
    notes: stringList(value.notes),
    needs_inputs: stringList(value.needs_inputs),
    actions: stringList(value.actions),
  };
}

function hitList(value: unknown): SwapHit[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isRecord).flatMap((hit) => {
    if (typeof hit.tool !== "string" || !hit.tool) return [];
    const app = isRecord(hit.app) ? { slug: typeof hit.app.slug === "string" ? hit.app.slug : undefined, name: typeof hit.app.name === "string" ? hit.app.name : undefined } : undefined;
    return [{ tool: hit.tool, title: typeof hit.title === "string" && hit.title.trim() ? hit.title : "This action", app, writes: hit.writes === true, risky: hit.risky === true }];
  });
}

function clip(text: string): string {
  return text.length > 300 ? `${text.slice(0, 297)}…` : text;
}

function parseUi(value: unknown): UiPiece[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isRecord).flatMap((piece) => {
    const parsed = parsePiece(piece);
    return parsed ? [parsed] : [];
  });
}

function parsePiece(raw: Record<string, unknown>): UiPiece | null {
  if (raw.type === "summary") return parseSummary(raw);
  if (raw.type === "trigger") return parseTrigger(raw);
  if (raw.type === "question") return parseQuestion(raw);
  if (raw.type === "optional_fields") return parseOptional(raw);
  if (raw.type === "action_card") return parseAction(raw);
  return null;
}

function parseSummary(raw: Record<string, unknown>): UiSummary | null {
  if (!Array.isArray(raw.steps)) return null;
  const steps = raw.steps.filter(isRecord).flatMap((step) => {
    if (typeof step.step_id !== "string" || !step.step_id) return [];
    return [parseSummaryStep(step)];
  });
  return {
    type: "summary",
    text: typeof raw.text === "string" && raw.text.trim() ? raw.text : countLine(steps.filter((step) => step.kind === "trigger").length, steps.filter((step) => step.kind !== "trigger").length),
    trigger_count: typeof raw.trigger_count === "number" ? raw.trigger_count : steps.filter((step) => step.kind === "trigger").length,
    action_count: typeof raw.action_count === "number" ? raw.action_count : steps.filter((step) => step.kind !== "trigger").length,
    complete: raw.complete === true,
    steps,
  };
}

function parseSummaryStep(step: Record<string, unknown>): UiSummaryStep {
  return {
    step_id: String(step.step_id),
    kind: typeof step.kind === "string" ? step.kind : undefined,
    app: parseUiApp(step.app),
    title: typeof step.title === "string" ? step.title : undefined,
    text: typeof step.text === "string" ? step.text : undefined,
    status: typeof step.status === "string" ? step.status : undefined,
    changes_things: step.changes_things === true,
  };
}

function parseTrigger(raw: Record<string, unknown>): UiTrigger | null {
  if (typeof raw.step_id !== "string" || typeof raw.text !== "string") return null;
  return { type: "trigger", step_id: raw.step_id, text: raw.text, app: parseUiApp(raw.app), title: typeof raw.title === "string" ? raw.title : undefined, variables: parseVariables(raw.variables) };
}

function parseQuestion(raw: Record<string, unknown>): UiQuestion | null {
  if (typeof raw.id !== "string" || typeof raw.step_id !== "string" || typeof raw.field !== "string" || typeof raw.label !== "string") return null;
  const picker = isRecord(raw.picker) && typeof raw.picker.note === "string" ? raw.picker.note : null;
  return {
    type: "question",
    id: raw.id,
    step_id: raw.step_id,
    field: raw.field,
    kind: typeof raw.kind === "string" ? raw.kind : "text",
    label: raw.label,
    app: typeof raw.app === "string" ? raw.app : null,
    help: typeof raw.help === "string" ? raw.help : null,
    required: raw.required === true,
    suggestion: typeof raw.suggestion === "string" ? raw.suggestion : null,
    options: parseOptions(raw.options),
    variables: parseVariables(raw.variables),
    current: raw.current,
    active: raw.active === true,
    picker_note: picker,
    format: typeof raw.format === "string" ? raw.format : null,
    subfields: parseSubfields(raw.subfields),
  };
}

function parseSubfields(value: unknown): UiSubfield[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isRecord).flatMap((field) => {
    if (typeof field.field !== "string" || typeof field.label !== "string") return [];
      return [{
      field: field.field,
      label: field.label,
      kind: typeof field.kind === "string" ? field.kind : "text",
      required: field.required === true,
      help: typeof field.help === "string" ? field.help : null,
      suggestion: typeof field.suggestion === "string" ? field.suggestion : null,
      options: parseOptions(field.options),
      current: field.current,
    }];
  });
}

function parseOptional(raw: Record<string, unknown>): UiOptional | null {
  if (typeof raw.step_id !== "string" || !Array.isArray(raw.fields)) return null;
  const fields = raw.fields.filter(isRecord).flatMap((field) => {
    if (typeof field.field !== "string" || typeof field.label !== "string") return [];
    const item: UiOptionalField = {
      field: field.field,
      label: field.label,
      kind: typeof field.kind === "string" ? field.kind : "text",
      help: typeof field.help === "string" ? field.help : null,
      options: parseOptions(field.options),
      value: field.value === undefined ? null : field.value,
      subfields: parseSubfields(field.subfields),
    };
    return [item];
  });
  return { type: "optional_fields", step_id: raw.step_id, title: typeof raw.title === "string" ? raw.title : undefined, fields };
}

function parseAction(raw: Record<string, unknown>): UiActionCard | null {
  if (typeof raw.text !== "string") return null;
  const buttons = Array.isArray(raw.buttons) ? raw.buttons.filter(isRecord).flatMap((button) => {
    if (typeof button.id !== "string" || typeof button.label !== "string") return [];
    return [{ id: button.id, label: button.label, enabled: button.enabled === true }];
  }) : [];
  return {
    type: "action_card",
    text: raw.text,
    changes_count: typeof raw.changes_count === "number" ? raw.changes_count : 0,
    risky_steps: stringList(raw.risky_steps),
    missing_count: typeof raw.missing_count === "number" ? raw.missing_count : 0,
    ready: raw.ready === true,
    buttons,
  };
}

function parseEdit(value: unknown): PlanEdit | undefined {
  if (!isRecord(value)) return undefined;
  return {
    message: typeof value.message === "string" ? value.message : undefined,
    removed: typeof value.removed === "string" || value.removed === null ? (value.removed as string | null) : undefined,
    changed: stringList(value.changed),
  };
}

function parseResults(value: unknown): RunResult[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isRecord).flatMap((row) => {
    if (typeof row.step_id !== "string") return [];
    const result = isRecord(row.result) ? row.result : {};
    return [{ step_id: row.step_id, status: typeof row.status === "string" ? row.status : undefined, count: typeof result.count === "number" ? result.count : undefined, name: typeof result.name === "string" ? result.name : undefined }];
  });
}

function parseUiApp(value: unknown): UiApp | null {
  if (!isRecord(value)) return null;
  return { slug: typeof value.slug === "string" ? value.slug : undefined, name: typeof value.name === "string" ? value.name : undefined, logo: typeof value.logo === "string" ? value.logo : null };
}

function parseVariables(value: unknown): UiVariable[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isRecord).flatMap((item) => {
    if (typeof item.token !== "string" || typeof item.label !== "string") return [];
    return [{ token: item.token, field: typeof item.field === "string" ? item.field : undefined, label: item.label, step_id: typeof item.step_id === "string" ? item.step_id : undefined }];
  });
}

function parseOptions(value: unknown): UiOption[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isRecord).flatMap((item) => {
    const optionValue = typeof item.value === "string" ? item.value : typeof item.value === "number" ? String(item.value) : "";
    const label = typeof item.label === "string" ? item.label : optionValue;
    if (!optionValue || !label) return [];
    return [{ value: optionValue, label }];
  });
}
