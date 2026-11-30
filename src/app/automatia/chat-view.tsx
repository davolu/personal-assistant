"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { SUPPORTED_TOOLKITS, toolkitComposioSlug, toolkitLogo } from "@/lib/toolkits";
import { emptyPickerLine, failureNext, stepFlow, stepHeadline, stepReady } from "@/lib/automatia-guide";
import { planConnect } from "@/lib/connect-flow";
import { approvalRowsFromPlan, askForField, confirmLine, contentChip, idFromLink, isEnumField, isIdField, isSelfField, namedLogin } from "@/lib/automatia-live";
import {
  actionCard,
  answerParts,
  blocksSteps,
  chatFrames,
  connectLine,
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
  questionLine,
  questionToolkit,
  signedOutLine,
  stepDetail,
  subfieldSeed,
  optionalInitial,
  planVariables,
  plainSuggestion,
  planningLine,
  publicHelp,
  questionPrefill,
  riskyNote,
  unavailableLine,
  wantsPicker,
  type AppConnection,
  type AppSuggestion,
  type ChatContext,
  type ChatLogEntry,
  type FieldAsk,
  type ComposerPart,
  type Plan,
  type PlanApp,
  type RunView,
  type SwapHit,
  type SwapList,
  type UiOptionalField,
  type UiQuestion,
  type UiSubfield,
  type UiVariable,
} from "@/lib/automatia";

