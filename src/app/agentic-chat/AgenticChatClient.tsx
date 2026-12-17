"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, type UIMessage } from "ai";
import Link from "next/link";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { parseAskInput } from "@/agentic/ask";
import { COMPUTER_CONTINUE_TEXT, isComputerContinueText, nextComputerContinue } from "@/agentic/computer-continue";
import { CLAUDE_MODEL_ID, listModels } from "@/agentic/models";
import type { RunNote } from "@/agentic/schedules";
import type { AskOption } from "@/agentic/types";
import { DesktopPanel } from "@/components/DesktopPanel";
import { useMobileViewport } from "@/components/use-mobile-viewport";
import { validScheduleGoal } from "@/agentic/schedule-goal";
import { EmptyArt } from "@/components/illustrations";
import { mutate } from "@/lib/mutate";
import { capture } from "@/lib/analytics";
import { REPLAY_MASK_CLASS, agentRunTransition } from "@/lib/posthog";
import { isSignInError, readableError } from "@/lib/readable-error";
import { notify } from "@/lib/toast";
import { SchedulePicker, emptyDraft, type ScheduleDraftInput } from "@/components/SchedulePicker";
import { AgentList, type AgentThread } from "./agent-list";
import { MobileAgentsDrawer, MobileChatBar, MobileChatMenu, PlanSheet } from "./mobile-chat";
import { ApprovalCard, AskOptionCards, Composer, ConnectCard, MessageList, ModelPicker, SidePanels, TypingIndicator, type PublicModelCard } from "./chat-ui";

type AskData = {
  question: string;
  choices: string[];
  options: AskOption[];
  multiSelect: boolean;
  allowCustom: boolean;
};

type Data = {
  thread: { threadId: string };
  todo: { items: TodoItem[] };
  ask: AskData & { id?: string };
  connect: { id?: string; app: string; url: string };
  approval: { id?: string; tool: string; args: Record<string, unknown>; summary: string };
  hold: { id: string; status: "pending" | "resolved"; error?: string; resolution?: { label: string; selected?: string[] } };
  verify: { score: number; label: string; ungrounded: boolean; feedback: string };
  computer: { streamUrl: string; sandboxId: string };
  computerContinue: { token: string };
};

type AgenticMessage = UIMessage<{ at?: number }, Data>;
type ResolveBody = {
  id?: string;
  kind?: "ask" | "approval" | "connect";
  decision?: string;
  text?: string;
  args?: Record<string, unknown>;
  selected?: string[];
  connected?: boolean;
};
type TodoItem = { id: string; title: string; status: string };
type Thread = AgentThread;

export type AgenticChatViewProps = {
  threads: Thread[];
  signedOut: boolean;
  messages: AgenticMessage[];
  ask: Data["ask"] | null;
  approval: Data["approval"] | null;
  connects: Data["connect"][];
  todos: TodoItem[];
  verify: Data["verify"] | null;
  computer: Data["computer"] | null;
  computerOpen: boolean;
  draft: string;
  editArgs: string;
  busy: boolean;
  error: string | null;
  pendingText?: string | null;
  keyboardInset: number;
  scrollerRef?: Ref<HTMLDivElement>;
  onScroll?: () => void;
  onNewChat: () => void;
  onOpenThread: (id: string) => void;
  activeId?: string | null;
  onRename?: (id: string, title: string) => void;
  onDelete?: (id: string) => void;
  onPin?: (id: string, pinned: boolean) => void;
  onDuplicate?: (id: string) => void;
  onSchedule?: (id: string) => void;
  picker?: ReactNode;
  notes?: RunNote[];
  notice?: string | null;
  lowBalance?: boolean;
  onDraft: (value: string) => void;
  onSubmit: (text: string) => void;
  onToggleComputer: () => void;
  onEditArgs: (value: string) => void;
  title?: string;
  resolvingId?: string | null;
  resumeNote?: string | null;
  settled?: Record<string, { status: "pending" | "resolved"; label?: string; selected?: string[]; error?: string }>;
  onApprove: (id?: string) => void;
  onEditApproval: (id?: string) => void;
  onReject: (id?: string) => void;
  onAnswerAsk?: (id: string | undefined, text: string, selected?: string[]) => void;
  onRetry?: () => void;
  onConnected?: (id: string | undefined, app: string) => void;
  loadedHolds?: LoadedHold[];
  onStop?: () => void;
  models?: PublicModelCard[];
  modelId?: string | null;
  onModel?: (id: string) => void;
};

