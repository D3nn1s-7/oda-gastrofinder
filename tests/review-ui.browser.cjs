// Opt-in Browserregression für Review-Fixes (2B/3A):
//   PLAYWRIGHT_MODULE=/pfad/zu/playwright node --test tests/review-ui.browser.cjs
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

const types = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
};

async function serveApp(page, dztHandler) {
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== ORIGIN) return route.fulfill({ status: 204, body: "" });
    if (url.pathname.endsWith("/dzt")) {
      const query = new URLSearchParams((url.searchParams.get("path") || "").split("?")[1] || "").get("query") || "";
      return dztHandler(route, query);
    }
    let file = path.join(root, decodeURIComponent(url.pathname));
    if (file.startsWith(root) && fs.existsSync(file) && fs.statSync(file).isDirectory()) {
      file = path.join(file, "index.html");
    }
    if (!file.startsWith(root) || !fs.existsSync(file)) return route.fulfill({ status: 404, body: "" });
    return route.fulfill({
      status: 200,
      contentType: types[path.extname(file)] || "application/octet-stream",
      body: fs.readFileSync(file),
    });
  });
}

function defaultFixturesDzt(count = 10, overrides = {}) {
  return async (route, query) => {
    const firstPage = !/FILTER\(STR\(\?id\) >/.test(query);
    const detail = /VALUES\s+\?id\s*\{/.test(query);
    let bindings = [];
    if (detail) {
      const idMatch = query.match(/VALUES\s+\?id\s*\{\s*<([^>]+)>/);
      const id = idMatch ? idMatch[1] : "https://example.org/gastro/0001";
      bindings = fixtures.makeGastroRows({
        id,
        name: "Café am langen Havelufer",
        types: ["https://schema.org/CafeOrCoffeeShop"],
        address: { locality: "Friedrichshain-Kreuzberg an der Spree" },
        telephones: ["+49 30 123456"],
        websites: ["https://example.org"],
        description: "Testbeschreibung",
        images: [{ url: `${ORIGIN}/tests/fixtures/photo.svg`, title: "Innenraum", credit: "Demo" }],
        ...overrides,
      });
    } else if (firstPage) {
      for (let index = 0; index < count; index += 1) {
        const num = String(index + 1).padStart(4, "0");
        bindings.push(...fixtures.makeGastroRows({
          id: `https://example.org/gastro/${num}`,
          name: index === 0 ? "Café am langen Havelufer" : `Betrieb ${index + 1}`,
          types: [index === 0 ? "https://schema.org/CafeOrCoffeeShop" : "https://schema.org/Restaurant"],
          lat: 52.52 + (index + 1) * 0.002,
          lng: 13.405 + (index + 1) * 0.002,
          address: { locality: index === 0 ? "Friedrichshain-Kreuzberg an der Spree" : "Berlin" },
          telephones: ["+49 30 123456"],
          websites: ["https://example.org"],
          images: [{ url: `${ORIGIN}/tests/fixtures/photo.svg`, title: "Foto", credit: "Demo" }],
          ...overrides,
        }));
      }
    }
    return route.fulfill({
      status: 200,
      contentType: "application/sparql-results+json",
      body: JSON.stringify({ results: { bindings } }),
    });
  };
}

for (const [width, height] of [[768, 1024], [900, 1024]]) {
  test(`Tablet ${width}px: keine Kollision Brandbar/Cockpit/Actions, Toggle klickbar und Sortierung auf einer Zeile`, async () => {
    const browser = await chromium.launch({ channel: "chrome", headless: true });
    try {
      const page = await (await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 })).newPage();
      await serveApp(page, defaultFixturesDzt(6));
      await page.goto(`${ORIGIN}/app/#startseite`);
      const state = "document.querySelector('#main-content').gastroState";
      await page.waitForFunction(`${state}&&${state}.page.done&&!${state}.page.busy`, null, { timeout: 30000 });
      await page.waitForSelector("[data-gf-cockpit-toggle]");

      const geom = await page.evaluate(() => {
        const box = (sel) => {
          const el = document.querySelector(sel);
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
        };
        const sort = document.querySelector("[data-gf-sort]");
        const sortLabel = sort && sort.previousElementSibling ? sort.previousElementSibling.getBoundingClientRect() : null;
        return {
          overflow: document.documentElement.scrollWidth - innerWidth,
          brandbar: box(".gf-brandbar"),
          cockpit: box(".gf-cockpit"),
          toggle: box("[data-gf-cockpit-toggle]"),
          actions: box(".gf-floating-actions"),
          sortBox: sort ? sort.getBoundingClientRect().toJSON() : null,
          sortLabel: sortLabel ? sortLabel.toJSON() : null,
        };
      });

      assert.equal(geom.overflow, 0, "kein horizontaler Überlauf auf Tablet");
      const overlaps = (a, b) => a && b && !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);
      assert.equal(overlaps(geom.brandbar, geom.cockpit), false, `Brandbar überlappt Cockpit (${JSON.stringify({ brandbar: geom.brandbar, cockpit: geom.cockpit })})`);
      assert.equal(overlaps(geom.brandbar, geom.toggle), false, "Brandbar verdeckt Cockpit-Toggle");
      assert.equal(overlaps(geom.brandbar, geom.actions), false, `Brandbar überlappt Actions (${JSON.stringify({ brandbar: geom.brandbar, actions: geom.actions })})`);
      assert.ok(geom.sortBox && geom.sortLabel, "Sortier-Label und Select vorhanden");
      assert.ok(Math.abs(geom.sortBox.top - geom.sortLabel.top) < 20, `Sortierung-Label vom Select getrennt (label.top=${geom.sortLabel.top}, select.top=${geom.sortBox.top})`);

      await page.locator("[data-gf-cockpit-toggle]").click({ timeout: 3000 });
      const collapsed = await page.evaluate(() => Boolean(document.querySelector(".gf-cockpit-collapsed")));
      assert.equal(collapsed, true, "Cockpit lässt sich per Toggle einklappen");
    } finally {
      await browser.close();
    }
  });
}

