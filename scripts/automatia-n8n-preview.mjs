import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";

const target = process.env.AUTOMATIA_URL || `${process.env.AUTOMATIA_BASE || "http://127.0.0.1:3000"}/automatia`;
const out = process.env.OUT || "/opt/cursor/artifacts/n8n-templates";
await mkdir(out, { recursive: true });

const prompts = [
  ["gmail", "Find emails with invoices and put the names and amounts in a Google Sheet"],
  ["youtube", "Get my last 20 YouTube comments and tag them into a Google Sheet"],
  ["instagram", "Summarise my last 5 Instagram captions into a new Google Doc"],
];

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
await page.goto(target, { waitUntil: "domcontentloaded", timeout: 60000 });

for (const [name, prompt] of prompts) {
  await page.locator("#automatia-composer").fill(prompt);
  await page.getByRole("button", { name: "Send" }).click();
  const card = page.locator("[data-template-card]");
  const failure = page.locator("[data-automatia-thread] [role=alert]");
  await card.or(failure).first().waitFor({ timeout: 180000 });
  if (await failure.count()) throw new Error((await failure.innerText()) || "template request failed");
  const text = await page.locator("[data-automatia-thread]").innerText();
  console.log(name, text.replace(/\s+/g, " ").slice(0, 280));
  if (/workday/i.test(text)) throw new Error(`${name} invented Workday`);
  await page.waitForTimeout(700);
  await page.screenshot({ path: `${out}/${name}.png` });
  if (name === "instagram") break;
  await page.goto(target, { waitUntil: "domcontentloaded", timeout: 60000 });
}

await page.getByRole("button", { name: "Use this" }).click();
await page.locator("[data-template-ready]").waitFor({ timeout: 10000 });
await page.waitForTimeout(700);
await page.screenshot({ path: `${out}/ready.png` });
const ready = await page.locator("[data-template-ready]").innerText();
if (!/Download template/.test(ready) || !/Copy JSON/.test(ready)) throw new Error("delivery actions missing");
console.log("preview ok");
await browser.close();
