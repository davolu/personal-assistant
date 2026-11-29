"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { SUPPORTED_TOOLKITS, toolkitComposioSlug, toolkitLogo } from "@/lib/toolkits";
import {
  actionCard,
  answerParts,
  blockedMessage,
  blocksSteps,
  buttonEnabled,
  chatFrames,
  displayDate,
  insertToken,
  isObjectQuestion,
  isOffer,
  composerDocument,
  deleteComposerChip,
  insertComposerChip,
  isImeKey,
  wordBefore,
  matchApps,
  orderedSubfields,
  parseAppCatalog,
  subfieldSeed,
  optionalInitial,
  planVariables,
  plainSuggestion,
  planningLine,
  publicHelp,
  questionPrefill,
  riskyNote,
  stepDetail,
  summaryStrip,
  triggerLine,
  type AppSuggestion,
  type ChatLogEntry,
  type ComposerPart,
  type Plan,
  type RunView,
  type SwapHit,
  type SwapList,
  type UiOptionalField,
  type UiQuestion,
  type UiSubfield,
  type UiVariable,
} from "@/lib/automatia";

const BUBBLE = "w-full min-w-0 max-w-xl";

const ACTION_TONES = ["bg-blue text-white", "bg-green text-ink", "bg-coral text-ink", "bg-yellow text-ink"] as const;

export type LoadKind = "plan" | "update" | "run";
export type Health = "unknown" | "ready" | "waking" | "down";

type SwapProps = {
  stepId: string | null;
  list: SwapList | null;
  query: string;
  busy: boolean;
  error: string;
  onOpen: (stepId: string) => void;
  onQuery: (value: string) => void;
  onSearch: (event: FormEvent) => void;
  onChoose: (tool: string) => void;
};

export function ViewToggle({ mode, onChange }: { mode: "chat" | "cards"; onChange: (mode: "chat" | "cards") => void }) {
  return (
    <div className="inline-flex rounded-full bg-panel p-1 ring-1 ring-line" role="group" aria-label="How to view the plan">
      {(["chat", "cards"] as const).map((item) => (
        <button
          key={item}
          type="button"
          aria-pressed={mode === item}
          className={`min-h-11 rounded-full px-3 text-sm font-semibold ${mode === item ? "bg-ink text-ground" : "text-muted"}`}
          onClick={() => onChange(item)}
        >
          {item === "chat" ? "Chat" : "Cards"}
        </button>
      ))}
    </div>
  );
}

export function ChatView({
  log,
  plan,
  loading,
  loadKind,
  elapsed,
  waking,
  draft,
  health,
  swap,
  offerBusy,
  onDraft,
  onSend,
  onAnswer,
  onOptional,
  onRun,
  onCancel,
  onReset,
  onExample,
  onAcceptOffer,
  onCancelOffer,
  onMode,
}: {
  log: ChatLogEntry[];
  plan: Plan | null;
  loading: boolean;
  loadKind: LoadKind;
  elapsed: number;
  waking: boolean;
  draft: string;
  health: Health;
  swap: SwapProps;
  offerBusy: boolean;
  onDraft: (value: string) => void;
  onSend: (text: string, apps: string[]) => void;
  onAnswer: (question: UiQuestion, value: string | number | boolean | Record<string, string | number | boolean>, display: string) => void;
  onOptional: (stepId: string, field: string, value: string | number | boolean | Record<string, string | number | boolean>) => void;
  onRun: () => void;
  onCancel: () => void;
  onReset: () => void;
  onExample: () => void;
  onAcceptOffer: () => void;
  onCancelOffer: () => void;
  onMode: (mode: "chat" | "cards") => void;
}) {
  const [openStep, setOpenStep] = useState<string | null>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const frames = chatFrames(log, plan, loading);
  const session = Boolean(plan?.session_id);
  const detail = plan && openStep ? stepDetail(plan, openStep) : null;

  useEffect(() => {
    if (openStep && plan && !stepDetail(plan, openStep)) setOpenStep(null);
  }, [openStep, plan]);

  useEffect(() => {
    const node = threadRef.current;
    if (!node) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    node.scrollTo({ top: node.scrollHeight, behavior: reduce ? "auto" : "smooth" });
  }, [frames.length, loading, plan?.session_id]);

  useEffect(() => {
    const thread = threadRef.current;
    if (!thread) return;
    const fit = () => {
      const cards = thread.querySelectorAll("[data-question-card]");
      const card = cards[cards.length - 1];
      if (!(card instanceof HTMLElement)) return;
      const overflow = card.getBoundingClientRect().bottom - thread.getBoundingClientRect().bottom;
      if (overflow > 0) thread.scrollTop += overflow + 12;
    };
    const viewport = window.visualViewport;
    viewport?.addEventListener("resize", fit);
    window.addEventListener("resize", fit);
    return () => {
      viewport?.removeEventListener("resize", fit);
      window.removeEventListener("resize", fit);
    };
  }, [frames.length]);

  return (
    <div className="automatia-frame mx-auto flex w-full max-w-3xl flex-col px-3 pt-3 md:px-5 md:pt-6">
      <header className="shrink-0">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="kicker max-md:hidden">Planning preview</p>
          <ViewToggle mode="chat" onChange={onMode} />
        </div>
        <h1 className={`${log.length > 0 ? "mt-2 hidden md:block md:text-4xl" : "mt-2 text-3xl md:text-5xl"} max-w-xl text-balance font-bold`}>
          Describe it. <span className="hl-chip">Nothing runs.</span>
        </h1>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <HealthPill health={health} />
          {session && (
            <button type="button" className="btn-ghost min-h-11" onClick={onReset}>
              New plan
            </button>
          )}
        </div>
      </header>

      <div ref={threadRef} data-automatia-thread className="automatia-thread mt-4 flex min-h-0 flex-1 flex-col gap-3 overflow-x-hidden overflow-y-auto overscroll-contain px-0.5 pb-3 md:mt-5" aria-live="polite">
        {frames.length === 0 && <EmptyState onExample={onExample} />}
        {frames.map((frame, index) => {
          if (frame.type === "user") return <UserBubble key={`user-${index}`} text={frame.text} small={frame.small} plan={plan} />;
          if (frame.type === "summary") {
            return (
              <div key="summary" className={`flex flex-col gap-2 ${BUBBLE}`}>
                <SummaryBubble plan={plan} selected={openStep} onOpen={setOpenStep} />
                {plan && isOffer(plan) && !blocksSteps(plan) && (
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <button type="button" className="btn-ink disabled:opacity-60" disabled={loading || offerBusy} onClick={onAcceptOffer}>
                      Use this plan
                    </button>
                    <button type="button" className="btn-ghost disabled:opacity-60" disabled={loading || offerBusy} onClick={onCancelOffer}>
                      Cancel
                    </button>
                  </div>
                )}
              </div>
            );
          }
          if (frame.type === "trigger") return <TriggerBubble key="trigger" plan={plan} />;
          if (frame.type === "question") {
            return (
              <QuestionBubble
                key={frame.key}
                question={frame.question}
                locked={frame.locked}
                plan={plan}
                disabled={loading}
                onAnswer={onAnswer}
              />
            );
          }
          if (frame.type === "change") return <ChangeBubble key={`change-${index}`} text={frame.text} />;
          if (frame.type === "error") return <ErrorBubble key={`error-${index}`} text={frame.text} />;
          if (frame.type === "note") return <NoteBubble key={`note-${index}`} text={frame.text} />;
          if (frame.type === "action" && plan) {
            return <ActionBubble key="action" plan={plan} busy={loading || offerBusy} onRun={onRun} onCancel={onCancel} />;
          }
          if (frame.type === "run") return <RunReplay key={`run-${index}`} results={frame.results} />;
          if (frame.type === "typing") return <TypingBubble key="typing" kind={loadKind} elapsed={elapsed} waking={waking} />;
          return null;
        })}
        <div ref={endRef} />
      </div>

      <PlanComposer draft={draft} plan={plan} loading={loading} session={session} onDraft={onDraft} onSend={onSend} />

      {detail && plan && (
        <StepSheet
          plan={plan}
          stepId={detail.stepId}
          swap={swap}
          disabled={loading}
          onClose={() => setOpenStep(null)}
          onOptional={onOptional}
        />
      )}
    </div>
  );
}

