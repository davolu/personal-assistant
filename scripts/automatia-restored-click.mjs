import { chromium } from "playwright";
import { mkdir } from "node:fs/promises";

const base = process.env.AUTOMATIA_BASE || "https://www.agentdocker.io";
const target = process.env.AUTOMATIA_URL || `${base}/automatia`;
const out = process.env.OUT || "/opt/cursor/artifacts/looks-good-before";
await mkdir(out, { recursive: true });
const prompt = "Summarise my last 5 Instagram captions into a new Google Doc";
const reply = "Oh nice, that's a good one! I'll start by getting your last 5 captions, then I'll summarise your captions.";
const plan = {
  request: prompt,
  session_id: "sess_saved",
  status: "ready",
  steps: [
    { id: "s1", kind: "action", title: "Get posts", tool: "INSTAGRAM_GET_IG_USER_MEDIA", app: { name: "Instagram", slug: "instagram" }, depends_on: [], args: {}, missing: [] },
    { id: "s2", kind: "action", title: "Summarise", tool: "UTILITY_SUMMARISE", app: { name: "Summarise", slug: "utility" }, depends_on: ["s1"], args: { mode: { value: "extractive" } }, missing: [] },
    { id: "s3", kind: "action", title: "Create document", tool: "GOOGLEDOCS_CREATE_DOCUMENT", app: { name: "Google Docs", slug: "googledocs" }, depends_on: ["s2"], args: {}, missing: [] },
  ],
  ui: [],
};
const saved = {
  plan,
  request: prompt,
  log: [
    { id: "user-1", type: "user", text: prompt },
    { id: "assistant-9", type: "assistant", text: reply },
    { id: "choice-s1", type: "choices", needs: [{ id: "s1", text: "1. Get your last 5 Instagram captions", apps: [{ slug: "instagram", name: "Instagram", connected: true }] }] },
  ],
};

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1100, height: 900 }, reducedMotion: "no-preference" });
await context.addInitScript((payload) => window.sessionStorage.setItem("automatia-chat", JSON.stringify(payload)), saved);
const page = await context.newPage();
await page.route("**/api/automatia/capabilities", (route) => route.fulfill({ json: { needs: [
  { id: "s1", text: "getting your captions", apps: [{ slug: "instagram", name: "Instagram", connected: true }] },
  { id: "s2", text: "summarising", apps: [{ slug: "utility", name: "Summarise", connected: true }] },
  { id: "s3", text: "the document", apps: [{ slug: "googledocs", name: "Google Docs", connected: true }] },
] } }));
await page.route("**/api/automatia/connect", (route) => route.fulfill({ json: { apps: [
  { slug: "instagram", name: "Instagram", status: "connected" },
  { slug: "googledocs", name: "Google Docs", status: "connected" },
] } }));
await page.route("**/api/automatia", (route) => {
  if (route.request().method() === "GET") return route.fulfill({ json: { ready: true } });
  return route.fallback();
});
await page.goto(target, { waitUntil: "domcontentloaded", timeout: 45000 });
await page.waitForTimeout(1200);
const label = async () => page.getByRole("button", { name: /Looks good|Got it/ }).first().innerText();
console.log("before", await label());
await page.screenshot({ path: `${out}/before-click.png` });
await page.getByRole("button", { name: "Looks good" }).first().click();
await page.waitForTimeout(80);
console.log("immediate", await label().catch(() => "missing"));
await page.screenshot({ path: `${out}/immediate.png` });
await page.waitForTimeout(1200);
const thread = await page.locator("[data-automatia-thread]").innerText();
console.log("after", thread.replace(/\s+/g, " ").slice(0, 500));
await page.screenshot({ path: `${out}/after-click.png` });
const cards = await page.locator("[data-step-card]").count();
const retry = await page.getByRole("button", { name: "Retry" }).count();
console.log(JSON.stringify({ cards, retry, gotIt: /Got it/.test(thread) }));
if (process.env.EXPECT === "advance") {
  if (cards < 2) throw new Error(`expected the next card, saw ${cards}`);
  if (!/Got it/.test(thread)) throw new Error("Looks good did not change to Got it");
  if (!/Next,/.test(thread)) throw new Error("the line between cards did not appear");
}
await browser.close();