export default function AgenticChatClient() {
  const threadRef = useRef<string | null>(null);
  const resumeRef = useRef<Record<string, unknown> | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [threads, setThreads] = useState<Thread[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const [computerOpen, setComputerOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [editArgs, setEditArgs] = useState("");
  const [pendingText, setPendingText] = useState<string | null>(null);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [resumeNote, setResumeNote] = useState<string | null>(null);
  const [settled, setSettled] = useState<Record<string, { status: "pending" | "resolved"; label?: string; selected?: string[]; error?: string }>>({});
  const [loadedHolds, setLoadedHolds] = useState<LoadedHold[]>([]);
  const resolvingRef = useRef<string | null>(null);
  const retryRef = useRef<ResolveBody | null>(null);
  const [models, setModels] = useState<PublicModelCard[]>([]);
  const [modelId, setModelId] = useState<string | null>(null);
  const [notes, setNotes] = useState<RunNote[]>([]);
  const [picker, setPicker] = useState<ScheduleDraftInput | null>(null);
  const [pickerThread, setPickerThread] = useState<string | null>(null);
  const [pickerError, setPickerError] = useState<string | null>(null);
  const [pickerBusy, setPickerBusy] = useState(false);
  const [goalSuggestion, setGoalSuggestion] = useState("");
  const [goalLoading, setGoalLoading] = useState(false);
  const goalToken = useRef(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [lowBalance, setLowBalance] = useState(false);
  const lowBalanceTold = useRef(false);
  const modelRef = useRef<string | null>(null);
  const pinned = useRef(true);
  const keyboardWasOpen = useRef(false);
  const viewport = useMobileViewport();
  const preview = usePreviewMode();

  const transport = useMemo(
    () =>
      new DefaultChatTransport<AgenticMessage>({
        api: "/api/agentic-chat",
        prepareSendMessagesRequest: ({ messages, body }) => {
          const resume = resumeRef.current;
          resumeRef.current = null;
          return { body: { ...body, messages, threadId: threadRef.current, resume, modelId: modelRef.current } };
        },
      }),
    []
  );

  const { messages, sendMessage, status, error, setMessages, stop } = useChat<AgenticMessage>({ transport });
  const busy = status === "submitted" || status === "streaming";
  const statusBefore = useRef(status);
  useEffect(() => {
    const previous = statusBefore.current;
    statusBefore.current = status;
    const outcome = agentRunTransition(previous, status);
    if (!outcome || preview) return;
    capture(outcome, { source: "chat", model: modelRef.current });
  }, [status, preview]);
  const ask = latest(messages, "data-ask");
  const approval = latest(messages, "data-approval");
  const connects = all(messages, "data-connect");
  const todos = latest(messages, "data-todo")?.items ?? [];
  const verify = latest(messages, "data-verify");
  const computer = latest(messages, "data-computer");
  const continueToken = latest(messages, "data-computerContinue")?.token ?? null;
  const followedContinue = useRef<string | null>(null);
  const continueCount = useRef(0);

  useEffect(() => {
    const found = latest(messages, "data-thread");
    if (found?.threadId) {
      threadRef.current = found.threadId;
      setActiveId(found.threadId);
    }
  }, [messages]);

  useEffect(() => {
    if (approval) setEditArgs(JSON.stringify(approval.args, null, 2));
  }, [approval]);

  useEffect(() => {
    void fetch("/api/agentic-chat")
      .then(async (res) => {
        if (res.status === 401) {
          setSignedOut(true);
          return;
        }
        const json = (await res.json()) as { threads?: Thread[]; models?: PublicModelCard[]; modelId?: string | null; credits?: { low?: boolean } };
        setThreads(json.threads ?? []);
        setModels(json.models ?? []);
        const low = Boolean(json.credits?.low);
        setLowBalance(low);
        if (low && !lowBalanceTold.current) {
          lowBalanceTold.current = true;
          notify("Credits are running low.", "warning");
        }
        setModelId((current) => current ?? json.modelId ?? null);
        if (!modelRef.current && json.modelId) modelRef.current = json.modelId;
      })
      .catch(() => undefined);
  }, [busy]);

  useEffect(() => {
    if (!pendingText) return;
    if (lastUserText(messages) === pendingText || error) setPendingText(null);
  }, [messages, pendingText, error]);

  useEffect(() => {
    const url = computer?.streamUrl;
    if (!url) return;
    setComputerOpen(true);
  }, [computer?.streamUrl]);

  useEffect(() => {
    const token = nextComputerContinue(continueToken, followedContinue.current, busy || Boolean(preview) || signedOut);
    if (!token || continueCount.current >= 40) return;
    followedContinue.current = token;
    continueCount.current += 1;
    resumeRef.current = { continueComputer: true };
    void sendMessage({ text: COMPUTER_CONTINUE_TEXT });
  }, [continueToken, busy, preview, signedOut, sendMessage]);

  useLayoutEffect(() => {
    const node = scroller.current;
    if (!node) return;
    if (viewport.open && !keyboardWasOpen.current) pinned.current = true;
    keyboardWasOpen.current = viewport.open;
    if (!pinned.current) return;
    node.scrollTop = node.scrollHeight;
  }, [messages, pendingText, busy, ask, approval, viewport.open, viewport.height]);

  async function deleteAgent(id: string) {
    const res = await mutate(`/api/agentic-chat?threadId=${encodeURIComponent(id)}`, {
      method: "DELETE",
      success: "Agent deleted",
      failure: "Could not delete that agent.",
    });
    if (!res.ok) return;
    setThreads((current) => current.filter((thread) => thread.id !== id));
    setLoadedHolds([]);
    if (threadRef.current === id) {
      threadRef.current = null;
      setActiveId(null);
      setMessages([]);
    }
  }

  async function pinAgent(id: string, pinned: boolean) {
    const res = await mutate("/api/agentic-chat", {
      method: "PATCH",
      body: { threadId: id, pinned },
      success: pinned ? "Pinned" : "Unpinned",
      failure: "Could not update that agent.",
    });
    if (!res.ok) return;
    setThreads((current) => {
      const next = current.map((thread) => (thread.id === id ? { ...thread, pinned } : thread));
      return [...next.filter((thread) => thread.pinned), ...next.filter((thread) => !thread.pinned)];
    });
  }

  async function duplicateAgent(id: string) {
    const res = await mutate<{ thread?: Thread }>("/api/agentic-chat", {
      method: "PATCH",
      body: { threadId: id, duplicate: true },
      failure: "Could not duplicate that agent.",
      outcome: (data) => {
        const thread = (data as { thread?: Thread } | null)?.thread;
        return thread ? { tone: "success", message: "Agent duplicated" } : { tone: "error", message: "Could not duplicate that agent." };
      },
    });
    if (!res.ok) return;
    const json = res.data;
    if (!json.thread) return;
    setThreads((current) => [json.thread!, ...current]);
  }

  async function renameAgent(id: string, raw: string) {
    const title = raw.replace(/\s+/g, " ").trim().slice(0, 80);
    if (!title) return;
    const res = await mutate("/api/agentic-chat", {
      method: "PATCH",
      body: { threadId: id, title },
      success: "Agent renamed",
      failure: "Could not rename that agent.",
    });
    if (!res.ok) return;
    setThreads((current) => current.map((thread) => (thread.id === id ? { ...thread, title } : thread)));
  }

  function showSnapshot(id: string, json: { messages?: { role: string; text: string; at?: number }[]; holds?: LoadedHold[] }) {
    const holds = json.holds ?? [];
    setLoadedHolds(holds);
    setSettled(Object.fromEntries(holds.map((hold) => [hold.id, { status: hold.status, label: hold.resolution?.label, selected: hold.resolution?.selected, error: hold.error }])));
    setMessages(
      (json.messages ?? []).map((message, index) => ({
        id: `${id}-${message.at ?? index}`,
        role: message.role as "user" | "assistant",
        metadata: { at: message.at ?? index },
        parts: [{ type: "text" as const, text: message.text }],
      }))
    );
  }

  async function openThread(id: string) {
    threadRef.current = id;
    setActiveId(id);
    const res = await fetch(`/api/agentic-chat?threadId=${encodeURIComponent(id)}`);
    if (!res.ok) return;
    const json = (await res.json()) as { messages?: { role: string; text: string; at?: number }[]; holds?: LoadedHold[]; notes?: RunNote[] };
    setNotes(json.notes ?? []);
    showSnapshot(id, json);
  }

  function setCardError(id: string, error: string) {
    if (!id) return;
    setSettled((current) => ({ ...current, [id]: { status: "pending", error } }));
  }

  function pendingAsk(): { id: string } | null {
    for (let i = loadedHolds.length - 1; i >= 0; i--) {
      const hold = loadedHolds[i];
      if (hold.kind !== "ask" || hold.status === "resolved") continue;
      if (settled[hold.id]?.status === "resolved") continue;
      return hold;
    }
    if (ask?.id && settled[ask.id]?.status !== "resolved") return { id: ask.id };
    return null;
  }

  function rememberHold(hold: LoadedHold) {
    if (!hold.kind) return;
    setLoadedHolds((current) => {
      const index = current.findIndex((item) => item.id === hold.id);
      if (index < 0) return [...current, hold];
      return current.map((item, i) => (i === index ? { ...item, ...hold } : item));
    });
  }

  async function watchInngest(threadId: string, holdId: string) {
    const waiting = "That could not be completed. It is still waiting, so you can try again.";
    let seen = "";
    for (let attempt = 0; attempt < 80; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const res = await fetch(`/api/agentic-chat?threadId=${encodeURIComponent(threadId)}`);
      if (!res.ok) continue;
      const json = (await res.json()) as { messages?: { role: string; text: string; at?: number }[]; holds?: LoadedHold[] };
      const hold = (json.holds ?? []).find((item) => item.id === holdId);
      const latest = [...(json.messages ?? [])].reverse().find((message) => message.role === "assistant")?.text ?? "";
      if (latest && latest !== seen) {
        seen = latest;
        setResumeNote("Continuing…");
        showSnapshot(threadId, json);
      } else {
        setResumeNote("Continuing…");
      }
      if (hold?.status === "pending" && hold.error) throw new Error(hold.error);
      if (hold?.status === "resolved") {
        showSnapshot(threadId, json);
        return;
      }
    }
    throw new Error(waiting);
  }

  async function resolveCard(body: ResolveBody) {
    const id = body.id || "";
    if (!id || resolvingRef.current) return;
    resolvingRef.current = id;
    retryRef.current = body;
    setResolvingId(id);
    setResumeNote("Continuing…");
    setSettled((current) => ({ ...current, [id]: { ...current[id], status: "pending", error: undefined } }));
    const waiting = "That could not be completed. It is still waiting, so you can try again.";
    try {
      const res = await mutate("/api/agentic-chat", {
        method: "POST",
        body: { threadId: threadRef.current, resolve: body, modelId: modelRef.current },
        read: "response",
        failure: waiting,
      });
      if (!res.ok || !res.response?.body) {
        setCardError(id, res.error || waiting);
        if (res.ok) notify(waiting, "error");
        if (!preview) capture("agent_run_failed", { source: "approval" });
        return;
      }
      const contentType = res.response.headers.get("content-type") || "";
      if (contentType.includes("application/json")) {
        const payload = (await res.response.json()) as { mode?: string; error?: string };
        if (payload.mode !== "inngest") throw new Error(payload.error || waiting);
        const threadId = threadRef.current;
        if (!threadId) throw new Error(waiting);
        await watchInngest(threadId, id);
        notify(actionNotice(body.decision), "success");
        if (!preview) capture("agent_run_completed", { source: "approval" });
        return;
      }
      const label = body.decision === "approve" ? "Approved" : body.decision === "edit" ? "Edited and approved" : body.decision === "reject" ? "Rejected" : body.decision === "connect" ? "Connected" : answerLabel(body.text || body.decision || "");
      let assistant = "";
      let failed = false;
      let failedMessage = "";
      const reader = res.response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          const payload = line.startsWith("data:") ? line.slice(5).trim() : "";
          if (!payload || payload === "[DONE]") continue;
          const event = JSON.parse(payload) as {
            type?: string;
            delta?: string;
            data?: LoadedHold;
            input?: { summary?: string };
            errorText?: string;
          };
          if (event.type === "text-delta" && event.delta) {
            assistant += event.delta;
            setResumeNote("Continuing…");
          }
          if (event.type === "reasoning-delta" && event.delta) setResumeNote(event.delta.slice(0, 180));
          if (event.type === "tool-input-available") setResumeNote(event.input?.summary ? `Working: ${event.input.summary.slice(0, 160)}` : "Continuing…");
          if (event.type === "data-hold" && event.data?.id) {
            const hold = event.data;
            if (hold.kind) rememberHold(hold);
            if (hold.status === "pending" && hold.error) {
              failed = true;
              failedMessage = hold.error;
            }
            setSettled((current) => ({
              ...current,
              [hold.id]: {
                status: hold.status,
                label: hold.resolution?.label,
                selected: hold.resolution?.selected,
                error: hold.error,
              },
            }));
          }
          if (event.type === "error") throw new Error(event.errorText || waiting);
        }
      }
      if (!failed) {
        setSettled((current) => ({ ...current, [id]: { status: "resolved", label, selected: body.selected, error: undefined } }));
        notify(actionNotice(body.decision), "success");
        if (!preview) capture("agent_run_completed", { source: "approval" });
      } else {
        setCardError(id, failedMessage || waiting);
        notify(readableError(failedMessage, waiting), "error");
        if (!preview) capture("agent_run_failed", { source: "approval" });
      }
      if (assistant.trim()) {
        setMessages((current) => [
          ...current,
          { id: `reply-${id}-${current.length}`, role: "assistant", parts: [{ type: "text", text: assistant }] },
        ]);
      }
    } catch (error) {
      const message = readableError(error instanceof Error ? error.message : "", waiting);
      setCardError(id, message);
      notify(message, "error");
      if (!preview) capture("agent_run_failed", { source: "approval" });
    } finally {
      resolvingRef.current = null;
      setResolvingId(null);
      setResumeNote(null);
    }
  }

  function openSchedule(id: string | null, name: string) {
    const token = ++goalToken.current;
    setPickerError(null);
    setPickerThread(id);
    setGoalSuggestion("");
    setPicker(emptyDraft(name || "Scheduled agent"));
    if (!id || id.startsWith("preview") || preview) {
      setGoalLoading(false);
      return;
    }
    setGoalLoading(true);
    void fetch("/api/schedules/goal", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ threadId: id }),
    })
      .then(async (res) => {
        const json = (await res.json().catch(() => ({}))) as { goal?: string };
        if (goalToken.current !== token || !res.ok || !json.goal) return;
        setGoalSuggestion(json.goal);
      })
      .catch(() => undefined)
      .finally(() => {
        if (goalToken.current === token) setGoalLoading(false);
      });
  }

  async function saveSchedule(draft: ScheduleDraftInput) {
    const threadId = pickerThread || threadRef.current;
    if (preview) {
      setNotice(`Saved “${draft.name || "this chat"}”. It will show on Schedule.`);
      notify("Schedule saved", "success");
      setPicker(null);
      return;
    }
    if (!threadId) {
      setPickerError("Send a message first so this chat has a goal.");
      return;
    }
    if (!validScheduleGoal(draft.goal)) {
      setPickerError("Say what this should do each run.");
      return;
    }
    setPickerBusy(true);
    setPickerError(null);
    const res = await mutate<{ schedule?: { nextRunAt?: string | null } }>("/api/schedules", {
      method: "POST",
      headers: { "content-type": "application/json", "x-timezone": draft.timezone },
      body: {
        threadId,
        name: draft.name,
        goal: draft.goal,
        kind: draft.kind,
        time: draft.time,
        weekday: draft.weekday,
        hours: draft.hours,
        cron: draft.cron,
        timezone: draft.timezone,
        notify: draft.notify,
        allowRisky: draft.allowRisky,
      },
      success: "Schedule saved",
      failure: "Could not save that schedule",
    });
    setPickerBusy(false);
    if (!res.ok) {
      setPickerError(res.error || "Could not save that schedule");
      return;
    }
    capture("schedule_created", { kind: draft.kind });
    const nextRunAt = res.data.schedule?.nextRunAt;
    const when = nextRunAt
      ? new Date(nextRunAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: draft.timezone })
      : "soon";
    setNotice(`Saved “${draft.name}”. Next run ${when}.`);
    setPicker(null);
  }

  function submit(text: string) {
    const trimmed = text.trim();
    if (!trimmed || busy || preview || resolvingRef.current) return;
    const waiting = pendingAsk();
    if (waiting) {
      setDraft("");
      pinned.current = true;
      void resolveCard({ id: waiting.id, kind: "ask", decision: trimmed, text: trimmed, selected: [trimmed] });
      return;
    }
    setDraft("");
    setPendingText(trimmed);
    pinned.current = true;
    capture("agent_chat_started", { new_thread: !threadRef.current });
    void sendMessage({ text: trimmed });
  }

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const thread = params.get("thread");
    if (thread) void openThread(thread);
    if (params.get("preview") === "schedule") openSchedule("preview-friday", "Friday recap");
  }, []);

  const showBudget = preview === "budget" && messages.length === 0;
  const showAsk = preview === "ask" && messages.length === 0;
  const showFormat = preview === "format" && messages.length === 0;
  const showAgents = preview === "agents" || preview === "schedule";
  const listedThreads = showAgents ? PREVIEW_THREADS : threads;
  const listedId = showAgents ? "preview-friday" : activeId;
  return (
    <AgenticChatView
      threads={listedThreads}
      signedOut={signedOut && !preview}
      messages={showAsk ? PREVIEW_MESSAGES : showFormat ? FORMAT_MESSAGES : preview === "credits" ? CREDITS_MESSAGES : messages.filter((message) => !isHiddenContinue(message))}
      ask={showBudget ? BUDGET_PREVIEW_ASK : showAsk ? PREVIEW_ASK : ask}
      approval={showAsk ? PREVIEW_APPROVAL : approval}
      connects={showAsk ? PREVIEW_CONNECTS : connects}
      todos={showAsk || showFormat ? PREVIEW_TODOS : todos}
      verify={verify}
      computer={computer}
      computerOpen={computerOpen}
      draft={draft}
      editArgs={editArgs}
      busy={busy}
      error={error?.message ?? null}
      pendingText={preview ? null : pendingText}
      keyboardInset={viewport.open ? Math.max(viewport.inset, 1) : 0}
      scrollerRef={scroller}
      onScroll={() => {
        const node = scroller.current;
        if (!node) return;
        pinned.current = node.scrollHeight - node.scrollTop - node.clientHeight < 80;
      }}
      onNewChat={() => {
        threadRef.current = null;
        setActiveId(null);
        setLoadedHolds([]);
        setSettled({});
        setMessages([]);
        setNotes([]);
        setNotice(null);
      }}
      onOpenThread={(id) => void openThread(id)}
      onSchedule={(id) => {
        const threadId = id || threadRef.current;
        if (threadId && !threadId.startsWith("preview")) void openThread(threadId);
        const list = showAgents ? PREVIEW_THREADS : threads;
        openSchedule(threadId, list.find((thread) => thread.id === threadId)?.title || "Scheduled agent");
      }}
      notes={notes}
      notice={notice}
      lowBalance={lowBalance || preview === "credits"}
      picker={picker ? <SchedulePicker key={pickerThread ?? "new"} initial={picker} goalSuggestion={goalSuggestion} goalLoading={goalLoading} busy={pickerBusy} error={pickerError} onClose={() => setPicker(null)} onSave={(draft) => void saveSchedule(draft)} /> : null}
      activeId={showAgents ? "preview-friday" : activeId}
      onRename={(id, title) => void renameAgent(id, title)}
      onDelete={(id) => void deleteAgent(id)}
      onPin={(id, pinned) => void pinAgent(id, pinned)}
      onDuplicate={(id) => void duplicateAgent(id)}
      onDraft={setDraft}
      onSubmit={submit}
      onToggleComputer={() => setComputerOpen((value) => !value)}
      onEditArgs={setEditArgs}
      title={(listedThreads.find((thread) => thread.id === listedId)?.title || "").trim() || "Autonomous Agent"}
      resolvingId={resolvingId}
      resumeNote={resumeNote}
      settled={settled}
      loadedHolds={loadedHolds}
      onApprove={(id) => void resolveCard({ id: id || approval?.id, kind: "approval", decision: "approve" })}
      onEditApproval={(id) => {
        try {
          void resolveCard({ id: id || approval?.id, kind: "approval", decision: "edit", args: JSON.parse(editArgs) as Record<string, unknown> });
        } catch {
          const message = "The edited JSON is not valid. It is still waiting, so you can try again.";
          setCardError(id || approval?.id || "", message);
          notify(message, "error");
        }
      }}
      onReject={(id) => void resolveCard({ id: id || approval?.id, kind: "approval", decision: "reject" })}
      onAnswerAsk={(id, text, selected) => void resolveCard({ id, kind: "ask", decision: text, text, selected })}
      onRetry={() => {
        const again = retryRef.current;
        if (again) void resolveCard(again);
      }}
      onConnected={(id, app) => {
        capture("app_connected", { app: app.slice(0, 80), source: "chat" });
        void resolveCard({ id, kind: "connect", decision: "connect", connected: true, text: app });
      }}
      models={preview && models.length === 0 ? PREVIEW_MODELS : models}
      modelId={preview && !modelId ? CLAUDE_MODEL_ID : modelId}
      onStop={() => stop()}
      onModel={(id) => {
        modelRef.current = id;
        setModelId(id);
        if (preview) {
          notify("Model updated", "success");
          return;
        }
        void mutate("/api/agentic-chat", {
          method: "POST",
          body: { modelOnly: true, modelId: id, threadId: threadRef.current },
          success: "Model updated",
          failure: "Could not change the model.",
        });
      }}
    />
  );
}

