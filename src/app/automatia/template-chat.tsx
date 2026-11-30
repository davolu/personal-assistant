"use client";

import { useEffect, useState } from "react";
import type { WorkflowFile } from "@/lib/n8n-workflow";
import { WorkflowPreview } from "./workflow-preview";

const WORD_MS = 32;

type Card = { name: string; steps: string[]; apps: string[]; workflow: WorkflowFile };
type Payload = { reply: string; instructions: string[]; card: Card };

export function TemplateChat() {
  const [draft, setDraft] = useState("");
  const [request, setRequest] = useState("");
  const [reply, setReply] = useState("");
  const [shown, setShown] = useState(0);
  const [card, setCard] = useState<Card | null>(null);
  const [editing, setEditing] = useState(false);
  const [edits, setEdits] = useState<string[]>([]);
  const [addition, setAddition] = useState("");
  const [chosen, setChosen] = useState<Card | null>(null);
  const [instructions, setInstructions] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [configured, setConfigured] = useState(false);
  const [confirmCreate, setConfirmCreate] = useState(false);
  const [created, setCreated] = useState("");
  const [expanded, setExpanded] = useState<Card | null>(null);

  useEffect(() => {
    void fetch("/api/automatia/n8n").then(async (response) => {
      const data = (await response.json().catch(() => null)) as { configured?: boolean } | null;
      setConfigured(data?.configured === true);
    }).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!reply || shown >= reply.length) return;
    const timer = window.setTimeout(() => {
      const match = reply.slice(shown).match(/^\s*\S+/);
      setShown((current) => Math.min(reply.length, current + (match?.[0].length || 1)));
    }, shown === 0 ? 560 : WORD_MS);
    return () => window.clearTimeout(timer);
  }, [reply, shown]);

  async function ask(text: string, steps?: string[]) {
    const next = text.trim();
    if (!next || busy) return;
    setBusy(true);
    setError("");
    setRequest(next);
    if (!steps) setDraft("");
    setReply("");
    setShown(0);
    setCard(null);
    setEditing(false);
    setChosen(null);
    setExpanded(null);
    setCreated("");
    setConfirmCreate(false);
    try {
      const response = await fetch("/api/automatia/workflow", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: next, steps }),
      });
      const data = (await response.json().catch(() => null)) as Payload | { error?: string } | null;
      if (!response.ok || !data || !("card" in data)) {
        setError((data && "error" in data && data.error) || "I couldn't build that. Try again.");
        return;
      }
      setReply(data.reply);
      setInstructions(data.instructions);
      setCard(data.card);
      setEdits(data.card.steps);
    } catch {
      setError("I couldn't build that. Try again.");
    } finally {
      setBusy(false);
    }
  }

  function download(current: Card) {
    const blob = new Blob([JSON.stringify(current.workflow, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${current.name.replace(/[^\w.-]+/g, "-").slice(0, 60) || "workflow"}.json`;
    link.click();
    URL.revokeObjectURL(url);
  }

  async function copy(current: Card) {
    await navigator.clipboard.writeText(JSON.stringify(current.workflow, null, 2));
    setCopied(true);
  }

  async function create(current: Card) {
    setError("");
    const response = await fetch("/api/automatia/n8n", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirm: true, workflow: current.workflow }),
    });
    const data = (await response.json().catch(() => null)) as { name?: string; error?: string } | null;
    if (!response.ok) {
      setError(data?.error || "I couldn't create it.");
      return;
    }
    setCreated(data?.name || current.name);
    setConfirmCreate(false);
  }

  const talking = reply.length > 0 && shown < reply.length;
  const visibleReply = reply.slice(0, shown);

  return (
    <div className="automatia-frame mx-auto flex w-full max-w-3xl flex-col px-3 pt-3 md:px-5 md:pt-6">
      <header className="flex items-center justify-between gap-3">
        <h1 className={`${request ? "text-xl md:text-3xl" : "text-3xl md:text-5xl"} font-bold`}>Automatia</h1>
      </header>
      {!request && <p className="mt-2 max-w-xl text-muted">Say what should happen. I'll build a workflow you can import into n8n.</p>}
      <div data-automatia-thread className="automatia-thread mt-4 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pb-3" aria-live="polite">
        {request && <p className="ml-auto max-w-[min(85%,36rem)] rounded-3xl rounded-br-md bg-ink px-4 py-2.5 text-sm font-medium text-ground">{request}</p>}
        {(busy && !reply) || (reply && shown === 0) ? (
          <p className="w-fit rounded-3xl rounded-bl-md bg-panel px-4 py-3 ring-1 ring-line" role="status" aria-label="Typing">
            <span className="inline-flex gap-1"><i className="typing-dot size-1.5 rounded-full bg-ink" /><i className="typing-dot size-1.5 rounded-full bg-ink [animation-delay:150ms]" /><i className="typing-dot size-1.5 rounded-full bg-ink [animation-delay:300ms]" /></span>
          </p>
        ) : null}
        {visibleReply && (
          <p className="w-fit max-w-xl rounded-3xl rounded-bl-md bg-panel px-4 py-3 text-sm font-medium leading-relaxed ring-1 ring-line">
            {visibleReply}
            {talking ? <span className="typing-caret" aria-hidden="true" /> : null}
          </p>
        )}
        {card && !talking && !chosen && (
          <article data-workflow-card className="chat-card-in max-w-xl rounded-3xl bg-panel p-4 ring-1 ring-line">
            {card.apps.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {card.apps.map((app) => (
                  <span key={app} className="inline-flex min-h-11 items-center gap-2 rounded-2xl bg-gold-soft px-3 text-sm font-semibold">
                    <span className="grid size-7 place-items-center rounded-lg bg-yellow text-xs font-bold">{app.charAt(0)}</span>
                    {app}
                  </span>
                ))}
              </div>
            )}
            <div className="mt-4 rounded-2xl bg-mint-soft p-3">
              <p className="text-sm font-semibold">What it'll do</p>
              {editing ? (
                <div data-step-editor className="mt-2 flex flex-col gap-2">
                  {edits.map((step, index) => (
                    <div key={`${step}-${index}`} className="flex gap-2">
                      <input value={step} onChange={(event) => setEdits((current) => current.map((item, itemIndex) => itemIndex === index ? event.target.value : item))} className="min-h-11 w-full rounded-2xl border border-line bg-panel px-3 text-sm" aria-label={`Step ${index + 1}`} />
                      <button type="button" className="btn-ghost" onClick={() => setEdits((current) => current.filter((_, itemIndex) => itemIndex !== index))}>Remove</button>
                    </div>
                  ))}
                  <div className="flex gap-2">
                    <input value={addition} onChange={(event) => setAddition(event.target.value)} placeholder="Add a step" className="min-h-11 w-full rounded-2xl border border-line bg-panel px-3 text-sm" aria-label="Add a step" />
                    <button type="button" className="btn-ghost" onClick={() => { if (!addition.trim()) return; setEdits((current) => [...current, addition.trim()]); setAddition(""); }}>Add</button>
                  </div>
                </div>
              ) : (
                <ul className="mt-1 list-disc space-y-1 pl-5 text-sm">
                  {card.steps.map((step) => <li key={step}>{step}</li>)}
                </ul>
              )}
            </div>
            {!editing && (
              <div className="mt-4">
                <div className="mb-2 flex items-center justify-between">
                  <p className="text-sm font-semibold">Preview</p>
                  <button type="button" className="btn-ghost" onClick={() => setExpanded(card)}>Look closer</button>
                </div>
                <WorkflowPreview key={card.workflow.nodes.map((node) => node.id).join("-")} workflow={card.workflow} />
              </div>
            )}
            <div className="mt-4 flex flex-wrap gap-2">
              {editing ? (
                <button type="button" className="btn-ink" onClick={() => void ask(request, edits.map((step) => step.trim()).filter(Boolean))}>Update</button>
              ) : (
                <button type="button" className="btn-ghost" onClick={() => { setEdits(card.steps); setEditing(true); }}>Change</button>
              )}
              {!editing && <button type="button" className="btn-ink" onClick={() => setChosen(card)}>Use this</button>}
            </div>
          </article>
        )}
        {chosen && (
          <article data-workflow-ready className="chat-card-in max-w-xl rounded-3xl bg-panel p-4 ring-1 ring-line">
            <p className="text-sm font-semibold">Your workflow is ready.</p>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
              {instructions.map((line) => <li key={line}>{line}</li>)}
            </ul>
            <div className="mt-4">
              <div className="mb-2 flex items-center justify-between">
                <p className="text-sm font-semibold">Preview</p>
                <button type="button" className="btn-ghost" onClick={() => setExpanded(chosen)}>Look closer</button>
              </div>
              <WorkflowPreview key={chosen.workflow.nodes.map((node) => node.id).join("-")} workflow={chosen.workflow} />
            </div>
            <div className="mt-4 flex flex-wrap gap-2">
              <button type="button" className="btn-ink" onClick={() => download(chosen)}>Download .json</button>
              <button type="button" className="btn-ghost" onClick={() => void copy(chosen)}>{copied ? "Copied" : "Copy JSON"}</button>
              {configured && <button type="button" className="btn-ghost" onClick={() => setConfirmCreate(true)}>Create in my n8n</button>}
            </div>
            {confirmCreate && (
              <div className="mt-3 rounded-2xl bg-ground p-3">
                <p className="text-sm">Create this workflow in your n8n? Nothing runs until you turn it on there.</p>
                <div className="mt-2 flex gap-2">
                  <button type="button" className="btn-ink" onClick={() => void create(chosen)}>Create it</button>
                  <button type="button" className="btn-ghost" onClick={() => setConfirmCreate(false)}>Cancel</button>
                </div>
              </div>
            )}
            {created && <p className="mt-3 text-sm font-semibold">Created “{created}”.</p>}
          </article>
        )}
        {error && (
          <div className="flex max-w-xl flex-col gap-2">
            <p role="alert" className="rounded-3xl bg-danger-soft px-4 py-3 text-sm font-medium text-danger">{error}</p>
            <button type="button" className="min-h-11 self-start rounded-full bg-yellow px-3 text-sm font-semibold" onClick={() => void ask(request)}>Retry</button>
          </div>
        )}
      </div>
      {expanded && (
        <div className="fixed inset-0 z-50 flex flex-col bg-ground p-4 md:p-8" data-preview-expanded>
          <div className="mb-3 flex items-center justify-between">
            <p className="text-lg font-bold">A closer look</p>
            <button type="button" className="btn-ink" onClick={() => setExpanded(null)}>Close</button>
          </div>
          <div className="min-h-0 flex-1 overflow-hidden rounded-3xl bg-panel p-3 ring-1 ring-line">
            <WorkflowPreview workflow={expanded.workflow} tall />
          </div>
        </div>
      )}
      <form className="shrink-0 border-t border-line/70 py-2" onSubmit={(event) => { event.preventDefault(); void ask(draft); }}>
        <div className="flex items-end gap-2">
          <label className="sr-only" htmlFor="automatia-composer">Message</label>
          <textarea id="automatia-composer" data-automatia-editor value={draft} rows={1} placeholder="Type a message…" onChange={(event) => setDraft(event.target.value)} className="min-h-11 w-full resize-none rounded-3xl border border-line bg-panel px-4 py-3 text-base outline-none focus-visible:border-ink" />
          <button type="submit" className="composer-send grid size-11 shrink-0 place-items-center rounded-full text-white disabled:opacity-50" disabled={busy || !draft.trim()} aria-label="Send">Send</button>
        </div>
      </form>
    </div>
  );
}