const BUBBLE = "w-full min-w-0 max-w-xl";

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
  onRemove?: (index: number) => void;
  onAdd?: (index: number, text: string) => void;
  onPreview?: () => void;
  onSave?: () => void;
};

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
  context,
  onDraft,
  onSend,
  onAnswer,
  onOptional,
  onReview,
  onRun,
  onCloseReview,
  onCancel,
  onReset,
  onExample,
  onAcceptOffer,
  onCancelOffer,
  onConnect,
  onPickNeed,
  onSecret,
  onGap,
  onFix,
  onAgain,
  onUtilityMode,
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
  context?: ChatContext;
  onDraft: (value: string) => void;
  onSend: (text: string, apps: string[]) => void;
  onAnswer: (question: UiQuestion, value: string | number | boolean | Record<string, string | number | boolean>, display: string, silent?: boolean) => void;
  onOptional: (stepId: string, field: string, value: string | number | boolean | Record<string, string | number | boolean>) => void;
  onReview: () => void;
  onRun: (approvedIds: string[]) => void;
  onCloseReview: () => void;
  onCancel: () => void;
  onReset: () => void;
  onExample: () => void;
  onAcceptOffer: () => void;
  onCancelOffer: () => void;
  onConnect: (app: PlanApp) => void;
  onPickNeed?: (id: string, slug: string, name: string) => void;
  onSecret: (app: PlanApp, values: Record<string, string>) => void;
  onGap: (value: string, display: string) => void;
  onFix: (value: string, display: string) => void;
  onAgain: () => void;
  onUtilityMode?: (stepId: string, mode: string) => void;
}) {
  const [openStep, setOpenStep] = useState<string | null>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const frames = chatFrames(log, plan, loading, context);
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
  }, [frames.length, loading, plan?.session_id, frames.reduce((total, frame) => total + (frame.type === "assistant" ? frame.text.length : 0), 0)]);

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
          <h1 className={`${log.length > 0 ? "text-xl md:text-3xl" : "text-3xl md:text-5xl"} max-w-xl text-balance font-bold`}>
            {log.length > 0 ? "Automatia" : "What should happen?"}
          </h1>
          {session && (
            <button type="button" className="btn-ghost min-h-11" onClick={onReset}>
              New chat
            </button>
          )}
        </div>
        {log.length === 0 && <p className="mt-2 max-w-xl text-muted">Say it in a sentence. I'll ask before anything runs.</p>}
        {health === "down" && log.length === 0 && <p className="mt-3 text-sm font-medium text-danger">I can't reach the assistant right now. Try again in a moment.</p>}
      </header>

      <div ref={threadRef} data-automatia-thread className="automatia-thread mt-4 flex min-h-0 flex-1 flex-col gap-3 overflow-x-hidden overflow-y-auto overscroll-contain px-0.5 pb-3 md:mt-5" aria-live="polite">
        {frames.length === 0 && <EmptyState onExample={onExample} />}
        {frames.map((frame, index) => {
          if (frame.type === "user") return <UserBubble key={`user-${index}`} text={frame.text} small={frame.small} plan={plan} />;
          if (frame.type === "assistant") {
            return (
              <div key={`assistant-${index}`} className={`flex flex-col gap-2 ${BUBBLE}`}>
                <Speech text={frame.text} caret={Boolean(context?.streaming) && frame.text.length > 0 && index === frames.findIndex((item) => item.type === "assistant")} dots={Boolean(context?.thinking) && frame.text.length === 0 && index === frames.findIndex((item) => item.type === "assistant")} />
                {index === frames.findIndex((item) => item.type === "assistant") && plan && plan.steps.length > 0 && (
                  <button type="button" className="self-start text-sm font-semibold text-accent-dark" onClick={() => setOpenStep(plan.steps[0]?.id || null)}>
                    Details
                  </button>
                )}
                {context?.showRun && index === frames.reduce((found, item, itemIndex) => (item.type === "assistant" ? itemIndex : found), -1) && plan && (
                  <button type="button" className="btn-ink self-start disabled:opacity-60" disabled={loading} onClick={() => onRun(approvalRowsFromPlan(plan).filter((row) => row.changes).map((row) => row.id))}>
                    Run
                  </button>
                )}
                {plan && isOffer(plan) && !blocksSteps(plan) && index === frames.findIndex((item) => item.type === "assistant") && (
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className="btn-ink disabled:opacity-60" disabled={loading || offerBusy} onClick={onAcceptOffer}>
                      Use this
                    </button>
                    <button type="button" className="btn-ghost disabled:opacity-60" disabled={loading || offerBusy} onClick={onCancelOffer}>
                      Cancel
                    </button>
                  </div>
                )}
              </div>
            );
          }
          if (frame.type === "choices") {
            return (
              <div key={frame.key} data-choice-cards className="flex flex-col gap-2">
                <ChoiceCards needs={frame.needs} disabled={loading} onPick={(id, slug, name) => onPickNeed?.(id, slug, name)} onConnect={onConnect} />
              </div>
            );
          }
          if (frame.type === "connect") {
            return <ConnectBubble key={`connect-${frame.slug}`} app={{ slug: frame.slug, name: frame.name, logo: frame.logo ?? null }} status={frame.status} fields={frame.fields} alternatives={frame.alternatives} disabled={loading} onConnect={onConnect} onSecret={onSecret} />;
          }
          if (frame.type === "question") {
            return <QuestionBubble key={frame.key} question={frame.question} plan={plan} disabled={loading || frame.locked} onAnswer={onAnswer} onReconnect={onConnect} />;
          }
          if (frame.type === "change") return <ChangeBubble key={`change-${index}`} text={frame.text} />;
          if (frame.type === "error") return <ErrorBubble key={`error-${index}`} text={frame.text} />;
          if (frame.type === "note") return <NoteBubble key={`note-${index}`} text={frame.text} />;
          if (frame.type === "progress") return <ProgressBubble key={`progress-${index}`} text={frame.text} status={frame.status} items={frame.items} link={frame.link} onRetry={frame.status === "failed" ? onAgain : undefined} />;
          if ((frame.type === "action" || frame.type === "approve") && plan) {
            return <ConfirmBubble key="confirm" plan={plan} text={context?.confirmText} busy={loading || offerBusy} blocked={context?.runBlock} onRun={onRun} onCancel={frame.type === "approve" ? onCloseReview : onCancel} onUtilityMode={onUtilityMode} />;
          }
          if (frame.type === "gap") return <AskBubble key={`gap-${frame.ask.stepId}-${frame.ask.field}`} ask={frame.ask} plan={plan} disabled={loading} onAnswer={onGap} />;
          if (frame.type === "fix") return <AskBubble key={`fix-${frame.ask.stepId}-${frame.ask.field}`} ask={frame.ask} plan={plan} disabled={loading} onAnswer={onFix} prompt={frame.ask.label} />;
          if (frame.type === "followup") {
            return (
              <div key="followup" className="flex flex-wrap gap-2">
                <button type="button" className="min-h-11 rounded-full bg-yellow px-3 text-sm font-semibold text-ink" onClick={onAgain}>Run again</button>
                <button type="button" className="min-h-11 rounded-full bg-panel px-3 text-sm font-semibold ring-1 ring-line" onClick={onReset}>New chat</button>
                <button type="button" className="min-h-11 rounded-full bg-panel px-3 text-sm font-semibold ring-1 ring-line" onClick={() => swap.onSave?.()}>Save as automation</button>
              </div>
            );
          }
          if (frame.type === "run") return <RunReplay key={`run-${index}`} results={frame.results} />;
          if (frame.type === "typing") return <TypingBubble key="typing" kind={loadKind} elapsed={elapsed} waking={waking} />;
          return null;
        })}
        {plan && !context?.streaming && !context?.thinking && <PlanBoard plan={plan} highlighted={context?.highlighted} disabled={loading} onChange={(stepId) => { setOpenStep(stepId); swap.onOpen(stepId); }} onRemove={(index) => swap.onRemove?.(index)} onAdd={(index, text) => swap.onAdd?.(index, text)} onPreview={() => swap.onPreview?.()} onConnect={onConnect} connections={context?.connections} />}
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
  const seen = new Set<string>();
  return SUPPORTED_TOOLKITS.flatMap((name) => {
    const slug = toolkitComposioSlug(name);
    if (seen.has(slug)) return [];
    seen.add(slug);
    return [{ name, slug, logo: logos.get(slug) ?? toolkitLogo(name, 64) }];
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
            <li key={`${app.slug}-${index}`} role="presentation">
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
    <div className="pop-in px-1 py-4">
      <p className="max-w-md text-base font-medium leading-relaxed">Tell me what should happen. I'll ask one thing at a time.</p>
      <button type="button" className="btn-ink mt-4" onClick={onExample}>
        Try an invoice example
      </button>
      <div className="mt-5 grid max-w-xs grid-cols-4 gap-2" aria-hidden="true">
        <span className="h-3 rounded-full bg-blue" />
        <span className="h-3 rounded-full bg-green" />
        <span className="h-3 rounded-full bg-coral" />
        <span className="h-3 rounded-full bg-yellow" />
      </div>
    </div>
  );
}

function Speech({ text, caret, dots }: { text: string; caret?: boolean; dots?: boolean }) {
  return (
    <p className={`chat-rise rounded-3xl rounded-bl-md bg-panel px-4 py-3 text-sm font-medium leading-relaxed shadow-[var(--shadow-card)] ring-1 ring-line ${BUBBLE}`}>
      {dots && !text ? (
        <span className="inline-flex items-center gap-1" role="status" aria-label="Typing">
          <i className="typing-dot size-1.5 rounded-full bg-ink" />
          <i className="typing-dot size-1.5 rounded-full bg-ink [animation-delay:150ms]" />
          <i className="typing-dot size-1.5 rounded-full bg-ink [animation-delay:300ms]" />
        </span>
      ) : (
        text
      )}
      {caret ? <span className="typing-caret" aria-hidden="true" /> : null}
    </p>
  );
}

function ConnectBubble({
  app,
  status,
  fields,
  alternatives,
  disabled,
  onConnect,
  onSecret,
}: {
  app: PlanApp;
  status: "needed" | "unavailable" | "pending" | "signedout" | "connected" | "secret";
  fields?: { name: string; label: string }[];
  alternatives?: { slug: string; name: string }[];
  disabled: boolean;
  onConnect: (app: PlanApp) => void;
  onSecret: (app: PlanApp, values: Record<string, string>) => void;
}) {
  if (status === "secret") return <SecretConnect app={app} fields={fields ?? []} disabled={disabled} onSecret={onSecret} />;
  const text = status === "unavailable" ? unavailableLine(app.name) : status === "signedout" ? signedOutLine(app.name) : status === "pending" ? `Opening ${app.name} so you can connect it.` : connectLine(app.name);
  return (
    <div data-connect-app={app.slug} className={`chat-rise flex flex-col gap-2 ${BUBBLE}`}>
      <Speech text={text} />
      {status === "signedout" && (
        <a className="inline-flex min-h-11 items-center gap-2 self-start rounded-full bg-ink px-3 text-sm font-semibold text-ground" href="/signin?next=/automatia">
          <AppIcon name={app.name} logo={app.logo} small />
          Sign in
        </a>
      )}
      {status === "unavailable" && alternatives && alternatives.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {alternatives.map((item) => (
            <button key={item.slug} type="button" className="min-h-11 rounded-full bg-yellow px-3 text-sm font-semibold text-ink disabled:opacity-60" disabled={disabled} onClick={() => onConnect({ slug: item.slug, name: item.name, logo: null })}>
              {item.name}
            </button>
          ))}
        </div>
      )}
      {status !== "unavailable" && status !== "signedout" && (
        <button type="button" className="inline-flex min-h-11 items-center gap-2 self-start rounded-full bg-ink px-3 text-sm font-semibold text-ground disabled:opacity-60" disabled={disabled || status === "pending"} onClick={() => onConnect(app)}>
          <AppIcon name={app.name} logo={app.logo} small />
          {status === "pending" ? "Connecting…" : `Connect ${app.name}`}
        </button>
      )}
    </div>
  );
}

function SecretConnect({ app, fields, disabled, onSecret }: { app: PlanApp; fields: { name: string; label: string }[]; disabled: boolean; onSecret: (app: PlanApp, values: Record<string, string>) => void }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const ready = fields.every((field) => values[field.name]?.trim());
  return (
    <form
      data-connect-app={app.slug}
      className={`chat-rise flex flex-col gap-2 ${BUBBLE}`}
      onSubmit={(event) => {
        event.preventDefault();
        if (!ready) return;
        onSecret(app, values);
        setValues({});
      }}
    >
      <Speech text={fields.length > 1 ? `Paste the details for ${app.name}.` : `Paste your ${app.name} API key.`} />
      {fields.map((field) => (
        <input
          key={field.name}
          type="password"
          autoComplete="off"
          aria-label={field.label}
          placeholder={field.label}
          value={values[field.name] ?? ""}
          disabled={disabled}
          onChange={(event) => setValues((current) => ({ ...current, [field.name]: event.target.value }))}
          className="min-h-11 w-full rounded-full border border-line bg-panel px-4 text-base outline-none focus-visible:border-ink"
        />
      ))}
      <button type="submit" className="inline-flex min-h-11 items-center gap-2 self-start rounded-full bg-ink px-3 text-sm font-semibold text-ground disabled:opacity-60" disabled={disabled || !ready}>
        <AppIcon name={app.name} logo={app.logo} small />
        Connect {app.name}
      </button>
    </form>
  );
}

function QuestionBubble({
  question,
  plan,
  disabled,
  onAnswer,
  onReconnect,
}: {
  question: UiQuestion;
  plan: Plan | null;
  disabled: boolean;
  onAnswer: (question: UiQuestion, value: string | number | boolean | Record<string, string | number | boolean>, display: string, silent?: boolean) => void;
  onReconnect?: (app: PlanApp) => void;
}) {
  if (isSelfField(question.field, `${question.help ?? ""} ${question.label}`) && !isObjectQuestion(question)) {
    return <SelfQuestion question={question} plan={plan} disabled={disabled} onAnswer={onAnswer} />;
  }
  const help = publicHelp(question.help);
  const variables = question.variables.length > 0 ? question.variables : plan ? planVariables(plan) : [];
  const object = isObjectQuestion(question);
  return (
    <div data-question-card className={`chat-rise flex flex-col gap-2 ${BUBBLE}`} onFocus={keepCardVisible}>
      {!object && <Speech text={questionLine(question)} />}
      {help && !object && <p className="px-1 text-sm leading-relaxed text-muted">{help}</p>}
      <QuestionControl question={question} variables={question.kind === "text_with_variables" || object ? variables : []} disabled={disabled} plan={plan} onAnswer={onAnswer} onReconnect={onReconnect} />
    </div>
  );
}

function QuestionControl({
  question,
  variables,
  disabled,
  plan,
  onAnswer,
  onReconnect,
}: {
  question: UiQuestion;
  variables: UiVariable[];
  disabled: boolean;
  plan: Plan | null;
  onAnswer: (question: UiQuestion, value: string | number | boolean | Record<string, string | number | boolean>, display: string) => void;
  onReconnect?: (app: PlanApp) => void;
}) {
  const suggestion = plainSuggestion(question) || contentChip(plan?.request ?? "", question.field);
  if (isObjectQuestion(question)) {
    return <ObjectAnswer question={question} variables={variables} suggestion={suggestion} disabled={disabled} plan={plan} onAnswer={onAnswer} />;
  }
  if (question.kind === "choice") {
    return (
      <div className="mt-3 flex flex-wrap gap-2">
        {question.options.map((option) => (
          <button key={option.value} type="button" className="min-h-11 rounded-full bg-yellow px-3 text-sm font-semibold text-ink disabled:opacity-60" disabled={disabled} onClick={() => onAnswer(question, option.value, option.label)}>
            {option.label}
          </button>
        ))}
      </div>
    );
  }
  if (question.kind === "boolean") {
    return (
      <div className="flex flex-wrap gap-2">
        {["Yes", "No"].map((label) => (
          <button key={label} type="button" className="min-h-11 rounded-full bg-yellow px-3 text-sm font-semibold text-ink disabled:opacity-60" disabled={disabled} onClick={() => onAnswer(question, label === "Yes", label)}>
            {label}
          </button>
        ))}
      </div>
    );
  }
  if (question.kind === "date") {
    return <DateAnswer disabled={disabled} onCommit={(value) => onAnswer(question, value, displayDate(value))} />;
  }
  if (question.kind === "number") {
    return <NumberAnswer disabled={disabled} onCommit={(value) => onAnswer(question, value, String(value))} />;
  }
  const toolkit = plan ? questionToolkit(plan, question) : null;
  if (question.options.length > 0) {
    return (
      <div className="mt-3 flex flex-wrap gap-2">
        {question.options.map((option) => (
          <button key={option.value} type="button" className="min-h-11 rounded-full bg-yellow px-3 text-sm font-semibold text-ink disabled:opacity-60" disabled={disabled} onClick={() => onAnswer(question, option.value, option.label)}>
            {option.label}
          </button>
        ))}
      </div>
    );
  }
  if (isEnumField(question.field) && toolkit) {
    return <EnumAnswer question={question} toolkit={toolkit} plan={plan} disabled={disabled} onAnswer={onAnswer} />;
  }
  if (toolkit && wantsPicker(question)) {
    return (
      <PickAnswer
        question={question}
        toolkit={toolkit}
        variables={variables}
        suggestion={suggestion}
        disabled={disabled}
        onAnswer={onAnswer}
        onReconnect={onReconnect}
      />
    );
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
      <div className="mt-2 flex flex-wrap gap-2">
        {suggestion && (
          <button type="button" className="min-h-11 rounded-full bg-yellow px-3 text-sm font-semibold text-ink disabled:opacity-60" disabled={disabled} onClick={onAccept}>
            {suggestion}
          </button>
        )}
        {variables.map((variable) => (
          <button key={variable.token} type="button" className="min-h-11 rounded-full bg-yellow px-3 text-sm font-semibold text-ink disabled:opacity-60" disabled={disabled} onClick={() => onCommit(variable.token)}>
            {variable.label}
          </button>
        ))}
      </div>
      <textarea id={id} ref={field} value={value} rows={2} disabled={disabled} onChange={(event) => setValue(event.target.value)} placeholder="Or type it" className="mt-2 w-full resize-y rounded-2xl border border-line bg-ground px-3 py-2 text-base outline-none focus-visible:border-ink disabled:opacity-60" />
      <button type="submit" className="btn-ink mt-2 disabled:opacity-60" disabled={disabled || !value.trim()}>
        Send
      </button>
    </form>
  );
}

function DateAnswer({ disabled, onCommit }: { disabled: boolean; onCommit: (value: string) => void }) {
  const [value, setValue] = useState("");
  const [open, setOpen] = useState(false);
  const id = useId();
  const today = new Date();
  const chips = [
    { label: "Today", value: isoDate(today) },
    { label: "Tomorrow", value: isoDate(new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1)) },
    { label: "Next week", value: isoDate(new Date(today.getFullYear(), today.getMonth(), today.getDate() + 7)) },
  ];
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        {chips.map((chip) => (
          <button key={chip.label} type="button" className="min-h-11 rounded-full bg-yellow px-3 text-sm font-semibold text-ink disabled:opacity-60" disabled={disabled} onClick={() => onCommit(chip.value)}>
            {chip.label}
          </button>
        ))}
        <button type="button" className="min-h-11 rounded-full bg-panel px-3 text-sm font-semibold ring-1 ring-line" disabled={disabled} onClick={() => setOpen((current) => !current)}>
          Pick a date
        </button>
      </div>
      {open && (
        <form className="flex flex-col gap-2 sm:flex-row" onSubmit={(event) => { event.preventDefault(); if (value) onCommit(value); }}>
          <label className="sr-only" htmlFor={id}>Date</label>
          <input id={id} type="date" value={value} disabled={disabled} onChange={(event) => setValue(event.target.value)} className="min-h-11 w-full rounded-full border border-line bg-ground px-4 text-base outline-none focus-visible:border-ink" />
          <button type="submit" className="btn-ink disabled:opacity-60" disabled={disabled || !value}>Use this</button>
        </form>
      )}
    </div>
  );
}