test("Statusleiste (.gf-status) ist bei Fehlermeldungen auf Desktop, Tablet und Mobil sichtbar", async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    for (const [width, height, isMobile] of [[1440, 900, false], [768, 1024, false], [390, 844, true]]) {
      const page = await (await browser.newContext({ viewport: { width, height }, hasTouch: isMobile, isMobile, deviceScaleFactor: 1 })).newPage();
      await serveApp(page, async (route) => route.fulfill({ status: 503, body: "Unavailable" }));
      await page.goto(`${ORIGIN}/app/#startseite`);
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-gf="status"]');
        return el && el.textContent && el.textContent.trim().length > 0;
      }, null, { timeout: 30000 });
      const m = await page.evaluate(() => {
        const el = document.querySelector('[data-gf="status"]');
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        const box = (sel) => {
          const n = document.querySelector(sel);
          if (!n) return null;
          const b = n.getBoundingClientRect();
          return b.width > 0 && b.height > 0 ? { left: b.left, right: b.right, top: b.top, bottom: b.bottom } : null;
        };
        return {
          statusBox: { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height },
          clip: s.clip,
          neighbours: [".gf-legend", ".gf-cockpit", "[data-gf-bottom-switcher]", ".leaflet-control-zoom", ".gf-home-control-bar"].map(box).filter(Boolean),
        };
      });
      assert.ok(m.statusBox.width > 100 && m.statusBox.height >= 20, `Statusleiste bei ${width}px unsichtbar (${m.statusBox.width}×${m.statusBox.height}, clip=${m.clip})`);
      for (const n of m.neighbours) {
        const overlaps = !(m.statusBox.right <= n.left || m.statusBox.left >= n.right || m.statusBox.bottom <= n.top || m.statusBox.top >= n.bottom);
        assert.equal(overlaps, false, `Statusleiste bei ${width}px überlappt Nachbarelement (${JSON.stringify({ status: m.statusBox, n })})`);
      }
      if (!isMobile) {
        const align = await page.evaluate(() => {
          const st = document.querySelector('[data-gf="status"]')?.getBoundingClientRect();
          const lg = document.querySelector(".gf-legend")?.getBoundingClientRect();
          const cp = document.querySelector(".gf-cockpit")?.getBoundingClientRect();
          return {
            statusCenter: st ? st.left + st.width / 2 : 0,
            legendCenter: lg ? lg.left + lg.width / 2 : 0,
            cockpitTop: cp ? cp.top : 0,
            cockpitBottomGap: cp ? innerHeight - cp.bottom : 999,
          };
        });
        assert.ok(Math.abs(align.cockpitBottomGap - align.cockpitTop) <= 4, `Cockpit vertikal asymmetrisch (top=${align.cockpitTop}, bottom=${align.cockpitBottomGap})`);
        assert.ok(Math.abs(align.statusCenter - align.legendCenter) <= 12, `Statusleiste nicht zur Kartenlegende zentriert (${align.statusCenter} vs ${align.legendCenter})`);
      }
    }
  } finally {
    await browser.close();
  }
});

