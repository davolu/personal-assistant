"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { toolkitLogo } from "@/lib/toolkits";
import { readableError } from "@/lib/readable-error";
import {
  activeQuestion,
  appName,
  approvalLabel,
  asPlan,
  asSwapList,
  blocksSteps,
  blockedMessage,
  changeMessage,
  connectorLabel,
  dependencyIds,
  formatArgValue,
  isFilledIn,
  isOffer,
  paramLabel,
  planNote,
  planningLine,
  prefersSuggest,
  publicPlannerError,
  runViews,
  sessionExpired,
  stepTitle,
  type ChatLogEntry,
  type Plan,
  type Step,
  type SwapHit,
  type SwapList,
  type UiQuestion,
} from "@/lib/automatia";
import { ChatView, ViewToggle, type Health, type LoadKind } from "./chat-view";

const EXAMPLE = "Whenever a new email arrives in Gmail with an invoice attached, save the details as a new row in Google Sheets, create a task in Asana to review it, add a card to Trello for the finance team, post a message to the #finance channel on Slack, and create an event in Google Calendar to pay it on Friday.";
const TONES = ["block-blue", "block-green", "block-coral", "block-yellow"] as const;
const PLAN_WAIT_MS = 140_000;
const SWAP_WAIT_MS = 70_000;

type Phase =
  | { name: "idle" }
  | { name: "loading"; started: number }
  | { name: "error"; message: string }
  | { name: "ready"; plan: Plan; request: string; editing: boolean; notice: string };

type CallResult = { ok: boolean; status: number; data: unknown };