function isoDate(date: Date): string {
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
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

function ChoiceCards({ needs, disabled, onPick, onConnect }: { needs: NonNullable<ChatContext["needs"]>; disabled: boolean; onPick: (id: string, slug: string, name: string) => void; onConnect: (app: PlanApp) => void }) {
  return (
    <div className="chat-card-in flex flex-col gap-3">
      {needs.map((need) => (
        <div key={need.id} className="rounded-3xl bg-panel p-3 ring-1 ring-line">
          <p className="text-sm font-semibold">{need.text}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {need.apps.map((app) => {
              const chosen = need.picked === app.slug || app.connected === true;
              return (
                <button key={app.slug} type="button" aria-pressed={chosen} data-choice={app.slug} className={`min-h-11 rounded-2xl px-3 text-sm font-semibold ${chosen ? "bg-ink text-ground" : "bg-yellow text-ink"} disabled:opacity-60`} disabled={disabled || chosen} onClick={() => {
                  if (app.signedOut && !app.connected) {
                    const next = planConnect({ signedOut: true, status: 401, slug: app.slug }).signIn;
                    if (next) window.location.assign(next);
                    return;
                  }
                  if (app.connected) onPick(need.id, app.slug, app.name);
                  else onConnect({ slug: app.slug, name: app.name, logo: null });
                }}>
                  {app.name}
                  {app.connected ? " ✓ Connected" : chosen ? " ✓" : app.signedOut ? " · Sign in" : " · Connect"}
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

function ConfirmBubble({ plan, text, busy, blocked, onRun, onCancel, onUtilityMode }: { plan: Plan; text?: string; busy: boolean; blocked?: string; onRun: (approvedIds: string[]) => void; onCancel: () => void; onUtilityMode?: (stepId: string, mode: string) => void }) {
  const ids = approvalRowsFromPlan(plan).filter((row) => row.changes).map((row) => row.id);
  const line = text?.trim() || confirmFromPlan(plan);
  const summary = plan.steps.find((step) => step.tool === "UTILITY_SUMMARISE");
  const mode = summary ? String(summary.args.mode?.value ?? "extractive") : "";
  return (
    <div data-approve className={`chat-rise flex flex-col gap-2 ${BUBBLE}`}>
      <Speech text={blocked || line} />
      {summary && onUtilityMode ? (
        <div className="flex flex-wrap gap-2">
          <button type="button" className={`min-h-11 rounded-2xl px-3 text-sm font-semibold ${mode !== "abstractive" ? "bg-ink text-ground" : "bg-panel text-ink ring-1 ring-line"}`} aria-pressed={mode !== "abstractive"} onClick={() => onUtilityMode(summary.id, "extractive")}>Keep their words</button>
          <button type="button" className={`min-h-11 rounded-2xl px-3 text-sm font-semibold ${mode === "abstractive" ? "bg-ink text-ground" : "bg-panel text-ink ring-1 ring-line"}`} aria-pressed={mode === "abstractive"} onClick={() => onUtilityMode(summary.id, "abstractive")}>Say it freshly</button>
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-ink disabled:opacity-50" disabled={busy || Boolean(blocked)} onClick={() => onRun(ids)}>
          Approve & run
        </button>
        <button type="button" className="btn-ghost disabled:opacity-50" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function confirmFromPlan(plan: Plan): string {
  return confirmLine(
    plan.steps.map((step) => ({
      appName: step.app?.name?.trim() || "that app",
      title: step.title?.trim() || "do this",
      tool: step.tool,
      values: Object.entries(step.args).flatMap(([field, arg]) => {
        const display = typeof arg.value === "string" ? arg.value : typeof arg.value === "number" ? String(arg.value) : "";
        return display ? [{ field, display }] : [];
      }),
    })),
    false,
  );
}

function SelfQuestion({
  question,
  plan,
  disabled,
  onAnswer,
}: {
  question: UiQuestion;
  plan: Plan | null;
  disabled: boolean;
  onAnswer: (question: UiQuestion, value: string | number | boolean | Record<string, string | number | boolean>, display: string, silent?: boolean) => void;
}) {
  const toolkit = plan ? questionToolkit(plan, question) : null;
  const step = plan?.steps.find((item) => item.id === question.step_id);
  const line = askForField(question.field, toolkit?.name || question.app || "that app", question.help ?? "", step?.title ?? "");
  const [phase, setPhase] = useState<"lookup" | "choose" | "fallback">("lookup");
  const [options, setOptions] = useState<{ id: string; label: string }[]>([]);
  const sent = useRef(false);
  const answerRef = useRef(onAnswer);
  const questionRef = useRef(question);
  answerRef.current = onAnswer;
  questionRef.current = question;
  const toolkitSlug = toolkit?.slug ?? "";
  const toolkitName = toolkit?.name ?? "";
  const login = namedLogin(plan?.request ?? "");
  useEffect(() => {
    if (!login || sent.current) return;
    sent.current = true;
    answerRef.current(questionRef.current, login, login, true);
  }, [login]);
  useEffect(() => {
    const current = questionRef.current;
    if (!toolkitSlug) {
      setPhase("fallback");
      return;
    }
    let stop = false;
    void fetch("/api/automatia/options", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ toolkit: toolkitSlug, name: toolkitName, field: current.field, label: line, help: current.help, request: plan?.request ?? "", required: question.required !== false }),
    })
      .then(async (response) => (response.ok ? response.json() : { mode: "type" }))
      .then((data: { mode?: string; value?: string; label?: string; options?: { id?: string; label?: string }[] }) => {
        if (stop || sent.current) return;
        if (data.mode === "fill" && typeof data.value === "string" && data.value && typeof data.label === "string") {
          sent.current = true;
          answerRef.current(questionRef.current, data.value, data.label, true);
          return;
        }
        const choices = (data.options ?? []).flatMap((option) => (option.id && option.label ? [{ id: option.id, label: option.label }] : []));
        if (data.mode === "pick" && choices.length > 1) {
          setOptions(choices);
          setPhase("choose");
          return;
        }
        setPhase("fallback");
      })
      .catch(() => {
        if (!stop) setPhase("fallback");
      });
    return () => {
      stop = true;
    };
  }, [line, plan?.request, question.required, toolkitName, toolkitSlug]);
  if (login) return null;
  if (phase === "choose") {
    return (
      <div data-question-card className={`chat-rise flex flex-col gap-2 ${BUBBLE}`}>
        <Speech text={line} />
        <div className="flex flex-wrap gap-2">
          {options.map((option) => (
            <button key={option.id} type="button" className="min-h-11 rounded-full bg-yellow px-3 text-sm font-semibold text-ink disabled:opacity-60" disabled={disabled} onClick={() => onAnswer(question, option.id, option.label)}>
              {option.label}
            </button>
          ))}
        </div>
      </div>
    );
  }
  if (phase === "fallback") {
    const variables = question.variables.length > 0 ? question.variables : plan ? planVariables(plan) : [];
    return (
      <div data-question-card className={`chat-rise flex flex-col gap-2 ${BUBBLE}`}>
        <Speech text={line} />
        <QuestionControl question={question} variables={wantsPicker(question) ? [] : variables} disabled={disabled} plan={plan} onAnswer={onAnswer} />
      </div>
    );
  }
  return (
    <div data-question-card className={`chat-rise flex flex-col gap-2 ${BUBBLE}`}>
      <Speech text="Looking up your account…" />
    </div>
  );
}

function AskBubble({ ask, plan, disabled, prompt, onAnswer }: { ask: FieldAsk; plan: Plan | null; disabled: boolean; prompt?: string; onAnswer: (value: string, display: string) => void }) {
  const question: UiQuestion = {
    type: "question",
    id: `${ask.stepId}.${ask.field}`,
    step_id: ask.stepId,
    field: ask.field,
    kind: ask.pick ? "text" : "text",
    label: prompt || ask.label,
    app: ask.appName,
    options: [],
    variables: plan ? planVariables(plan) : [],
    subfields: [],
    active: true,
  };
  const toolkit = { slug: ask.appSlug, name: ask.appName, logo: ask.logo };
  return (
    <div data-question-card className={`chat-rise flex flex-col gap-2 ${BUBBLE}`}>
      <Speech text={prompt || ask.label} />
      {ask.options && ask.options.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {ask.options.map((option) => (
            <button key={option.id} type="button" className="min-h-11 rounded-full bg-yellow px-3 text-sm font-semibold text-ink disabled:opacity-60" disabled={disabled} onClick={() => onAnswer(option.id, option.label)}>
              {option.label}
            </button>
          ))}
        </div>
      ) : ask.pick ? (
        <PickAnswer question={question} toolkit={toolkit} variables={[]} suggestion="" disabled={disabled} onAnswer={(_question, value, display) => onAnswer(typeof value === "string" ? value : display, display)} />
      ) : (
        <TextAnswer initial="" variables={question.variables} suggestion="" disabled={disabled} onCommit={(value) => onAnswer(value, value)} onAccept={() => undefined} />
      )}
    </div>
  );
}

function ProgressBubble({ text, status, items, link, onRetry }: { text: string; status: "running" | "done" | "failed"; items?: { title: string; subtitle: string }[]; link?: string | null; onRetry?: () => void }) {
  if (status === "failed" && !(items && items.length)) return <ErrorBubble text={text} onRetry={onRetry} />;
  return (
    <div className={`flex flex-col gap-2 ${BUBBLE}`}>
      <Speech text={text} />
      {items?.map((item) => (
        <div key={`${item.title}-${item.subtitle}`} className="rounded-2xl bg-panel px-3 py-2 ring-1 ring-line">
          <p className="font-semibold">{item.title}</p>
          {item.subtitle && <p className="text-sm text-muted">{item.subtitle}</p>}
        </div>
      ))}
      {link && (
        <a className="self-start text-sm font-semibold text-accent-dark" href={link} target="_blank" rel="noreferrer">
          Open it
        </a>
      )}
    </div>
  );
}

function PickAnswer({
  question,
  toolkit,
  variables,
  suggestion,
  disabled,
  onAnswer,
  onReconnect,
}: {
  question: UiQuestion;
  toolkit: PlanApp;
  variables: UiVariable[];
  suggestion: string;
  disabled: boolean;
  onAnswer: (question: UiQuestion, value: string | number | boolean | Record<string, string | number | boolean>, display: string) => void;
  onReconnect?: (app: PlanApp) => void;
}) {
  const [mode, setMode] = useState<"loading" | "pick" | "link">("loading");
  const [options, setOptions] = useState<{ id: string; label: string }[]>([]);
  const [createLabel, setCreateLabel] = useState("");
  const [query, setQuery] = useState("");
  const answered = useRef(false);
  const answerRef = useRef(onAnswer);
  answerRef.current = onAnswer;
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void fetch("/api/automatia/options", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ toolkit: toolkit.slug, name: toolkit.name, field: question.field, label: question.label, help: question.help, query, request: suggestion }),
        signal: controller.signal,
      })
        .then(async (response) => (response.ok ? response.json() : null) as Promise<{ mode?: string; value?: string; label?: string; createLabel?: string; options?: { id?: unknown; label?: unknown }[] } | null>)
        .then((data) => {
          if (answered.current) return;
          if (data?.mode === "fill" && data.value) {
            answered.current = true;
            answerRef.current(question, data.value, data.label || data.value);
            return;
          }
          const items = Array.isArray(data?.options)
            ? data.options.flatMap((item) => (typeof item.id === "string" && typeof item.label === "string" && item.id && item.label ? [{ id: item.id, label: item.label }] : []))
            : [];
          setCreateLabel(typeof data?.createLabel === "string" ? data.createLabel : "");
          setOptions(items);
          setMode(items.length > 0 ? "pick" : "link");
        })
        .catch((error: unknown) => {
          if (error instanceof DOMException && error.name === "AbortError") return;
          setMode("link");
        });
    }, query ? 250 : 0);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [query, question, suggestion, toolkit.name, toolkit.slug]);
  if (mode === "link") {
    return (
      <div className="flex flex-col gap-2">
        <p className="px-1 text-sm text-muted">{emptyPickerLine(toolkit.name, question.field)}</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="min-h-11 rounded-full bg-yellow px-3 text-sm font-semibold text-ink" disabled={disabled} onClick={() => onReconnect?.(toolkit)}>
            Reconnect
          </button>
          <button type="button" className="min-h-11 rounded-full bg-panel px-3 text-sm font-semibold ring-1 ring-line" disabled={disabled} onClick={() => onReconnect?.(toolkit)}>
            Share
          </button>
        </div>
      <PasteLink
        disabled={disabled}
        createLabel={createLabel}
        onCreate={() => {
          void fetch("/api/automatia/options", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ action: "create", toolkit: toolkit.slug, name: toolkit.name, field: question.field, label: question.label, request: suggestion }),
          })
            .then(async (response) => (response.ok ? response.json() : null) as Promise<{ value?: string; label?: string } | null>)
            .then((data) => {
              if (data?.value) onAnswer(question, data.value, data.label || data.value);
              else setCreateLabel("");
            })
            .catch(() => undefined);
        }}
        onCommit={(value) => onAnswer(question, idFromLink(value) || value, value)}
      />
      </div>
    );
  }
  const needle = query.trim().toLowerCase();
  const shown = options.filter((option) => !needle || option.label.toLowerCase().includes(needle)).slice(0, 8);
  return (
    <div data-picker className="flex flex-col gap-2">
      {mode === "loading" && <p className="px-1 text-sm text-muted">Looking through your {toolkit.name}…</p>}
      {mode === "pick" && (
        <>
          <label className="sr-only" htmlFor={`pick-${question.id}`}>
            Search {question.label}
          </label>
          <input id={`pick-${question.id}`} value={query} disabled={disabled} onChange={(event) => setQuery(event.target.value)} placeholder="Search" className="min-h-11 w-full rounded-full border border-line bg-panel px-4 text-base outline-none focus-visible:border-ink" />
          <div className="flex flex-wrap gap-2">
            {shown.map((option) => (
              <button key={option.id} type="button" className="min-h-11 max-w-full truncate rounded-full bg-yellow px-3 text-sm font-semibold text-ink disabled:opacity-60" disabled={disabled} onClick={() => onAnswer(question, option.id, option.label)}>
                {option.label}
              </button>
            ))}
          </div>
          {createLabel && (
            <button
              type="button"
              className="min-h-11 rounded-full bg-yellow px-3 text-sm font-semibold text-ink disabled:opacity-60"
              disabled={disabled}
              onClick={() => {
                void fetch("/api/automatia/options", {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({ action: "create", toolkit: toolkit.slug, name: toolkit.name, field: question.field, label: question.label, request: suggestion }),
                })
                  .then(async (response) => (response.ok ? response.json() : null) as Promise<{ value?: string; label?: string } | null>)
                  .then((data) => {
                    if (data?.value) onAnswer(question, data.value, data.label || data.value);
                    else setCreateLabel("");
                  })
                  .catch(() => setCreateLabel(""));
              }}
            >
              {createLabel}
            </button>
          )}
          {shown.length === 0 && <p className="px-1 text-sm text-muted">Nothing matches.</p>}
          <PasteLink disabled={disabled} onCommit={(value) => onAnswer(question, idFromLink(value) || value, value)} />
        </>
      )}
    </div>
  );
}

function PasteLink({ disabled, createLabel, onCreate, onCommit }: { disabled: boolean; createLabel?: string; onCreate?: () => void; onCommit: (value: string) => void }) {
  const [value, setValue] = useState("");
  const id = useId();
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (value.trim()) onCommit(value.trim());
      }}
    >
      {createLabel && onCreate && (
        <button type="button" className="min-h-11 self-start rounded-full bg-yellow px-3 text-sm font-semibold text-ink disabled:opacity-60" disabled={disabled} onClick={onCreate}>
          {createLabel}
        </button>
      )}
      <label className="sr-only" htmlFor={id}>
        Paste a link
      </label>
      <input id={id} value={value} disabled={disabled} onChange={(event) => setValue(event.target.value)} placeholder="Paste a link" className="min-h-11 w-full rounded-full border border-line bg-panel px-4 text-base outline-none focus-visible:border-ink" />
    </form>
  );
}