const PLACEHOLDER = "Type a message…";

function appCatalog(plan: Plan | null): AppSuggestion[] {
  const logos = new Map<string, string>();
  for (const piece of plan?.ui ?? []) {
    if (piece.type !== "summary") continue;
    for (const step of piece.steps) {
      if (step.app?.slug && step.app.logo) logos.set(step.app.slug, step.app.logo);
    }
  }
  return SUPPORTED_TOOLKITS.map((name) => {
    const slug = toolkitComposioSlug(name);
    return { name, slug, logo: logos.get(slug) ?? toolkitLogo(name, 64) };
  });
}

function PlanComposer({
  draft,
  plan,
  loading,
  session,
  onDraft,
  onSend,
}: {
  draft: string;
  plan: Plan | null;
  loading: boolean;
  session: boolean;
  onDraft: (value: string) => void;
  onSend: (text: string, apps: string[]) => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const caretWanted = useRef<number | null>(null);
  const ownText = useRef(draft);
  const [parts, setParts] = useState<ComposerPart[]>([{ kind: "text", value: draft }]);
  const [activePart, setActivePart] = useState(0);
  const [empty, setEmpty] = useState(!draft.trim());
  const [open, setOpen] = useState(false);
  const [highlighted, setHighlighted] = useState(0);
  const [query, setQuery] = useState("");
  const [remote, setRemote] = useState<AppSuggestion[] | null>(null);
  const [remoteFor, setRemoteFor] = useState("");
  const catalog = appCatalog(plan);
  const typed = query.trim();
  const local = matchApps(typed, catalog);
  const usingRemote = remoteFor === typed && remote !== null;
  const matches = !open || typed.length < 2 ? [] : usingRemote ? remote : local;
  const listId = useId();

  useEffect(() => {
    if (typed.length < 2) return;
    const controller = new AbortController();
    let stale = false;
    const timer = window.setTimeout(() => {
      void fetch(`/api/automatia?catalog=apps&q=${encodeURIComponent(typed)}&limit=6`, { signal: controller.signal })
        .then(async (response) => {
          if (!response.ok) throw new Error("apps");
          return response.json() as Promise<unknown>;
        })
        .then((data) => {
          if (stale) return;
          const items = parseAppCatalog(data);
          if (!items) throw new Error("apps");
          setRemote(items);
          setRemoteFor(typed);
        })
        .catch((error: unknown) => {
          if (stale || (error instanceof DOMException && error.name === "AbortError")) return;
          setRemote(null);
          setRemoteFor(typed);
        });
    }, 150);
    return () => {
      stale = true;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [typed]);

  useEffect(() => {
    if (ownText.current === draft) return;
    ownText.current = draft;
    setParts([{ kind: "text", value: draft }]);
    setActivePart(0);
    setEmpty(!draft.trim());
    setOpen(false);
  }, [draft]);

  useEffect(() => {
    const node = field.current;
    const pos = caretWanted.current;
    if (!node || pos === null) return;
    caretWanted.current = null;
    node.focus();
    node.setSelectionRange(pos, pos);
  });

  useEffect(() => {
    const node = field.current;
    if (!node) return;
    node.style.height = "0px";
    node.style.height = `${Math.min(node.scrollHeight, 128)}px`;
  }, [parts, activePart]);

  function publish(nextParts: ComposerPart[], nextActive: number, caret: number) {
    const doc = composerDocument(nextParts);
    setParts(nextParts);
    setActivePart(nextActive);
    ownText.current = doc.text;
    onDraft(doc.text);
    setEmpty(!doc.text.trim());
    const current = nextParts[nextActive];
    const word = current?.kind === "text" ? wordBefore(current.value, caret) : "";
    setQuery(word);
    setOpen(word.length >= 2);
    setHighlighted(0);
    return doc;
  }

  function pick(app: AppSuggestion) {
    const node = field.current;
    const current = parts[activePart];
    const caret = node?.selectionStart ?? (current?.kind === "text" ? current.value.length : 0);
    const next = insertComposerChip(parts, activePart, caret, app);
    caretWanted.current = next.caret;
    setOpen(false);
    setQuery("");
    publish(next.parts, next.active, next.caret);
  }

  function send() {
    if (loading) return;
    const doc = composerDocument(parts);
    if (!doc.text.trim()) return;
    onSend(doc.text, doc.apps);
  }

  function onKeyDown(event: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if (isImeKey({ isComposing: event.nativeEvent.isComposing, keyCode: event.nativeEvent.keyCode, key: event.key })) return;
    if (matches.length > 0) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setHighlighted((index) => (index + 1) % matches.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setHighlighted((index) => (index - 1 + matches.length) % matches.length);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        pick(matches[Math.min(highlighted, matches.length - 1)] ?? matches[0]);
        return;
      }
    }
    const node = event.currentTarget;
    const atStart = node.selectionStart === 0 && node.selectionEnd === 0;
    if (event.key === "Backspace" && atStart) {
      const without = deleteComposerChip(parts, activePart);
      if (without) {
        event.preventDefault();
        caretWanted.current = without.caret;
        publish(without.parts, without.active, without.caret);
      }
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      send();
    }
  }

  return (
    <form
      data-composer
      data-automatia-composer
      className="relative z-30 shrink-0 overflow-visible border-t border-line/70 bg-ground/92 px-1 pt-2 backdrop-blur-md md:border-0 md:bg-transparent md:px-0 md:pt-2"
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      {matches.length > 0 && (
        <ul id={listId} role="listbox" aria-label="Matching apps" className="absolute bottom-full left-1 right-1 z-40 mb-2 max-h-[min(13rem,45dvh)] overflow-y-auto rounded-3xl bg-panel p-1.5 shadow-[var(--shadow-card)] ring-1 ring-line">
          {matches.map((app, index) => (
            <li key={app.slug} role="presentation">
              <button
                type="button"
                role="option"
                id={`${listId}-${index}`}
                aria-selected={index === highlighted}
                className={`flex min-h-11 w-full items-center gap-2 rounded-2xl px-2 text-left text-sm font-semibold ${index === highlighted ? "bg-yellow" : "hover:bg-ground"}`}
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => pick(app)}
              >
                {app.logo ? <img src={app.logo} alt="" width={20} height={20} className="size-5 rounded-md bg-white object-contain p-0.5" /> : <span className="size-5 rounded-md bg-ground" aria-hidden="true" />}
                {app.name}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="mx-auto flex w-full max-w-3xl items-end gap-2 rounded-[1.75rem] border border-line bg-panel py-1.5 pl-4 pr-1.5 shadow-[var(--shadow-card)] focus-within:border-ink/30">
        <label className="sr-only" htmlFor="automatia-composer">
          Message
        </label>
        <div className="flex min-h-11 min-w-0 flex-1 flex-wrap items-center gap-1 py-1.5">
          {parts.map((part, index) =>
            part.kind === "chip" ? (
              <span key={`${part.slug}-${index}`} data-app-chip="true" className="inline-flex items-center gap-1 rounded-full bg-yellow py-0.5 pl-1 pr-2 text-sm font-semibold text-ink">
                {part.logo ? <img src={part.logo} alt="" width={16} height={16} className="size-4 rounded-full bg-white object-contain" /> : null}
                {part.name}
              </span>
            ) : index === activePart ? (
              <textarea
                key={`edit-${index}`}
                id="automatia-composer"
                ref={field}
                rows={1}
                value={part.value}
                role="combobox"
                aria-expanded={matches.length > 0}
                aria-controls={listId}
                aria-autocomplete="list"
                aria-label="Message"
                aria-activedescendant={matches.length > 0 ? `${listId}-${highlighted}` : undefined}
                disabled={loading}
                placeholder={parts.length === 1 ? PLACEHOLDER : ""}
                data-automatia-editor
                enterKeyHint="send"
                onChange={(event) => {
                  const value = event.target.value;
                  const caret = event.target.selectionStart ?? value.length;
                  const next = parts.map((item, itemIndex) => (itemIndex === index && item.kind === "text" ? { ...item, value } : item));
                  publish(next, index, caret);
                }}
                onSelect={(event) => {
                  const node = event.currentTarget;
                  const word = wordBefore(node.value, node.selectionStart ?? node.value.length);
                  setQuery(word);
                  setOpen(word.length >= 2);
                }}
                onCompositionEnd={(event) => {
                  const value = event.currentTarget.value;
                  const next = parts.map((item, itemIndex) => (itemIndex === index && item.kind === "text" ? { ...item, value } : item));
                  publish(next, index, event.currentTarget.selectionStart ?? value.length);
                }}
                onKeyDown={onKeyDown}
                autoCapitalize="sentences"
                autoCorrect="on"
                spellCheck
                className="max-h-32 min-h-7 min-w-[4.5rem] flex-1 resize-none bg-transparent text-base leading-6 outline-none"
              />
            ) : (
              <button
                key={`text-${index}`}
                type="button"
                className="min-h-7 min-w-3 whitespace-pre-wrap break-words text-left text-base leading-6"
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => {
                  caretWanted.current = part.value.length;
                  setActivePart(index);
                  const word = wordBefore(part.value, part.value.length);
                  setQuery(word);
                  setOpen(word.length >= 2);
                }}
              >
                {part.value || " "}
              </button>
            ),
          )}
        </div>
        <button type="submit" className="composer-send grid size-11 shrink-0 place-items-center rounded-full text-white disabled:cursor-not-allowed" disabled={loading || empty} aria-label="Send">
          <ArrowUpIcon />
        </button>
      </div>
      <p className="sr-only">Session limit {session ? "500" : "4000"} characters.</p>
    </form>
  );
}

function EmptyState({ onExample }: { onExample: () => void }) {
  return (
    <div className="surface pop-in p-6 md:p-8">
      <p className="kicker">Start here</p>
      <h2 className="mt-2 text-2xl font-bold">Your plan will show up as a chat</h2>
      <p className="mt-2 max-w-md text-sm leading-relaxed text-muted">Describe what should happen. Automatia lines the apps up, then asks one thing at a time for anything still missing. This is a preview. Nothing is sent or saved.</p>
      <button type="button" className="btn-ink mt-4" onClick={onExample}>
        Try an invoice example
      </button>
      <div className="mt-5 grid grid-cols-4 gap-2" aria-hidden="true">
        <span className="h-3 rounded-full bg-blue" />
        <span className="h-3 rounded-full bg-green" />
        <span className="h-3 rounded-full bg-coral" />
        <span className="h-3 rounded-full bg-yellow" />
      </div>
    </div>
  );
}

function SummaryBubble({ plan, selected, onOpen }: { plan: Plan | null; selected: string | null; onOpen: (stepId: string) => void }) {
  if (!plan) return null;
  const strip = summaryStrip(plan);
  if (!strip) {
    return (
      <div className={`chat-rise surface p-5 ${BUBBLE}`}>
        <h2 className="text-xl font-bold">{blockedMessage(plan)}</h2>
        <p className="mt-1 text-sm text-muted">Nothing was run.</p>
      </div>
    );
  }
  let actionIndex = 0;
  return (
    <div className={`chat-rise surface p-4 md:p-5 ${BUBBLE}`}>
      <p className="text-lg font-bold">{strip.text}</p>
      <div className="automatia-strip mt-3 flex items-start gap-1 overflow-x-auto pb-1">
        {strip.steps.map((step, index) => {
          const trigger = step.kind === "trigger";
          const tone = ACTION_TONES[actionIndex % ACTION_TONES.length];
          if (!trigger) actionIndex += 1;
          const ready = step.status === "complete";
          const name = step.app?.name?.trim() || "App";
          return (
            <div key={step.step_id} className="flex items-start">
              {index > 0 && <span className="px-0.5 pt-4 text-sm font-bold text-muted" aria-hidden="true">→</span>}
              <button
                type="button"
                className="press flex w-[4.5rem] shrink-0 flex-col items-center gap-1 rounded-2xl p-1"
                aria-pressed={selected === step.step_id}
                aria-label={`${trigger ? "When, " : ""}${name}, ${step.title || "step"}, ${ready ? "ready" : "needs an answer"}`}
                onClick={() => onOpen(step.step_id)}
              >
                <span className={iconClass(trigger, ready, tone)}>
                  <AppIcon name={name} logo={step.app?.logo} />
                </span>
                <span className={`w-full truncate text-center text-[11px] font-semibold ${ready || trigger ? "text-ink" : "text-muted"}`}>{trigger ? "When" : name}</span>
              </button>
            </div>
          );
        })}
      </div>
      {plan && isOffer(plan) && !blocksSteps(plan) && <p className="mt-3 text-sm font-medium">This is a starting point. Use it, or tell me what to change.</p>}
    </div>
  );
}

function iconClass(trigger: boolean, ready: boolean, tone: string): string {
  if (trigger) return "grid size-12 place-items-center rounded-2xl bg-yellow text-ink ring-2 ring-ink";
  if (!ready) return "grid size-12 place-items-center rounded-full bg-panel opacity-80 grayscale ring-1 ring-line";
  return `grid size-12 place-items-center rounded-full ring-2 ring-ink/10 ${tone}`;
}

function TriggerBubble({ plan }: { plan: Plan | null }) {
  if (!plan) return null;
  const line = triggerLine(plan);
  if (!line) return null;
  const strip = summaryStrip(plan)?.steps.find((step) => step.kind === "trigger");
  const name = strip?.app?.name || "App";
  return (
    <div className={`chat-rise block-yellow p-4 md:p-5 ${BUBBLE}`}>
      <div className="flex items-center gap-3">
        <span className="grid size-11 place-items-center rounded-2xl bg-white/80">
          <AppIcon name={name} logo={strip?.app?.logo} />
        </span>
        <p className="kicker">When</p>
      </div>
      <p className="mt-3 text-lg font-bold leading-snug">{line}</p>
    </div>
  );
}

function QuestionBubble({
  question,
  locked,
  plan,
  disabled,
  onAnswer,
}: {
  question: UiQuestion;
  locked: boolean;
  plan: Plan | null;
  disabled: boolean;
  onAnswer: (question: UiQuestion, value: string | number | boolean | Record<string, string | number | boolean>, display: string) => void;
}) {
  if (locked) {
    return <p className={`chat-rise text-sm font-medium text-muted ${BUBBLE}`}>Asked · {question.label}</p>;
  }
  const help = publicHelp(question.help);
  const variables = question.variables.length > 0 ? question.variables : plan ? planVariables(plan) : [];
  return (
    <div data-question-card className={`chat-rise surface p-4 ${BUBBLE}`} onFocus={keepCardVisible}>
      {question.app && <p className="text-sm font-semibold text-muted">{question.app}</p>}
      <h2 className="mt-1 text-xl font-bold">{question.label}</h2>
      {help && <p className="mt-1 text-sm leading-relaxed text-muted">{help}</p>}
      {question.picker_note && <p className="mt-1 text-sm text-muted">You can pick this once {question.app || "the app"} is connected.</p>}
      <QuestionControl question={question} variables={question.kind === "text_with_variables" ? variables : []} disabled={disabled} plan={plan} onAnswer={onAnswer} />
    </div>
  );
}

function QuestionControl({
  question,
  variables,
  disabled,
  plan,
  onAnswer,
}: {
  question: UiQuestion;
  variables: UiVariable[];
  disabled: boolean;
  plan: Plan | null;
  onAnswer: (question: UiQuestion, value: string | number | boolean | Record<string, string | number | boolean>, display: string) => void;
}) {
  const suggestion = plainSuggestion(question);
  if (isObjectQuestion(question)) {
    return <ObjectAnswer question={question} variables={variables} suggestion={suggestion} disabled={disabled} onAnswer={onAnswer} />;
  }
  if (question.kind === "choice") {
    return (
      <div className="mt-3 flex flex-wrap gap-2">
        {question.options.map((option) => (
          <button key={option.value} type="button" className="min-h-11 rounded-full bg-accent-soft px-3 text-sm font-semibold text-accent-dark disabled:opacity-60" disabled={disabled} onClick={() => onAnswer(question, option.value, option.label)}>
            {option.label}
          </button>
        ))}
      </div>
    );
  }
  if (question.kind === "boolean") {
    return <BooleanAnswer disabled={disabled} onCommit={(value) => onAnswer(question, value, value ? "Yes" : "No")} />;
  }
  if (question.kind === "date") {
    return <DateAnswer disabled={disabled} onCommit={(value) => onAnswer(question, value, displayDate(value))} />;
  }
  if (question.kind === "number") {
    return <NumberAnswer disabled={disabled} onCommit={(value) => onAnswer(question, value, String(value))} />;
  }
  return (
    <TextAnswer
      initial={questionPrefill(question)}
      variables={variables}
      suggestion={suggestion}
      disabled={disabled}
      onCommit={(value) => onAnswer(question, value, value)}
      onAccept={() => suggestion && onAnswer(question, suggestion, suggestion)}
    />
  );
}

function TextAnswer({
  initial,
  variables,
  suggestion,
  disabled,
  onCommit,
  onAccept,
}: {
  initial: string;
  variables: UiVariable[];
  suggestion: string;
  disabled: boolean;
  onCommit: (value: string) => void;
  onAccept: () => void;
}) {
  const [value, setValue] = useState(initial);
  const field = useRef<HTMLTextAreaElement>(null);
  const id = useId();
  useEffect(() => setValue(initial), [initial]);
  function insert(token: string) {
    const node = field.current;
    const start = node?.selectionStart ?? value.length;
    const end = node?.selectionEnd ?? value.length;
    const next = insertToken(value, start, end, token);
    setValue(next.value);
    requestAnimationFrame(() => {
      node?.focus();
      node?.setSelectionRange(next.caret, next.caret);
    });
  }
  return (
    <form
      className="mt-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (value.trim()) onCommit(value.trim());
      }}
    >
      <label className="sr-only" htmlFor={id}>
        Your answer
      </label>
      <textarea id={id} ref={field} value={value} rows={2} disabled={disabled} onChange={(event) => setValue(event.target.value)} className="w-full resize-y rounded-2xl border border-line bg-ground px-3 py-2 text-base outline-none focus-visible:border-ink disabled:opacity-60" />
      {variables.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-2 px-0.5">
          {variables.map((variable) => (
            <button key={variable.token} type="button" className="shrink-0 rounded-full bg-accent-soft px-3 py-2 text-xs font-semibold text-accent-dark disabled:opacity-60" disabled={disabled} onClick={() => insert(variable.token)}>
              {variable.label}
            </button>
          ))}
        </div>
      )}
      <div className="mt-2 flex items-center gap-2">
        {suggestion && (
          <button type="button" className="grid size-11 place-items-center rounded-full bg-green text-lg font-bold text-ink disabled:opacity-60" aria-label="Use the suggestion" disabled={disabled} onClick={onAccept}>
            ✓
          </button>
        )}
        <button type="submit" className="btn-ink disabled:opacity-60" disabled={disabled || !value.trim()}>
          Send
        </button>
      </div>
    </form>
  );
}

function DateAnswer({ disabled, onCommit }: { disabled: boolean; onCommit: (value: string) => void }) {
  const [value, setValue] = useState("");
  const id = useId();
  return (
    <form
      className="mt-3 flex flex-col gap-2 sm:flex-row"
      onSubmit={(event) => {
        event.preventDefault();
        if (value) onCommit(value);
      }}
    >
      <label className="sr-only" htmlFor={id}>
        Date
      </label>
      <input id={id} type="date" value={value} disabled={disabled} onChange={(event) => setValue(event.target.value)} className="min-h-11 w-full rounded-full border border-line bg-ground px-4 text-base outline-none focus-visible:border-ink" />
      <button type="submit" className="btn-ink disabled:opacity-60" disabled={disabled || !value}>
        Use this
      </button>
    </form>
  );
}

function NumberAnswer({ disabled, onCommit }: { disabled: boolean; onCommit: (value: number) => void }) {
  const [value, setValue] = useState("");
  const id = useId();
  const parsed = Number(value);
  const ready = value.trim() !== "" && Number.isFinite(parsed);
  return (
    <form
      className="mt-3 flex flex-col gap-2 sm:flex-row"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) onCommit(parsed);
      }}
    >
      <label className="sr-only" htmlFor={id}>
        Number
      </label>
      <input id={id} type="number" inputMode="decimal" value={value} disabled={disabled} onChange={(event) => setValue(event.target.value)} className="min-h-11 w-full rounded-full border border-line bg-ground px-4 text-base outline-none focus-visible:border-ink" />
      <button type="submit" className="btn-ink disabled:opacity-60" disabled={disabled || !ready}>
        Use this
      </button>
    </form>
  );
}