export function AutomatiaClient() {
  const [mode, setMode] = useState<"chat" | "cards">("chat");
  const [text, setText] = useState("");
  const [draft, setDraft] = useState("");
  const [log, setLog] = useState<ChatLogEntry[]>([]);
  const [phase, setPhase] = useState<Phase>({ name: "idle" });
  const [elapsed, setElapsed] = useState(0);
  const [waitKind, setWaitKind] = useState<LoadKind | null>(null);
  const [busyStarted, setBusyStarted] = useState(0);
  const [health, setHealth] = useState<Health>("unknown");
  const [swapFor, setSwapFor] = useState<string | null>(null);
  const [swapList, setSwapList] = useState<SwapList | null>(null);
  const [swapQuery, setSwapQuery] = useState("");
  const [swapBusy, setSwapBusy] = useState(false);
  const [swapError, setSwapError] = useState("");
  const [actionBusy, setActionBusy] = useState(false);
  const [addText, setAddText] = useState("");
  const resultRef = useRef<HTMLDivElement>(null);
  const requestRef = useRef("");
  const generation = useRef(0);
  const seq = useRef(0);

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/automatia", { signal: controller.signal })
      .then(async (res) => {
        const data = (await res.json().catch(() => null)) as { ready?: boolean } | null;
        if (!res.ok || !data) setHealth("down");
        else setHealth(data.ready ? "ready" : "waking");
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "AbortError") return;
        setHealth("down");
      });
    return () => controller.abort();
  }, []);

  const waiting = phase.name === "loading" || actionBusy;
  const startedAt = phase.name === "loading" ? phase.started : busyStarted;
  useEffect(() => {
    if (!waiting) return;
    const tick = () => setElapsed(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [waiting, startedAt]);

  useEffect(() => {
    if (phase.name !== "ready" && phase.name !== "error") return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    resultRef.current?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "nearest" });
  }, [phase]);

  const busy = phase.name === "loading" || actionBusy;
  const plan = phase.name === "ready" ? phase.plan : null;
  const request = phase.name === "ready" ? phase.request : requestRef.current;

  function nextId(prefix: string) {
    seq.current += 1;
    return `${prefix}-${seq.current}`;
  }

  function withPlan(entries: ChatLogEntry[], next: Plan): ChatLogEntry[] {
    let updated = entries;
    const change = changeMessage(next);
    if (change && !updated.some((entry) => entry.type === "change" && entry.text === change)) {
      updated = [...updated, { id: nextId("change"), type: "change", text: change }];
    }
    const active = activeQuestion(next);
    const open = active ? updated.some((entry) => entry.type === "question" && entry.question.id === active.id && (entry.state ?? "open") !== "answered") : false;
    if (active && !open) updated = [...updated, { id: nextId("q"), type: "question", question: active, state: "open" }];
    return updated;
  }

  function markAnswered(entries: ChatLogEntry[], questionId: string): ChatLogEntry[] {
    const next = [...entries];
    for (let index = next.length - 1; index >= 0; index -= 1) {
      const entry = next[index];
      if (entry?.type === "question" && entry.question.id === questionId && (entry.state ?? "open") !== "answered") {
        next[index] = { ...entry, state: "answered" };
        break;
      }
    }
    return next;
  }

  function pushNote(kind: "error" | "note", message: string) {
    setLog((entries) => [...entries, { id: nextId(kind), type: kind, text: message }]);
  }

  function adoptPlan(next: Plan, requestText: string, editing = false, notice = "") {
    setSwapFor(null);
    setPhase({ name: "ready", plan: next, request: requestText, editing, notice });
    setLog((entries) => withPlan(entries, next));
  }

  async function startPlan(raw: string, apps: string[] = []) {
    const next = raw.trim();
    if (!next || busy) return;
    const token = ++generation.current;
    requestRef.current = next;
    setSwapFor(null);
    setSwapBusy(false);
    setWaitKind("plan");
    setLog([{ id: nextId("user"), type: "user", text: next }]);
    setPhase({ name: "loading", started: Date.now() });
    const action = prefersSuggest(next) ? "suggest" : "plan";
    const payload: Record<string, unknown> = { action, text: next };
    if (action === "plan" && apps.length) payload.apps = apps;
    const result = await call(payload, PLAN_WAIT_MS);
    if (generation.current !== token) return;
    setWaitKind(null);
    if (!result.ok) {
      const message = publicPlannerError(result.data, "The planner could not build that. Try again.");
      pushNote("error", message);
      setPhase({ name: "error", message });
      return;
    }
    const parsed = asPlan(result.data);
    if (!parsed) {
      const message = "The planner returned something unexpected. Try again.";
      pushNote("error", message);
      setPhase({ name: "error", message });
      return;
    }
    adoptPlan(parsed, next);
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    await startPlan(text);
  }

  async function sendChat(raw: string, apps: string[] = []) {
    const next = raw.trim();
    if (!next || busy) return;
    if (!plan?.session_id) {
      setDraft("");
      setText(next);
      await startPlan(next, apps);
      return;
    }
    if (next.length > 500) {
      pushNote("error", "Keep the change under 500 characters.");
      return;
    }
    const token = ++generation.current;
    const requestText = request;
    setDraft("");
    setLog((entries) => [...entries, { id: nextId("user"), type: "user", text: next }]);
    setActionBusy(true);
    setBusyStarted(Date.now());
    setWaitKind("update");
    const result = await call({ action: "edit", session_id: plan.session_id, text: next }, PLAN_WAIT_MS);
    if (generation.current !== token) {
      setActionBusy(false);
      setWaitKind(null);
      return;
    }
    setActionBusy(false);
    setWaitKind(null);
    if (!result.ok) {
      if (sessionExpired(result.status, result.data)) {
        expireSession(plan);
        return;
      }
      pushNote("error", publicPlannerError(result.data, "Could not change the plan. Try again."));
      return;
    }
    const parsed = asPlan(result.data);
    if (!parsed) {
      pushNote("error", "The planner returned something unexpected. Try again.");
      return;
    }
    adoptPlan(parsed, requestText);
  }

  async function submitAnswer(question: UiQuestion, value: string | number | boolean | Record<string, string | number | boolean>, display: string) {
    if (!plan?.session_id || busy) return;
    const token = ++generation.current;
    const requestText = request;
    const shown = typeof value === "string" ? value : display;
    setLog((entries) => [...markAnswered(entries, question.id), { id: nextId("user"), type: "user", text: shown, small: true }]);
    setActionBusy(true);
    setBusyStarted(Date.now());
    setWaitKind("update");
    const result = await call({ action: "answer", session_id: plan.session_id, step_id: question.step_id, field: question.field, value }, PLAN_WAIT_MS);
    if (generation.current !== token) {
      setActionBusy(false);
      setWaitKind(null);
      return;
    }
    finishMutation(result, plan, requestText, "Could not save that answer. Try again.", question);
  }

  async function submitOptional(stepId: string, field: string, value: string | number | boolean | Record<string, string | number | boolean>) {
    if (!plan?.session_id || busy) return;
    const token = ++generation.current;
    const requestText = request;
    setActionBusy(true);
    setBusyStarted(Date.now());
    setWaitKind("update");
    const result = await call({ action: "optional", session_id: plan.session_id, step_id: stepId, field, value }, PLAN_WAIT_MS);
    if (generation.current !== token) {
      setActionBusy(false);
      setWaitKind(null);
      return;
    }
    finishMutation(result, plan, requestText, "Could not update that option. Try again.");
  }

  function finishMutation(result: CallResult, current: Plan, requestText: string, fallback: string, reask?: UiQuestion) {
    setActionBusy(false);
    setWaitKind(null);
    if (!result.ok) {
      if (sessionExpired(result.status, result.data)) {
        expireSession(current);
        return;
      }
      const message = publicPlannerError(result.data, fallback);
      setLog((entries) => {
        const withError = [...entries, { id: nextId("error"), type: "error" as const, text: message }];
        if (!reask) return withError;
        return [...withError, { id: nextId("q"), type: "question" as const, question: reask, state: "open" as const }];
      });
      return;
    }
    const parsed = asPlan(result.data);
    if (!parsed) {
      pushNote("error", "The planner returned something unexpected. Try again.");
      return;
    }
    adoptPlan(parsed, requestText);
  }

  async function testRun() {
    if (!plan?.session_id || busy) return;
    const token = ++generation.current;
    const requestText = request;
    const current = plan;
    setActionBusy(true);
    setBusyStarted(Date.now());
    setWaitKind("run");
    const result = await call({ action: "run", session_id: plan.session_id }, PLAN_WAIT_MS);
    if (generation.current !== token) {
      setActionBusy(false);
      setWaitKind(null);
      return;
    }
    setActionBusy(false);
    setWaitKind(null);
    if (!result.ok) {
      if (sessionExpired(result.status, result.data)) {
        expireSession(current);
        return;
      }
      pushNote("error", publicPlannerError(result.data, "The sample run did not finish. Try again."));
      return;
    }
    const parsed = asPlan(result.data);
    if (!parsed) {
      pushNote("error", "The sample run came back in an unexpected shape.");
      return;
    }
    const merged: Plan = { ...parsed, ui: parsed.ui.length > 0 ? parsed.ui : current.ui, steps: parsed.steps.length > 0 ? parsed.steps : current.steps };
    const runId = nextId("run");
    setPhase({ name: "ready", plan: merged, request: requestText, editing: false, notice: "Sample run finished. Nothing was sent." });
    setLog((entries) => [...withPlan(entries, merged), { id: runId, type: "run", results: runViews(merged) }]);
  }

  function cancelPlan() {
    if (!plan) return;
    if (isOffer(plan)) {
      void runWorkflow("cancel");
      return;
    }
    pushNote("note", "Cancelled. Nothing was run.");
    setPhase({ name: "ready", plan: { ...plan, status: "cancelled" }, request, editing: false, notice: "Cancelled. Nothing was run." });
  }

  function resetPlan() {
    generation.current += 1;
    setLog([]);
    setDraft("");
    setText("");
    setSwapFor(null);
    setActionBusy(false);
    setWaitKind(null);
    setPhase({ name: "idle" });
  }

  function expireSession(current: Plan) {
    pushNote("error", "That preview expired. Describe it again.");
    setPhase({ name: "ready", plan: { ...current, session_id: undefined }, request, editing: false, notice: "That preview expired. Describe it again." });
  }

  async function openSwap(stepId: string) {
    if (!plan || busy) return;
    if (swapFor === stepId) {
      setSwapFor(null);
      return;
    }
    const token = generation.current;
    setSwapFor(stepId);
    setSwapQuery("");
    setSwapError("");
    setSwapList(null);
    setSwapBusy(true);
    const result = await callSwap({ action: "swap", session_id: plan.session_id, step: stepId }, request);
    if (generation.current !== token) {
      setSwapBusy(false);
      return;
    }
    setSwapBusy(false);
    if (!result.ok) {
      setSwapError(readableError(result.data, "Could not load other actions."));
      return;
    }
    const list = asSwapList(result.data);
    if (!list) {
      setSwapError("Could not load other actions.");
      return;
    }
    if (list.session_id) rememberSession(list.session_id);
    setSwapList(list);
  }

  async function searchSwap(event: FormEvent) {
    event.preventDefault();
    if (!plan || !swapFor || swapBusy) return;
    const query = swapQuery.trim();
    if (!query) return;
    const token = generation.current;
    setSwapBusy(true);
    setSwapError("");
    const result = await callSwap({ action: "swap", session_id: plan.session_id, step: swapFor, query }, request);
    if (generation.current !== token) {
      setSwapBusy(false);
      return;
    }
    setSwapBusy(false);
    if (!result.ok) {
      setSwapError(readableError(result.data, "Could not search for that."));
      return;
    }
    const list = asSwapList(result.data);
    if (!list) {
      setSwapError("Could not search for that.");
      return;
    }
    setSwapList(list);
  }

  async function chooseTool(tool: string) {
    if (!plan || !swapFor || swapBusy || actionBusy) return;
    const token = generation.current;
    const editing = phase.name === "ready" && phase.editing;
    setSwapBusy(true);
    setSwapError("");
    const result = await callSwap({ action: "swap", session_id: plan.session_id, step: swapFor, tool }, request);
    if (generation.current !== token) {
      setSwapBusy(false);
      return;
    }
    setSwapBusy(false);
    if (!result.ok) {
      setSwapError(readableError(result.data, "Could not swap that step."));
      return;
    }
    const next = asPlan(result.data);
    if (!next) {
      setSwapError("Could not swap that step.");
      return;
    }
    setSwapFor(null);
    const noteId = nextId("note");
    setPhase({ name: "ready", plan: next, request, editing, notice: "Step updated. Still a preview — nothing runs." });
    setLog((entries) => [...withPlan(entries, next), { id: noteId, type: "note", text: "Swapped that step. Still a preview." }]);
  }

  async function runWorkflow(workflowAction: "accept" | "remove" | "add" | "cancel", extra?: { index?: number; text?: string }) {
    if (!plan?.session_id || actionBusy) return;
    const token = generation.current;
    const editing = phase.name === "ready" && phase.editing;
    setActionBusy(true);
    const result = await call({ action: "workflow", session_id: plan.session_id, workflow_action: workflowAction, ...extra }, PLAN_WAIT_MS);
    if (generation.current !== token) {
      setActionBusy(false);
      return;
    }
    setActionBusy(false);
    const keep = (notice: string) => {
      pushNote(notice.startsWith("Could not") || notice.includes("unexpected") ? "error" : "note", notice);
      setPhase({ name: "ready", plan, request, editing, notice });
    };
    if (!result.ok) {
      keep(publicPlannerError(result.data, "Could not update the suggestion."));
      return;
    }
    if (typeof result.data === "string") {
      keep(result.data);
      return;
    }
    const next = asPlan(result.data);
    if (!next) {
      keep("The suggestion came back in an unexpected shape.");
      return;
    }
    const notice = workflowAction === "accept" ? "Plan accepted. Still a preview — nothing runs." : workflowAction === "cancel" || next.status === "cancelled" ? "Cancelled. Nothing was run." : "";
    const cancelled = workflowAction === "cancel" || next.status === "cancelled";
    setSwapFor(null);
    setAddText("");
    setPhase({ name: "ready", plan: next, request, editing: workflowAction === "accept" || cancelled ? false : editing, notice });
    setLog((entries) => {
      const updated = withPlan(entries, next);
      if (!notice) return updated;
      return [...updated, { id: nextId("note"), type: cancelled ? "note" : "note", text: notice }];
    });
  }

  function rememberSession(sessionId: string) {
    setPhase((current) => (current.name === "ready" ? { ...current, plan: { ...current.plan, session_id: sessionId } } : current));
  }

  const loadKind: LoadKind = phase.name === "loading" ? "plan" : waitKind ?? "update";
  const chatPlan = phase.name === "ready" ? phase.plan : null;

  if (mode === "chat") {
    return (
      <ChatView
        log={log}
        plan={chatPlan}
        loading={busy}
        loadKind={loadKind}
        elapsed={elapsed}
        waking={health === "waking"}
        draft={draft}
        health={health}
        swap={{ stepId: swapFor, list: swapList, query: swapQuery, busy: swapBusy, error: swapError, onOpen: (id) => void openSwap(id), onQuery: setSwapQuery, onSearch: searchSwap, onChoose: (tool) => void chooseTool(tool) }}
        offerBusy={actionBusy}
        onDraft={setDraft}
        onSend={(value, apps) => void sendChat(value, apps)}
        onAnswer={(question, value, display) => void submitAnswer(question, value, display)}
        onOptional={(stepId, field, value) => void submitOptional(stepId, field, value)}
        onRun={() => void testRun()}
        onCancel={cancelPlan}
        onReset={resetPlan}
        onExample={() => setDraft(EXAMPLE)}
        onAcceptOffer={() => void runWorkflow("accept")}
        onCancelOffer={() => void runWorkflow("cancel")}
        onMode={setMode}
      />
    );
  }

  return (
    <div className="mx-auto grid max-w-6xl gap-6 px-4 py-4 md:px-5 md:py-10 lg:grid-cols-[minmax(0,0.92fr)_minmax(0,1.08fr)] lg:items-start">
      <section>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="kicker max-md:hidden">Planning preview</p>
          <ViewToggle mode="cards" onChange={setMode} />
        </div>
        <h1 className="mt-2 max-w-xl text-balance text-3xl font-bold md:text-5xl">
          Describe it. <span className="hl-chip">Nothing runs.</span>
        </h1>
        <p className="mt-3 max-w-xl text-muted">
          Type what should happen, in plain language. Automatia lines the steps up, shows the apps, and marks anything still missing. This is a preview. It does not send, save, post, or change anything.
        </p>
        <HealthLine health={health} />
        <form onSubmit={onSubmit} className="surface mt-5 p-3 md:p-4">
          <label htmlFor="automatia-request" className="kicker">
            What should happen?
          </label>
          <textarea
            id="automatia-request"
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }}
            rows={6}
            maxLength={4000}
            required
            disabled={busy}
            placeholder="Whenever a new email arrives with an invoice, save it, tell the team, and put payday on the calendar."
            className="mt-3 w-full resize-y rounded-2xl border border-line bg-ground px-4 py-3 text-base leading-relaxed outline-none focus-visible:border-ink disabled:opacity-60"
          />
          <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <button type="button" className="btn-ghost w-full sm:w-auto" disabled={busy} onClick={() => setText(EXAMPLE)}>
              Try an invoice example
            </button>
            <button type="submit" className="btn-ink w-full sm:w-auto disabled:opacity-60" disabled={busy}>
              {phase.name === "loading" ? "Planning…" : "Show the plan"}
            </button>
          </div>
          <p className="mt-3 text-sm text-muted">Usually 10–20 seconds. A cold start can take a little longer.</p>
        </form>
      </section>

      <div ref={resultRef} aria-live="polite">
        {phase.name === "loading" && <Planning elapsed={elapsed} waking={health === "waking"} />}
        {phase.name === "error" && (
          <p role="alert" className="rounded-3xl bg-danger-soft px-4 py-3 text-sm font-medium text-danger">
            {phase.message}
          </p>
        )}
        {phase.name === "idle" && <IdlePreview />}
        {phase.name === "ready" && (
          <PlanView
            plan={phase.plan}
            editing={phase.editing}
            notice={phase.notice}
            actionBusy={actionBusy}
            addText={addText}
            swapFor={swapFor}
            swapList={swapList}
            swapQuery={swapQuery}
            swapBusy={swapBusy}
            swapError={swapError}
            onEdit={() => setPhase({ ...phase, editing: !phase.editing, notice: "" })}
            onAccept={() => void runWorkflow("accept")}
            onCancel={() => void runWorkflow("cancel")}
            onRemove={(index) => void runWorkflow("remove", { index })}
            onAddText={setAddText}
            onAdd={(event) => {
              event.preventDefault();
              const next = addText.trim();
              if (!next) return;
              void runWorkflow("add", { text: next });
            }}
            onSwap={(id) => void openSwap(id)}
            onSwapQuery={setSwapQuery}
            onSearch={searchSwap}
            onChoose={(tool) => void chooseTool(tool)}
          />
        )}
      </div>
    </div>
  );
}

