import { cosine, textSimilarity } from "@/assistant/memory";
import type { ChoiceNeed, Plan, Step } from "@/lib/automatia";
import { localEmbed } from "@/lib/automatia-utilities";

export type GuideStep = { title?: string; text?: string; tool?: string | null; kind?: string; app?: { name?: string; slug?: string } | null };

const OPENERS = ["Oh nice, that's a good one!", "Love this.", "Okay, this is a fun one.", "Alright, I can see it."];
const CLOSERS = ["Sound good?", "Want me to go ahead?", "Shall we?"];

/** A heading, bullet list, or quoted passage is the content, not another step. */
export function isContentStep(step: GuideStep): boolean {
  const blob = `${step.title ?? ""}\n${step.text ?? ""}`.trim();
  if (!blob || step.tool) return false;
  if (/^["“']|^#{1,3}\s|^\s*[-*•]\s/m.test(blob)) return true;
  return (blob.match(/\n/g) ?? []).length >= 2 && /[#*•-]/.test(blob);
}

export function scheduleLine(request: string): string {
  const match = request.match(/\b(?:every\s+(?:day|weekday|week|morning|hour|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|daily|weekly|hourly)(?:\s+at\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?)?/i);
  if (!match) return "";
  return `This will run ${match[0].replace(/\s+/g, " ").trim()}.`;
}

const TECHNICAL = /\b(deprecated|pagination|cursor|endpoint|schema|enum|graph api|parent_id)\b|[A-Za-z0-9]+_[A-Za-z0-9_]+|\b[A-Z]{2,}[A-Z0-9]*_[A-Z0-9_]+\b/i;

/** True when copy would show a tool, a field, or an API term to a person. */
export function looksTechnical(text: string): boolean {
  return TECHNICAL.test(text);
}

const NOUN_STOP = new Set(["save", "saved", "get", "got", "grab", "latest", "last", "next", "first", "only", "recent", "newest", "oldest", "summarise", "summarize", "summary", "the", "and", "for", "with", "from", "into", "your", "that", "this", "new", "put", "add", "make", "check", "send", "post", "share", "write", "please", "just", "then", "will", "start", "whenever", "when", "every", "time", "arrives", "attached"]);

export function requestNouns(request: string, appNames: string[] = []): string[] {
  const app = new Set(appNames.flatMap((name) => name.toLowerCase().split(/[^a-z0-9]+/)).filter((word) => word.length > 2));
  return [...new Set(request.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 3 && !NOUN_STOP.has(word) && !app.has(word) && !looksTechnical(word)))];
}

const SOURCE_ROLE = "my existing captions posts messages I already have";
const DEST_ROLE = "into a new document doc page I create";

/** A step is a source when its words are the thing being used, and a destination when they are the new place. */
export function stepRole(step: GuideStep, request: string): "source" | "destination" | "transform" {
  if ((step.tool ?? "").startsWith("UTILITY_") || step.app?.slug === "utility") return "transform";
  const app = step.app?.name?.trim() || "";
  const head = app.toLowerCase().split(" ")[0] ?? "";
  const at = head ? request.toLowerCase().indexOf(head) : -1;
  const window = at >= 0 ? request.slice(at, at + Math.max(app.length, head.length) + 28) : request;
  const vector = localEmbed(`${app} ${step.title ?? ""} ${window}`);
  const source = cosine(vector, localEmbed(SOURCE_ROLE));
  const destination = cosine(vector, localEmbed(DEST_ROLE));
  return source >= destination ? "source" : "destination";
}

function phraseStep(step: GuideStep, request: string, appNames: string[]): { by: string; next: string } {
  const object = requestNouns(request, appNames)[0] || "that";
  const place = singularName(step.app?.name?.trim() || "place");
  const count = request.match(/\b(?:last|latest|first|recent|newest)\s+(\d{1,2})\b/i)?.[1];
  const role = stepRole(step, request);
  if (role === "transform") return { by: `summarising your ${object}`, next: `summarise your ${object}` };
  if (role === "source") {
    const bit = `${count ? `last ${count} ` : ""}${object}`;
    return { by: `getting your ${bit}`, next: `get your ${bit}` };
  }
  return { by: `putting the summary in a new ${place}`, next: `put the summary in a new ${place}` };
}

export function stepReady(step: { tool?: string | null; missing?: string[]; app?: { slug?: string; name?: string } | null }, request: string, connections: { slug: string; name: string; status: string }[]): boolean {
  const asked = step.missing ?? [];
  const recent = /\b(?:last|latest|first|recent|newest)\s+\d{1,2}\b/i.test(request);
  if (asked.some((field) => !/id$/i.test(field) || !recent)) return false;
  if (!step.app?.slug || step.app.slug === "utility" || step.tool?.startsWith("UTILITY_")) return true;
  const link = connections.find((item) => item.slug === step.app?.slug || item.name === step.app?.name);
  return !link || link.status === "connected";
}

export function changedStepIds(before: { id: string; tool?: string | null; title?: string }[], after: { id: string; tool?: string | null; title?: string }[]): string[] {
  return after.flatMap((step) => {
    const previous = before.find((item) => item.id === step.id);
    if (!previous || previous.tool !== step.tool || previous.title !== step.title) return [step.id];
    return [];
  });
}

function sharedObject(request: string, steps: GuideStep[]): string {
  return requestNouns(request, steps.map((step) => step.app?.name?.trim() ?? ""))[0] || "that";
}

export function stepFlow(step: GuideStep, request: string, index: number, steps: GuideStep[]): { input: string; output: string } {
  const object = sharedObject(request, steps);
  if (stepRole(step, request) === "transform") return { input: `the ${object}`, output: "a short version" };
  if (stepRole(step, request) === "source") return { input: "your account", output: `the ${object}` };
  const carried = steps.slice(0, index).some((item) => /summar/i.test(item.tool ?? ""));
  return { input: carried ? "the summary" : `the ${object}`, output: `a new ${singularName(step.app?.name?.trim() || "document")}` };
}

export function stepHeadline(step: GuideStep, request: string, index: number, steps: GuideStep[]): string {
  const object = sharedObject(request, steps);
  const count = request.match(/\b(?:last|latest|first|recent|newest)\s+(\d{1,2})\b/i)?.[1];
  const app = step.app?.name?.trim() || "";
  const number = `${index + 1}. `;
  const role = stepRole(step, request);
  if (role === "transform") return `${number}Summarise the ${object}`;
  if (role === "source") return `${number}Get your ${count ? `last ${count} ` : ""}${app ? `${app} ` : ""}${object}`.replace(/\s+/g, " ").trim();
  const carried = steps.slice(0, index).some((item) => stepRole(item, request) === "transform");
  return `${number}Create a new ${singularName(app || "document")} with the ${carried ? "summary" : object}`;
}

export function spokenAction(request: string, appName: string, read: boolean, appNames: string[] = []): { by: string; next: string } {
  const nouns = requestNouns(request, appNames.length ? appNames : [appName]);
  const object = nouns[0] || "that";
  const place = singularName(appName.trim() || "place");
  if (read) return { by: `grabbing your ${object}`, next: `grab your ${object}` };
  return { by: `putting the ${object} in a new ${place}`, next: `put the ${object} in a new ${place}` };
}

/** "Google Docs" reads as "Google Doc". A name that does not end in a plural s is left alone. */
export function singularName(name: string): string {
  return name.replace(/([^s\s])s$/i, "$1");
}

export function capabilityLine(step: GuideStep, request = ""): string {
  const app = step.app?.name?.trim() ?? "";
  const read = /\b(fetch|check|read|get|list|search)\b/i.test(`${step.tool ?? ""} ${looksTechnical(step.title ?? "") ? "" : step.title ?? ""}`);
  return spokenAction(request, app, read, [app]).by;
}

export function friendlyReply(input: { request?: string; steps: GuideStep[]; choice?: { need: string; options: string[]; connected?: string } }, seed = 0): string {
  const work = input.steps.filter((step) => step.kind !== "trigger" && !isContentStep(step));
  const opener = pick(OPENERS, seed);
  const request = input.request ?? "";
  const clauses = splitClauses(request);
  const appNames = work.map((step) => step.app?.name?.trim() ?? "").filter(Boolean);
  const actions = work.map((step) => phraseStep(step, request, appNames));
  let body = actions.length === 0 ? "I'll take care of it." : actions.length === 1 ? `I'll start by ${actions[0]?.by}.` : `I'll start by ${actions[0]?.by}, then I'll ${actions.slice(1).map((item) => item.next).join(", then I'll ")}.`;
  if (clauses.length > 1 && clauses.length === work.length) {
    const bits = clauses.map(clauseLine);
    body = clauses[0]?.trigger ? `${bits[0]}. Then I'll ${bits.slice(1).join(", then ")}.` : `I'll ${bits.join(", then ")}.`;
  }
  if (looksTechnical(body) || /\bI'll (making|grabbing|putting)\b/i.test(body)) {
    const plain = request.replace(TECHNICAL, " ").replace(/\s+/g, " ").trim();
    body = plain ? `I'll ${plain.charAt(0).toLowerCase()}${plain.slice(1)}.` : "I'll take care of that.";
  }
  if (input.choice && input.choice.options.length >= 2) {
    const [first, second] = input.choice.options;
    const connected = input.choice.connected ? ` ${input.choice.connected}'s already connected.` : "";
    body += ` For ${input.choice.need}, do you want to use ${first} or ${second}?${connected}`;
  }
  const when = input.request ? scheduleLine(input.request) : "";
  if (when) body += ` ${when}`;
  return `${opener} ${body} ${pick(CLOSERS, seed + 1)}`.replace(/\s+/g, " ").trim();
}

export function friendlyReplyForPlan(plan: Plan, seed = 0): string {
  return friendlyReply({ request: plan.request, steps: plan.steps.map(asGuide) }, seed);
}

export type Clause = { text: string; trigger: boolean };

/** Break a request on commas, semicolons, and joining words. Each piece keeps its own verb. */
export function splitClauses(request: string): Clause[] {
  return request
    .split(/\s*(?:,|;)\s*|\s+\b(?:and|then)\b\s+/i)
    .map((part) => part.replace(/^(?:and|then)\s+/i, "").trim())
    .filter(Boolean)
    .map((text) => ({ text, trigger: /^(?:whenever|when|every time)\b/i.test(text) }));
}

export function clauseLine(clause: Clause): string {
  const cleaned = clause.text.replace(/\s+/g, " ").trim().replace(/[.]+$/, "");
  if (clause.trigger) {
    const rest = cleaned.replace(/^(?:whenever|when|every time)\s+/i, "");
    const body = rest ? `${rest.charAt(0).toLowerCase()}${rest.slice(1)}` : "that happens";
    return `This will run whenever ${body}`;
  }
  return cleaned ? `${cleaned.charAt(0).toLowerCase()}${cleaned.slice(1)}` : "do this";
}

function appInClause(clause: string, fallback?: string): string {
  const after = clause.match(/\b(?:in|on|to)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)*)/);
  if (after?.[1] && !/^(Friday|Monday|Tuesday|Wednesday|Thursday|Saturday|Sunday)$/.test(after[1])) return after[1];
  return fallback?.trim() || "";
}

export function choiceNeedsFromPlan(plan: Plan, signedOut = false): ChoiceNeed[] {
  const steps = plan.steps.filter((step) => !isContentStep(step));
  return steps.flatMap((step, index) => {
    const builtIn = (step.tool ?? "").startsWith("UTILITY_") || step.app?.slug === "utility";
    const name = step.app?.name?.trim() || (builtIn ? "Built-in" : "");
    if (!name) return [];
    return [card(step.id, stepHeadline(step, plan.request ?? "", index, steps), name, step.app?.slug, signedOut && !builtIn, builtIn)];
  });
}

function card(id: string, text: string, name: string, slug: string | undefined, signedOut: boolean, builtIn = false): ChoiceNeed {
  if (!name) return { id, text, apps: [] };
  return { id, text, apps: [{ slug: slug || name.toLowerCase().replace(/[^a-z0-9]+/g, ""), name, connected: false, signedOut, builtIn }] };
}

export type PaceState = {
  reply: string;
  shown: number;
  steps: ChoiceNeed[];
  visible: number;
  summary: boolean;
  instant?: boolean;
  bridging?: boolean;
  bridgeFor?: string;
  bridge: string;
  bridgeShown: number;
  closing: string;
  closingShown: number;
};

export function initialPace(reply: string, steps: ChoiceNeed[]): PaceState {
  return { reply, shown: 0, steps, visible: 0, summary: false, bridge: "", bridgeShown: 0, closing: "", closingShown: 0 };
}

/** One word of the reply. Fast enough to feel typed, slow enough to read. */
export const WORD_MS = 32;
/** Three bouncing dots before the first word, in the same range as a chat app. */
export const PRELUDE_MS = 560;
/** Each card waits this long after the one before it. */
export const CARD_MS = 240;

export type Presentation = { text: string; dots: boolean; cards: number };

/** What a new reply shows at a moment. At 0ms the full text is never on screen. */
export function presentationAt(reply: string, cardCount: number, elapsedMs: number, reducedMotion = false): Presentation {
  if (reducedMotion) return { text: reply, dots: false, cards: cardCount };
  if (elapsedMs < PRELUDE_MS) return { text: "", dots: true, cards: 0 };
  const typed = revealAt(reply, elapsedMs - PRELUDE_MS);
  if (typed.length < reply.length) return { text: typed, dots: false, cards: 0 };
  return { text: reply, dots: false, cards: cardCount > 0 ? 1 : 0 };
}

export function applyPresentation(state: PaceState, elapsedMs: number, reducedMotion = false): PaceState {
  if (state.instant || state.bridging || state.summary || state.visible > 1) return state;
  const view = presentationAt(state.reply, state.steps.length, elapsedMs, reducedMotion);
  if (state.shown >= state.reply.length && state.visible >= 1) return state;
  return { ...state, shown: view.text.length, visible: Math.max(state.visible, Math.min(1, view.cards)) };
}

/** Accept the card on screen. The next card waits until the short line between them has been typed. */
export function beginBridge(state: PaceState): PaceState {
  if (state.summary || state.bridging || state.visible < 1) return state;
  const steps = state.steps.map((step, index) => (index === state.visible - 1 ? { ...step, picked: step.picked || step.apps[0]?.slug || "chosen" } : step));
  if (state.visible >= state.steps.length) return { ...state, steps, summary: true, closing: "Here's the plan, sound good?", closingShown: 0 };
  const upcoming = state.steps[state.visible];
  const line = `Next, ${(upcoming?.text ?? "the next step").replace(/^\d+\.\s*/, "")}.`;
  return { ...state, steps, bridging: true, bridge: line, bridgeShown: 0, bridgeFor: upcoming?.id ?? "" };
}

export function tickBridge(state: PaceState): PaceState {
  if (state.bridging) {
    const bridgeShown = state.bridgeShown >= state.bridge.length ? state.bridge.length : nextTokenEnd(state.bridge, state.bridgeShown);
    if (bridgeShown >= state.bridge.length) return { ...state, bridging: false, bridgeShown, visible: Math.min(state.steps.length, state.visible + 1) };
    return { ...state, bridgeShown };
  }
  if (state.summary && state.closing && state.closingShown < state.closing.length) return { ...state, closingShown: nextTokenEnd(state.closing, state.closingShown) };
  return state;
}

function wordTicks(reply: string): number {
  let shown = 0;
  let ticks = 0;
  while (shown < reply.length) {
    shown = nextTokenEnd(reply, shown);
    ticks += 1;
  }
  return ticks;
}

/**
 * A brand-new reply starts blank. The chat inserts an opening row with an empty
 * string before the timer runs, and that placeholder is not a finished message.
 * A row restored from history already holds its text, so it stays whole.
 * Signed-in history often keeps that text under a different id, and may already
 * contain the step card. That turn is still active.
 */
export function paceForLog(reply: string, steps: ChoiceNeed[], log: { id?: string; type?: string; text?: string; needs?: { id?: string }[] }[]): PaceState {
  const opening = log.find((entry) => entry.id === "opening" && entry.type === "assistant");
  const spoken = log.some((entry) => entry.type === "assistant" && (entry.text ?? "").trim().length > 0);
  const hasCard = log.some((entry) => entry.type === "choices" && (entry.needs?.length ?? 0) > 0);
  const restored = Boolean((opening && (opening.text ?? "").trim().length > 0) || (!opening && (spoken || hasCard)));
  const base = initialPace(reply, steps);
  if (!restored) return base;
  return { ...base, shown: reply.length, visible: steps.length > 0 ? 1 : 0, summary: false, instant: true };
}

/** Accept the card the person clicked, even when the saved turn was not the active one. */
export function acceptStep(state: PaceState, id: string): { state: PaceState; ok: boolean } {
  const index = state.steps.findIndex((step) => step.id === id);
  if (index < 0) return { state, ok: false };
  const aligned: PaceState = { ...state, visible: index + 1, bridging: false, summary: false, shown: state.reply.length, bridge: "", bridgeShown: 0, closingShown: 0 };
  const next = beginBridge(aligned);
  return { state: next, ok: next.bridging === true || next.summary === true };
}

/** The reply as it would look after `elapsedMs`, one word per WORD_MS. Reduced motion shows it all. */
export function revealAt(reply: string, elapsedMs: number, options?: { wordMs?: number; reducedMotion?: boolean }): string {
  if (options?.reducedMotion === true) return reply;
  const wordMs = options?.wordMs ?? WORD_MS;
  if (elapsedMs < wordMs) return "";
  let shown = 0;
  let spent = 0;
  while (shown < reply.length && spent + wordMs <= elapsedMs) {
    shown = nextTokenEnd(reply, shown);
    spent += wordMs;
  }
  return reply.slice(0, shown);
}

/** One word, including the space before it, so the reply grows the way a person types. */
export function nextTokenEnd(text: string, shown: number): number {
  if (shown >= text.length) return text.length;
  const match = text.slice(shown).match(/^\s*\S+/);
  return Math.min(text.length, shown + (match?.[0].length || 1));
}

/** Reveal the reply one word at a time, then one step. A reduced-motion pass shows the whole reply. */
export function tickPace(state: PaceState, chunk?: number | { reducedMotion?: boolean }): PaceState {
  const reduced = typeof chunk === "object" && chunk.reducedMotion === true;
  if (reduced) {
    return { ...state, shown: state.reply.length, visible: state.steps.length > 0 ? Math.max(state.visible, 1) : state.visible };
  }
  if (state.shown < state.reply.length) {
    const size = typeof chunk === "number" ? chunk : undefined;
    const shown = size ? Math.min(state.reply.length, state.shown + size) : nextTokenEnd(state.reply, state.shown);
    const finished = shown >= state.reply.length;
    return { ...state, shown, visible: finished && state.steps.length > 0 ? Math.max(state.visible, 1) : state.visible };
  }
  return state;
}

export function noteConnection(state: PaceState, linked: { slug: string; name: string }[]): PaceState {
  const matches = (app: { slug: string; name: string }) => linked.some((item) => sameLabel(item.slug, app.slug) || sameLabel(item.name, app.name) || sameLabel(item.name, app.slug) || sameLabel(item.slug, app.name));
  let changed = false;
  const steps = state.steps.map((step) => ({
    ...step,
    apps: step.apps.map((app) => {
      if (app.connected || !matches(app)) return app;
      changed = true;
      return { ...app, connected: true };
    }),
  }));
  return changed ? { ...state, steps } : state;
}

function sameLabel(left: string, right: string): boolean {
  const squash = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");
  return Boolean(squash(left) && squash(left) === squash(right));
}

export function settlePace(state: PaceState, id: string): PaceState {
  const index = state.steps.findIndex((step) => step.id === id);
  if (index < 0 || index !== state.visible - 1) return state;
  const steps = state.steps.map((step) => (step.id === id ? { ...step, picked: step.picked || step.apps.find((app) => app.connected)?.slug || step.apps[0]?.slug || "chosen" } : step));
  const last = index >= steps.length - 1;
  return { ...state, steps, visible: last ? steps.length : state.visible + 1, summary: last };
}

export function applyPace(entries: { id: string; type: string; text?: string; needs?: ChoiceNeed[] }[], state: PaceState): typeof entries {
  const text = state.reply.slice(0, state.shown);
  let next = entries.map((entry) => (entry.type === "assistant" && entry.id === "opening" ? { ...entry, text } : entry));
  const shown = state.bridging ? state.visible : state.visible;
  for (let index = 0; index < shown; index += 1) {
    const step = state.steps[index];
    if (!step) continue;
    if (index > 0) next = upsert(next, `bridge-${step.id}`, `Next, ${step.text.replace(/^\d+\.\s*/, "")}.`);
    next = upsertChoice(next, step);
  }
  if (state.bridging && state.bridgeFor && state.bridgeShown > 0) next = upsert(next, `bridge-${state.bridgeFor}`, state.bridge.slice(0, state.bridgeShown));
  if (state.summary && state.closingShown > 0) next = upsert(next, "summary", state.closing.slice(0, state.closingShown));
  return next;
}

function upsert(entries: { id: string; type: string; text?: string; needs?: ChoiceNeed[] }[], id: string, text: string) {
  if (!entries.some((entry) => entry.id === id)) return [...entries, { id, type: "assistant", text }];
  return entries.map((entry) => (entry.id === id ? { ...entry, text } : entry));
}

function upsertChoice(entries: { id: string; type: string; text?: string; needs?: ChoiceNeed[] }[], step: ChoiceNeed) {
  const id = `choice-${step.id}`;
  if (!entries.some((entry) => entry.id === id)) return [...entries, { id, type: "choices", needs: [step] }];
  return entries.map((entry) => (entry.id === id ? { ...entry, needs: [step] } : entry));
}

export function planNeeds(plan: Plan): { id: string; text: string }[] {
  return plan.steps.filter((step) => step.kind !== "trigger" && !isContentStep(step)).map((step) => ({ id: step.id, text: capabilityLine(step, plan.request ?? "") }));
}

function isReadStep(step: GuideStep): boolean {
  const title = looksTechnical(`${step.title ?? ""} ${step.text ?? ""}`) ? "" : `${step.title ?? ""} ${step.text ?? ""}`;
  const slug = (step.tool ?? "").replace(/[_-]+/g, " ");
  return /\b(fetch|check|read|get|list|search)\b/i.test(`${slug} ${title}`);
}

export type ToolkitCandidate = { slug: string; name: string; connected?: boolean };

/** Connected apps first, then whoever the capability text is closest to. No fixed app list. */
export function rankToolkits(need: string, toolkits: ToolkitCandidate[]): ToolkitCandidate[] {
  return [...toolkits].sort((a, b) => {
    const connected = Number(Boolean(b.connected)) - Number(Boolean(a.connected));
    if (connected !== 0) return connected;
    return textSimilarity(need, `${b.name} ${b.slug}`) - textSimilarity(need, `${a.name} ${a.slug}`) || a.name.localeCompare(b.name);
  });
}

export function emptyPickerLine(app: string, field: string): string {
  const noun = field.replace(/_ids?$/i, "").replace(/[_-]+/g, " ").trim() || "items";
  return `No ${noun} shared with ${app || "Automatia"} yet.`;
}

export type FailureNext = "Reconnect" | "Try later" | "Connect" | "Retry";

export function failureNext(error: string): FailureNext {
  const raw = error.toLowerCase();
  if (/\b(429|quota|rate limit)\b/.test(raw)) return "Try later";
  if (/\b(not connected|connect the|missing connection)\b/.test(raw)) return "Connect";
  if (/\b(401|403|auth|unauthor|invalid_grant|reconnect|config)\b/.test(raw)) return "Reconnect";
  return "Retry";
}

export function runBlock(steps: { kind?: string; tool?: string | null; missing?: string[] }[]): string {
  if (steps.some((step) => step.kind !== "trigger" && !step.tool)) return "One step still has no action.";
  const open = steps.some((step) => (step.missing ?? []).some((field) => !/(^|_)id$/i.test(field)));
  if (open) return "Something required is still open.";
  return "";
}

export function sensitiveLine(steps: { title?: string; appName?: string; target?: string }[]): string {
  const lines = steps.flatMap((step) => {
    const title = step.title ?? "";
    const app = step.appName || "that app";
    if (/\b(post|publish|share)\b/i.test(title)) return [step.target ? `This will post publicly to ${step.target}.` : `This will post publicly on ${app}.`];
    if (/\b(send|email|mail)\b/i.test(title)) return ["This will email you."];
    return [];
  });
  return lines[0] ?? "";
}

function asGuide(step: Step): GuideStep {
  return { title: step.title, text: step.text, tool: step.tool, kind: step.kind, app: step.app ? { name: step.app.name } : null };
}

function pick<T>(items: T[], seed: number): T {
  const index = Math.abs(seed) % items.length;
  return items[index] ?? items[0];
}