function BooleanAnswer({ disabled, onCommit }: { disabled: boolean; onCommit: (value: boolean) => void }) {
  const [on, setOn] = useState(false);
  return (
    <div className="mt-3 flex items-center gap-3">
      <button type="button" role="switch" aria-checked={on} aria-label={on ? "Yes" : "No"} disabled={disabled} className={`relative h-8 w-14 rounded-full ${on ? "bg-green" : "bg-line"} disabled:opacity-60`} onClick={() => setOn((value) => !value)}>
        <span className={`absolute top-1 size-6 rounded-full bg-white transition-transform ${on ? "translate-x-7" : "translate-x-1"}`} />
      </button>
      <button type="button" className="btn-ink disabled:opacity-60" disabled={disabled} onClick={() => onCommit(on)}>
        Use this
      </button>
    </div>
  );
}

function ActionBubble({ plan, busy, onRun, onCancel }: { plan: Plan; busy: boolean; onRun: () => void; onCancel: () => void }) {
  const card = actionCard(plan);
  const text = card?.text || "Review this plan";
  const risk = card ? riskyNote(plan, card) : null;
  const canTest = buttonEnabled(card, "test_dry_run");
  const canCancel = card ? buttonEnabled(card, "cancel") : true;
  const saveReady = buttonEnabled(card, "save");
  return (
    <div className={`chat-rise rounded-[1.75rem] bg-panel p-4 shadow-[var(--shadow-card)] ring-1 ring-line md:p-5 ${BUBBLE}`}>
      <p className="kicker">Ready to check</p>
      <h2 className="mt-2 text-2xl font-bold">{text}</h2>
      {risk && <p className="mt-2 rounded-2xl bg-gold-soft px-3 py-2 text-sm font-medium text-gold">{risk}</p>}
      <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        <button type="button" className="btn-ink disabled:opacity-50" disabled title={saveReady ? "Saving is coming soon" : "Save stays off until the plan is ready"}>
          Save automation
        </button>
        <button type="button" className="btn-ghost disabled:opacity-50" disabled={busy || !canTest} onClick={onRun}>
          {card?.buttons.find((button) => button.id === "test_dry_run")?.label || "Test run (dry)"}
        </button>
        <button type="button" className="btn-ghost disabled:opacity-50" disabled={busy || !canCancel} onClick={onCancel}>
          {card?.buttons.find((button) => button.id === "cancel")?.label || "Cancel"}
        </button>
      </div>
      {saveReady && <p className="mt-2 text-sm font-medium text-muted">Coming soon. Nothing will be saved yet.</p>}
    </div>
  );
}