function HealthLine({ health }: { health: Health }) {
  if (health === "unknown") return <p className="skeleton mt-4 h-8 w-56 rounded-full" />;
  const waking = health === "waking";
  const down = health === "down";
  const label = down ? "The planner could not be reached" : waking ? "Planner is waking up · preview only" : "Planner is ready · preview only";
  return (
    <p className="mt-4 inline-flex min-h-8 items-center gap-2 rounded-full bg-panel px-3 text-sm font-semibold ring-1 ring-line">
      <span className={`size-2.5 rounded-full ${down ? "bg-coral" : waking ? "bg-yellow" : "bg-green"}`} aria-hidden="true" />
      {label}
    </p>
  );
}

function IdlePreview() {
  return (
    <div className="surface p-6 md:p-8">
      <p className="kicker">Waiting</p>
      <h2 className="mt-2 text-2xl font-bold">Your steps will land here</h2>
      <p className="mt-2 max-w-md text-sm text-muted">Each step shows the app, what it would do, the details already filled in, and anything you still need to supply.</p>
      <div className="mt-5 grid grid-cols-4 gap-2" aria-hidden="true">
        <span className="h-3 rounded-full bg-blue" />
        <span className="h-3 rounded-full bg-green" />
        <span className="h-3 rounded-full bg-coral" />
        <span className="h-3 rounded-full bg-yellow" />
      </div>
    </div>
  );
}