test("Katalog >24 lädt über Mehr anzeigen nach, Escape/Tab funktionieren und Untertitel hat Kontrast", async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })).newPage();
    await serveApp(page, defaultFixturesDzt(30));
    await page.goto(`${ORIGIN}/app/#startseite`);
    const state = "document.querySelector('#main-content').gastroState";
    await page.waitForFunction(`${state}&&${state}.page.done&&!${state}.page.busy`, null, { timeout: 30000 });

    await page.locator("[data-gf-catalog-toggle]").click();
    await page.waitForSelector("[data-gf-catalog-card]");
    const before = await page.locator("[data-gf-catalog-card]").count();
    assert.equal(before, 24);

    const subtitleContrast = await page.evaluate(() => {
      const parse = (css) => (css.match(/\d+/g) || [0, 0, 0]).slice(0, 3).map(Number);
      const lum = ([r, g, b]) => {
        const f = (v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
      };
      const sub = document.querySelector(".gf-catalog-subtitle");
      const hdr = document.querySelector(".gf-catalog-header");
      const l1 = lum(parse(getComputedStyle(sub).color));
      const l2 = lum(parse(getComputedStyle(hdr).backgroundColor));
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    });
    assert.ok(subtitleContrast >= 4.5, `Katalog-Untertitel Kontrast zu niedrig: ${subtitleContrast.toFixed(2)}`);

    await page.locator("[data-gf-catalog-show-more]").click();
    const after = await page.locator("[data-gf-catalog-card]").count();
    assert.equal(after, 30, "Mehr anzeigen lädt alle 30 Katalogkarten");

    // Tab-Fokusfalle innerhalb .gf-catalog-overlay prüfen
    await page.locator("[data-gf-catalog-close]").focus();
    for (let i = 0; i < 6; i += 1) {
      await page.keyboard.press("Tab");
      const inside = await page.evaluate(() => Boolean(document.querySelector(".gf-catalog-overlay")?.contains(document.activeElement)));
      assert.equal(inside, true, "Tab verlässt Katalog-Dialog");
    }
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector(".gf-catalog-overlay"), null, { timeout: 5000 });
    const focusedOpener = await page.evaluate(() => document.activeElement === document.querySelector("[data-gf-catalog-toggle]"));
    assert.equal(focusedOpener, true, "Escape gibt Fokus an Katalog-Button zurück");
  } finally {
    await browser.close();
  }
});

test("Suche bleibt über Navigation erhalten, Nachladen wird am Ende versteckt und Popup zeigt address.locality", async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })).newPage();
    await serveApp(page, defaultFixturesDzt(4, { address: { locality: "Potsdam" } }));
    await page.goto(`${ORIGIN}/app/#startseite`);
    const state = "document.querySelector('#main-content').gastroState";
    await page.waitForFunction(`${state}&&${state}.page.done&&!${state}.page.busy`, null, { timeout: 30000 });

    const loadHidden = await page.evaluate(() => {
      const btn = document.querySelector("[data-gf-load-next]");
      return Boolean(!btn || btn.hidden || getComputedStyle(btn).display === "none");
    });
    assert.equal(loadHidden, true, "Weitere Daten laden wird am Quellenende versteckt");

    await page.locator("[data-gf-search]").fill("Havelufer");
    await page.evaluate(() => { location.hash = "#beschreibung"; });
    await page.waitForSelector(".gf-secondary-card");
    await page.evaluate(() => { location.hash = "#startseite"; });
    await page.waitForFunction(`${state}&&!${state}.page.busy`, null, { timeout: 30000 });
    await page.waitForSelector("[data-gf-search]");
    const restored = await page.locator("[data-gf-search]").inputValue();
    assert.equal(restored, "Havelufer", "Suchtext bleibt nach Rückkehr zur Startseite erhalten");

    await page.locator("[data-gf-catalog-toggle]").click();
    await page.waitForSelector("[data-gf-catalog-map]");
    await page.locator("[data-gf-catalog-map]").first().click();
    await page.waitForSelector(".leaflet-popup-content");
    const popupText = await page.locator(".leaflet-popup-content").textContent();
    assert.match(popupText, /Potsdam/, "Karten-Popup zeigt Ort aus address.locality");
  } finally {
    await browser.close();
  }
});