function RunReplay({ results }: { results: RunView[] }) {
  const [shown, setShown] = useState(1);
  useEffect(() => setShown(1), [results]);
  useEffect(() => {
    if (shown >= results.length) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const timer = window.setTimeout(() => setShown((count) => count + 1), reduce ? 0 : 700);
    return () => window.clearTimeout(timer);
  }, [shown, results]);
  return (
    <div className={`flex flex-col gap-2 ${BUBBLE}`}>
      <p className="text-sm font-semibold">Sample run. Nothing was sent.</p>
      {results.slice(0, shown).map((result, index) => (
        <div key={result.step_id} className="chat-rise flex items-start gap-3 rounded-3xl bg-panel p-3 ring-1 ring-line" style={{ animationDelay: `${index * 80}ms` }}>
          <span className={`grid size-10 shrink-0 place-items-center rounded-full ${result.ok ? "bg-green" : "bg-coral"}`}>
            <AppIcon name={result.app} logo={result.logo} />
          </span>
          <span>
            <span className="block font-semibold">{result.app}</span>
            <span className="block text-sm text-muted">{result.title}. {result.line}</span>
          </span>
        </div>
      ))}
    </div>
  );
}

function ChangeBubble({ text }: { text: string }) {
  return (
    <div className={`chat-rise rounded-3xl bg-mint-soft px-4 py-3 text-sm font-semibold text-mint ${BUBBLE}`}>
      {text}
    </div>
  );
}