function Planning({ elapsed, waking }: { elapsed: number; waking: boolean }) {
  return (
    <div role="status">
      <p className="text-sm font-semibold">{planningLine(elapsed, waking)}</p>
      <p className="mt-1 text-sm text-muted">{elapsed}s so far · usually 10–20 seconds</p>
      <div className="mt-4 space-y-3">
        {TONES.slice(0, 3).map((tone) => (
          <div key={tone} className={`${tone} animate-pulse p-5`}>
            <div className="h-3 w-24 rounded-full bg-white/70" />
            <div className="mt-3 h-5 w-2/3 rounded-full bg-white/80" />
            <div className="mt-4 h-16 rounded-2xl bg-white/70" />
          </div>
        ))}
      </div>
    </div>
  );
}

function PlanView({
  plan,
  editing,
  notice,
  actionBusy,
  addText,
  swapFor,
  swapList,
  swapQuery,
  swapBusy,
  swapError,
  onEdit,
  onAccept,
  onCancel,
  onRemove,
  onAddText,
  onAdd,
  onSwap,
  onSwapQuery,
  onSearch,
  onChoose,
}: {
  plan: Plan;
  editing: boolean;
  notice: string;
  actionBusy: boolean;
  addText: string;
  swapFor: string | null;
  swapList: SwapList | null;
  swapQuery: string;
  swapBusy: boolean;
  swapError: string;
  onEdit: () => void;
  onAccept: () => void;
  onCancel: () => void;
  onRemove: (index: number) => void;
  onAddText: (value: string) => void;
  onAdd: (event: FormEvent) => void;
  onSwap: (id: string) => void;
  onSwapQuery: (value: string) => void;
  onSearch: (event: FormEvent) => void;
  onChoose: (tool: string) => void;
}) {
  const offer = isOffer(plan);
  const note = planNote(plan);
  const numbers = new Map(plan.steps.map((step, index) => [step.id, index + 1]));
  return (
    <div>
      {notice && (
        <p className="mb-4 rounded-3xl bg-gold-soft px-4 py-3 text-sm font-medium text-gold" role="status">
          {notice}
        </p>
      )}
      {offer && !blocksSteps(plan) && (
        <OfferBanner editing={editing} plan={plan} busy={actionBusy} onEdit={onEdit} onAccept={onAccept} onCancel={onCancel} />
      )}
      {blocksSteps(plan) ? (
        <div className="surface p-6">
          <h2 className="text-2xl font-bold">{blockedMessage(plan)}</h2>
          <p className="mt-2 text-sm text-muted">Nothing was run.</p>
        </div>
      ) : (
        <>
          {!offer && (
            <div className="mb-4">
              <p className="kicker">The plan</p>
              <h2 className="mt-2 text-2xl font-bold">
                {plan.steps.length} step{plan.steps.length === 1 ? "" : "s"}, in order
              </h2>
              <p className="mt-1 text-sm text-muted">
                Preview only. {plan.requires_approval ? "Steps that would change something are marked Needs approval." : "Nothing here runs."}
              </p>
            </div>
          )}
          {note && <p className="mb-3 text-sm font-medium">{note}</p>}
          <ol key={plan.session_id ?? "plan"}>
            {plan.steps.map((step, index) => {
              const deps = dependencyIds(step, plan.links);
              const previous = plan.steps[index - 1];
              const usesPrevious = previous ? deps.includes(previous.id) : false;
              const also = deps.filter((id) => id !== previous?.id);
              return (
                <li key={step.id} className="grid grid-cols-[2.25rem_minmax(0,1fr)] gap-3">
                  <div className="flex flex-col items-center" aria-hidden="true">
                    {index > 0 && <span className={`h-4 w-0.5 ${usesPrevious ? "bg-ink" : "bg-line"}`} />}
                    <span className="grid size-9 shrink-0 place-items-center rounded-full bg-ink text-xs font-bold text-ground">{index + 1}</span>
                    {index < plan.steps.length - 1 && <span className="mt-1 w-0.5 flex-1 bg-line" />}
                  </div>
                  <div className={index === plan.steps.length - 1 ? "" : "pb-3"}>
                    {index > 0 && <p className="mb-2 text-xs font-semibold text-muted">{connectorLabel(step.link, usesPrevious)}</p>}
                    <StepCard
                      step={step}
                      tone={TONES[index % TONES.length]}
                      approval={approvalLabel(step, plan.risky_steps, plan.write_steps)}
                      also={also.map((id) => numbers.get(id) ?? id)}
                      editing={offer && editing}
                      removing={actionBusy}
                      swapOpen={swapFor === step.id}
                      swapList={swapFor === step.id ? swapList : null}
                      swapQuery={swapQuery}
                      swapBusy={swapBusy && swapFor === step.id}
                      swapError={swapFor === step.id ? swapError : ""}
                      onRemove={() => onRemove(index)}
                      onSwap={() => onSwap(step.id)}
                      onSwapQuery={onSwapQuery}
                      onSearch={onSearch}
                      onChoose={onChoose}
                    />
                  </div>
                </li>
              );
            })}
          </ol>
          {offer && editing && !blocksSteps(plan) && (
            <form onSubmit={onAdd} className="surface mt-4 p-4">
              <label htmlFor="automatia-add" className="text-sm font-semibold">
                Add a step
              </label>
              <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                <input
                  id="automatia-add"
                  value={addText}
                  onChange={(event) => onAddText(event.target.value)}
                  maxLength={500}
                  placeholder="What should the new step do?"
                  className="min-h-11 w-full rounded-full border border-line bg-ground px-4 text-base outline-none focus-visible:border-ink"
                />
                <button type="submit" className="btn-ink w-full sm:w-auto disabled:opacity-60" disabled={actionBusy || !addText.trim()}>
                  Add
                </button>
              </div>
            </form>
          )}
          {offer && !blocksSteps(plan) && (
            <div className="mt-4">
              <OfferActions editing={editing} busy={actionBusy} onEdit={onEdit} onAccept={onAccept} onCancel={onCancel} />
            </div>
          )}
        </>
      )}
    </div>
  );
}