export function AgenticChatView({
  threads,
  signedOut,
  messages,
  ask,
  approval,
  connects,
  todos,
  verify,
  computer,
  computerOpen,
  draft,
  editArgs,
  busy,
  error,
  pendingText = null,
  keyboardInset,
  scrollerRef,
  onScroll,
  onNewChat,
  onOpenThread,
  activeId = null,
  onRename,
  onDelete,
  onPin,
  onDuplicate,
  onSchedule,
  picker = null,
  notes = [],
  notice = null,
  lowBalance = false,
  onDraft,
  onSubmit,
  onToggleComputer,
  onEditArgs,
  onApprove,
  onEditApproval,
  onReject,
  onAnswerAsk,
  onRetry,
  onConnected,
  title = "Autonomous Agent",
  resolvingId = null,
  resumeNote = null,
  settled = {},
  loadedHolds = [],
  onStop,
  models = [],
  modelId = null,
  onModel,
}: AgenticChatViewProps) {
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [agentsOpen, setAgentsOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [planOpen, setPlanOpen] = useState(false);
  const [modelOpen, setModelOpen] = useState(false);
  const echoed = Boolean(pendingText) && lastUserText(messages) === pendingText;
  const showOptimistic = Boolean(pendingText) && !echoed;
  const showTyping = busy || Boolean(pendingText) || Boolean(resolvingId);
  const questionOpen = Boolean(ask) || loadedHolds.some((hold) => hold.kind === "ask" && hold.status === "pending" && settled[hold.id]?.status !== "resolved");
  const quiet = messages.length === 0 && !showOptimistic && !ask && !approval && connects.length === 0;
  const desktop = computer?.streamUrl ? computer : null;
  const planActive = todos.length > 0 || Boolean(desktop);
  const selectedModel = models.find((model) => model.id === modelId);
  const modelLabel = selectedModel?.label ?? "Model";
  const freeModelNote = selectedModel?.provider === "modcluster"
    ? "Free model. It chats and can call tools. It does not see images or use the cloud desktop."
    : undefined;
  const agentActions = {
    threads,
    activeId,
    renamingId,
    renameDraft,
    onRenameDraft: setRenameDraft,
    onOpen: onOpenThread,
    onRename: (id: string, next: string) => {
      onRename?.(id, next);
      setRenamingId(null);
    },
    onStartRename: (id: string, next: string) => {
      setRenamingId(id);
      setRenameDraft(next);
    },
    onCancelRename: () => setRenamingId(null),
    onDelete: (id: string) => onDelete?.(id),
    onPin: (id: string, next: boolean) => onPin?.(id, next),
    onDuplicate: (id: string) => onDuplicate?.(id),
    onSchedule,
  };
  return (
    <div
      data-agentic-workspace
      data-keyboard-open={keyboardInset > 0 ? "true" : "false"}
      className="flex min-h-0 min-w-0 max-w-full flex-1 overflow-x-clip"
    >
      <DesktopPanel
        storageKey="pa.panel.chats"
        label="chats"
        edge="right"
        defaultWidth={208}
        minWidth={160}
        maxWidth={360}
        className="glass hidden min-h-0 min-w-0 shrink-0 border-r md:flex"
      >
        {({ collapsed, toggleButton }) => (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <div className={`flex items-center ${collapsed ? "justify-center py-2" : "justify-between gap-1 px-2 py-2"}`}>
              {!collapsed && (
                <div className="min-w-0 flex-1">
                  <p className="panel-label pl-1">Your Autonomous Agents</p>
                  <button type="button" className="min-h-11 px-1 text-left text-sm text-link" onClick={onNewChat}>
                    Create new Autonomous Agent
                  </button>
                </div>
              )}
              <div className="flex items-center">{toggleButton}</div>
            </div>
            <div aria-hidden={collapsed} inert={collapsed || undefined} className={collapsed ? "hidden" : "min-h-0 flex-1"}>
              <AgentList {...agentActions} />
            </div>
          </div>
        )}
      </DesktopPanel>
      <section className="flex min-h-0 min-w-0 max-w-full flex-1 flex-col">
        <MobileChatBar
          title={title}
          planActive={planActive}
          agentsOpen={agentsOpen}
          menuOpen={menuOpen}
          onOpenAgents={() => setAgentsOpen(true)}
          onOpenMenu={() => setMenuOpen(true)}
          onOpenPlan={() => setPlanOpen(true)}
        />
        <header data-desktop-header className="glass hidden shrink-0 items-center justify-between gap-3 border-b px-4 py-3 md:flex">
          <div className="min-w-0">
            <h1 className="truncate text-sm font-semibold">{title}</h1>
            <p className="truncate text-sm leading-5 text-muted">A truly autonomous agent. It thinks, acts and recovers on its own, and checks with you before anything risky.</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button type="button" data-schedule-action className="min-h-11 rounded-xl border border-line bg-panel px-3 text-xs font-semibold" onClick={() => onSchedule?.(activeId || "")}>
              Schedule
            </button>
            {onModel && <ModelPicker models={models} value={modelId} onChange={onModel} />}
            {verify && (
              <span className={`shrink-0 rounded-full px-2 py-1 text-xs font-semibold ${verify.ungrounded ? "bg-gold-soft text-gold" : "bg-mint-soft text-mint"}`}>
                Jev {verify.label} {Math.round((verify.score ?? 0) * 100)}
              </span>
            )}
          </div>
        </header>
        <div ref={scrollerRef} data-transcript onScroll={onScroll} className="min-h-0 min-w-0 flex-1 space-y-3 overflow-y-auto overflow-x-hidden px-3 py-3 [overflow-anchor:none] sm:px-4 sm:py-4 md:px-6">
          {(signedOut || (error ? isSignInError(error) : false)) && (
            <div className="surface max-w-md p-5">
              <p className="text-[15px] font-semibold text-ink">Sign in to start chatting</p>
              <p className="mt-1 text-sm leading-relaxed text-muted">Your chats stay with your account.</p>
              <Link href="/signin?next=/agentic-chat" className="btn-ink mt-4 text-sm">Sign in</Link>
            </div>
          )}
          {quiet && !signedOut && (
            <div className="mx-auto max-w-sm px-4 pt-10 text-center">
              <EmptyArt kind="chats" />
              <p className="mt-3 text-base font-semibold text-ink">{threads.length === 0 ? "Create your first Autonomous Agent" : "New Autonomous Agent"}</p>
              <p className="mt-1 text-sm leading-relaxed text-muted">Send a message to start. The name comes from that first message, and you can rename it.</p>
            </div>
          )}
          {lowBalance && (
            <p className="max-w-[min(40rem,100%)] rounded-2xl border border-gold/40 bg-gold-soft px-4 py-3 text-sm">
              Credits are running low. <Link href="/pricing" className="font-semibold underline">Top up or upgrade</Link>
            </p>
          )}
          {notice && <p className="max-w-[min(40rem,100%)] rounded-2xl border border-mint/30 bg-mint-soft px-4 py-3 text-sm text-mint">{notice}</p>}
          {notes.map((note) => (
            <article key={note.id} className="max-w-[min(40rem,100%)] rounded-2xl border border-line bg-panel px-4 py-3 text-sm shadow-sm">
              <p className="panel-label">Scheduled run · {note.status}</p>
              <p className={`${REPLAY_MASK_CLASS} mt-1 whitespace-pre-wrap text-[15px] leading-relaxed`}>{note.summary}</p>
              {note.href && (
                <Link href={note.href} className="mt-2 inline-flex min-h-11 items-center text-sm text-link">
                  Review this run
                </Link>
              )}
            </article>
          ))}
          <MessageList
            messages={messages}
            extras={transcriptCards(messages, { ask, approval, connects }, settled, loadedHolds).map((card) => ({
              after: card.after,
              id: card.id,
              node: (
                <TranscriptCard
                  card={card}
                  busy={resolvingId === card.id}
                  editArgs={editArgs}
                  onEditArgs={onEditArgs}
                  onApprove={() => onApprove(card.id)}
                  onEdit={() => onEditApproval(card.id)}
                  onReject={() => onReject(card.id)}
                  onAnswer={(text, selected) => (onAnswerAsk ? onAnswerAsk(card.id, text, selected) : onSubmit(text))}
                  onRetry={card.error ? onRetry : undefined}
                  onConnected={onConnected ? () => onConnected(card.id, card.connect?.app || "") : undefined}
                />
              ),
            }))}
          />
          {showOptimistic && (
            <article data-optimistic data-chat-message className={`${REPLAY_MASK_CLASS} ml-auto max-w-[min(40rem,100%)] break-words rounded-2xl rounded-br-md bg-ink px-4 py-3 text-[15px] leading-relaxed text-ground shadow-sm [overflow-wrap:anywhere]`}>
              {pendingText}
            </article>
          )}
          {showTyping && <TypingIndicator />}
          {resolvingId && <p data-resume-progress className="max-w-[min(40rem,100%)] text-sm text-muted">{resumeNote || "Continuing…"}</p>}
          {error && !isSignInError(error) && <p className={`${REPLAY_MASK_CLASS} break-words text-sm font-medium text-danger`}>{readableError(error)}</p>}
        </div>
        <details data-plan-panel className="relative z-10 hidden w-full min-w-0 shrink-0 border-t border-line bg-panel md:block lg:hidden">
          <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-3 px-3 py-2 text-sm font-semibold">
            <span>Plan and computer</span>
            <span className="flex items-center gap-2 text-muted">
              {desktop ? <span className="panel-label text-link">Live</span> : null}
              <span className="plan-chevron" aria-hidden="true" />
            </span>
          </summary>
          <div data-plan-scroll className="max-h-[min(40dvh,18rem)] overflow-y-auto overscroll-contain">
            <SidePanels todos={todos} computer={desktop} open={computerOpen} onToggle={onToggleComputer} desktopHint={freeModelNote} />
          </div>
        </details>
        <Composer draft={draft} ask={questionOpen} busy={busy} onDraft={onDraft} onSubmit={onSubmit} onStop={onStop} note={freeModelNote} />
        <MobileAgentsDrawer open={agentsOpen} onClose={() => setAgentsOpen(false)} onNewChat={onNewChat} {...agentActions} />
        <MobileChatMenu
          open={menuOpen}
          onClose={() => {
            setMenuOpen(false);
            setRenamingId(null);
          }}
          title={title}
          activeId={activeId}
          modelLabel={modelLabel}
          planActive={planActive}
          hasModel={Boolean(onModel && models.length)}
          renaming={Boolean(activeId) && renamingId === activeId}
          renameDraft={renameDraft}
          onRenameDraft={setRenameDraft}
          onStartRename={() => {
            if (!activeId) return;
            setRenamingId(activeId);
            setRenameDraft(title);
          }}
          onSaveRename={() => {
            if (!activeId) return;
            onRename?.(activeId, renameDraft);
            setRenamingId(null);
            setMenuOpen(false);
          }}
          onCancelRename={() => setRenamingId(null)}
          onSchedule={() => {
            setMenuOpen(false);
            onSchedule?.(activeId || "");
          }}
          onModel={() => {
            setMenuOpen(false);
            setModelOpen(true);
          }}
          onPlan={() => {
            setMenuOpen(false);
            setPlanOpen(true);
          }}
          onDelete={() => {
            if (!activeId) return;
            onDelete?.(activeId);
            setMenuOpen(false);
          }}
        />
        <PlanSheet open={planOpen} onClose={() => setPlanOpen(false)}>
          <SidePanels todos={todos} computer={desktop} open={computerOpen} onToggle={onToggleComputer} desktopHint={freeModelNote} />
        </PlanSheet>
        {onModel && <ModelPicker models={models} value={modelId} onChange={onModel} open={modelOpen} onOpenChange={setModelOpen} hideTrigger />}
      </section>
      <DesktopPanel
        storageKey="pa.panel.plan"
        label="plan and computer"
        edge="left"
        defaultWidth={288}
        minWidth={220}
        maxWidth={520}
        marker="desktop"
        className="glass hidden min-h-0 min-w-0 shrink-0 overflow-y-auto border-l lg:flex"
      >
        {({ collapsed, toggleButton }) => (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <div className={`flex ${collapsed ? "justify-center py-2" : "items-center justify-between px-2 pt-2"}`}>
              {!collapsed && <p className="panel-label pl-1">Plan</p>}
              {toggleButton}
            </div>
            <div aria-hidden={collapsed} inert={collapsed || undefined} className={collapsed ? "hidden" : "min-h-0 flex-1 overflow-y-auto"}>
              <SidePanels todos={todos} computer={desktop} open={computerOpen} onToggle={onToggleComputer} desktopHint={freeModelNote} />
            </div>
          </div>
        )}
      </DesktopPanel>
      {picker}
    </div>
  );
}

const PREVIEW_ASK: AskData = {
  question: "Which list should get the Friday recap?",
  choices: ["product", "leads", "both"],
  options: [
    { label: "Product team", value: "product", description: "The weekly list" },
    { label: "Leadership", value: "leads", description: "A short version for leads" },
    { label: "Both lists", value: "both" },
  ],
  multiSelect: false,
  allowCustom: true,
};

const PREVIEW_APPROVAL = {
  tool: "GMAIL_SEND_EMAIL",
  args: { to: "team@example.com" },
  summary: "Send the Friday recap",
};

const PREVIEW_CONNECTS = [{ app: "Gmail", url: "https://example.com/connect/gmail" }];

const PREVIEW_TODOS: TodoItem[] = [
  { id: "1", title: "Find the right list", status: "in_progress" },
  { id: "2", title: "Send the recap", status: "pending" },
];

const PREVIEW_MODELS: PublicModelCard[] = listModels({ ANTHROPIC_API_KEY: "preview" });

const PREVIEW_MESSAGES = [
  { id: "preview-user", role: "user" as const, parts: [{ type: "text" as const, text: "Send the Friday recap." }] },
  {
    id: "preview-agent",
    role: "assistant" as const,
    parts: [
      { type: "tool-search_tools", toolName: "search_tools", input: { summary: "Found Gmail", status: "ok" } },
      { type: "text" as const, text: "Which list should I use?" },
    ],
  },
] as AgenticMessage[];

const PREVIEW_THREADS: Thread[] = [
  { id: "preview-friday", title: "Friday recap", pinned: true },
  { id: "preview-inbox", title: "Inbox sweep" },
];

const BUDGET_PREVIEW_ASK: AskData & { id: string } = {
  id: "budget-preview",
  question: "This turn reached its active time budget. So far I used web_search. How should I continue?",
  choices: ["continue", "stop"],
  options: [
    { label: "Keep going", value: "continue", description: "Reset the timer and keep working on this task." },
    { label: "Stop here", value: "stop", description: "End this turn and keep what is already done." },
  ],
  multiSelect: false,
  allowCustom: true,
};

function answerLabel(text: string): string {
  if (text === "continue") return "Keep going";
  if (text === "stop") return "Stop here";
  return text || "Answered";
}

export function actionNotice(decision?: string): string {
  if (decision === "approve") return "Approved";
  if (decision === "edit") return "Edited and approved";
  if (decision === "reject") return "Rejected";
  if (decision === "connect") return "Connected";
  return "Answer sent";
}

const CREDITS_MESSAGES = [
  { id: "credits-user", role: "user" as const, parts: [{ type: "text" as const, text: "Keep going on the Friday recap." }] },
  {
    id: "credits-agent",
    role: "assistant" as const,
    parts: [{ type: "text" as const, text: "I stopped because this account is out of credits. Your chat is saved. [Top up or upgrade](https://agentdocker.io/pricing) to continue." }],
  },
] as AgenticMessage[];

function usePreviewMode() {
  const [mode, setMode] = useState<"ask" | "format" | "agents" | "schedule" | "credits" | "budget" | null>(null);
  useEffect(() => {
    const value = new URLSearchParams(window.location.search).get("preview");
    setMode(value === "ask" || value === "format" || value === "agents" || value === "schedule" || value === "credits" || value === "budget" ? value : null);
  }, []);
  return mode;
}

const FORMAT_MESSAGES = [
  { id: "format-user", role: "user" as const, parts: [{ type: "text" as const, text: "Plan the Friday recap." }] },
  {
    id: "format-agent",
    role: "assistant" as const,
    parts: [
      {
        type: "text" as const,
        text: [
          "### Friday recap",
          "",
          "Here is the plan I would run:",
          "",
          "- **Inbox** — pull the threads that need a reply",
          "- **Draft** — write a short recap with the open questions",
          "- ✅ **Wait** — ask before anything is sent",
          "",
          "The send stays blocked until you approve it. The tool id is `GMAIL_SEND_EMAIL`.",
          "",
          "```ts",
          "status: \"waiting\"",
          "```",
          "",
          "| Step | State |",
          "| --- | --- |",
          "| Read inbox | Done |",
          "| Draft recap | In progress |",
          "",
          "Notes live in the [approval guide](https://example.com/approvals).",
        ].join("\n"),
      },
    ],
  },
] as AgenticMessage[];

function lastUserText(messages: AgenticMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role !== "user") continue;
    const text = messages[i].parts.find((part) => part.type === "text" && "text" in part);
    if (text && "text" in text) return String(text.text ?? "");
  }
  return "";
}