function NoteBubble({ text }: { text: string }) {
  return <p className="chat-rise text-sm font-medium text-muted">{text}</p>;
}

function ErrorBubble({ text }: { text: string }) {
  return (
    <p role="alert" className={`chat-rise rounded-3xl bg-danger-soft px-4 py-3 text-sm font-medium text-danger ${BUBBLE}`}>
      {text}
    </p>
  );
}

function UserBubble({ text, small, plan }: { text: string; small?: boolean; plan: Plan | null }) {
  const parts = small && plan ? answerParts(text, plan) : [{ type: "text" as const, text }];
  return (
    <div className={`chat-rise ml-auto max-w-[min(85%,36rem)] rounded-3xl rounded-br-md px-4 py-2.5 text-sm font-medium leading-relaxed ${small ? "bg-blue text-white" : "bg-ink text-ground"}`}>
      {parts.map((part, index) =>
        part.type === "pill" ? (
          <span key={index} className="mx-0.5 inline-flex items-center rounded-full bg-white/25 px-2 py-0.5 align-baseline text-xs font-semibold">
            {part.label}
          </span>
        ) : (
          <span key={index}>{part.text}</span>
        ),
      )}
    </div>
  );
}

function keepCardVisible(event: { currentTarget: HTMLElement }) {
  const card = event.currentTarget.closest("[data-question-card]");
  const thread = event.currentTarget.closest("[data-automatia-thread]");
  if (!(card instanceof HTMLElement) || !(thread instanceof HTMLElement)) return;
  window.setTimeout(() => {
    const overflow = card.getBoundingClientRect().bottom - thread.getBoundingClientRect().bottom;
    if (overflow > 0) thread.scrollTop += overflow + 12;
  }, 80);
}

