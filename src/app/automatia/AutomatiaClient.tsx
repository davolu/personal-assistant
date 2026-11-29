"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { readableError } from "@/lib/readable-error";
import { isComposioConnectUrl } from "@/lib/connect-url";
import { assistantOpening, connectedLine, planApps, publicPlannerError, prefersSuggest, sessionExpired, activeQuestion, asPlan, asSwapList, changeMessage, isOffer, type AppConnection, type ChatContext, type ChatLogEntry, type Plan, type PlanApp, type SwapList, type UiQuestion } from "@/lib/automatia";
import { ChatView, type Health, type LoadKind } from "./chat-view";

const EXAMPLE = "Whenever a new email arrives in Gmail with an invoice attached, save the details as a new row in Google Sheets, create a task in Asana to review it, add a card to Trello for the finance team, post a message to the #finance channel on Slack, and create an event in Google Calendar to pay it on Friday.";
const PLAN_WAIT_MS = 140_000;
const SWAP_WAIT_MS = 70_000;

type Phase =
  | { name: "idle" }
  | { name: "loading"; started: number }
  | { name: "error"; message: string }
  | { name: "ready"; plan: Plan; request: string; editing: boolean; notice: string };

type CallResult = { ok: boolean; status: number; data: unknown };

const SAVED_CHAT = "automatia-chat";