type LoadedHold = {
  id: string;
  kind: "ask" | "approval" | "connect";
  status: "pending" | "resolved";
  at: number;
  question?: string;
  choices?: string[];
  options?: AskOption[];
  multiSelect?: boolean;
  allowCustom?: boolean;
  app?: string;
  url?: string;
  tool?: string;
  args?: Record<string, unknown>;
  summary?: string;
  resolution?: { label: string; selected?: string[] };
  error?: string;
};

type ShownCard = {
  id: string;
  after: number;
  kind: "ask" | "approval" | "connect";
  ask?: AskData;
  approval?: Data["approval"];
  connect?: Data["connect"];
  status: "pending" | "resolved";
  label?: string;
  selected?: string[];
  error?: string;
};

function transcriptCards(
  messages: AgenticMessage[],
  props: { ask: Data["ask"] | null; approval: Data["approval"] | null; connects: Data["connect"][] },
  settled: Record<string, { status: "pending" | "resolved"; label?: string; selected?: string[]; error?: string }>,
  loaded: LoadedHold[]
): ShownCard[] {
  const cards: ShownCard[] = [];
  const seen = new Set<string>();
  messages.forEach((message, index) => {
    const at = message.metadata && typeof message.metadata === "object" && "at" in message.metadata ? Number(message.metadata.at) : index;
    for (const part of message.parts) {
      if (part.type === "data-ask" && "data" in part) {
        const data = part.data as Data["ask"];
        pushCard(cards, seen, askCard(data.id || `ask-${index}`, at, data), settled);
      } else if (part.type === "data-approval" && "data" in part) {
        const data = part.data as Data["approval"];
        pushCard(cards, seen, approvalCard(data.id || `approval-${index}`, at, data), settled);
      } else if (part.type === "data-connect" && "data" in part) {
        const data = part.data as Data["connect"];
        pushCard(cards, seen, connectCard(data.id || data.url, at, data), settled);
      }
    }
  });
  for (const hold of loaded) {
    const after = messageIndexFor(messages, hold.at);
    if (hold.kind === "ask") pushCard(cards, seen, askCard(hold.id, after, { id: hold.id, question: hold.question || "", choices: hold.choices || [], options: hold.options || [], multiSelect: hold.multiSelect === true, allowCustom: hold.allowCustom === true }, hold), settled);
    else if (hold.kind === "approval") pushCard(cards, seen, approvalCard(hold.id, after, { id: hold.id, tool: hold.tool || "", args: hold.args || {}, summary: hold.summary || "" }, hold), settled);
    else if (hold.url) pushCard(cards, seen, connectCard(hold.id, after, { id: hold.id, app: hold.app || "", url: hold.url }, hold), settled);
  }
  if (props.ask && !cards.some((card) => card.kind === "ask" && card.ask?.question === props.ask?.question)) {
    pushCard(cards, seen, askCard(props.ask.id || "ask", -1, props.ask), settled);
  }
  if (props.approval && !cards.some((card) => card.kind === "approval" && card.approval?.summary === props.approval?.summary)) {
    pushCard(cards, seen, approvalCard(props.approval.id || "approval", -1, props.approval), settled);
  }
  for (const link of props.connects) {
    if (!cards.some((card) => card.connect?.url === link.url)) pushCard(cards, seen, connectCard(link.id || link.url, -1, link), settled);
  }
  return cards;
}

