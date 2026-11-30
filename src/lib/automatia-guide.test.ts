import assert from "node:assert/strict";
import { test } from "node:test";
import { asPlan } from "./automatia";
import { coerceTyped } from "./automatia-live";
import { emptyPickerLine, failureNext, friendlyReply, isContentStep, planNeeds, rankToolkits, runBlock, scheduleLine, sensitiveLine } from "./automatia-guide";

test("the reply sounds like a person and keeps a schedule", () => {
  const plan = asPlan({
    request: "Every Monday at 9am, check unread email and save the points",
    steps: [
      { id: "s1", kind: "action", title: "Fetch unread email", tool: "APP_FETCH_EMAIL", app: { name: "Mail" }, depends_on: [], args: {}, missing: [] },
      { id: "s2", kind: "action", title: "Create a page", tool: "APP_CREATE_PAGE", app: { name: "Notes" }, depends_on: ["s1"], args: {}, missing: [] },
      { id: "s3", kind: "action", title: "# Weekly notes\n- one\n- two", tool: null, depends_on: [], args: {}, missing: [] },
    ],
  });
  assert.ok(plan);
  const reply = friendlyReply({ request: plan.request, steps: plan.steps, choice: { need: "grabbing your unread email", options: ["Mail", "Other"], connected: "Mail" } }, 0);
  assert.match(reply, /Sound good\?|Want me to go ahead\?|Shall we\?/);
  assert.match(reply, /This will run every Monday at 9am/i);
  assert.doesNotMatch(reply, /Step \d|I will do/i);
  assert.equal(isContentStep(plan.steps[2] ?? {}), true);
  assert.equal(planNeeds(plan).some((need) => need.id === "s3"), false);
  assert.equal(scheduleLine("every Monday at 9am"), "This will run every Monday at 9am.");
});

test("connected apps rank first and a run waits for a real action", () => {
  const ranked = rankToolkits("grabbing your unread email", [
    { slug: "othermail", name: "Other mail", connected: false },
    { slug: "mail", name: "Mail", connected: true },
  ]);
  assert.equal(ranked[0]?.slug, "mail");
  assert.equal(runBlock([{ tool: null, missing: [] }]), "One step still has no action.");
  assert.equal(runBlock([{ tool: "APP_FETCH", missing: ["subject"] }]), "Something required is still open.");
  assert.equal(runBlock([{ tool: "APP_FETCH", missing: ["email_id"] }]), "");
  assert.equal(emptyPickerLine("Notes", "page_id"), "No page shared with Notes yet.");
  assert.equal(failureNext("429 quota exceeded"), "Try later");
  assert.equal(failureNext("401 unauthorized"), "Reconnect");
  assert.equal(failureNext("not connected"), "Connect");
  assert.equal(sensitiveLine([{ title: "Send the digest", appName: "Mail" }]), "This will email you.");
  assert.equal(coerceTyped("true", "boolean"), true);
  assert.equal(coerceTyped("3", "integer"), 3);
  assert.deepEqual(coerceTyped("a, b", "array"), ["a", "b"]);
});
