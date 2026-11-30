import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";

const target = process.env.AUTOMATIA_URL || `${process.env.AUTOMATIA_BASE || "http://127.0.0.1:3000"}/automatia`;
const out = process.env.OUT || "/opt/cursor/artifacts/n8n-preview";
await mkdir(out, { recursive: true });

const prompts = [
  ["gmail", "find emails with invoices in Gmail and add them to a Google Sheet"],
  ["youtube", "Summarise the comments on my latest YouTube video into a new Google Doc"],
  ["instagram", "Summarise my last 5 Instagram captions and email them"],
];

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
async function send(prompt) {
  const box = page.locator("#automatia-composer");
  await box.waitFor({ timeout: 30000 });
  await box.click();
  await box.fill(prompt);
  const button = page.getByRole("button", { name: "Send" });
  await button.waitFor({ state: "visible" });
  if (await button.isDisabled()) {
    await box.fill("");
    await box.pressSequentially(prompt, { delay: 5 });
  }
  await button.click();
}

await page.goto(target, { waitUntil: "networkidle", timeout: 60000 });

for (const [name, prompt] of prompts) {
  await send(prompt);
  const card = page.locator("[data-workflow-card]");
  const failure = page.locator("[data-automatia-thread] [role=alert]");
  await card.or(failure).first().waitFor({ timeout: 180000 });
  if (await failure.count()) throw new Error((await failure.innerText()) || "workflow request failed");
  const text = await page.locator("[data-automatia-thread]").innerText();
  console.log(name, text.replace(/\s+/g, " ").slice(0, 320));
  if (/workday/i.test(text)) throw new Error(`${name} invented Workday`);
  if (/n8n-nodes|httpRequest/i.test(text)) throw new Error(`${name} showed a node type`);
  const preview = page.locator("[data-workflow-preview]");
  await preview.scrollIntoViewIfNeeded();
  await page.waitForFunction(() => {
    const demo = document.querySelector("n8n-demo");
    return Boolean(demo && (demo.n8nReady || demo.getAttribute("data-broken")));
  }, null, { timeout: 25000 }).catch(() => undefined);
  const previewState = await preview.getAttribute("data-workflow-preview");
  if (previewState !== "ready") throw new Error(`${name} preview did not load (${previewState})`);
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${out}/${name}.png` });
  if (name === "instagram") break;
  await page.goto(target, { waitUntil: "networkidle", timeout: 60000 });
}

await page.getByRole("button", { name: "Look closer" }).click();
await page.locator("[data-preview-expanded]").waitFor({ timeout: 10000 });
await page.waitForTimeout(1500);
await page.screenshot({ path: `${out}/closer.png` });
await page.getByRole("button", { name: "Close", exact: true }).click();
await page.getByRole("button", { name: "Change" }).click();
await page.locator("[data-step-editor]").waitFor({ timeout: 10000 });
await page.screenshot({ path: `${out}/change.png` });
await page.getByRole("button", { name: "Update" }).click();
await page.getByRole("button", { name: "Use this" }).waitFor({ timeout: 180000 });
await page.getByRole("button", { name: "Use this" }).click();
await page.locator("[data-workflow-ready]").waitFor({ timeout: 10000 });
await page.waitForTimeout(700);
await page.screenshot({ path: `${out}/ready.png` });
const ready = await page.locator("[data-workflow-ready]").innerText();
if (!/Download \.json/.test(ready) || !/Copy JSON/.test(ready)) throw new Error("delivery actions missing");
console.log("preview ok");
await browser.close();
