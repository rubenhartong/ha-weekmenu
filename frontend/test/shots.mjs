// Screenshots of the panel in the main states, phone + desktop, light + dark.
// Usage: node test/shots.mjs [outdir]   (serves the repo root on :8765 itself)
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { mkdirSync } from "node:fs";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH || "playwright");
const root = resolve(new URL("../..", import.meta.url).pathname);
const out = resolve(process.argv[2] || join(root, "frontend/test/shots"));
mkdirSync(out, { recursive: true });

const types = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json" };
const server = createServer(async (req, res) => {
  try {
    const path = join(root, decodeURIComponent(new URL(req.url, "http://x").pathname));
    res.writeHead(200, { "content-type": types[extname(path)] || "application/octet-stream" });
    res.end(await readFile(path));
  } catch { res.writeHead(404); res.end(); }
}).listen(8765);

const browser = await chromium.launch();
const errors = [];
// the fixtures are for the week of 23–27 nov 2026: pin "today" to wednesday of that week
const NOW = new Date("2026-11-25T17:00:00");
const newPage = async (opts) => { const pg = await browser.newPage(opts); await pg.clock.install({ time: NOW }); await pg.clock.resume(); return pg; };
async function shot(name, { width, height, narrow, dark, theme = "", state = "proposed", user, act, scale = 1 }) {
  const page = await newPage({ viewport: { width, height }, deviceScaleFactor: scale });
  page.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && errors.push(`${name}: ${m.text()}`));
  await page.route(/picnicinternational/, (r) => r.abort());
  await page.goto(`http://localhost:8765/frontend/test/harness.html?state=${state}&narrow=${narrow ? 1 : 0}&dark=${dark ? 1 : 0}&user=${user || "Ruben"}&theme=${theme}`);
  await page.waitForFunction(() => window.__panel?.shadowRoot?.querySelector(".wrap > *"));
  if (act) await act(page);
  await page.waitForTimeout(350);
  await page.screenshot({ path: join(out, `${name}.png`) });
  await page.close();
}

const sr = (sel) => (page) => page.evaluate((s) => window.__panel.shadowRoot.querySelector(s).click(), sel);
const tab = (i) => sr(`.tabbar button:nth-child(${i}), .htabs button:nth-child(${i})`);
const phone = { width: 390, height: 844, narrow: true };
const desk = { width: 1280, height: 860, narrow: false };

