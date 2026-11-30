"use client";

import { useEffect, useState } from "react";
import type { TemplateCard } from "@/lib/n8n-templates";

const WORD_MS = 32;

type Payload = { reply: string; instructions: string[]; cards: TemplateCard[] };

export function TemplateChat() {
  const [draft, setDraft] = useState("");
  const [request, setRequest] = useState("");
  const [reply, setReply] = useState("");
  const [shown, setShown] = useState(0);
  const [cards, setCards] = useState<TemplateCard[]>([]);
  const [index, setIndex] = useState(0);
  const [chosen, setChosen] = useState<TemplateCard | null>(null);
  const [instructions, setInstructions] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [configured, setConfigured] = useState(false);
  const [confirmCreate, setConfirmCreate] = useState(false);
  const [created, setCreated] = useState("");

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

  async function ask(text: string) {
    const next = text.trim();
    if (!next || busy) return;
    setBusy(true);
    setError("");
    setRequest(next);
    setDraft("");
    setReply("");
    setShown(0);
    setCards([]);
    setIndex(0);
    setChosen(null);
    setCreated("");
    setConfirmCreate(false);
    try {
      const response = await fetch("/api/automatia/templates", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: next }),
      });
      const data = (await response.json().catch(() => null)) as Payload | { error?: string } | null;
      if (!response.ok || !data || !("cards" in data)) {
        setError((data && "error" in data && data.error) || "I couldn't find a workflow. Try again.");
        return;
      }
      setReply(data.reply);
      setInstructions(data.instructions);
      setCards(data.cards);
    } catch {
      setError("I couldn't find a workflow. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const card = cards[index];
  const talking = reply.length > 0 && shown < reply.length;
  const visibleReply = reply.slice(0, shown);

  function download(current: TemplateCard) {
    const blob = new Blob([JSON.stringify(current.workflow, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${current.name.replace(/[^\w.-]+/g, "-").slice(0, 60) || "workflow"}.json`;
    link.click();
    URL.revokeObjectURL(url);
  }

  async function copy(current: TemplateCard) {
    await navigator.clipboard.writeText(JSON.stringify(current.workflow, null, 2));
    setCopied(true);
  }

  async function create(current: TemplateCard) {
    setError("");
    const response = await fetch("/api/automatia/n8n", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirm: true, workflow: current.workflow }),
    });
    const data = (await response.json().catch(() => null)) as { name?: string; error?: string } | null;
    if (!response.ok) {
      setError(data?.error || "I couldn't create it in n8n.");
      return;
    }
    setCreated(data?.name || current.name);
    setConfirmCreate(false);
  }

  return (
    <div className="automatia-frame mx-auto flex w-full max-w-3xl flex-col px-3 pt-3 md:px-5 md:pt-6">
      <header className="flex items-center justify-between gap-3">
        <h1 className={`${request ? "text-xl md:text-3xl" : "text-3xl md:text-5xl"} font-bold`}>Automatia</h1>
      </header>
      {!request && <p className="mt-2 max-w-xl text-muted">Say what should happen. I'll find a workflow you can import into n8n.</p>}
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
          <article data-template-card className="chat-card-in max-w-xl rounded-3xl bg-panel p-4 ring-1 ring-line">
            <p className="text-sm leading-relaxed">{card.summary}</p>
            {card.apps.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-2">
                {card.apps.map((app) => (
                  <span key={app} className="inline-flex min-h-11 items-center gap-2 rounded-2xl bg-ground px-3 text-sm font-semibold">
                    <span className="grid size-7 place-items-center rounded-lg bg-white text-xs font-bold">{app.charAt(0)}</span>
                    {app}
                  </span>
                ))}
              </div>
            )}
            <p className="mt-4 text-sm font-semibold">What it'll do</p>
            <ul className="mt-1 list-disc space-y-1 pl-5 text-sm">
              {card.steps.slice(0, 5).map((step) => <li key={step}>{step}</li>)}
            </ul>
            <a className="mt-3 inline-flex text-sm font-semibold text-accent-dark" href={card.source} target="_blank" rel="noreferrer">Community template</a>
            <div className="mt-4 flex flex-wrap gap-2">
              <button type="button" className="btn-ghost" disabled={index >= cards.length - 1} onClick={() => setIndex((current) => Math.min(cards.length - 1, current + 1))}>Change</button>
              <button type="button" className="btn-ink" onClick={() => setChosen(card)}>Use this</button>
            </div>
          </article>
        )}
        {chosen && (
          <article data-template-ready className="chat-card-in max-w-xl rounded-3xl bg-panel p-4 ring-1 ring-line">
            <p className="text-sm font-semibold">Your workflow is ready.</p>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
              {instructions.map((line) => <li key={line}>{line}</li>)}
            </ul>
            <div className="mt-4 flex flex-wrap gap-2">
              <button type="button" className="btn-ink" onClick={() => download(chosen)}>Download template</button>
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
            {created && <p className="mt-3 text-sm font-semibold">Created “{created}” in n8n.</p>}
          </article>
        )}
        {error && (
          <div className="flex max-w-xl flex-col gap-2">
            <p role="alert" className="rounded-3xl bg-danger-soft px-4 py-3 text-sm font-medium text-danger">{error}</p>
            <button type="button" className="min-h-11 self-start rounded-full bg-yellow px-3 text-sm font-semibold" onClick={() => void ask(request)}>Retry</button>
          </div>
        )}
      </div>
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
