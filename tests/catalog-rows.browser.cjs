// Opt-in Browserregression (vorhandene Playwright-Installation, Google Chrome):
//   PLAYWRIGHT_MODULE=/pfad/zu/playwright node --test tests/catalog-rows.browser.cjs
// Prüft im Katalog, dass die Karten einer Reihe gleich hoch sind und Titel sowie
// Schaltflächen auf einer Linie stehen – auch wenn Bildnachweise fehlen, kurz oder
// mehrzeilig sind und Namen umbrechen. Alle Anfragen werden aus dem Repository bzw.
// synthetischen Fixtures bedient; es gibt keinen Netzwerk- oder DZT-Zugriff.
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
const CREDITS = [null, "pexels/pixabay.com", "Kvikk, CC BY-SA 3.0, https://commons.wikimedia.org/w/index.php?curid=123456", "Synthetischer Rechteinhaber mit sehr langem Namen und Agenturzusatz, Lizenz: Agentur"];
const NAMES = ["Demo-Bistro", "Demo-Café am sehr langen Platz in der Akademie der schönen Künste", "Demo-Restaurantschiff „Klipper“"];

function venueRows() {
  const rows = [];
  for (let index = 0; index < 12; index += 1) {
    const credit = CREDITS[index % CREDITS.length];
    rows.push(...fixtures.makeGastroRows({
      id: `https://example.org/gastro/${String(index + 1).padStart(4, "0")}`,
      name: `${NAMES[index % NAMES.length]} ${index + 1}`,
      lat: 52.52 + index * 0.004,
      images: credit === null ? [] : [{ id: `img-${index}`, url: `${ORIGIN}/tests/fixtures/photo.svg`, title: "Testbild", credit, licenseUrl: index % 2 ? "https://creativecommons.org/licenses/by-sa/4.0/" : "" }],
    }));
  }
  return rows;
}

async function serveRepository(page) {
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== ORIGIN) return route.fulfill({ status: 204, body: "" });
    if (url.pathname.endsWith("/dzt")) {
      const query = new URLSearchParams((url.searchParams.get("path") || "").split("?")[1] || "").get("query") || "";
      const bindings = /FILTER\(STR\(\?id\) >/.test(query) ? [] : venueRows();
      return route.fulfill({ status: 200, contentType: "application/sparql-results+json", body: JSON.stringify({ results: { bindings } }) });
    }
    let file = path.join(root, decodeURIComponent(url.pathname));
    if (file.startsWith(root) && fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
    if (!file.startsWith(root) || !fs.existsSync(file)) return route.fulfill({ status: 404, body: "" });
    return route.fulfill({ status: 200, contentType: types[path.extname(file)] || "application/octet-stream", body: fs.readFileSync(file) });
  });
}

for (const [width, height] of [[1440, 900], [1024, 800], [768, 1024]]) {
  test(`Katalog ${width}px: Karten einer Reihe sind gleich hoch, Titel und Schaltflächen fluchten`, async () => {
    const browser = await chromium.launch({ channel: "chrome", headless: true });
    try {
      const page = await (await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 })).newPage();
      await serveRepository(page);
      await page.goto(`${ORIGIN}/app/#startseite`);
      const state = "document.querySelector('#main-content').gastroState";
      await page.waitForFunction(`${state}&&${state}.page.done&&!${state}.page.busy`, null, { timeout: 30000 });
      await page.locator("[data-gf-catalog-toggle]").click();
      await page.waitForSelector("[data-gf-catalog-card]");
      await page.evaluate(async () => {
        await document.fonts.ready;
        await Promise.all([...document.querySelectorAll("[data-gf-catalog-card] img")].map((img) => img.complete || new Promise((done) => { img.onload = img.onerror = done; })));
        await Promise.all(document.getAnimations().filter((a) => Number.isFinite(a.effect?.getComputedTiming().endTime)).map((a) => a.finished.catch(() => {})));
      });
      const cards = await page.evaluate(() => [...document.querySelectorAll("[data-gf-catalog-card]")].map((card) => {
        const box = card.getBoundingClientRect();
        const round = (value) => Math.round(value);
        return {
          row: round(box.top),
          height: round(box.height),
          title: round(card.querySelector(".gf-catalog-card-title").getBoundingClientRect().top - box.top),
          actions: round(card.querySelector(".gf-catalog-actions").getBoundingClientRect().top - box.top),
          hasCredit: Boolean(card.querySelector(".gf-catalog-photo-credit")),
          creditVisible: !card.querySelector(".gf-catalog-photo-credit") || card.querySelector(".gf-catalog-photo-credit").getBoundingClientRect().height > 0,
        };
      }));
      assert.equal(cards.length, 12);
      assert.ok(cards.some((card) => card.hasCredit) && cards.some((card) => !card.hasCredit), "Fixture mischt Karten mit und ohne Bildnachweis");
      assert.ok(cards.every((card) => card.creditVisible), "Bildnachweise bleiben sichtbar");
      const rows = new Map();
      for (const card of cards) rows.set(card.row, [...(rows.get(card.row) || []), card]);
      assert.ok([...rows.values()].some((row) => row.length > 1), "mindestens eine Reihe mit mehreren Karten");
      for (const [top, row] of rows) {
        for (const key of ["height", "title", "actions"]) {
          const values = row.map((card) => card[key]);
          assert.ok(Math.max(...values) - Math.min(...values) <= 1, `Reihe bei ${top}px: ${key} weicht ab (${values.join(", ")})`);
        }
      }
    } finally {
      await browser.close();
    }
  });
}