function EnumAnswer({
  question,
  toolkit,
  plan,
  disabled,
  onAnswer,
}: {
  question: UiQuestion;
  toolkit: PlanApp;
  plan: Plan | null;
  disabled: boolean;
  onAnswer: (question: UiQuestion, value: string | number | boolean | Record<string, string | number | boolean>, display: string) => void;
}) {
  const [options, setOptions] = useState<string[]>([]);
  const sent = useRef(false);
  const tool = plan?.steps.find((step) => step.id === question.step_id)?.tool ?? "";
  useEffect(() => {
    let stop = false;
    void fetch("/api/automatia/options", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ toolkit: toolkit.slug, name: toolkit.name, field: question.field, label: question.label, tool, required: question.required !== false }),
    })
      .then(async (response) => (response.ok ? response.json() : null) as Promise<{ mode?: string; value?: string; label?: string; options?: { id?: string; label?: string }[] } | null>)
      .then((data) => {
        if (stop || sent.current) return;
        if (data?.mode === "fill" && data.value) {
          sent.current = true;
          onAnswer(question, data.value, data.label || data.value);
          return;
        }
        setOptions((data?.options ?? []).flatMap((option) => (option.label ? [option.label] : [])));
      })
      .catch(() => undefined);
    return () => {
      stop = true;
    };
  }, [onAnswer, question, tool, toolkit.name, toolkit.slug]);
  if (sent.current || options.length === 0) return null;
  return (
    <div className="mt-3 flex flex-wrap gap-2">
      {options.map((option) => (
        <button key={option} type="button" className="min-h-11 rounded-full bg-yellow px-3 text-sm font-semibold text-ink disabled:opacity-60" disabled={disabled} onClick={() => onAnswer(question, option, option)}>
          {option}
        </button>
      ))}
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
      <p className="sr-only">Run update</p>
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

function ErrorBubble({ text, onRetry }: { text: string; onRetry?: () => void }) {
  return (
    <div className={`chat-rise flex flex-col gap-2 ${BUBBLE}`}>
      <p role="alert" className="rounded-3xl bg-danger-soft px-4 py-3 text-sm font-medium text-danger">
        {text}
      </p>
      {onRetry && (
        <button type="button" className="min-h-11 self-start rounded-full bg-yellow px-3 text-sm font-semibold text-ink" onClick={onRetry}>
          {failureNext(text)}
        </button>
      )}
    </div>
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
  plan,
  onAnswer,
}: {
  question: UiQuestion;
  variables: UiVariable[];
  suggestion: string;
  disabled: boolean;
  plan: Plan | null;
  onAnswer: (question: UiQuestion, value: string | number | boolean | Record<string, string | number | boolean>, display: string) => void;
}) {
  if (question.subfields.length > 0) {
    return <SubfieldAnswer question={question} fields={question.subfields} variables={variables} disabled={disabled} toolkit={plan ? questionToolkit(plan, question) : null} onAnswer={onAnswer} />;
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
  toolkit,
  onAnswer,
}: {
  question: UiQuestion;
  fields: UiSubfield[];
  variables: UiVariable[];
  disabled: boolean;
  toolkit: PlanApp | null;
  onAnswer: (question: UiQuestion, value: string | number | boolean | Record<string, string | number | boolean>, display: string) => void;
}) {
  const groups = orderedSubfields(fields);
  const [index, setIndex] = useState(0);
  const [values, setValues] = useState<Record<string, string>>({});
  const [extraField, setExtraField] = useState<string | null>(null);
  const [finishedRequired, setFinishedRequired] = useState(groups.required.length === 0);
  const current = extraField ? groups.extra.find((field) => field.field === extraField) ?? null : finishedRequired ? null : groups.required[index] ?? null;
  function finish(next: Record<string, string>) {
    const payload: Record<string, string> = {};
    const bits: string[] = [];
    for (const field of fields) {
      const text = (next[field.field] ?? "").trim();
      if (!text) continue;
      payload[field.field] = text;
      bits.push(text);
    }
    if (Object.keys(payload).length === 0) return;
    onAnswer(question, payload, bits.join(". "));
  }
  function store(field: UiSubfield, value: string) {
    const next = { ...values, [field.field]: value };
    setValues(next);
    if (extraField) {
      setExtraField(null);
      return;
    }
    if (index + 1 < groups.required.length) {
      setIndex(index + 1);
      return;
    }
    setFinishedRequired(true);
    if (groups.extra.length === 0) finish(next);
  }
  if (!current && finishedRequired) {
    const remaining = groups.extra.filter((field) => !(values[field.field] ?? "").trim());
    return (
      <div className="flex flex-col gap-2">
        <Speech text="Anything else?" />
        <div className="flex flex-wrap gap-2">
          {remaining.map((field) => (
            <button key={field.field} type="button" className="min-h-11 rounded-full bg-yellow px-3 text-sm font-semibold text-ink disabled:opacity-60" disabled={disabled} onClick={() => setExtraField(field.field)}>
              {field.label}
            </button>
          ))}
          <button type="button" className="btn-ink disabled:opacity-60" disabled={disabled} onClick={() => finish(values)}>
            That's enough
          </button>
        </div>
      </div>
    );
  }
  if (!current) return null;
  return (
    <div className="flex flex-col gap-2">
      <Speech text={questionLine({ ...question, label: current.label })} />
      <SingleField field={current} variables={variables} disabled={disabled} toolkit={toolkit} onCommit={(value) => store(current, value)} />
    </div>
  );
}

function SingleField({ field, variables, disabled, toolkit, onCommit }: { field: UiSubfield; variables: UiVariable[]; disabled: boolean; toolkit: PlanApp | null; onCommit: (value: string) => void }) {
  if (field.kind === "choice") {
    return (
      <div className="flex flex-wrap gap-2">
        {field.options.map((option) => (
          <button key={option.value} type="button" className="min-h-11 rounded-full bg-yellow px-3 text-sm font-semibold text-ink disabled:opacity-60" disabled={disabled} onClick={() => onCommit(option.value)}>
            {option.label}
          </button>
        ))}
      </div>
    );
  }
  if (field.kind === "boolean") {
    return (
      <div className="flex flex-wrap gap-2">
        <button type="button" className="min-h-11 rounded-full bg-yellow px-3 text-sm font-semibold text-ink disabled:opacity-60" disabled={disabled} onClick={() => onCommit("Yes")}>Yes</button>
        <button type="button" className="min-h-11 rounded-full bg-yellow px-3 text-sm font-semibold text-ink disabled:opacity-60" disabled={disabled} onClick={() => onCommit("No")}>No</button>
      </div>
    );
  }
  if (toolkit && isIdField(field.field, field.label, field.help)) {
    return <FieldPicker field={field} toolkit={toolkit} disabled={disabled} onCommit={onCommit} />;
  }
  if (field.kind === "date" || field.kind === "number") {
    return <ShortValue kind={field.kind === "date" ? "date" : "number"} disabled={disabled} onCommit={onCommit} />;
  }
  return <TextAnswer initial={subfieldSeed(field)} variables={field.kind === "text_with_variables" ? variables : []} suggestion="" disabled={disabled} onCommit={onCommit} onAccept={() => undefined} />;
}

function ShortValue({ kind, disabled, onCommit }: { kind: "date" | "number"; disabled: boolean; onCommit: (value: string) => void }) {
  const [value, setValue] = useState("");
  const ready = kind === "number" ? value.trim() !== "" && Number.isFinite(Number(value)) : Boolean(value);
  return (
    <form className="flex flex-col gap-2 sm:flex-row" onSubmit={(event) => { event.preventDefault(); if (ready) onCommit(value); }}>
      <input type={kind === "date" ? "date" : "number"} inputMode={kind === "number" ? "decimal" : undefined} value={value} disabled={disabled} onChange={(event) => setValue(event.target.value)} className="min-h-11 w-full rounded-full border border-line bg-panel px-4 text-base outline-none focus-visible:border-ink" />
      <button type="submit" className="btn-ink disabled:opacity-60" disabled={disabled || !ready}>Use this</button>
    </form>
  );
}

function FieldPicker({ field, toolkit, disabled, onCommit }: { field: UiSubfield; toolkit: PlanApp; disabled: boolean; onCommit: (value: string) => void }) {
  const question: UiQuestion = { type: "question", id: field.field, step_id: "field", field: field.field, kind: "text", label: field.label, help: field.help ?? null, options: field.options, variables: [], subfields: [], active: true };
  return (
    <PickAnswer
      question={question}
      toolkit={toolkit}
      variables={[]}
      suggestion=""
      disabled={disabled}
      onAnswer={(_question, value, display) => onCommit(typeof value === "string" ? value : display)}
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
  const note = kind === "run" ? "Working through the steps…" : kind === "update" ? "One moment." : planningLine(elapsed, waking);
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

function PlanBoard({ plan, highlighted, disabled, connections, onChange, onRemove, onAdd, onPreview, onConnect }: { plan: Plan; highlighted?: string[]; disabled: boolean; connections?: AppConnection[]; onChange: (stepId: string) => void; onRemove: (index: number) => void; onAdd: (index: number, text: string) => void; onPreview: () => void; onConnect: (app: PlanApp) => void }) {
  const [draft, setDraft] = useState<{ index: number; text: string } | null>(null);
  const ready = plan.steps.every((step) => stepReady(step, plan.request ?? "", connections ?? []));
  return (
    <section className="chat-card-in flex flex-col gap-2" aria-label="Plan">
      {plan.steps.map((step, index) => {
        const flow = stepFlow(step, plan.request ?? "", index, plan.steps);
        const linked = stepLink(step, connections);
        return (
          <article key={step.id} className={`rounded-3xl bg-panel p-3 ring-1 ${highlighted?.includes(step.id) ? "ring-yellow" : "ring-line"}`}>
            <div className="flex items-start gap-3">
              <span className="grid size-10 shrink-0 place-items-center rounded-full bg-ground ring-1 ring-line">
                <AppIcon name={step.app?.name || "Step"} logo={null} />
              </span>
              <div className="min-w-0 flex-1">
                <h2 className="text-sm font-bold leading-snug">{stepHeadline(step, plan.request ?? "", index, plan.steps)}</h2>
                <p className="mt-1 text-xs text-muted">In: {flow.input}. Out: {flow.output}.</p>
              </div>
            </div>
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" className="btn-ghost" disabled={disabled} onClick={() => onChange(step.id)}>Change</button>
              <button type="button" className="btn-ghost" disabled={disabled} onClick={() => onRemove(index)}>Remove</button>
              <button type="button" className="btn-ghost" disabled={disabled} onClick={() => setDraft({ index, text: "" })}>Add after</button>
              {linked && linked.status !== "connected" ? (
                <button type="button" className="min-h-11 rounded-2xl bg-yellow px-3 text-sm font-semibold text-ink" disabled={disabled} onClick={() => onConnect({ slug: step.app?.slug || "", name: step.app?.name || "App", logo: null })}>{step.app?.name} · Connect</button>
              ) : null}
            </div>
            {draft?.index === index ? (
              <form className="mt-2 flex gap-2" onSubmit={(event) => { event.preventDefault(); if (draft.text.trim()) onAdd(index, draft.text.trim()); setDraft(null); }}>
                <input value={draft.text} onChange={(event) => setDraft({ index, text: event.target.value })} className="min-h-11 flex-1 rounded-full border border-line bg-ground px-3 text-sm outline-none" placeholder="What should this step do?" />
                <button type="submit" className="btn-ink" disabled={disabled || !draft.text.trim()}>Add</button>
              </form>
            ) : null}
          </article>
        );
      })}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-ghost" disabled={disabled} onClick={onPreview}>Preview</button>
        {!ready ? <p className="self-center text-xs text-muted">Run waits until every step is ready.</p> : null}
      </div>
    </section>
  );
}

function stepLink(step: Plan["steps"][number], connections: AppConnection[] | undefined): AppConnection | undefined {
  if (!step.app?.slug || step.app.slug === "utility") return undefined;
  return connections?.find((item) => item.slug === step.app?.slug || item.name === step.app?.name);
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
