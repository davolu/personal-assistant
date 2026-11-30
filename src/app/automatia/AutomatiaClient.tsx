"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { classifyEffect } from "@/assistant/policy";
import { readableError } from "@/lib/readable-error";
import { isUtilityTool } from "@/lib/automatia-utilities";
import { isComposioConnectUrl } from "@/lib/connect-url";
import { acceptTypedPick, askedForListener, askForField, confirmLine, fieldGaps } from "@/lib/automatia-live";
import { acceptStep, applyPace, applyPresentation, beginBridge, changedStepIds, choiceNeedsFromPlan, friendlyReply, noteConnection, paceForLog, planNeeds, PRELUDE_MS, runBlock, sensitiveLine, tickBridge, type PaceState } from "@/lib/automatia-guide";
import { planConnect } from "@/lib/connect-flow";
import { connectedLine, planApps, publicPlannerError, prefersSuggest, isPlanEdit, sessionExpired, activeQuestion, asPlan, asSwapList, changeMessage, isOffer, type AppConnection, type ChatContext, type ChatLogEntry, type FieldAsk, type Plan, type PlanApp, type SwapList, type UiQuestion } from "@/lib/automatia";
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
  const [fills, setFills] = useState<{ stepId: string; field: string; value: string; display: string }[]>([]);
  const [stage, setStage] = useState<NonNullable<ChatContext["stage"]>>("ready");
  const [gap, setGap] = useState<FieldAsk | null>(null);
  const [fix, setFix] = useState<FieldAsk | null>(null);
  const [confirmText, setConfirmText] = useState("");
  const [needs, setNeeds] = useState<{ id: string; text: string; apps: { slug: string; name: string; connected?: boolean; signedOut?: boolean }[]; picked?: string }[]>([]);
  const [pace, setPace] = useState<PaceState | null>(null);
  const [showRun, setShowRun] = useState(false);
  const [cardError, setCardError] = useState("");
  const [highlight, setHighlight] = useState<string[]>([]);
  const outputsRef = useRef<Record<string, unknown>>({});
  const [stepRunning, setStepRunning] = useState(false);
  const [connections, setConnections] = useState<AppConnection[] | null>(null);
  const [returnedApp, setReturnedApp] = useState("");
  const requestRef = useRef("");
  const lastCard = useRef<{ kind: "accept" | "connect" | "change" | "preview" | "run"; id?: string; slug?: string; name?: string; app?: PlanApp; ids?: string[] } | null>(null);
  const stageRef = useRef(stage);
  stageRef.current = stage;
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
    const opening = friendlyReply({ request: next.request, steps: next.steps });
    const assistantIndex = updated.findIndex((entry) => entry.type === "assistant");
    if (opening && assistantIndex < 0) updated = [...updated, { id: "opening", type: "assistant", text: "" }];
    const change = changeMessage(next);
    if (change && !updated.some((entry) => entry.type === "change" && entry.text === change)) {
      updated = [...updated, { id: nextId("change"), type: "change", text: change }];
    }
    const active = activeQuestion(next);
    const waitingForChoice = planNeeds(next).length > 0 && !updated.some((entry) => entry.type === "choices" && entry.needs.some((need) => need.picked));
    const open = active ? updated.some((entry) => entry.type === "question" && entry.question.id === active.id && (entry.state ?? "open") !== "answered") : false;
    if (active && !open && !waitingForChoice) updated = [...updated, { id: nextId("q"), type: "question", question: active, state: "open" }];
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
    setFills([]);
    setGap(null);
    setFix(null);
    setNeeds([]);
    if (editing && plan) setHighlight(changedStepIds(plan.steps, next.steps));
    setStage(planNeeds(next).length ? "choose" : activeQuestion(next) ? "ready" : "gaps");
    const remembered = { ...next, request: next.request || requestText };
    setPhase({ name: "ready", plan: remembered, request: requestText, editing, notice });
    setLog((entries) => withPlan(entries, next));
  }

  async function startPlan(raw: string, apps: string[] = []) {
    const next = raw.trim();
    if (!next || busy) return;
    const token = ++generation.current;
    requestRef.current = next;
    setSwapFor(null);
    setSwapBusy(false);
    setStage("ready");
    setPace(null);
    setShowRun(false);
    setNeeds([]);
    setFills([]);
    setGap(null);
    setFix(null);
    outputsRef.current = {};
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
    const finished = stage === "done";
    if (!plan?.session_id || finished || !isPlanEdit(next)) {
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
    adoptPlan(parsed, requestText, true);
  }

  async function submitAnswer(question: UiQuestion, value: string | number | boolean | Record<string, string | number | boolean>, display: string, silent = false) {
    if (!plan?.session_id || busy) return;
    const token = ++generation.current;
    const requestText = request;
    const shown = typeof value === "string" ? value : display;
    setLog((entries) => {
      const answered = markAnswered(entries, question.id);
      return silent ? answered : [...answered, { id: nextId("user"), type: "user", text: shown, small: true }];
    });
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

  function upsertProgress(entries: ChatLogEntry[], stepId: string, status: "running" | "done" | "failed", text: string, items?: { title: string; subtitle: string }[], link?: string | null): ChatLogEntry[] {
    const index = entries.findIndex((entry) => entry.type === "progress" && entry.stepId === stepId && entry.status === "running");
    const id = index >= 0 && entries[index]?.type === "progress" ? entries[index].id : nextId("progress");
    const next: ChatLogEntry = { id, type: "progress", stepId, status, text, items, link };
    if (index < 0) return [...entries, next];
    const copy = [...entries];
    copy[index] = next;
    return copy;
  }

  function reviewRun() {
    if (!plan || busy) return;
    setApproving(true);
  }

  async function runApproved(approvedIds: string[], startAt?: string, fillOverride?: { stepId: string; field: string; value: string; display: string }[], preview = false): Promise<boolean> {
    if (!plan || busy) {
      setCardError(preview ? "I couldn't preview that." : "I couldn't start the run.");
      return false;
    }
    setCardError("");
    const usedFills = fillOverride ?? fills;
    const token = ++generation.current;
    setApproving(false);
    setStage("run");
    setFix(null);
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
        request,
        listener: askedForListener(request),
        start_at: startAt,
        prior: startAt ? outputsRef.current : {},
        steps: plan.steps.filter((step) => !preview || (step.tool && (isUtilityTool(step.tool) || classifyEffect(step.tool) === "read"))).map((step) => ({
          id: step.id,
          kind: step.kind,
          tool: step.tool,
          title: step.title,
          text: step.text,
          app: step.app,
          missing: step.missing,
          writes: step.writes === true,
          risky: step.risky === true,
          requires_approval: step.requires_approval === true,
          args: mergedArgs(step, usedFills),
        })),
      }),
    });
    if (generation.current !== token) {
      setActionBusy(false);
      setWaitKind(null);
      setStepRunning(false);
      return false;
    }
    if (!response.ok || !response.body) {
      const data = (await response.json().catch(() => null)) as { error?: unknown; field?: unknown; step_id?: unknown } | null;
      setActionBusy(false);
      setWaitKind(null);
      if (data && typeof data.field === "string" && typeof data.step_id === "string") {
        const step = plan.steps.find((item) => item.id === data.step_id);
        setFix({ stepId: data.step_id, field: data.field, label: askForField(data.field, step?.app?.name || "that app"), pick: true, appName: step?.app?.name || "that app", appSlug: step?.app?.slug || "", logo: null });
        setStage("fix");
        return true;
      }
      setStage("fix");
      setCardError(readableError(data, "That didn't run. Nothing was changed."));
      return false;
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let failed = false;
    let finished = false;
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
        if (event.type === "done") {
          finished = true;
          continue;
        }
        if (event.status === "failed") failed = true;
        if (event.status === "done") outputsRef.current = { ...outputsRef.current, [event.step_id]: event.data ?? {} };
        if (event.status === "failed" && event.field) {
          const step = plan.steps.find((item) => item.id === event.step_id);
          setFix({ stepId: event.step_id, field: event.field, label: event.text, pick: true, appName: step?.app?.name || "that app", appSlug: step?.app?.slug || "", logo: null });
          setStage("fix");
        }
        setStepRunning(event.status === "running");
        if (!(event.status === "failed" && event.field)) setLog((entries) => upsertProgress(entries, event.step_id, event.status, event.text, event.items, event.link));
      }
      if (chunk.done) break;
    }
    if (generation.current === token) {
      setActionBusy(false);
      setWaitKind(null);
      setStepRunning(false);
      if (finished && !failed) setStage("done");
      if (failed) setCardError("That didn't finish. Nothing else was changed.");
      return !failed;
    }
    return false;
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
    setFills([]);
    setGap(null);
    setFix(null);
    setStage("ready");
    setConfirmText("");
    outputsRef.current = {};
    setConnections(null);
    setWaitKind(null);
    setPhase({ name: "idle" });
    window.sessionStorage.removeItem(SAVED_CHAT);
  }

  function expireSession(current: Plan) {
    pushNote("error", "That chat expired. Describe it again.");
    setPhase({ name: "ready", plan: { ...current, session_id: undefined }, request, editing: false, notice: "That chat expired. Describe it again." });
  }

  async function openSwap(stepId: string): Promise<boolean> {
    if (!plan || busy) {
      setCardError("I couldn't open a different action.");
      return false;
    }
    setCardError("");
    if (swapFor === stepId) {
      setSwapFor(null);
      return true;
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
      return false;
    }
    setSwapBusy(false);
    if (!result.ok) {
      const message = readableError(result.data, "Could not load other actions.");
      setSwapError(message);
      setCardError(message);
      return false;
    }
    const list = asSwapList(result.data);
    if (!list) {
      setSwapError("Could not load other actions.");
      setCardError("Could not load other actions.");
      return false;
    }
    if (list.session_id) rememberSession(list.session_id);
    setSwapList(list);
    return true;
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
    setHighlight(changedStepIds(plan.steps, next.steps));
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
    setHighlight(changedStepIds(plan.steps, next.steps));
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
    const params = new URLSearchParams(window.location.search);
    const clean = (value: string | null) => value?.replace(/[\u0000-\u001f]+/g, " ").trim().slice(0, 80) ?? "";
    const name = clean(params.get("connected")) || clean(params.get("connect"));
    if (!name) return;
    if (params.get("connected")) setReturnedApp(name);
    const url = new URL(window.location.href);
    url.searchParams.delete("connected");
    url.searchParams.delete("connect");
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
      const stillChoosing = planNeeds(restored).length > 0 && !saved.log.some((entry) => entry.id === "summary");
      if (stillChoosing) setStage("choose");
      if (saved.log.some((entry) => entry.id === "summary")) setShowRun(true);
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
        const data = (await response.json().catch(() => null)) as { apps?: { slug?: string; name?: string; status?: string; fields?: { name?: string; label?: string }[]; alternatives?: { slug?: string; name?: string }[] }[] } | null;
        if (!data?.apps) return;
        setConnections((current) => {
          return data.apps!.flatMap((app) => {
            if (!app.slug || !app.name) return [];
            const previous = (current ?? []).find((item) => item.slug === app.slug);
            const fields = (app.fields ?? []).flatMap((field) => (field.name && field.label ? [{ name: field.name, label: field.label }] : []));
            const alternatives = (app.alternatives ?? []).flatMap((item) => (item.slug && item.name ? [{ slug: item.slug, name: item.name }] : []));
            let status: AppConnection["status"] = app.status === "connected" || app.status === "secret" || app.status === "unavailable" ? app.status : "needed";
            if (status === "needed" && (previous?.status === "pending" || previous?.status === "secret")) status = previous.status;
            if (app.status === "connected") status = "connected";
            return [{ slug: app.slug, name: app.name, status, ...(fields.length ? { fields } : previous?.fields ? { fields: previous.fields } : {}), ...(alternatives.length ? { alternatives } : {}) }];
          });
        });
      }).catch(() => undefined);
    };
    load();
    const onFocus = () => load();
    const onVisible = () => {
      if (document.visibilityState === "visible") load();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    const timer = window.setInterval(() => {
      if (pendingRef.current || stageRef.current === "choose") load();
    }, 3000);
    return () => {
      stop = true;
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(timer);
    };
  }, [plan]);

  async function connectApp(app: PlanApp): Promise<boolean> {
    const known = (connections ?? []).find((item) => item.slug === app.slug || item.name === app.name);
    const early = planConnect({ signedOut: known?.status === "signedout", status: known?.status === "signedout" ? 401 : 0, slug: app.slug });
    if (early.signIn && !early.openBlank) {
      window.location.assign(early.signIn);
      return true;
    }
    const tab = early.openBlank || known?.status !== "signedout" ? window.open("about:blank", "_blank") : null;
    setConnections((current) => mergeConnection(current, app, "pending"));
    const response = await fetch("/api/automatia/connect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "start", app: { slug: app.slug, name: app.name } }),
    });
    const data = (await response.json().catch(() => null)) as { status?: string; url?: string; fields?: { name?: string; label?: string }[]; alternatives?: { slug?: string; name?: string }[] } | null;
    const decision = planConnect({ signedOut: false, status: response.status, url: data?.url, secret: data?.status === "secret", slug: app.slug });
    if (decision.signIn) {
      tab?.close();
      setConnections((current) => mergeConnection(current, app, "signedout"));
      window.location.assign(decision.signIn);
      return true;
    }
    if (data?.status === "secret") {
      tab?.close();
      const fields = (data.fields ?? []).flatMap((field) => (field.name && field.label ? [{ name: field.name, label: field.label }] : []));
      setConnections((current) => mergeConnection(current, app, "secret", fields));
      return true;
    }
    if (data?.status === "unavailable") {
      tab?.close();
      const alternatives = (data.alternatives ?? []).flatMap((item) => (item.slug && item.name ? [{ slug: item.slug, name: item.name }] : []));
      setConnections((current) => mergeConnection(current, app, "unavailable", [], alternatives));
      return true;
    }
    if (data?.status === "connected") {
      tab?.close();
      setCardError("");
      setConnections((current) => mergeConnection(current, app, "connected"));
      return true;
    }
    if (data?.url && isComposioConnectUrl(data.url)) {
      if (tab) {
        tab.location.href = data.url;
        tab.opener = null;
      } else {
        window.location.assign(data.url);
      }
      return true;
    }
    tab?.close();
    setConnections((current) => mergeConnection(current, app, "needed"));
    setCardError("I couldn't open the connection.");
    return false;
  }

  async function submitSecret(app: PlanApp, values: Record<string, string>) {
    setConnections((current) => mergeConnection(current, app, "pending"));
    const response = await fetch("/api/automatia/connect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "secret", app: { slug: app.slug, name: app.name }, values }),
    });
    const data = (await response.json().catch(() => null)) as { status?: string; message?: string } | null;
    if (data?.status === "connected") {
      setConnections((current) => mergeConnection(current, app, "connected"));
      pushNote("note", `${app.name} is connected.`);
      return;
    }
    setConnections((current) => mergeConnection(current, app, "secret"));
    pushNote("error", data?.message || "That key was rejected. Check it and try again.");
  }

  const connectedKey = (connections ?? [])
    .filter((item) => item.status === "connected")
    .map((item) => item.slug)
    .sort()
    .join(",");

  useEffect(() => {
    if (stage !== "choose" || !plan) return;
    const asked = planNeeds(plan);
    if (!asked.length) {
      setStage(activeQuestion(plan) ? "ready" : "gaps");
      return;
    }
    let stop = false;
    void fetch("/api/automatia/capabilities", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ needs: asked }) })
      .then(async (response) => (response.ok ? response.json() : { needs: [], signedOut: response.status === 401 }))
      .then((data: { needs?: { id?: string; text?: string; apps?: { slug?: string; name?: string; connected?: boolean; signedOut?: boolean }[] }[]; signedOut?: boolean }) => {
        if (stop) return;
        const parsed = (data.needs ?? []).flatMap((item) => {
          if (!item.id || !item.text) return [];
          const apps = (item.apps ?? []).flatMap((app) => (app.slug && app.name ? [{ slug: app.slug, name: app.name, connected: app.connected === true, signedOut: app.signedOut === true || data.signedOut === true }] : []));
          return [{ id: item.id, text: item.text, apps }];
        });
        const next = parsed.some((item) => item.apps.length > 0) ? parsed : choiceNeedsFromPlan(plan, data.signedOut === true);
        setNeeds(next);
        setPace((current) => {
          if (!current) return current;
          return {
            ...current,
            steps: current.steps.map((step) => {
              const found = next.find((item) => item.id === step.id);
              if (!found || found.apps.length === 0) return step;
              return {
                ...step,
                apps: found.apps.map((app) => ({
                  ...app,
                  connected: app.connected || step.apps.some((previous) => (previous.slug === app.slug || previous.name === app.name) && previous.connected === true),
                })),
              };
            }),
          };
        });
      })
      .catch(() => {
        if (!stop) setNeeds(choiceNeedsFromPlan(plan, true));
      });
    return () => {
      stop = true;
    };
  }, [stage, plan]);

  useEffect(() => {
    const signedOut = (connections ?? []).some((item) => item.status === "signedout");
    if (!signedOut) return;
    setPace((current) => {
      if (!current || current.steps.every((step) => step.apps.every((app) => app.signedOut))) return current;
      return { ...current, steps: current.steps.map((step) => ({ ...step, apps: step.apps.map((app) => ({ ...app, signedOut: true })) })) };
    });
  }, [connections]);

  useEffect(() => {
    if (!plan || pace) return;
    const spoken = log.some((entry) => entry.type === "assistant" && entry.text.trim().length > 0);
    const hasCard = log.some((entry) => entry.type === "choices" && entry.needs.length > 0);
    const opening = log.some((entry) => entry.id === "opening" && entry.type === "assistant");
    if (!opening && !spoken && !hasCard) return;
    if (hasCard && stage !== "choose") {
      setStage("choose");
      return;
    }
    if (spoken && !hasCard && stage !== "choose") return;
    const signedOut = (connections ?? []).some((item) => item.status === "signedout");
    const steps = stage === "choose" || hasCard ? choiceNeedsFromPlan(plan, signedOut) : [];
    const reply = friendlyReply({ request: plan.request, steps: plan.steps });
    setPace(paceForLog(reply, steps, log));
  }, [stage, plan, pace, connections, log]);

  const clock = useRef({ reply: "", at: 0 });
  if (pace && clock.current.reply !== pace.reply) clock.current = { reply: pace.reply, at: 0 };
  useEffect(() => {
    if (!pace || pace.instant) return;
    if (pace.shown >= pace.reply.length && pace.visible >= 1) return;
    if (!clock.current.at) clock.current.at = performance.now();
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches === true;
    const timer = window.setTimeout(() => {
      const elapsed = performance.now() - clock.current.at;
      setPace((current) => (current ? applyPresentation(current, elapsed, reduced) : current));
    }, reduced ? 0 : pace.shown === 0 && pace.visible === 0 ? PRELUDE_MS : 32);
    return () => window.clearTimeout(timer);
  }, [pace]);

  useEffect(() => {
    if (!pace) return;
    const marks = [
      ...(connections ?? []).filter((item) => item.status === "connected").map((item) => ({ slug: item.slug, name: item.name })),
      ...(returnedApp ? [{ slug: returnedApp, name: returnedApp }] : []),
    ];
    if (marks.length === 0) return;
    setPace((current) => (current ? noteConnection(current, marks) : current));
  }, [connectedKey, returnedApp, pace, connections]);

  useEffect(() => {
    if (!pace) return;
    setLog((entries) => applyPace(entries, pace) as typeof entries);
    if (pace.summary && pace.closing.length > 0 && pace.closingShown >= pace.closing.length) setShowRun(true);
  }, [pace]);

  useEffect(() => {
    if (!pace || pace.instant || pace.summary || pace.bridging || pace.visible < 1 || pace.shown < pace.reply.length) return;
    const step = pace.steps[pace.visible - 1];
    const app = step?.apps[0];
    if (!step || step.picked || !app || (!app.builtIn && !app.connected)) return;
    const timer = window.setTimeout(() => setPace((current) => (current ? beginBridge(current) : current)), 700);
    return () => window.clearTimeout(timer);
  }, [pace]);

  useEffect(() => {
    if (!pace) return;
    const typing = (pace.bridging && pace.bridgeShown < pace.bridge.length) || (pace.summary && pace.closingShown < pace.closing.length);
    if (!typing) return;
    const timer = window.setTimeout(() => setPace((current) => (current ? tickBridge(current) : current)), 32);
    return () => window.clearTimeout(timer);
  }, [pace]);

  async function pickNeed(id: string, slug: string, name: string): Promise<boolean> {
    setCardError("");
    if (!slug) {
      setNeeds((current) => current.map((item) => (item.id === id ? { ...item, picked: undefined } : item)));
      return false;
    }
    if (!plan) {
      setCardError("I couldn't move past that step.");
      return false;
    }
    const signedOut = (connections ?? []).some((item) => item.status === "signedout");
    const fromPlan = choiceNeedsFromPlan(plan, signedOut);
    const fromLog = log.flatMap((entry) => (entry.type === "choices" ? entry.needs : []));
    const known = pace?.steps.length ? pace.steps : fromPlan.length ? fromPlan : fromLog;
    const steps = known.some((item) => item.id === id) ? known : [...known, ...fromLog.filter((item) => item.id === id)];
    const reply = friendlyReply({ request: plan.request, steps: plan.steps });
    const base = pace ?? paceForLog(reply, steps, log);
    const result = acceptStep({ ...base, steps }, id);
    if (!result.ok) {
      setCardError("I couldn't move past that step.");
      return false;
    }
    setPace(result.state);
    const next = result.state.steps;
    setNeeds(next);
    if (next.some((item) => item.apps.length > 0 && !item.picked)) return true;
    let updated = plan;
    for (const item of next) {
      if (!item.picked) continue;
      const step = updated.steps.find((entry) => entry.id === item.id);
      if (!step?.tool || step.tool.split("_")[0]?.toLowerCase() === item.picked) {
        updated = { ...updated, steps: updated.steps.map((entry) => (entry.id === item.id ? { ...entry, app: { slug: item.picked ?? entry.app?.slug ?? "", name } } : entry)) };
        continue;
      }
      const response = await fetch("/api/automatia/capabilities", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ resolve: { toolkit: item.picked, text: `${plan.request ?? ""} ${item.text}` } }) });
      const data = (await response.json().catch(() => null)) as { tool?: string; title?: string } | null;
      updated = {
        ...updated,
        steps: updated.steps.map((entry) => (entry.id === item.id ? { ...entry, tool: data?.tool || entry.tool, title: data?.title || entry.title, app: { slug: item.picked ?? "", name } } : entry)),
      };
    }
    setPhase({ name: "ready", plan: updated, request, editing: false, notice: "" });
    return true;
  }

  useEffect(() => {
    if (!plan || activeQuestion(plan) || stage !== "gaps") return;
    let stop = false;
    const steps = plan.steps.map((step) => ({ id: step.id, title: step.title, tool: step.tool, app: step.app, missing: step.missing, args: mergedArgs(step, fills) }));
    void fetch("/api/automatia/gaps", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ steps, request }) })
      .then(async (response) => (response.ok ? response.json() : { gaps: localGaps(plan, fills) }))
      .then((data: { gaps?: { step_id?: string; field?: string; pick?: boolean; label?: string; options?: { id?: string; label?: string }[] }[]; filled?: { step_id?: string; field?: string; value?: string; display?: string }[] }) => {
        if (stop) return;
        const incoming = (data.filled ?? []).flatMap((item) => {
          if (!item.step_id || !item.field || typeof item.value !== "string" || !item.value) return [];
          return [{ stepId: item.step_id, field: item.field, value: item.value, display: item.display || item.value }];
        });
        const fresh = incoming.filter((item) => !fills.some((existing) => existing.stepId === item.stepId && existing.field === item.field && existing.value === item.value));
        const merged = fresh.length ? [...fills.filter((item) => !fresh.some((next) => next.stepId === item.stepId && next.field === item.field)), ...fresh] : fills;
        if (fresh.length) setFills(merged);
        const next = data.gaps?.[0];
        if (next?.step_id && next.field) {
          const step = plan.steps.find((item) => item.id === next.step_id);
          const options = (next.options ?? []).flatMap((option) => (option.id && option.label ? [{ id: option.id, label: option.label }] : []));
          setGap({
            stepId: next.step_id,
            field: next.field,
            label: next.label || askForField(next.field, step?.app?.name || "that app", "", step?.title || ""),
            pick: next.pick !== false,
            appName: step?.app?.name || "that app",
            appSlug: step?.app?.slug || "",
            logo: null,
            ...(options.length ? { options } : {}),
          });
          return;
        }
        setGap(null);
        const sensitive = sensitiveLine(plan.steps.map((step) => ({ title: step.title, appName: step.app?.name })));
        setConfirmText([lineFor(plan, merged, request), sensitive].filter(Boolean).join(" "));
        setStage("confirm");
      })
      .catch(() => {
        if (stop) return;
        setGap(null);
        const sensitive = sensitiveLine(plan.steps.map((step) => ({ title: step.title, appName: step.app?.name })));
        setConfirmText([lineFor(plan, fills, request), sensitive].filter(Boolean).join(" "));
        setStage("confirm");
      });
    return () => {
      stop = true;
    };
  }, [plan, fills, stage, request, connectedKey]);

  async function answerGap(value: string, display: string) {
    if (!gap) return;
    const chosen = gap.options?.find((option) => option.id === value);
    const resolved = chosen ? { value: chosen.id, display: chosen.label } : gap.pick ? await resolvePick(gap, value, display) : { value, display };
    if (!resolved) {
      pushNote("error", "Pick one from the list.");
      return;
    }
    setLog((entries) => [...entries, { id: nextId("user"), type: "user", text: resolved.display, small: true }]);
    setFills((current) => [...current.filter((item) => !(item.stepId === gap.stepId && item.field === gap.field)), { stepId: gap.stepId, field: gap.field, value: resolved.value, display: resolved.display }]);
    setGap(null);
    setStage("gaps");
  }

  async function answerFix(value: string, display: string) {
    if (!fix || !plan) return;
    const resolved = await resolvePick(fix, value, display);
    if (!resolved) {
      pushNote("error", "Pick one from the list.");
      return;
    }
    const nextFills = [...fills.filter((item) => !(item.stepId === fix.stepId && item.field === fix.field)), { stepId: fix.stepId, field: fix.field, value: resolved.value, display: resolved.display }];
    setFills(nextFills);
    setLog((entries) => [...entries, { id: nextId("user"), type: "user", text: resolved.display, small: true }]);
    const ids = plan.steps.filter((step) => step.writes || step.risky || step.requires_approval).map((step) => step.id);
    const retryFrom = fix.stepId;
    setFix(null);
    await runApproved(ids, retryFrom, nextFills);
  }

  const loadKind: LoadKind = phase.name === "loading" ? "plan" : waitKind ?? "update";
  const chatPlan = phase.name === "ready" ? phase.plan : null;
  const context: ChatContext = {
    approving,
    stepRunning,
    connections: connections ?? undefined,
    stage,
    confirmText,
    gap,
    fix,
    needs,
    showRun,
    streaming: Boolean(pace && !pace.instant && pace.shown < pace.reply.length),
    thinking: Boolean(pace && !pace.instant && pace.shown === 0 && pace.reply.length > 0),
    highlighted: highlight,
    runBlock: plan ? runBlock(plan.steps.map((step) => ({ ...step, missing: step.missing.filter((field) => !fills.some((fill) => fill.stepId === step.id && fill.field === field)) }))) : "",
    cardError,
  };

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
      swap={{
        stepId: swapFor,
        list: swapList,
        query: swapQuery,
        busy: swapBusy,
        error: swapError,
        onOpen: (id) => {
          lastCard.current = { kind: "change", id };
          return openSwap(id);
        },
        onQuery: setSwapQuery,
        onSearch: searchSwap,
        onChoose: (tool) => void chooseTool(tool),
        onRemove: (index) => void runWorkflow("remove", { index }),
        onAdd: (index, text) => void runWorkflow("add", { index: index + 1, text }),
        onPreview: () => {
          if (!plan) {
            setCardError("I couldn't preview that.");
            return;
          }
          const ids = plan.steps.filter((step) => step.tool && (isUtilityTool(step.tool) || classifyEffect(step.tool) === "read")).map((step) => step.id);
          lastCard.current = { kind: "preview", ids };
          void runApproved(ids, undefined, undefined, true);
        },
        onSave: () => pushNote("note", "I'll keep this as an automation."),
      }}
      offerBusy={actionBusy}
      context={context}
      onDraft={setDraft}
      onSend={(value, apps) => void sendChat(value, apps)}
      onAnswer={(question, value, display, silent) => void submitAnswer(question, value, display, silent)}
      onOptional={(stepId, field, value) => void submitOptional(stepId, field, value)}
      onReview={reviewRun}
      onRun={(ids) => {
        lastCard.current = { kind: "run", ids };
        return runApproved(ids);
      }}
      onCloseReview={() => setApproving(false)}
      onCancel={cancelPlan}
      onReset={resetPlan}
      onExample={() => setDraft(EXAMPLE)}
      onAcceptOffer={() => void runWorkflow("accept")}
      onCancelOffer={() => void runWorkflow("cancel")}
      onPickNeed={(id, slug, name) => {
        lastCard.current = { kind: "accept", id, slug, name };
        return pickNeed(id, slug, name);
      }}
      onConnect={(app) => {
        lastCard.current = { kind: "connect", app };
        return connectApp(app);
      }}
      onRetryCard={() => {
        const last = lastCard.current;
        if (!last) return;
        if (last.kind === "accept" && last.id) void pickNeed(last.id, last.slug ?? "chosen", last.name ?? "this");
        if (last.kind === "connect" && last.app) void connectApp(last.app);
        if (last.kind === "change" && last.id) void openSwap(last.id);
        if (last.kind === "preview") void runApproved(last.ids ?? [], undefined, undefined, true);
        if (last.kind === "run") void runApproved(last.ids ?? []);
      }}
      onSecret={(app, values) => void submitSecret(app, values)}
      onGap={(value, display) => void answerGap(value, display)}
      onFix={(value, display) => void answerFix(value, display)}
      onAgain={() => {
        if (!plan) return;
        const ids = plan.steps.filter((step) => step.writes || step.risky || step.requires_approval).map((step) => step.id);
        void runApproved(ids);
      }}
      onUtilityMode={(stepId, mode) => {
        if (!plan) return;
        setPhase({
          name: "ready",
          plan: {
            ...plan,
            steps: plan.steps.map((step) => (step.id === stepId ? { ...step, args: { ...step.args, mode: { value: mode, source: "mode", auto: true } } } : step)),
          },
          request,
          editing: false,
          notice: phase.name === "ready" ? phase.notice : "",
        });
      }}
    />
  );
}