function ObjectAnswer({
  question,
  variables,
  suggestion,
  disabled,
  onAnswer,
}: {
  question: UiQuestion;
  variables: UiVariable[];
  suggestion: string;
  disabled: boolean;
  onAnswer: (question: UiQuestion, value: string | number | boolean | Record<string, string | number | boolean>, display: string) => void;
}) {
  if (question.subfields.length > 0) {
    return <SubfieldAnswer question={question} fields={question.subfields} variables={variables} disabled={disabled} onAnswer={onAnswer} />;
  }
  return (
    <TextAnswer
      initial=""
      variables={variables}
      suggestion={suggestion}
      disabled={disabled}
      onCommit={(value) => onAnswer(question, value, value)}
      onAccept={() => suggestion && onAnswer(question, suggestion, suggestion)}
    />
  );
}

function SubfieldAnswer({
  question,
  fields,
  variables,
  disabled,
  onAnswer,
}: {
  question: UiQuestion;
  fields: UiSubfield[];
  variables: UiVariable[];
  disabled: boolean;
  onAnswer: (question: UiQuestion, value: string | number | boolean | Record<string, string | number | boolean>, display: string) => void;
}) {
  return (
    <SubfieldForm
      fields={fields}
      variables={variables}
      disabled={disabled}
      submitLabel="Send"
      onSubmit={(payload, display) => onAnswer(question, payload, display)}
    />
  );
}

function SubfieldForm({
  fields,
  variables,
  disabled,
  submitLabel,
  onSubmit,
}: {
  fields: UiSubfield[];
  variables: UiVariable[];
  disabled: boolean;
  submitLabel: string;
  onSubmit: (payload: Record<string, string>, display: string) => void;
}) {
  const groups = orderedSubfields(fields);
  const [more, setMore] = useState(false);
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(fields.map((field) => [field.field, subfieldSeed(field)])));
  const focus = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const ready = groups.required.every((field) => (values[field.field] ?? "").trim());
  function insert(token: string) {
    const node = focus.current;
    const key = node?.dataset.field;
    if (!key) return;
    const current = values[key] ?? "";
    const start = node.selectionStart ?? current.length;
    const end = node.selectionEnd ?? current.length;
    const next = insertToken(current, start, end, token);
    setValues((prev) => ({ ...prev, [key]: next.value }));
    requestAnimationFrame(() => node.setSelectionRange(next.caret, next.caret));
  }
  function commit(event: FormEvent) {
    event.preventDefault();
    if (!ready) return;
    const payload: Record<string, string> = {};
    const bits: string[] = [];
    for (const field of fields) {
      const text = (values[field.field] ?? "").trim();
      if (!text) continue;
      payload[field.field] = text;
      bits.push(`${field.label} ${text}`);
    }
    onSubmit(payload, bits.join(". "));
  }
  return (
    <form className="mt-3 space-y-3" onSubmit={commit}>
      {groups.required.map((field) => (
        <SubfieldControl key={field.field} field={field} value={values[field.field] ?? ""} variables={variables} disabled={disabled} onFocus={(node) => { focus.current = node; }} onChange={(value) => setValues((prev) => ({ ...prev, [field.field]: value }))} onInsert={insert} />
      ))}
      {groups.extra.length > 0 && (
        <button type="button" className="block min-h-11 text-left text-sm font-semibold text-accent-dark" aria-expanded={more} onClick={() => setMore((value) => !value)}>
          {more ? "Hide extra details" : "More details"}
        </button>
      )}
      {more && groups.extra.map((field) => (
        <SubfieldControl key={field.field} field={field} value={values[field.field] ?? ""} variables={variables} disabled={disabled} onFocus={(node) => { focus.current = node; }} onChange={(value) => setValues((prev) => ({ ...prev, [field.field]: value }))} onInsert={insert} />
      ))}
      <button type="submit" className="btn-ink disabled:opacity-60" disabled={disabled || !ready}>
        {submitLabel}
      </button>
    </form>
  );
}

function SubfieldControl({
  field,
  value,
  variables,
  disabled,
  onFocus,
  onChange,
  onInsert,
}: {
  field: UiSubfield;
  value: string;
  variables: UiVariable[];
  disabled: boolean;
  onFocus: (node: HTMLInputElement | HTMLTextAreaElement) => void;
  onChange: (value: string) => void;
  onInsert: (token: string) => void;
}) {
  const help = publicHelp(field.help);
  const withVariables = field.kind === "text_with_variables";
  return (
    <label className="block text-sm font-semibold">
      {field.label}
      {help && <span className="mt-0.5 block text-xs font-medium leading-relaxed text-muted">{help}</span>}
      {field.kind === "date" ? (
        <input data-field={field.field} type="date" value={value} disabled={disabled} onFocus={(event) => onFocus(event.currentTarget)} onChange={(event) => onChange(event.target.value)} className="mt-1 min-h-11 w-full rounded-full border border-line bg-ground px-4 text-base font-medium outline-none focus-visible:border-ink" />
      ) : field.kind === "number" ? (
        <input data-field={field.field} inputMode="decimal" value={value} disabled={disabled} onFocus={(event) => onFocus(event.currentTarget)} onChange={(event) => onChange(event.target.value)} className="mt-1 min-h-11 w-full rounded-full border border-line bg-ground px-4 text-base font-medium outline-none focus-visible:border-ink" />
      ) : field.kind === "choice" ? (
        <span className="mt-2 flex flex-wrap gap-2">
          {field.options.map((option) => (
            <button key={option.value} type="button" aria-pressed={value === option.value} className={`min-h-11 rounded-full px-3 text-sm font-semibold disabled:opacity-60 ${value === option.value ? "bg-ink text-ground" : "bg-panel ring-1 ring-line"}`} disabled={disabled} onClick={() => onChange(option.value)}>
              {option.label}
            </button>
          ))}
        </span>
      ) : (
        <textarea data-field={field.field} rows={field.kind === "text_with_variables" ? 3 : 2} value={value} disabled={disabled} onFocus={(event) => onFocus(event.currentTarget)} onChange={(event) => onChange(event.target.value)} className="mt-1 w-full resize-y rounded-2xl border border-line bg-ground px-3 py-2 text-base font-medium outline-none focus-visible:border-ink" />
      )}
      {withVariables && variables.length > 0 && (
        <span className="mt-2 flex flex-wrap gap-2">
          {variables.map((variable) => (
            <button key={variable.token} type="button" className="rounded-full bg-accent-soft px-3 py-2 text-xs font-semibold text-accent-dark disabled:opacity-60" disabled={disabled} onClick={() => onInsert(variable.token)}>
              {variable.label}
            </button>
          ))}
        </span>
      )}
    </label>
  );
}