test("Listen-Distanz unbeschnitten, Touch-Targets >=44px, Kontraste >=4.5:1 und QR grün & scoped IDs", async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })).newPage();
    await serveApp(page, defaultFixturesDzt(4));
    await page.goto(`${ORIGIN}/app/#startseite`);
    const state = "document.querySelector('#main-content').gastroState";
    await page.waitForFunction(`${state}&&${state}.page.done&&!${state}.page.busy`, null, { timeout: 30000 });
    await page.waitForSelector(".gf-card-meta .gf-distance-badge");

    const listMetrics = await page.evaluate(() => {
      const meta = document.querySelector(".gf-card-meta");
      const badge = document.querySelector(".gf-card-meta .gf-distance-badge");
      const mr = meta.getBoundingClientRect();
      const br = badge.getBoundingClientRect();
      const searchBox = document.querySelector(".gf-search input").getBoundingClientRect();
      const cardBadge = document.querySelector(".gf-badge-cafe");
      const parse = (css) => (css.match(/\d+/g) || [0, 0, 0]).slice(0, 3).map(Number);
      const lum = ([r, g, b]) => {
        const f = (v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
      };
      const contrast = (el) => {
        const l1 = lum(parse(getComputedStyle(el).color));
        const l2 = lum(parse(getComputedStyle(el).backgroundColor));
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      };
      return {
        badgeWidth: br.width,
        badgeInside: br.right <= mr.right + 1,
        searchHeight: searchBox.height,
        cafeContrast: cardBadge ? contrast(cardBadge) : 0,
      };
    });
    assert.ok(listMetrics.badgeWidth > 20 && listMetrics.badgeInside, `Distanz auf Listenkarte abgeschnitten (${JSON.stringify(listMetrics)})`);
    assert.ok(listMetrics.searchHeight >= 44, `Sucheingabefeld nur ${listMetrics.searchHeight}px hoch`);
    assert.ok(listMetrics.cafeContrast >= 4.5, `gf-badge-cafe Kontrast nur ${listMetrics.cafeContrast.toFixed(2)}`);

    await page.locator(".gf-card-select").first().click();
    await page.waitForSelector(".gf-detail-close-btn");
    const detailTargets = await page.evaluate(() => {
      const rects = [
        document.querySelector(".gf-detail-close-btn"),
        ...document.querySelectorAll('.gf-detail-modal a.btn, .gf-detail-modal .modal-footer button.btn'),
      ].filter(Boolean).map((el) => ({ cls: el.className, w: el.getBoundingClientRect().width, h: el.getBoundingClientRect().height }));
      return rects;
    });
    for (const target of detailTargets) {
      assert.ok(target.h >= 44, `Detail-Touch-Target zu niedrig (${target.h}px): ${target.cls}`);
    }
    const closeBox = detailTargets.find((t) => t.cls.includes("gf-detail-close-btn"));
    assert.ok(closeBox && closeBox.w >= 44 && closeBox.h >= 44, `Detail-Schließen-Knopf nur ${closeBox?.w}×${closeBox?.h}`);

    await page.locator("[data-gf-hero-gallery]").click();
    await page.waitForSelector(".gf-lightbox-close-btn");
    const lightboxClose = await page.evaluate(() => {
      const b = document.querySelector(".gf-lightbox-close-btn").getBoundingClientRect();
      return { w: b.width, h: b.height };
    });
    assert.ok(lightboxClose.w >= 44 && lightboxClose.h >= 44, `Lightbox-Schließen-Knopf nur ${lightboxClose.w}×${lightboxClose.h}`);
    await page.locator(".gf-lightbox-close-btn").click();
    await page.locator(".gf-detail-close-btn").click();
    await page.waitForFunction(() => !document.querySelector(".gf-detail-modal.show"), null, { timeout: 5000 });

    await page.locator("[data-gf-share]").click();
    await page.waitForFunction(() => document.querySelector(".gf-qr-modal.show") && document.querySelector(".gf-qr-modal .gf-qr-svg-card svg"), null, { timeout: 5000 });
    const qrCheck = await page.evaluate(() => {
      const modal = document.querySelector(".gf-qr-modal");
      const hasGlobalId = Boolean(document.getElementById("gf-qr-modal"));
      const iconWrap = modal.querySelector(".rounded-circle");
      const bg = iconWrap ? getComputedStyle(iconWrap).backgroundColor : "";
      const color = iconWrap ? getComputedStyle(iconWrap).color : "";
      return { id: modal.id, hasGlobalId, bg, color };
    });
    assert.equal(qrCheck.hasGlobalId, false, `Globale #gf-qr-modal ID darf nicht existieren (${qrCheck.id})`);
    assert.notEqual(qrCheck.bg, "rgb(254, 242, 242)", "QR-Icon darf keinen roten Hintergrund mehr haben");
    assert.notEqual(qrCheck.color, "rgb(185, 28, 28)", "QR-Icon darf keine rote Vordergrundfarbe mehr haben");
    await page.locator('.gf-qr-modal [data-bs-dismiss="modal"]').first().click();
    await page.waitForFunction(() => !document.querySelector(".gf-qr-modal.show"), null, { timeout: 5000 });

    // Cluster-Kontrast >= 4.5:1 und filterNotice bei weggefilterter Auswahl
    const clusterContrast = await page.evaluate(() => {
      const parse = (css) => (css.match(/\d+/g) || [0, 0, 0]).slice(0, 3).map(Number);
      const lum = ([r, g, b]) => {
        const f = (v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
      };
      const cluster = document.querySelector(".marker-cluster div");
      if (!cluster) return null;
      const l1 = lum(parse(getComputedStyle(cluster).color));
      const l2 = lum(parse(getComputedStyle(cluster).backgroundColor));
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    });
    assert.ok(clusterContrast !== null && clusterContrast >= 4.5, `Cluster-Kontrast zu niedrig: ${clusterContrast}`);

    await page.locator('[data-gf-card]').first().click();
    await page.locator('[data-gf-type]').selectOption("restaurant");
    const filterNoticeText = await page.locator('[data-gf="status"]').textContent();
    assert.match(filterNoticeText, /Auswahl liegt nicht mehr im aktuellen Filter/);
  } finally {
    await browser.close();
  }
});