export function AutomatiaClient() {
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
  const [approving, setApproving] = useState(false);
  const [stepRunning, setStepRunning] = useState(false);
  const [connections, setConnections] = useState<AppConnection[] | null>(null);
  const [returnedApp, setReturnedApp] = useState("");
  const requestRef = useRef("");
  const generation = useRef(0);
  const seq = useRef(0);
  const pendingRef = useRef(false);
  pendingRef.current = Boolean(connections?.some((item) => item.status === "pending"));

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

  const busy = phase.name === "loading" || actionBusy;
  const plan = phase.name === "ready" ? phase.plan : null;
  const request = phase.name === "ready" ? phase.request : requestRef.current;

  function nextId(prefix: string) {
    seq.current += 1;
    return `${prefix}-${seq.current}`;
  }

  function withPlan(entries: ChatLogEntry[], next: Plan): ChatLogEntry[] {
    let updated = entries;
    const opening = assistantOpening(next);
    const answered = updated.some((entry) => entry.type === "question" && entry.state === "answered");
    const assistantIndex = updated.findIndex((entry) => entry.type === "assistant");
    if (opening && assistantIndex < 0) updated = [...updated, { id: nextId("assistant"), type: "assistant", text: opening }];
    else if (opening && assistantIndex >= 0 && !answered) {
      const copy = [...updated];
      const current = copy[assistantIndex];
      if (current?.type === "assistant") copy[assistantIndex] = { ...current, text: opening };
      updated = copy;
    }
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

  async function sendChat(raw: string, apps: string[] = []) {
    const next = raw.trim();
    if (!next || busy) return;
    if (!plan?.session_id) {
      setDraft("");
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
      pushNote("error", publicPlannerError(result.data, "Could not change that. Try again."));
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

  function upsertProgress(entries: ChatLogEntry[], stepId: string, status: "running" | "done" | "failed", text: string): ChatLogEntry[] {
    const index = entries.findIndex((entry) => entry.type === "progress" && entry.stepId === stepId && entry.status === "running");
    const id = index >= 0 && entries[index]?.type === "progress" ? entries[index].id : nextId("progress");
    const next: ChatLogEntry = { id, type: "progress", stepId, status, text };
    if (index < 0) return [...entries, next];
    const copy = [...entries];
    copy[index] = next;
    return copy;
  }

  function reviewRun() {
    if (!plan || busy) return;
    setApproving(true);
  }

  async function runApproved(approvedIds: string[]) {
    if (!plan || busy) return;
    const token = ++generation.current;
    setApproving(false);
    setActionBusy(true);
    setBusyStarted(Date.now());
    setWaitKind("run");
    setStepRunning(false);
    const response = await fetch("/api/automatia/run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        approved: true,
        approved_ids: approvedIds,
        steps: plan.steps.map((step) => ({
          id: step.id,
          kind: step.kind,
          tool: step.tool,
          title: step.title,
          text: step.text,
          app: step.app,
          writes: step.writes === true,
          risky: step.risky === true,
          requires_approval: step.requires_approval === true,
          args: Object.fromEntries(Object.entries(step.args).flatMap(([key, field]) => (field.value === undefined || field.value === "" ? [] : [[key, field.value]]))),
        })),
      }),
    });
    if (generation.current !== token) {
      setActionBusy(false);
      setWaitKind(null);
      setStepRunning(false);
      return;
    }
    if (!response.ok || !response.body) {
      const data = (await response.json().catch(() => null)) as unknown;
      setActionBusy(false);
      setWaitKind(null);
      pushNote("error", readableError(data, "That didn't run. Nothing was changed."));
      return;
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const take = async () => {
      const chunk = await reader.read();
      return chunk;
    };
    while (generation.current === token) {
      const chunk = await take();
      buffer += decoder.decode(chunk.value, { stream: !chunk.done });
      const lines = buffer.split("\n");
      buffer = chunk.done ? "" : lines.pop() ?? "";
      for (const line of lines) {
        const event = parseRunEvent(line);
        if (!event) continue;
        if (event.type === "done") continue;
        setStepRunning(event.status === "running");
        setLog((entries) => upsertProgress(entries, event.step_id, event.status, event.text));
      }
      if (chunk.done) break;
    }
    if (generation.current === token) {
      setActionBusy(false);
      setWaitKind(null);
      setStepRunning(false);
    }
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
    setSwapFor(null);
    setActionBusy(false);
    setApproving(false);
    setStepRunning(false);
    setConnections(null);
    setWaitKind(null);
    setPhase({ name: "idle" });
    window.sessionStorage.removeItem(SAVED_CHAT);
  }

  function expireSession(current: Plan) {
    pushNote("error", "That chat expired. Describe it again.");
    setPhase({ name: "ready", plan: { ...current, session_id: undefined }, request, editing: false, notice: "That chat expired. Describe it again." });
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
    setPhase({ name: "ready", plan: next, request, editing, notice: "Swapped that step." });
    setLog((entries) => [...withPlan(entries, next), { id: noteId, type: "note", text: "Swapped that step." }]);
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
    const notice = workflowAction === "accept" ? "Got it. Nothing has run yet." : workflowAction === "cancel" || next.status === "cancelled" ? "Cancelled. Nothing was run." : "";
    const cancelled = workflowAction === "cancel" || next.status === "cancelled";
    setSwapFor(null);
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

  useEffect(() => {
    const name = new URLSearchParams(window.location.search).get("connected")?.replace(/[\u0000-\u001f]+/g, " ").trim().slice(0, 80) ?? "";
    if (!name) return;
    setReturnedApp(name);
    const url = new URL(window.location.href);
    url.searchParams.delete("connected");
    window.history.replaceState({}, "", `${url.pathname}${url.search}`);
  }, []);

  useEffect(() => {
    if (!returnedApp) return;
    setLog((entries) => (entries.some((entry) => entry.type === "note" && entry.text === connectedLine(returnedApp)) ? entries : [...entries, { id: `back-${returnedApp}`, type: "note", text: connectedLine(returnedApp) }]));
  }, [returnedApp]);

  useEffect(() => {
    try {
      const raw = window.sessionStorage.getItem(SAVED_CHAT);
      if (!raw) return;
      const saved = JSON.parse(raw) as { plan?: unknown; request?: unknown; log?: ChatLogEntry[] };
      const restored = asPlan(saved.plan);
      if (!restored || !Array.isArray(saved.log)) return;
      setLog(saved.log);
      requestRef.current = typeof saved.request === "string" ? saved.request : "";
      setPhase({ name: "ready", plan: restored, request: requestRef.current, editing: false, notice: "" });
    } catch {
      window.sessionStorage.removeItem(SAVED_CHAT);
    }
  }, []);

  useEffect(() => {
    if (phase.name !== "ready") return;
    window.sessionStorage.setItem(SAVED_CHAT, JSON.stringify({ plan: phase.plan, request: phase.request, log }));
  }, [phase, log]);

  useEffect(() => {
    if (!plan) return;
    const apps = planApps(plan).map((app) => ({ slug: app.slug, name: app.name }));
    if (apps.length === 0) {
      setConnections([]);
      return;
    }
    let stop = false;
    const load = () => {
      void fetch("/api/automatia/connect", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "status", apps }),
      }).then(async (response) => {
        if (stop) return;
        if (response.status === 401) {
          setConnections(apps.map((app) => ({ ...app, status: "signedout" as const })));
          return;
        }
        const data = (await response.json().catch(() => null)) as { apps?: { slug?: string; name?: string; status?: string }[] } | null;
        if (!data?.apps) return;
        setConnections((current) => {
          const pending = new Map((current ?? []).filter((item) => item.status === "pending" || item.status === "unavailable").map((item) => [item.slug, item.status]));
          return data.apps!.flatMap((app) => {
            if (!app.slug || !app.name) return [];
            const live = app.status === "connected" ? "connected" : pending.get(app.slug) ?? "needed";
            return [{ slug: app.slug, name: app.name, status: live === "pending" && app.status === "connected" ? "connected" : live }];
          });
        });
      }).catch(() => undefined);
    };
    load();
    const onFocus = () => load();
    window.addEventListener("focus", onFocus);
    const timer = window.setInterval(() => {
      if (pendingRef.current) load();
    }, 3000);
    return () => {
      stop = true;
      window.removeEventListener("focus", onFocus);
      window.clearInterval(timer);
    };
  }, [plan]);

  async function connectApp(app: PlanApp) {
    setConnections((current) => mergeConnection(current, app, "pending"));
    const response = await fetch("/api/automatia/connect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "start", app: { slug: app.slug, name: app.name } }),
    });
    const data = (await response.json().catch(() => null)) as { status?: string; url?: string } | null;
    if (response.status === 401) {
      setConnections((current) => mergeConnection(current, app, "signedout"));
      return;
    }
    if (data?.status === "unavailable") {
      setConnections((current) => mergeConnection(current, app, "unavailable"));
      return;
    }
    if (data?.url && isComposioConnectUrl(data.url)) {
      const popup = window.open(data.url, "_blank", "noopener,noreferrer");
      if (!popup) window.location.assign(data.url);
      return;
    }
    setConnections((current) => mergeConnection(current, app, "needed"));
    pushNote("error", "I couldn't open the connection. Try again.");
  }

  const loadKind: LoadKind = phase.name === "loading" ? "plan" : waitKind ?? "update";
  const chatPlan = phase.name === "ready" ? phase.plan : null;
  const context: ChatContext = { approving, stepRunning, connections: connections ?? undefined };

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
      context={context}
      onDraft={setDraft}
      onSend={(value, apps) => void sendChat(value, apps)}
      onAnswer={(question, value, display) => void submitAnswer(question, value, display)}
      onOptional={(stepId, field, value) => void submitOptional(stepId, field, value)}
      onReview={reviewRun}
      onRun={(ids) => void runApproved(ids)}
      onCloseReview={() => setApproving(false)}
      onCancel={cancelPlan}
      onReset={resetPlan}
      onExample={() => setDraft(EXAMPLE)}
      onAcceptOffer={() => void runWorkflow("accept")}
      onCancelOffer={() => void runWorkflow("cancel")}
      onConnect={(app) => void connectApp(app)}
    />
  );
}

function mergeConnection(current: AppConnection[] | null, app: PlanApp, status: AppConnection["status"]): AppConnection[] {
  const next = (current ?? []).filter((item) => item.slug !== app.slug);
  return [...next, { slug: app.slug, name: app.name, status }];
}

function parseRunEvent(line: string): { type: "step"; step_id: string; status: "running" | "done" | "failed"; text: string } | { type: "done" } | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as { type?: string; step_id?: string; status?: string; text?: string };
    if (parsed.type === "done") return { type: "done" };
    if (parsed.type === "step" && parsed.step_id && (parsed.status === "running" || parsed.status === "done" || parsed.status === "failed") && typeof parsed.text === "string") {
      return { type: "step", step_id: parsed.step_id, status: parsed.status, text: parsed.text };
    }
  } catch {
    return null;
  }
  return null;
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