function pushCard(cards: ShownCard[], seen: Set<string>, card: ShownCard, settled: Record<string, { status: "pending" | "resolved"; label?: string; selected?: string[]; error?: string }>) {
  if (seen.has(card.id)) return;
  seen.add(card.id);
  const overlay = settled[card.id];
  cards.push(overlay ? { ...card, status: overlay.status, label: overlay.label ?? card.label, selected: overlay.selected ?? card.selected, error: overlay.error } : card);
}

function askCard(id: string, after: number, data: AskData & { id?: string }, hold?: LoadedHold): ShownCard {
  return { id, after, kind: "ask", ask: data, status: hold?.status ?? "pending", label: hold?.resolution?.label, selected: hold?.resolution?.selected, error: hold?.error };
}

function approvalCard(id: string, after: number, data: Data["approval"], hold?: LoadedHold): ShownCard {
  return { id, after, kind: "approval", approval: data, status: hold?.status ?? "pending", label: hold?.resolution?.label, selected: hold?.resolution?.selected, error: hold?.error };
}

function connectCard(id: string, after: number, data: Data["connect"], hold?: LoadedHold): ShownCard {
  return { id, after, kind: "connect", connect: data, status: hold?.status ?? "pending", label: hold?.resolution?.label, error: hold?.error };
}

