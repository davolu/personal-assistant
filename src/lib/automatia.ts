/** Shared types and checks for the Automatia planning preview. No network, no secrets. */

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

export type UpstreamCall = { path: "/health" | "/plan" | "/suggest" | "/swap" | "/workflow"; body?: Record<string, unknown> };

const VAGUE_START = /^\s*(?:(?:i|we)\s+(?:want|need|would like|wanna)|help me\b|how (?:do|can|could|should) (?:i|we)\b)/i;
const VAGUE_NOUN = /\b(?:an?|the|my|our)\s+(?:[\w'-]+\s+){0,4}(?:agents?|assistants?|bots?|chatbots?|copilots?|workflows?|pipelines?|systems?|automations?|apps?|applications?|tools?)\b/i;
const VAGUE_SOMETHING = /\b(?:something|a way|a setup)\s+(?:that|which|to)\b/i;

/** Capability-style requests are the ones /suggest turns into an offer. Concrete requests stay on /plan. */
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
    return {
      path: raw.action === "plan" ? "/plan" : "/suggest",
      body: raw.action === "plan" ? { text: text.text, suggest_workflow: true, include_schema: false } : { text: text.text, include_schema: false },
    };
  }
  if (raw.action === "swap") return swapCall(raw);
  if (raw.action === "workflow") return workflowCall(raw);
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
  if (waking || elapsed >= 20) return "Still working. The first plan after a pause can take a minute.";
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
  if (plan.pending === "unavailable" && plan.steps.length > 0) return "Some of that needs an app that is not available. The steps below are the part that can be planned.";
  if (plan.pending === "no_tool" && plan.steps.length > 0) return "Some parts had no matching action.";
  return null;
}

function swapCall(raw: Record<string, unknown>): UpstreamCall | { error: string } {
  const step = token(raw.step, 40);
  if (!step) return { error: "Choose a step to swap." };
  const sessionId = token(raw.session_id, 80);
  const text = raw.text === undefined || raw.text === null || raw.text === "" ? null : cleanText(raw.text, PLAN_TEXT_MAX);
  if (text && !text.ok) return { error: text.error };
  if (!sessionId && !text?.text) return { error: "That preview expired. Plan it again." };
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

function workflowCall(raw: Record<string, unknown>): UpstreamCall | { error: string } {
  const sessionId = token(raw.session_id, 80);
  if (!sessionId) return { error: "That preview expired. Plan it again." };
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