function TypingBubble({ kind, elapsed, waking }: { kind: LoadKind; elapsed: number; waking: boolean }) {
  const note = kind === "run" ? "Trying the steps with sample data. Nothing will be sent." : kind === "update" ? "Updating the plan." : planningLine(elapsed, waking);
  return (
    <div className="flex items-center gap-3" role="status">
      <span className="flex h-10 items-center gap-1 rounded-full bg-panel px-3 ring-1 ring-line" aria-hidden="true">
        <i className="typing-dot size-1.5 rounded-full bg-ink" />
        <i className="typing-dot size-1.5 rounded-full bg-ink [animation-delay:150ms]" />
        <i className="typing-dot size-1.5 rounded-full bg-ink [animation-delay:300ms]" />
      </span>
      <span className="text-sm text-muted">
        {note}
        {kind === "plan" ? ` ${elapsed}s · usually 10–20 seconds.` : ""}
      </span>
    </div>
  );
}

function StepSheet({
  plan,
  stepId,
  swap,
  disabled,
  onClose,
  onOptional,
}: {
  plan: Plan;
  stepId: string;
  swap: SwapProps;
  disabled: boolean;
  onClose: () => void;
  onOptional: (stepId: string, field: string, value: string | number | boolean | Record<string, string | number | boolean>) => void;
}) {
  const detail = stepDetail(plan, stepId);
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    panelRef.current?.focus();
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  if (!detail) return null;
  const openSwap = swap.stepId === stepId;
  const variables = planVariables(plan);
  return (
    <div className="fixed inset-0 z-50">
      <button type="button" aria-label="Dismiss details" className="absolute inset-0 bg-ink/40" onClick={onClose} />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={detail.title}
        tabIndex={-1}
        className="absolute inset-x-0 bottom-0 max-h-[min(78dvh,38rem)] overflow-y-auto rounded-t-3xl bg-panel p-4 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-[var(--shadow-card)] outline-none md:inset-auto md:left-1/2 md:top-1/2 md:max-h-[min(80dvh,40rem)] md:w-[min(32rem,calc(100%-2rem))] md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-3xl md:p-5"
      >
        <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-line md:hidden" aria-hidden="true" />
        <div className="flex items-start gap-3">
          <span className={`grid size-12 shrink-0 place-items-center ${detail.trigger ? "rounded-2xl bg-yellow ring-2 ring-ink" : "rounded-full bg-ground ring-1 ring-line"}`}>
            <AppIcon name={detail.app} logo={detail.logo} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-muted">{detail.trigger ? "When" : detail.app}</p>
            <h2 className="text-xl font-bold leading-tight">{detail.title}</h2>
          </div>
          <button type="button" className="btn-ghost min-h-11 px-3" onClick={onClose}>
            Close
          </button>
        </div>
        <p className="mt-3 text-sm leading-relaxed">{detail.line}</p>
        {detail.filled.length > 0 && (
          <ul className="mt-3 space-y-2">
            {detail.filled.map((item) => (
              <li key={item.label} className="rounded-2xl bg-ground px-3 py-2 text-sm">
                <span className="block font-semibold">{item.label}</span>
                <span className="mt-0.5 block break-words text-muted">{item.value}</span>
              </li>
            ))}
          </ul>
        )}
        {detail.optional.length > 0 && (
          <details className="mt-4 rounded-2xl bg-ground p-3">
            <summary className="min-h-11 cursor-pointer text-sm font-semibold">More options</summary>
            <div className="mt-3 space-y-4">
              {detail.optional.map((field) => (
                <OptionalField key={field.field} field={field} variables={variables} disabled={disabled} onCommit={(value) => onOptional(stepId, field.field, value)} />
              ))}
            </div>
          </details>
        )}
        {detail.canSwap && (
          <div className="mt-4">
            <button type="button" className="btn-ghost" aria-expanded={openSwap} onClick={() => swap.onOpen(stepId)}>
              {openSwap ? "Close swap" : "Swap"}
            </button>
            {openSwap && <SwapListPanel swap={swap} disabled={disabled} />}
          </div>
        )}
      </div>
    </div>
  );
}

function OptionalField({ field, variables, disabled, onCommit }: { field: UiOptionalField; variables: UiVariable[]; disabled: boolean; onCommit: (value: string | number | boolean | Record<string, string>) => void }) {
  const help = publicHelp(field.help);
  const initial = optionalInitial(field);
  if (field.kind === "object" && field.subfields.length > 0) {
    return (
      <div>
        <p className="text-sm font-semibold">{field.label}</p>
        {help && <p className="mt-0.5 text-xs leading-relaxed text-muted">{help}</p>}
        <SubfieldForm fields={field.subfields} variables={variables} disabled={disabled} submitLabel="Use this" onSubmit={(payload) => onCommit(payload)} />
      </div>
    );
  }
  return (
    <div>
      <p className="text-sm font-semibold">{field.label}</p>
      {help && <p className="mt-0.5 text-xs leading-relaxed text-muted">{help}</p>}
      {field.kind === "text" || field.kind === "text_with_variables" ? (
        <OptionalText kind="text" initial={typeof initial === "string" && !/^\{+\s*(?:trigger|s\d+)\.[A-Za-z0-9_]+\s*\}+$/.test(initial) ? initial : ""} preserved={typeof initial === "string" && /^\{+\s*(?:trigger|s\d+)\.[A-Za-z0-9_]+\s*\}+$/.test(initial) ? initial : ""} variables={field.kind === "text_with_variables" ? variables : []} disabled={disabled} onCommit={onCommit} />
      ) : field.kind === "choice" ? (
        <div className="mt-2 flex flex-wrap gap-2">
          {field.options.map((option) => {
            const selected = initial === option.value;
            return (
              <button key={option.value} type="button" aria-pressed={selected} className={`min-h-11 rounded-full px-3 text-sm font-semibold disabled:opacity-60 ${selected ? "bg-ink text-ground" : "bg-panel ring-1 ring-line"}`} disabled={disabled} onClick={() => onCommit(option.value)}>
                {option.label}
              </button>
            );
          })}
        </div>
      ) : field.kind === "boolean" ? (
        <OptionalBoolean initial={initial === true} disabled={disabled} onCommit={onCommit} />
      ) : field.kind === "date" ? (
        <OptionalText kind="date" initial={typeof initial === "string" ? initial : ""} disabled={disabled} onCommit={onCommit} />
      ) : field.kind === "number" ? (
        <OptionalText kind="number" initial={typeof initial === "string" ? initial : ""} disabled={disabled} onCommit={(value) => onCommit(Number(value))} />
      ) : null}
    </div>
  );
}