function nearbyFixturesDzt(count = 120) {
  return async (route, query) => {
    const firstPage = !/FILTER\(STR\(\?id\) >/.test(query);
    const bindings = [];
    if (firstPage) {
      for (let index = 0; index < count; index += 1) {
        const num = String(index + 1).padStart(4, "0");
        bindings.push(...fixtures.makeGastroRows({
          id: `https://example.org/gastro/${num}`,
          name: `Betrieb ${index + 1}`,
          types: ["https://schema.org/Restaurant"],
          lat: 52.52 + ((index % 12) * 0.001),
          lng: 13.405 + (Math.floor(index / 12) * 0.001),
          address: { locality: "Berlin" },
        }));
      }
    }
    return route.fulfill({
      status: 200,
      contentType: "application/sparql-results+json",
      body: JSON.stringify({ results: { bindings } }),
    });
  };
}

for (const [width, height] of [[1440, 900], [1280, 800], [1024, 768]]) {
  test(`Desktop ${width}px: Brandbar, Statusleiste und Legende bleiben bei offener und eingeklappter Sidebar mittig`, async () => {
    const browser = await chromium.launch({ channel: "chrome", headless: true });
    try {
      const page = await (await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 })).newPage();
      await serveApp(page, nearbyFixturesDzt(83));
      await page.goto(`${ORIGIN}/app/#startseite`);
      const state = "document.querySelector('#main-content').gastroState";
      await page.waitForFunction(`${state}&&${state}.page.done&&!${state}.page.busy`, null, { timeout: 30000 });
      await page.evaluate(() => document.fonts.ready);

      const measure = () => page.evaluate(() => {
        const box = (sel) => {
          const el = document.querySelector(sel);
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 ? { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height, center: r.left + r.width / 2 } : null;
        };
        return {
          viewportCenter: innerWidth / 2,
          collapsed: Boolean(document.querySelector(".gf-cockpit-collapsed")),
          brandbar: box(".gf-brandbar"),
          status: box('[data-gf="status"]'),
          legend: box(".gf-legend"),
          cockpit: box(".gf-cockpit"),
          actions: box(".gf-floating-actions"),
          zoom: box(".leaflet-control-zoom"),
          home: box(".gf-home-control-bar"),
        };
      });

      const overlaps = (a, b) => a && b && !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);
      const open = await measure();
      assert.equal(open.collapsed, false);
      for (const [label, el] of [["Brandbar", open.brandbar], ["Statusleiste", open.status], ["Legende", open.legend]]) {
        assert.ok(el, `${label} muss bei ${width}px sichtbar sein`);
        assert.ok(Math.abs(el.center - open.viewportCenter) <= 6, `${label} bei ${width}px mit offener Sidebar nicht mittig (center=${el.center}, 50vw=${open.viewportCenter})`);
      }
      assert.equal(overlaps(open.brandbar, open.cockpit), false, `Brandbar überlappt Cockpit bei ${width}px`);
      assert.equal(overlaps(open.brandbar, open.actions), false, `Brandbar überlappt Actions bei ${width}px`);
      assert.equal(overlaps(open.status, open.cockpit), false, `Statusleiste überlappt Cockpit bei ${width}px`);
      assert.equal(overlaps(open.legend, open.cockpit), false, `Legende überlappt Cockpit bei ${width}px`);
      assert.equal(overlaps(open.legend, open.zoom) || overlaps(open.legend, open.home), false, `Legende überlappt Zoom/Home bei ${width}px`);

      await page.locator("[data-gf-cockpit-toggle]").click();
      await page.waitForFunction(() => Boolean(document.querySelector(".gf-cockpit-collapsed")));
      const closed = await measure();
      for (const [label, el] of [["Brandbar", closed.brandbar], ["Statusleiste", closed.status], ["Legende", closed.legend]]) {
        assert.ok(Math.abs(el.center - closed.viewportCenter) <= 6, `${label} bei ${width}px eingeklappt nicht mittig (center=${el.center}, 50vw=${closed.viewportCenter})`);
      }
    } finally {
      await browser.close();
    }
  });
}