function OfferBanner({ plan, editing, busy, onEdit, onAccept, onCancel }: { plan: Plan; editing: boolean; busy: boolean; onEdit: () => void; onAccept: () => void; onCancel: () => void }) {
  const offer = plan.offer;
  const subject = offer?.subject?.trim();
  return (
    <div className="block-yellow mb-4 p-5">
      <p className="kicker">Suggested plan</p>
      <h2 className="mt-2 text-2xl font-bold">{subject ? `A starting point for ${subject}` : "A starting point you can change"}</h2>
      <p className="mt-2 text-sm">
        {plan.steps.length} step{plan.steps.length === 1 ? "" : "s"}. Use this plan to fill the steps in, edit it first, or cancel. Still a preview — nothing runs.
      </p>
      {offer && offer.dropped.length > 0 && <p className="mt-3 text-sm"><span className="font-semibold">Left out.</span> {offer.dropped.join("; ")}</p>}
      {offer && offer.notes.length > 0 && <p className="mt-2 text-sm"><span className="font-semibold">Not a step.</span> {offer.notes.join("; ")}</p>}
      {offer && offer.needs_inputs.length > 0 && <p className="mt-2 text-sm"><span className="font-semibold">You will need to supply.</span> {offer.needs_inputs.join(", ")}</p>}
      <div className="mt-4">
        <OfferActions editing={editing} busy={busy} onEdit={onEdit} onAccept={onAccept} onCancel={onCancel} />
      </div>
    </div>
  );
}