function OptionalBoolean({ initial, disabled, onCommit }: { initial: boolean; disabled: boolean; onCommit: (value: boolean) => void }) {
  const [on, setOn] = useState(initial);
  useEffect(() => setOn(initial), [initial]);
  return (
    <div className="mt-2 flex items-center gap-3">
      <button type="button" role="switch" aria-checked={on} disabled={disabled} className={`relative h-8 w-14 rounded-full ${on ? "bg-green" : "bg-line"} disabled:opacity-60`} onClick={() => setOn((value) => !value)}>
        <span className={`absolute top-1 size-6 rounded-full bg-white ${on ? "translate-x-7" : "translate-x-1"}`} />
      </button>
      <button type="button" className="btn-ghost disabled:opacity-60" disabled={disabled} onClick={() => onCommit(on)}>
        Use this
      </button>
    </div>
  );
}

function OptionalText({
  kind,
  initial,
  preserved = "",
  variables = [],
  disabled,
  onCommit,
}: {
  kind: "text" | "date" | "number";
  initial: string;
  preserved?: string;
  variables?: UiVariable[];
  disabled: boolean;
  onCommit: (value: string) => void;
}) {
  const [value, setValue] = useState(initial);
  useEffect(() => setValue(initial), [initial]);
  const ready = kind === "number" ? value.trim() !== "" && Number.isFinite(Number(value)) : value.trim() !== "";
  return (
    <form
      className="mt-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) onCommit(kind === "text" ? value.trim() : value);
      }}
    >
      {preserved && !value.trim() && <p className="mb-2 text-sm text-muted">Using a value from an earlier step.</p>}
      {kind === "text" ? (
        <textarea value={value} rows={2} disabled={disabled} onChange={(event) => setValue(event.target.value)} className="w-full resize-y rounded-2xl border border-line bg-panel px-3 py-2 text-base outline-none focus-visible:border-ink" />
      ) : (
        <input type={kind === "date" ? "date" : "number"} inputMode={kind === "number" ? "decimal" : undefined} value={value} disabled={disabled} onChange={(event) => setValue(event.target.value)} className="min-h-11 w-full rounded-full border border-line bg-panel px-4 text-base outline-none focus-visible:border-ink" />
      )}
      {variables.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-2">
          {variables.slice(0, 8).map((variable) => (
            <button key={variable.token} type="button" className="shrink-0 rounded-full bg-accent-soft px-3 py-2 text-xs font-semibold text-accent-dark" disabled={disabled} onClick={() => setValue((current) => `${current}${current && !current.endsWith(" ") ? " " : ""}${variable.token}`)}>
              {variable.label}
            </button>
          ))}
        </div>
      )}
      <button type="submit" className="btn-ghost mt-2 disabled:opacity-60" disabled={disabled || !ready}>
        Use this
      </button>
    </form>
  );
}

function SwapListPanel({ swap, disabled }: { swap: SwapProps; disabled: boolean }) {
  const searchId = useId();
  const hits = [...(swap.list?.alternatives ?? []), ...(swap.list?.search ?? [])];
  return (
    <div className="mt-3 rounded-2xl bg-ground p-3">
      <p className="text-sm font-semibold">Other actions for this step</p>
      {swap.busy && <p className="mt-2 text-sm text-muted">Looking those up…</p>}
      {swap.error && <p className="mt-2 text-sm font-medium text-danger">{swap.error}</p>}
      {!swap.busy && swap.list && hits.length === 0 && <p className="mt-2 text-sm text-muted">No other actions are lined up. Search for one.</p>}
      <ul className="mt-2">
        {hits.map((hit) => (
          <SwapChoice key={hit.tool} hit={hit} disabled={disabled || swap.busy} onChoose={() => swap.onChoose(hit.tool)} />
        ))}
      </ul>
      <form onSubmit={swap.onSearch} className="mt-3 flex flex-col gap-2 sm:flex-row">
        <label className="sr-only" htmlFor={searchId}>
          Search for another action
        </label>
        <input id={searchId} value={swap.query} onChange={(event) => swap.onQuery(event.target.value)} maxLength={500} placeholder="Search for another action" className="min-h-11 w-full rounded-full border border-line bg-panel px-4 text-base outline-none focus-visible:border-ink" />
        <button type="submit" className="btn-ink disabled:opacity-60" disabled={swap.busy || !swap.query.trim()}>
          Search
        </button>
      </form>
    </div>
  );
}

function SwapChoice({ hit, disabled, onChoose }: { hit: SwapHit; disabled: boolean; onChoose: () => void }) {
  const name = hit.app?.name || "App";
  return (
    <li>
      <button type="button" className="press flex min-h-11 w-full items-center gap-3 rounded-xl px-2 py-1.5 text-left hover:bg-panel disabled:opacity-60" disabled={disabled} onClick={onChoose}>
        <AppIcon name={name} small />
        <span className="min-w-0">
          <span className="block truncate font-semibold">{hit.title}</span>
          <span className="block truncate text-xs text-muted">{name}</span>
        </span>
      </button>
    </li>
  );
}

function HealthPill({ health }: { health: Health }) {
  if (health === "unknown") return <p className="skeleton h-8 w-48 rounded-full" />;
  const down = health === "down";
  const waking = health === "waking";
  const label = down ? "The planner could not be reached" : waking ? "Planner is waking up · preview only" : "Planner is ready · preview only";
  return (
    <p className="inline-flex min-h-8 items-center gap-2 rounded-full bg-panel px-3 text-sm font-semibold ring-1 ring-line">
      <span className={`size-2.5 rounded-full ${down ? "bg-coral" : waking ? "bg-yellow" : "bg-green"}`} aria-hidden="true" />
      {label}
    </p>
  );
}

function AppIcon({ name, logo, small = false }: { name: string; logo?: string | null; small?: boolean }) {
  const fallback = toolkitLogo(name, 64);
  const src = logo || fallback;
  const [failed, setFailed] = useState(false);
  const size = small ? "size-8" : "size-9";
  if (!src || failed) {
    return <span className={`grid ${size} place-items-center rounded-xl bg-white text-sm font-bold text-ink`}>{name.trim().charAt(0).toUpperCase() || "?"}</span>;
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt="" width={36} height={36} className={`${size} rounded-xl bg-white object-contain p-1`} onError={() => setFailed(true)} />
  );
}

function ArrowUpIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" fill="none">
      <path d="M9 14.25V4.25M9 4.25 4.25 9M9 4.25 13.75 9" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