for (const [width, height, mobile] of [[1440, 900, false], [1280, 800, false], [1024, 768, false], [768, 1024, false], [390, 844, true], [320, 700, true]]) {
  test(`Sidebar-Überschrift "${width}px": "Ergebnisse im Suchgebiet" steht in einer Zeile`, async () => {
    const browser = await chromium.launch({ channel: "chrome", headless: true });
    try {
      const page = await (await browser.newContext({ viewport: { width, height }, hasTouch: mobile, isMobile: mobile, deviceScaleFactor: 1 })).newPage();
      await serveApp(page, nearbyFixturesDzt(120));
      await page.goto(`${ORIGIN}/app/#startseite`);
      const state = "document.querySelector('#main-content').gastroState";
      await page.waitForFunction(`${state}&&${state}.page.done&&!${state}.page.busy`, null, { timeout: 30000 });
      await page.evaluate(() => document.fonts.ready);
      if (mobile) {
        await page.locator("[data-gf-bottom-switcher]").tap();
        await page.waitForFunction(`${state}.runtime.mobileView==='list'`);
        await page.evaluate(async () => {
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          await Promise.all(document.getAnimations().filter((a) => Number.isFinite(a.effect?.getComputedTiming().endTime)).map((a) => a.finished.catch(() => {})));
        });
      }

      const geom = await page.evaluate(() => {
        const heading = document.querySelector('[data-gf="results-heading"]');
        const count = document.querySelector('[data-gf="count"]');
        const range = document.createRange();
        range.selectNodeContents(heading);
        const lineRects = Array.from(range.getClientRects()).filter((r) => r.width > 1 && r.height > 1);
        const hBox = heading.getBoundingClientRect();
        const cBox = count.getBoundingClientRect();
        return {
          lines: lineRects.length,
          heading: { left: hBox.left, right: hBox.right, top: hBox.top, bottom: hBox.bottom, scrollWidth: heading.scrollWidth, clientWidth: heading.clientWidth },
          count: { left: cBox.left, right: cBox.right, top: cBox.top, bottom: cBox.bottom },
          cockpit: document.querySelector(".gf-cockpit").getBoundingClientRect().toJSON(),
        };
      });

      assert.equal(geom.lines, 1, `"Ergebnisse im Suchgebiet" bricht bei ${width}px in ${geom.lines} Zeilen um`);
      assert.ok(geom.heading.right <= geom.count.left + 1, `Überschrift bei ${width}px berührt Zähler (${geom.heading.right} > ${geom.count.left})`);
      assert.ok(geom.count.right <= geom.cockpit.right, `Zähler bei ${width}px ragt über Cockpit hinaus (${geom.count.right} > ${geom.cockpit.right})`);
    } finally {
      await browser.close();
    }
  });
}