function mergeConnection(current: AppConnection[] | null, app: PlanApp, status: AppConnection["status"], fields: { name: string; label: string }[] = [], alternatives: { slug: string; name: string }[] = []): AppConnection[] {
  const previous = (current ?? []).find((item) => item.slug === app.slug);
  const next = (current ?? []).filter((item) => item.slug !== app.slug);
  const keptFields = fields.length ? fields : previous?.fields ?? [];
  const keptAlternatives = alternatives.length ? alternatives : previous?.alternatives ?? [];
  return [...next, { slug: app.slug, name: app.name, status, ...(status !== "connected" && keptFields.length ? { fields: keptFields } : {}), ...(status === "unavailable" && keptAlternatives.length ? { alternatives: keptAlternatives } : {}) }];
}

function parseRunEvent(line: string): { type: "step"; step_id: string; status: "running" | "done" | "failed"; text: string; items: { title: string; subtitle: string }[]; link: string | null; field: string | null; data?: unknown } | { type: "done" } | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as { type?: string; step_id?: string; status?: string; text?: string; items?: { title?: string; subtitle?: string }[]; link?: string | null; field?: string | null; data?: unknown };
    if (parsed.type === "done") return { type: "done" };
    if (parsed.type === "step" && parsed.step_id && (parsed.status === "running" || parsed.status === "done" || parsed.status === "failed") && typeof parsed.text === "string") {
      const items = Array.isArray(parsed.items) ? parsed.items.flatMap((item) => (typeof item.title === "string" ? [{ title: item.title, subtitle: typeof item.subtitle === "string" ? item.subtitle : "" }] : [])) : [];
      return { type: "step", step_id: parsed.step_id, status: parsed.status, text: parsed.text, items, link: typeof parsed.link === "string" ? parsed.link : null, field: typeof parsed.field === "string" ? parsed.field : null, data: parsed.data };
    }
  } catch {
    return null;
  }
  return null;
}

