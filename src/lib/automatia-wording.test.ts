import assert from "node:assert/strict";
import { test } from "node:test";
import { asPlan, chatFrames, signedOutLine } from "./automatia";
import { askForField, bestCatalogTool, confirmLine, plainMissing, publicRunError, type CatalogTool } from "./automatia-live";
import { emptyPickerLine, friendlyReply, looksTechnical } from "./automatia-guide";

const REQUEST = "Save my latest Instagram captions to a Google Doc";

test("the reply comes before sign-in, and one guided message is enough", () => {
  const plan = asPlan({
    request: REQUEST,
    steps: [
      { id: "s1", kind: "action", title: "Get ig conversations", tool: "APP_GET_CONVERSATIONS", app: { name: "Instagram", slug: "instagram" }, depends_on: [], args: {}, missing: [] },
      { id: "s2", kind: "action", title: "Copy a document", tool: "APP_COPY_DOCUMENT", app: { name: "Google Docs", slug: "googledocs" }, depends_on: ["s1"], args: {}, missing: [] },
    ],
  });
  assert.ok(plan);
  const frames = chatFrames(
    [
      { id: "u1", type: "user", text: REQUEST },
      { id: "a1", type: "assistant", text: "Oh nice, that's a good one! I'll start by grabbing your captions, then I'll put the captions in a new Google Docs. Sound good?" },
      { id: "c1", type: "choices", needs: [{ id: "s1", text: "your posts", apps: [{ slug: "instagram", name: "Instagram", connected: false, signedOut: true }, { slug: "googledocs", name: "Google Docs", connected: false, signedOut: true }] }] },
    ],
    plan,
    false,
    { stage: "confirm", connections: [{ slug: "instagram", name: "Instagram", status: "signedout" }] },
  );
  const types = frames.map((frame) => frame.type);
  assert.ok(types.indexOf("assistant") < (types.indexOf("connect") === -1 ? types.length : types.indexOf("connect")));
  assert.equal(types.includes("choices"), true);
  assert.equal(types.includes("approve"), false);
  assert.equal(types.includes("action"), false);
  assert.equal(types[0], "user");
  assert.equal(types[1], "assistant");
});

test("a reply is built from the request, not a tool description", () => {
  const reply = friendlyReply({
    request: REQUEST,
    steps: [
      { title: "Get a page of conversations for a Business account with cursor pagination", tool: "APP_GET_CONVERSATIONS", app: { name: "Instagram" } },
      { title: "DEPRECATED: Use APP_CREATE_DOCUMENT instead", tool: "APP_COPY_DOCUMENT", app: { name: "Google Docs" } },
    ],
  }, 0);
  assert.match(reply, /I'll start by grabbing your captions, then I'll put the captions in a new Google Docs/);
  assert.doesNotMatch(reply, /I'll making|pagination|cursor|deprecated|APP_/i);
  assert.equal(looksTechnical(reply), false);
});

test("retired tools lose, and the object in the request beats a different object", () => {
  const retired: CatalogTool = { slug: "APP_GET_MEDIA", description: "DEPRECATED: Use APP_GET_USER_MEDIA instead", inputs: [], outputs: [{ name: "caption", description: "caption", required: false }] };
  const conversations: CatalogTool = { slug: "APP_GET_CONVERSATIONS", description: "List conversations and direct messages for a business account", inputs: [], outputs: [{ name: "conversations", description: "message threads", required: false }] };
  const media: CatalogTool = { slug: "APP_GET_USER_MEDIA", description: "List recent media", inputs: [{ name: "ig_user_id", description: "Use 'me'", required: true }], outputs: [{ name: "caption", description: "Post caption", required: false }, { name: "media", description: "A post", required: false }] };
  assert.equal(bestCatalogTool(REQUEST, [retired, media])?.slug, media.slug);
  assert.equal(bestCatalogTool(REQUEST, [conversations, media])?.slug, media.slug);
});

test("user-facing lines stay free of tool and API language", () => {
  const samples = [
    friendlyReply({ request: REQUEST, steps: [{ title: "DEPRECATED cursor pagination APP_GET_CONVERSATIONS parent_id", tool: "APP_GET_CONVERSATIONS", app: { name: "Instagram" } }] }, 1),
    askForField("parent_id", "Notes", "Graph API schema enum parent_id"),
    askForField("page_id", "Notes", "Your page"),
    confirmLine([{ appName: "Google Docs", title: "DEPRECATED: Use APP_CREATE_DOCUMENT instead", tool: "APP_COPY_DOCUMENT", values: [] }]),
    plainMissing("Instagram", "ig_media_id", "APP_GET_MEDIA", "List media"),
    publicRunError("Graph API cursor pagination failed for parent_id", { app: "Instagram" }),
    publicRunError("401 unauthorized", { app: "Instagram" }),
    emptyPickerLine("Notes", "page_id"),
    signedOutLine("Instagram"),
    "Which one in Notes should I use?",
    "Instagram needs you to sign in again.",
  ];
  const leaked = samples.filter((line) => looksTechnical(line));
  assert.deepEqual(leaked, []);
});