function messageIndexFor(messages: AgenticMessage[], at: number): number {
  let index = -1;
  messages.forEach((message, i) => {
    const marker = message.metadata && typeof message.metadata === "object" && "at" in message.metadata ? Number(message.metadata.at) : i;
    if (marker <= at) index = i;
  });
  return index;
}

function TranscriptCard({
  card,
  busy,
  editArgs,
  onEditArgs,
  onApprove,
  onEdit,
  onReject,
  onAnswer,
  onRetry,
  onConnected,
}: {
  card: ShownCard;
  busy: boolean;
  editArgs: string;
  onEditArgs: (value: string) => void;
  onApprove: () => void;
  onEdit: () => void;
  onReject: () => void;
  onAnswer: (text: string, selected?: string[]) => void;
  onRetry?: () => void;
  onConnected?: () => void;
}) {
  const resolved = card.status === "resolved" ? { label: card.label || "Answered", selected: card.selected } : null;
  if (card.kind === "ask" && card.ask) {
    return <AskOptionCards ask={parseAskInput(card.ask)} busy={busy} error={card.error} onRetry={onRetry} resolved={resolved} onAnswer={(text) => onAnswer(text, [text])} />;
  }
  if (card.kind === "approval" && card.approval) {
    return (
      <ApprovalCard
        summary={card.approval.summary}
        args={card.approval.args}
        editArgs={editArgs}
        busy={busy}
        error={card.error}
        resolved={resolved}
        onEditArgs={onEditArgs}
        onApprove={onApprove}
        onEdit={onEdit}
        onReject={onReject}
      />
    );
  }
  if (card.connect?.url) {
    return <ConnectCard app={card.connect.app} url={card.connect.url} resolved={resolved} onConnected={onConnected ? () => onConnected() : undefined} />;
  }
  return null;
}

function isHiddenContinue(message: AgenticMessage): boolean {
  if (message.role !== "user") return false;
  const text = message.parts
    .filter((part) => part.type === "text" && "text" in part)
    .map((part) => ("text" in part ? part.text : ""))
    .join("");
  return isComputerContinueText(text);
}

function latest<K extends keyof Data>(messages: AgenticMessage[], type: `data-${K}`): Data[K] | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    for (let j = messages[i].parts.length - 1; j >= 0; j--) {
      const part = messages[i].parts[j];
      if (part.type === type && "data" in part) return part.data as Data[K];
    }
  }
  return null;
}

function all<K extends keyof Data>(messages: AgenticMessage[], type: `data-${K}`): Data[K][] {
  const found: Data[K][] = [];
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type === type && "data" in part) found.push(part.data as Data[K]);
    }
  }
  return found;
}
