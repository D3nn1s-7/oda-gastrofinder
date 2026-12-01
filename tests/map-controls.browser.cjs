// Opt-in Browserregression (vorhandene Playwright-Installation, Google Chrome):
//   PLAYWRIGHT_MODULE=/pfad/zu/playwright node --test tests/map-controls.browser.cjs
// Prüft die Kartensteuerung unten rechts: Zoom-Knöpfe und Home-Knopf sind gleich breit,
// rechtsbündig, gleich gerundet, mit gleichmäßigem Abstand und mindestens 44 × 44 px
// großen Bedienflächen. Alle Anfragen werden aus dem Repository bzw. synthetischen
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

for (const [width, height, mobile] of [[1440, 900, false], [768, 1024, false], [390, 844, true], [320, 700, true]]) {
  test(`Kartensteuerung ${width}px: Zoom und Home bilden einen bündigen Block`, async () => {
    const browser = await chromium.launch({ channel: "chrome", headless: true });
    try {
      const context = await browser.newContext({ viewport: { width, height }, hasTouch: mobile, isMobile: mobile, deviceScaleFactor: 1 });
      const page = await context.newPage();
      await serveRepository(page);
      await page.goto(`${ORIGIN}/app/#startseite`);
      const state = "document.querySelector('#main-content').gastroState";
      await page.waitForFunction(`${state}&&${state}.page.done&&!${state}.page.busy`, null, { timeout: 30000 });
      await page.waitForSelector(".leaflet-control-zoom a");
      const m = await page.evaluate(() => {
        const box = (element) => { const b = element.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height }; };
        const zoom = document.querySelector(".leaflet-control-zoom");
        const home = document.querySelector(".gf-home-control-bar");
        const style = (element) => { const s = getComputedStyle(element); return { radius: s.borderTopLeftRadius, border: `${s.borderTopWidth} ${s.borderTopColor}`, shadow: s.boxShadow }; };
        const visible = (element) => { const b = element.getBoundingClientRect(); return element.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)); };
        return {
          zoom: box(zoom), home: box(home), zoomStyle: style(zoom), homeStyle: style(home),
          buttons: [...zoom.querySelectorAll("a"), home.querySelector("button")].map((element) => ({ ...box(element), visible: visible(element), background: getComputedStyle(element).backgroundColor })),
          viewport: innerWidth,
          // Legende und mobiler Umschalter dürfen die Kartensteuerung nicht berühren.
          neighbours: [".gf-legend", "[data-gf-bottom-switcher]"].map((selector) => document.querySelector(selector)).filter((element) => element && element.getBoundingClientRect().width > 0).map(box),
        };
      });
      if (process.env.SHOT_DIR) await page.screenshot({ path: path.join(process.env.SHOT_DIR, `map-controls-${width}.png`), clip: { x: width - 200, y: height - 330, width: 200, height: 330 } });
      assert.ok(Math.abs(m.zoom.width - m.home.width) <= 1, `gleiche Breite (Zoom ${m.zoom.width}, Home ${m.home.width})`);
      assert.ok(Math.abs(m.zoom.right - m.home.right) <= 1 && Math.abs(m.zoom.left - m.home.left) <= 1, `bündig (Zoom ${m.zoom.left}–${m.zoom.right}, Home ${m.home.left}–${m.home.right})`);
      assert.deepEqual(m.zoomStyle, m.homeStyle, "gleiche Rundung, Rahmen und Schatten");
      const gap = m.home.top - m.zoom.bottom;
      assert.ok(gap >= 6 && gap <= 12, `Abstand zwischen Zoom und Home ${gap}px`);
      for (const button of m.buttons) {
        assert.ok(button.width >= 44 && button.height >= 44, `Bedienfläche ${button.width}×${button.height}`);
        assert.ok(button.visible, "Knopf ist nicht verdeckt");
      }
      assert.equal(new Set(m.buttons.map((button) => button.background)).size, 1, "gleicher Hintergrund");
      assert.ok(m.zoom.right <= m.viewport - 8, "Abstand zum Kartenrand");
      for (const control of [m.zoom, m.home]) {
        for (const other of m.neighbours) {
          const apart = control.left >= other.right + 4 || control.right <= other.left - 4 || control.top >= other.bottom + 4 || control.bottom <= other.top - 4;
          assert.ok(apart, `Kartensteuerung überlappt ein Nachbarelement (${JSON.stringify({ control, other })})`);
        }
      }
    } finally {
      await browser.close();
    }
  });
}
