import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { test } from "node:test";
import { asPlan, chatFrames, type ChatLogEntry, type ChoiceNeed } from "@/lib/automatia";
import { friendlyReply } from "@/lib/automatia-guide";
import { ChatView } from "./chat-view";

const plan = asPlan({
  request: "Check unread email and save the points",
  steps: [{ id: "s1", kind: "action", title: "Fetch unread email", tool: "APP_FETCH_EMAIL", app: { name: "Mail", slug: "mail" }, depends_on: [], args: {}, missing: [] }],
  ui: [{ type: "summary", text: "1 action", trigger_count: 0, action_count: 1, complete: false, steps: [{ step_id: "s1", kind: "action", title: "Fetch unread email", app: { name: "Mail" } }] }],
});

const reply = friendlyReply({ request: "Check unread email and save the points", steps: [{ title: "Fetch unread email", tool: "APP_FETCH_EMAIL", app: { name: "Mail" } }] }, 0);

const needs: ChoiceNeed[] = [{ id: "s1", text: "grabbing your unread email", apps: [{ slug: "mail", name: "Mail", connected: true }, { slug: "other", name: "Other", connected: false }] }];

test("choice cards stay in the thread after later updates", () => {
  assert.ok(plan);
  const opening: ChatLogEntry[] = [
    { id: "u1", type: "user", text: "Check unread email and save the points" },
    { id: "a1", type: "assistant", text: reply },
  ];
  const withCards: ChatLogEntry[] = [...opening, { id: "c1", type: "choices", needs }];
  const afterConnections = chatFrames(withCards, plan, false, {
    stage: "gaps",
    needs: [],
    connections: [{ slug: "mail", name: "Mail", status: "needed" }],
  });
  assert.equal(afterConnections.filter((frame) => frame.type === "assistant").length, 1);
  assert.equal(afterConnections.some((frame) => frame.type === "choices" && frame.needs[0]?.apps.length === 2), true);
  const picked: ChoiceNeed[] = [{ ...needs[0]!, picked: "mail" }];
  const continued: ChatLogEntry[] = [...withCards.map((entry) => (entry.type === "choices" ? { ...entry, needs: picked } : entry)), { id: "a2", type: "assistant", text: "Mail it is. I'll use that." }];
  const frames = chatFrames(continued, plan, false, { stage: "gaps", connections: [{ slug: "mail", name: "Mail", status: "connected" }] });
  const types = frames.map((frame) => frame.type);
  assert.ok(types.indexOf("choices") > types.indexOf("assistant"));
  assert.equal(types.filter((type) => type === "assistant").length, 2);
  assert.equal(types.lastIndexOf("assistant") > types.indexOf("choices"), true);
  const html = renderToStaticMarkup(createElement(ChatView, viewProps(continued)));
  assert.match(html, /Oh nice/);
  assert.match(html, /data-choice-cards/);
  assert.match(html, /aria-pressed="true"/);
  assert.match(html, /Mail it is/);
  const earlier = renderToStaticMarkup(createElement(ChatView, viewProps(withCards, { stage: "choose", connections: [{ slug: "mail", name: "Mail", status: "needed" }] })));
  assert.match(earlier, /data-choice="mail"/);
  assert.match(earlier, /data-choice="other"/);
});

function viewProps(log: ChatLogEntry[], context: { stage?: "choose" | "gaps"; connections?: { slug: string; name: string; status: "needed" | "connected" }[] } = { stage: "gaps" }) {
  assert.ok(plan);
  return {
    log,
    plan,
    loading: false,
    loadKind: "plan" as const,
    elapsed: 0,
    waking: false,
    draft: "",
    health: "ready" as const,
    swap: { stepId: null, list: null, query: "", busy: false, error: "", onOpen: () => undefined, onQuery: () => undefined, onSearch: () => undefined, onChoose: () => undefined },
    offerBusy: false,
    context,
    onDraft: () => undefined,
    onSend: () => undefined,
    onAnswer: () => undefined,
    onOptional: () => undefined,
    onReview: () => undefined,
    onRun: () => undefined,
    onCloseReview: () => undefined,
    onCancel: () => undefined,
    onReset: () => undefined,
    onExample: () => undefined,
    onAcceptOffer: () => undefined,
    onCancelOffer: () => undefined,
    onConnect: () => undefined,
    onSecret: () => undefined,
    onGap: () => undefined,
    onFix: () => undefined,
    onAgain: () => undefined,
  };
}