for (const [m, dark] of [["light", false], ["dark", true]]) {
  await shot(`${m}-phone-week`, { ...phone, dark });
  await shot(`${m}-phone-day-open`, { ...phone, dark, act: async (p) => { await sr(".day:nth-child(4) .dhead")(p); await p.evaluate(() => window.__panel.renderRoot.querySelector("main").scrollTo(0, 560)); } });
  await shot(`${m}-phone-list`, { ...phone, dark, act: tab(2) });
  await shot(`${m}-phone-approve`, { ...phone, dark, act: sr(".actionbar .btn") });
  await shot(`${m}-phone-cook`, { ...phone, dark, state: "cooking", act: async (p) => { await sr(".tonight .btn")(p); await sr(".nav.p")(p); await sr(".nav.p")(p); await sr(".nav.p")(p); } });
  await shot(`${m}-desk-week`, { ...desk, dark, act: sr(".day:nth-child(1) .dhead") });
  await shot(`${m}-desk-approved`, { ...desk, dark, state: "approved" });
}
await shot("light-phone-link", { ...phone, act: async (p) => { await tab(2)(p); await sr(".tag.attention")(p); } });
await shot("light-phone-price", { ...phone, act: async (p) => { await tab(2)(p); await sr(".tools .btn")(p); await p.waitForTimeout(100); await sr(".prow")(p); } });
await shot("light-phone-recipes", { ...phone, act: tab(3) });
await shot("light-phone-recipes-search", { ...phone, act: async (p) => { await tab(3)(p); await p.waitForTimeout(100); await p.evaluate(() => { const i = window.__panel.shadowRoot.getElementById("rsearch"); i.value = "rijst"; i.dispatchEvent(new Event("input")); }); } });
await shot("dark-phone-delivered-list", { ...phone, dark: true, state: "delivered", act: tab(2) });
await shot("light-phone-michelle", { ...phone, user: "Michelle" });
await shot("light-phone-empty", { ...phone, state: "empty" });
await shot("dark-phone-delivered", { ...phone, dark: true, state: "delivered" });
for (const s of ["delivered"]) {
  const page = await newPage({ viewport: { width: 390, height: 844 } });
  await page.goto(`http://localhost:8765/frontend/test/harness.html?narrow=1&state=${s}`);
  await page.waitForFunction(() => window.__panel?.shadowRoot?.querySelector(".wrap > *"));
  const t = await page.evaluate(() => window.__panel.shadowRoot.querySelector(".delivered")?.textContent || "");
  if (!/Boodschappen zijn bezorgd/.test(t)) errors.push("delivered: no 'bezorgd' card");
  await page.close();
}
// render errors show a message, never an empty (black) panel
{
  const page = await newPage({ viewport: { width: 390, height: 844 } });
  await page.addInitScript(() => { window.__mut = (s) => { s.plan.days = "kapot"; return s; }; });
  await page.goto("http://localhost:8765/frontend/test/harness.html?narrow=1");
  await page.waitForFunction(() => window.__panel?.shadowRoot?.querySelector(".wrap > *"));
  const t = await page.evaluate(() => window.__panel.shadowRoot.textContent);
  if (!/kon niet worden getoond/.test(t)) errors.push("render error not shown");
  await page.close();
}
await shot("theme-dark-phone-week", { ...phone, theme: "dark" });

// the tab bar and the action bar must be inside the viewport (HA gives the panel no fixed height)
{
  const page = await newPage({ viewport: { width: 390, height: 844 } });
  await page.goto("http://localhost:8765/frontend/test/harness.html?narrow=1&theme=dark");
  await page.waitForFunction(() => window.__panel?.shadowRoot?.querySelector(".wrap > *"));
  const r = await page.evaluate(() => {
    const sr = window.__panel.shadowRoot;
    const box = (s) => sr.querySelector(s)?.getBoundingClientRect();
    return { tab: box(".tabbar")?.bottom, bar: box(".actionbar")?.bottom, dark: window.__panel.hasAttribute("dark"), docH: document.documentElement.scrollHeight };
  });
  if (!(r.tab <= 844 && r.bar <= 844)) errors.push(`tab/action bar outside viewport: ${JSON.stringify(r)}`);
  if (!r.dark) errors.push("custom dark theme not detected");
  if (r.docH > 850) errors.push(`page itself scrolls (${r.docH}px)`);
  await page.close();
}

// iPhone app: panel starts below the status bar; the tab bar must still sit at the bottom and stay there
{
  const page = await newPage({ viewport: { width: 402, height: 874 } });
  await page.goto("http://localhost:8765/frontend/test/harness.html?narrow=1&top=62&state=approved");
  await page.waitForFunction(() => window.__panel?.shadowRoot?.querySelector(".wrap > *"));
  await page.waitForTimeout(700);
  await page.mouse.move(200, 400);
  await page.mouse.wheel(0, 2000);
  await page.waitForTimeout(300);
  const r = await page.evaluate(() => {
    const t = window.__panel.shadowRoot.querySelector(".tabbar").getBoundingClientRect();
    return { top: t.top, bottom: t.bottom, docH: document.documentElement.scrollHeight, scrollY: window.scrollY };
  });
  if (Math.abs(r.bottom - 874) > 1 || r.scrollY) errors.push(`tab bar not stuck to the bottom with a status-bar offset: ${JSON.stringify(r)}`);
  await page.screenshot({ path: join(out, "iphone-offset-tabbar.png") });
  await page.close();
}

await browser.close();
server.close();
if (errors.length) { console.error("ERRORS:\n" + errors.join("\n")); process.exit(1); }
console.log("ok", out);
