// Opt-in Browserregression (vorhandene Playwright-Installation, Google Chrome):
//   PLAYWRIGHT_MODULE=/pfad/zu/playwright node --test tests/mobile-header.browser.cjs
// Prüft auf dem Smartphone, dass die Kopfzeile (App-Name, Ort, Umkreis) nicht an die
// schwebenden Knöpfe stößt und dass „Küche“ und „Sortierung“ jeweils neben ihrem
// Auswahlfeld stehen. Alle Anfragen werden aus dem Repository bzw. synthetischen
// Fixtures bedient; es gibt keinen Netzwerk- oder DZT-Zugriff.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");

const root = path.resolve(__dirname, "..");
const ORIGIN = "http://127.0.0.1:4173";
const fixtures = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname, "fixtures.js"), "utf8"), fixtures);

const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };

async function serveRepository(page) {
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== ORIGIN) return route.fulfill({ status: 204, body: "" });
    if (url.pathname.endsWith("/dzt")) {
      const query = new URLSearchParams((url.searchParams.get("path") || "").split("?")[1] || "").get("query") || "";
      const firstPage = !/FILTER\(STR\(\?id\) >/.test(query);
      const bindings = firstPage ? fixtures.makeGastroPage(0, 12, {}) : [];
      return route.fulfill({ status: 200, contentType: "application/sparql-results+json", body: JSON.stringify({ results: { bindings } }) });
    }
    let file = path.join(root, decodeURIComponent(url.pathname));
    if (file.startsWith(root) && fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
    if (!file.startsWith(root) || !fs.existsSync(file)) return route.fulfill({ status: 404, body: "" });
    return route.fulfill({ status: 200, contentType: types[path.extname(file)] || "application/octet-stream", body: fs.readFileSync(file) });
  });
}

for (const [width, height] of [[390, 844], [360, 740], [320, 700]]) {
  test(`mobil ${width}px: Kopfzeile hält Abstand zu den Knöpfen, Etiketten stehen neben ihren Feldern`, async () => {
    const browser = await chromium.launch({ channel: "chrome", headless: true });
    try {
      const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true, deviceScaleFactor: 1 });
      const page = await context.newPage();
      await serveRepository(page);
      await page.goto(`${ORIGIN}/app/#startseite`);
      const state = "document.querySelector('#main-content').gastroState";
      await page.waitForFunction(`${state}&&${state}.page.done&&!${state}.page.busy`, null, { timeout: 30000 });
      await page.evaluate(() => document.fonts.ready);

      const head = await page.evaluate(() => {
        const bar = document.querySelector("[data-gf-brandbar]").getBoundingClientRect();
        const actions = document.querySelector("[data-gf-floating-actions]").getBoundingClientRect();
        const title = document.querySelector("[data-gf-brandbar] strong").getBoundingClientRect();
        return { gap: actions.left - bar.right, titleWidth: title.width, barLeft: bar.left, actionsRight: actions.right, viewport: innerWidth, scrollWidth: document.documentElement.scrollWidth };
      });
      assert.ok(head.gap >= 8, `Abstand Kopfzeile–Knöpfe ${head.gap}px bei ${width}px`);
      assert.ok(head.titleWidth >= 60, `App-Name bleibt lesbar (${head.titleWidth}px)`);
      assert.ok(head.barLeft >= 0 && head.actionsRight <= head.viewport && head.scrollWidth <= head.viewport, "kein Überlauf");

      await page.locator("[data-gf-bottom-switcher]").tap();
      await page.waitForFunction(`${state}.runtime.mobileView==='list'`);
      await page.evaluate(async () => {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        await Promise.all(document.getAnimations().filter((a) => Number.isFinite(a.effect?.getComputedTiming().endTime)).map((a) => a.finished.catch(() => {})));
      });
      const rows = await page.evaluate(() => ["[data-gf-type]", "[data-gf-cuisine]", "[data-gf-sort]"].map((selector) => {
        const select = document.querySelector(selector);
        const label = document.querySelector(`label[for="${select.id}"]`);
        const s = select.getBoundingClientRect();
        const l = label.getBoundingClientRect();
        const middle = l.top + l.height / 2;
        return { selector, sameRow: middle > s.top && middle < s.bottom, labelBefore: l.right <= s.left, selectWidth: s.width, selectHeight: s.height };
      }));
      for (const row of rows) {
        assert.ok(row.sameRow && row.labelBefore, `${row.selector}: Etikett steht neben dem Feld (${JSON.stringify(row)})`);
        assert.ok(row.selectWidth >= 120 && row.selectHeight >= 44, `${row.selector}: Feld groß genug (${JSON.stringify(row)})`);
      }
    } finally {
      await browser.close();
    }
  });
}