function localGaps(plan: Plan, fills: { stepId: string; field: string; value: string }[]): { step_id: string; field: string; pick: boolean; label: string }[] {
  return plan.steps.flatMap((step) =>
    fieldGaps({ args: mergedArgs(step, fills), missing: step.missing }).map((gap) => ({
      step_id: step.id,
      field: gap.field,
      pick: gap.pick,
      label: askForField(gap.field, step.app?.name || "that app", "", step.title || ""),
    })),
  );
}

function mergedArgs(step: { id: string; args: Record<string, { value: unknown }> }, fills: { stepId: string; field: string; value: string }[]): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(step.args)) {
    if (field.value === undefined || field.value === "") continue;
    args[key] = field.value;
  }
  for (const fill of fills) if (fill.stepId === step.id) args[fill.field] = fill.value;
  return args;
}

function lineFor(plan: Plan, fills: { stepId: string; field: string; value: string; display: string }[], request: string): string {
  return confirmLine(
    plan.steps.map((step) => ({
      appName: step.app?.name?.trim() || "that app",
      title: step.title?.trim() || "do this",
      tool: step.tool,
      values: Object.entries(mergedArgs(step, fills)).flatMap(([field, value]) => {
        const fill = fills.find((item) => item.stepId === step.id && item.field === field);
        const display = fill?.display || (typeof value === "string" ? value : "");
        return display ? [{ field, display }] : [];
      }),
    })),
    askedForListener(request),
  );
}

async function resolvePick(ask: FieldAsk, value: string, display: string): Promise<{ value: string; display: string } | null> {
  const typed = display || value;
  if (ask.options && ask.options.length === 0) return acceptTypedPick({ typed, options: [], field: ask.field });
  const response = await fetch("/api/automatia/options", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ toolkit: ask.appSlug, name: ask.appName, field: ask.field, label: ask.label, query: typed.replace(/^#/, "") }),
  });
  const data = (await response.json().catch(() => null)) as { mode?: string; value?: string; label?: string; options?: { id?: string; label?: string }[] } | null;
  if (data?.mode === "fill" && data.value) return { value: data.value, display: data.label || data.value };
  const options = (data?.options ?? []).flatMap((option) => (option.id && option.label ? [{ id: option.id, label: option.label }] : []));
  if (!response.ok || data?.mode === "link" || data?.mode === "skip" || data?.mode === "type") return acceptTypedPick({ typed, options, field: ask.field });
  return acceptTypedPick({ typed, options, field: ask.field });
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