function OfferActions({ editing, busy, onEdit, onAccept, onCancel }: { editing: boolean; busy: boolean; onEdit: () => void; onAccept: () => void; onCancel: () => void }) {
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
      <button type="button" className="btn-ink w-full sm:w-auto disabled:opacity-60" disabled={busy} onClick={onAccept}>
        {busy ? "Working…" : "Use this plan"}
      </button>
      <button type="button" className="btn-ghost w-full sm:w-auto disabled:opacity-60" disabled={busy} onClick={onEdit}>
        {editing ? "Close editor" : "Edit"}
      </button>
      <button type="button" className="btn-ghost w-full sm:w-auto disabled:opacity-60" disabled={busy} onClick={onCancel}>
        Cancel
      </button>
    </div>
  );
}

function StepCard({
  step,
  tone,
  approval,
  also,
  editing,
  removing,
  swapOpen,
  swapList,
  swapQuery,
  swapBusy,
  swapError,
  onRemove,
  onSwap,
  onSwapQuery,
  onSearch,
  onChoose,
}: {
  step: Step;
  tone: (typeof TONES)[number];
  approval: string | null;
  also: Array<number | string>;
  editing: boolean;
  removing: boolean;
  swapOpen: boolean;
  swapList: SwapList | null;
  swapQuery: string;
  swapBusy: boolean;
  swapError: string;
  onRemove: () => void;
  onSwap: () => void;
  onSwapQuery: (value: string) => void;
  onSearch: (event: FormEvent) => void;
  onChoose: (tool: string) => void;
}) {
  const name = appName(step);
  const missing = new Set(step.missing);
  const filled = Object.entries(step.args);
  const missingOnly = step.missing.filter((field) => !filled.some(([key]) => key === field));
  const searchId = useId();
  return (
    <article className={`${tone} pop-in p-4 md:p-5`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <AppMark name={name} />
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold opacity-80">{name}</p>
            <h3 className="text-xl font-bold leading-tight">{stepTitle(step)}</h3>
          </div>
        </div>
        {approval && <span className="shrink-0 rounded-full bg-ink px-2.5 py-1 text-center text-xs font-semibold text-ground">{approval}</span>}
      </div>
      {step.text && <p className="mt-3 text-sm leading-relaxed opacity-90">“{step.text}”</p>}
      {step.condition && <p className="mt-2 text-sm font-semibold">Only when {step.condition}</p>}
      {step.loop && <p className="mt-2 text-sm font-semibold">For each {step.loop}</p>}
      {also.length > 0 && <p className="mt-2 text-sm font-semibold">Also uses {also.map((item) => (typeof item === "number" ? `step ${item}` : "an earlier step")).join(" and ")}</p>}
      {step.unavailable && <p className="mt-2 text-sm font-semibold">No matching action for this part.</p>}
      {step.description && <p className="mt-2 line-clamp-3 text-sm opacity-80">{step.description}</p>}
      {(missingOnly.length > 0 || filled.length > 0) && (
        <ul className="mt-4 space-y-2 rounded-2xl bg-panel p-3 text-ink">
          {missingOnly.map((field) => (
            <li key={field} className="rounded-xl bg-danger-soft px-3 py-2 text-sm">
              <span className="font-semibold text-danger">{paramLabel(field)}</span>
              <span className="mt-0.5 block text-danger">Still needed</span>
            </li>
          ))}
          {filled.map(([field, arg]) => {
            const shown = formatArgValue(arg.value);
            const needed = missing.has(field) || !shown;
            const filledIn = isFilledIn(arg);
            return (
              <li key={field} className={`rounded-xl px-3 py-2 text-sm ${needed ? "bg-danger-soft" : "bg-ground"}`}>
                <span className="flex flex-wrap items-center gap-2">
                  <span className={`font-semibold ${needed ? "text-danger" : ""}`}>{paramLabel(field)}</span>
                  {filledIn && !needed && <span className="rounded-full bg-line px-2 py-0.5 text-xs font-semibold text-muted">Filled in</span>}
                </span>
                <span className={`mt-0.5 block break-words ${needed ? "text-danger" : filledIn ? "text-muted" : ""}`}>{needed ? "Still needed" : shown}</span>
              </li>
            );
          })}
        </ul>
      )}
      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
        {step.tool && (
          <button type="button" className="btn-ghost w-full bg-panel sm:w-auto" aria-expanded={swapOpen} aria-label={swapOpen ? `Close swap for ${stepTitle(step)}` : `Swap ${stepTitle(step)}`} onClick={onSwap}>
            {swapOpen ? "Close swap" : "Swap"}
          </button>
        )}
        {editing && (
          <button type="button" className="btn-ghost w-full bg-panel sm:w-auto disabled:opacity-60" disabled={removing} onClick={onRemove}>
            Remove this step
          </button>
        )}
      </div>
      {swapOpen && (
        <div className="mt-3 rounded-2xl bg-panel p-3 text-ink">
          <p className="text-sm font-semibold">Other actions for this step</p>
          {swapBusy && <p className="mt-2 text-sm text-muted">Looking those up…</p>}
          {swapError && <p className="mt-2 text-sm font-medium text-danger">{swapError}</p>}
          {swapList && swapList.alternatives.length === 0 && !swapBusy && <p className="mt-2 text-sm text-muted">No other actions are lined up. Search for one.</p>}
          <ul className="mt-2">
            {(swapList?.alternatives ?? []).map((hit) => (
              <SwapChoice key={hit.tool} hit={hit} disabled={swapBusy} onChoose={() => onChoose(hit.tool)} />
            ))}
          </ul>
          <form onSubmit={onSearch} className="mt-3 flex flex-col gap-2 sm:flex-row">
            <label className="sr-only" htmlFor={searchId}>
              Search for another action
            </label>
            <input
              id={searchId}
              value={swapQuery}
              onChange={(event) => onSwapQuery(event.target.value)}
              maxLength={500}
              placeholder="Search for another action"
              className="min-h-11 w-full rounded-full border border-line bg-ground px-4 text-base outline-none focus-visible:border-ink"
            />
            <button type="submit" className="btn-ink w-full sm:w-auto disabled:opacity-60" disabled={swapBusy || !swapQuery.trim()}>
              Search
            </button>
          </form>
          {swapList && swapList.search.length > 0 && (
            <>
              <p className="mt-3 text-sm font-semibold">Other matches</p>
              <ul>
                {swapList.search.map((hit) => (
                  <SwapChoice key={hit.tool} hit={hit} disabled={swapBusy} onChoose={() => onChoose(hit.tool)} />
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </article>
  );
}

function SwapChoice({ hit, disabled, onChoose }: { hit: SwapHit; disabled: boolean; onChoose: () => void }) {
  const name = hit.app?.name || "App";
  return (
    <li>
      <button type="button" className="press flex min-h-11 w-full items-center gap-3 rounded-xl px-2 py-1.5 text-left hover:bg-ground disabled:opacity-60" disabled={disabled} onClick={onChoose}>
        <AppMark name={name} small />
        <span className="min-w-0">
          <span className="block truncate font-semibold">{hit.title}</span>
          <span className="block truncate text-xs text-muted">{name}{hit.risky ? " · risky" : hit.writes ? " · changes data" : ""}</span>
        </span>
      </button>
    </li>
  );
}

function AppMark({ name, small = false }: { name: string; small?: boolean }) {
  const logo = toolkitLogo(name, 64);
  const [failed, setFailed] = useState(false);
  const size = small ? "size-8" : "size-10";
  const letter = name.trim().charAt(0).toUpperCase() || "?";
  if (!logo || failed) {
    return <span className={`grid ${size} shrink-0 place-items-center rounded-xl bg-white text-sm font-bold text-ink`}>{letter}</span>;
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={logo} alt="" width={40} height={40} className={`${size} shrink-0 rounded-xl bg-white object-contain p-1.5`} onError={() => setFailed(true)} />
  );
}

async function call(body: Record<string, unknown>, waitMs: number): Promise<CallResult> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), waitMs);
  try {
    const response = await fetch("/api/automatia", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const data: unknown = await response.json().catch(() => ({}));
    return { ok: response.ok, status: response.status, data };
  } catch (error) {
    const aborted = error instanceof DOMException && error.name === "AbortError";
    return { ok: false, status: aborted ? 504 : 0, data: { error: aborted ? "The planner took too long. A cold start can take a minute. Try again." : "Could not reach the planner. Try again." } };
  } finally {
    window.clearTimeout(timer);
  }
}

async function callSwap(body: Record<string, unknown>, request: string): Promise<CallResult> {
  const first = await call(body, SWAP_WAIT_MS);
  if (first.ok || !sessionExpired(first.status, first.data) || !body.session_id || !request.trim()) return first;
  const retry: Record<string, unknown> = { ...body, text: request };
  delete retry.session_id;
  return call(retry, PLAN_WAIT_MS);
}
