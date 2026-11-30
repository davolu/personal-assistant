import { mkdir, writeFile } from "node:fs/promises";
import { chromium } from "playwright";

const base = process.env.AUTOMATIA_BASE || "http://127.0.0.1:3000";
const out = process.env.TIMELINE_DIR || "/opt/cursor/artifacts/automatia-turn";
const prompt = "Summarise my last 5 Instagram captions into a new Google Doc";

const plan = {
  request: prompt,
  session_id: "sess_turn",
  status: "ready",
  steps: [
    { id: "s1", kind: "action", title: "Get posts", tool: "INSTAGRAM_GET_IG_USER_MEDIA", app: { name: "Instagram", slug: "instagram" }, depends_on: [], args: {}, missing: [] },
    { id: "s2", kind: "action", title: "Summarise", tool: "UTILITY_SUMMARISE", app: { name: "Summarise", slug: "utility" }, depends_on: ["s1"], args: { mode: { value: "extractive" } }, missing: [] },
    { id: "s3", kind: "action", title: "Create document", tool: "GOOGLEDOCS_CREATE_DOCUMENT", app: { name: "Google Docs", slug: "googledocs" }, depends_on: ["s2"], args: {}, missing: [] },
  ],
  ui: [],
};

async function snap(page, name, timeline) {
  const cards = await page.locator("[data-step-card]").count();
  const text = (await page.locator("[data-automatia-thread]").innerText().catch(() => "")).replace(/\s+/g, " ").trim();
  const run = await page.getByRole("button", { name: "Run", exact: true }).count();
  const preview = await page.getByRole("button", { name: "Preview", exact: true }).count();
  const connect = await page.getByRole("button", { name: /Connect/ }).count();
  const builtIn = await page.getByText("Built-in ✓").count();
  const shot = `${out}/${name}.png`;
  await page.screenshot({ path: shot, fullPage: true });
  const row = { name, at: name, cards, run, preview, connect, builtIn, text: text.slice(0, 500), shot };
  timeline.push(row);
  console.log(JSON.stringify(row));
  return row;
}

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 900, height: 900 }, reducedMotion: "no-preference" });
const page = await context.newPage();
await page.route("**/api/automatia**", async (route) => {
  const url = route.request().url();
  if (route.request().method() === "GET") return route.fulfill({ json: { ready: true } });
  if (url.includes("/capabilities")) return route.fulfill({ json: { needs: [], signedOut: false } });
  if (url.includes("/connect")) return route.fulfill({ json: { apps: [
    { slug: "instagram", name: "Instagram", status: "needed" },
    { slug: "googledocs", name: "Google Docs", status: "needed" },
    { slug: "utility", name: "Summarise", status: "needed" },
  ] } });
  return route.fulfill({ json: plan });
});

await mkdir(out, { recursive: true });
const timeline = [];
await page.goto(`${base}/automatia`, { waitUntil: "networkidle" });
await page.evaluate(() => window.sessionStorage.clear());
await page.reload({ waitUntil: "networkidle" });
await page.locator("#automatia-composer").fill(prompt);
await page.getByRole("button", { name: "Send" }).click();

for (const [name, ms] of [["t0.3s", 300], ["t0.7s", 400], ["t1s", 300], ["t2s", 1000], ["t4s", 2000]]) {
  await page.waitForTimeout(ms);
  await snap(page, name, timeline);
}

const before = timeline.at(-1);
if (!before || before.cards !== 1) {
  await writeFile(`${out}/timeline.json`, JSON.stringify(timeline, null, 2));
  throw new Error(`expected exactly one card before a click, saw ${before?.cards}`);
}
if (before.run !== 0 || before.preview !== 0) throw new Error("Run or Preview appeared before the last step");
if (/Create a new Instagram/i.test(before.text)) throw new Error("step 1 was labelled as creating Instagram");
if (/Summarise · Connect/i.test(before.text)) throw new Error("built-in Summarise offered Connect");

await page.getByRole("button", { name: "Looks good" }).click();
await page.waitForTimeout(120);
await snap(page, "after-looks-good", timeline);
await page.waitForTimeout(1600);
await snap(page, "after-bridge", timeline);
const bridged = timeline.at(-1);
if (!bridged || bridged.cards < 2) throw new Error(`the next card did not arrive after the line between them: ${bridged?.cards}`);
if (bridged.run !== 0 || bridged.preview !== 0) throw new Error("Run or Preview appeared before the closing line");

await writeFile(`${out}/timeline.json`, JSON.stringify(timeline, null, 2));
await browser.close();
console.log("timeline ok");
