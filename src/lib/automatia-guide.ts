import { textSimilarity } from "@/assistant/memory";
import type { ChoiceNeed, Plan, Step } from "@/lib/automatia";

export type GuideStep = { title?: string; text?: string; tool?: string | null; kind?: string; app?: { name?: string } | null };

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

const NOUN_STOP = new Set(["save", "saved", "get", "got", "grab", "latest", "the", "and", "for", "with", "from", "into", "your", "that", "this", "new", "put", "add", "make", "check", "send", "post", "share", "write", "please", "just", "then", "will", "start"]);

export function requestNouns(request: string, appNames: string[] = []): string[] {
  const app = new Set(appNames.flatMap((name) => name.toLowerCase().split(/[^a-z0-9]+/)).filter((word) => word.length > 2));
  return [...new Set(request.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 3 && !NOUN_STOP.has(word) && !app.has(word) && !looksTechnical(word)))];
}

export function spokenAction(request: string, appName: string, read: boolean, appNames: string[] = []): { by: string; next: string } {
  const nouns = requestNouns(request, appNames.length ? appNames : [appName]);
  const object = nouns[0] || "that";
  const place = appName.trim() || "place";
  if (read) return { by: `grabbing your ${object}`, next: `grab your ${object}` };
  return { by: `putting the ${object} in a new ${place}`, next: `put the ${object} in a new ${place}` };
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
  const appNames = work.map((step) => step.app?.name?.trim() ?? "").filter(Boolean);
  const actions = work.map((step) => spokenAction(request, step.app?.name?.trim() ?? "", isReadStep(step), appNames));
  let body = actions.length === 0 ? "I'll take care of it." : actions.length === 1 ? `I'll start by ${actions[0]?.by}.` : `I'll start by ${actions[0]?.by}, then I'll ${actions.slice(1).map((item) => item.next).join(", then I'll ")}.`;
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

export function choiceNeedsFromPlan(plan: Plan, signedOut = false): ChoiceNeed[] {
  return plan.steps.filter((step) => step.kind !== "trigger" && !isContentStep(step)).flatMap((step) => {
    const name = step.app?.name?.trim();
    if (!name) return [];
    return [{ id: step.id, text: capabilityLine(step, plan.request ?? ""), apps: [{ slug: step.app?.slug || name, name, connected: false, signedOut }] }];
  });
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
