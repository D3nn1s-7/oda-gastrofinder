const test = require("node:test");
const assert = require("node:assert/strict");
const { loadApp } = require("./helpers.cjs");

function rdfRow(id, subject, predicate, object) {
  return {
    id: { type: "uri", value: id },
    subject: { type: subject.startsWith("_:") ? "bnode" : "uri", value: subject },
    predicate: { type: "uri", value: predicate },
    object,
  };
}

function lit(value, lang, datatype) {
  const out = { type: "literal", value: String(value) };
  if (lang) out["xml:lang"] = lang;
  if (datatype) out.datatype = datatype;
  return out;
}

function uri(value) {
  return { type: "uri", value };
}

test("buildDetailQuery fragt alle 15 Betriebsarten aus gastroTypeCatalog ab", () => {
  const app = loadApp();
  const catalog = app.gastroTypeCatalog();
  assert.equal(catalog.length, 15);
  const sparql = app.buildDetailQuery("https://dztkg.destination.one/item/brandenburg-dzt/Gastro/DAMASGastro_100967");
  const targetMatch = sparql.match(/VALUES\s+\?targetType\s*\{([^}]+)\}/);
  assert.ok(targetMatch, "VALUES ?targetType Block erwartet");
  const block = targetMatch[1];
  for (const entry of catalog) {
    const prefixed = entry.uri
      .replace(/^https:\/\/schema\.org\//, "schema:")
      .replace(/^https:\/\/odta\.io\/voc\//, "odta:");
    assert.ok(
      block.includes(prefixed) || block.includes(`<${entry.uri}>`),
      `Detailabfrage vermisst Betriebsart ${entry.uri}`,
    );
  }
});

const BERLIN = { ort: "Berlin", lat: 52.52, lng: 13.405, radiusKm: 25 };
const ERFURT = { ort: "Erfurt", lat: 50.9787, lng: 11.0328, radiusKm: 25 };

test("Entscheidung 1A: normalizeDztRows akzeptiert direkte sdLicense-IRIs, anyURI-Literale, nicht-CC-Lizenzen und fehlende Lizenzen", () => {
  const app = loadApp();
  const baseVenues = [
    {
      id: "https://example.org/gastro/tash",
      name: "Tash Gasthof",
      extra: [
        rdfRow("https://example.org/gastro/tash", "https://example.org/gastro/tash", "https://schema.org/sdLicense", uri("https://creativecommons.org/licenses/by-sa/4.0/")),
      ],
    },
    {
      id: "https://example.org/gastro/thuecat",
      name: "Thüringer Schenke",
      extra: [
        rdfRow(
          "https://example.org/gastro/thuecat",
          "https://example.org/gastro/thuecat",
          "https://schema.org/sdLicense",
          lit("https://cms.thuecat.org/datenquelle-thuecat", "", "http://www.w3.org/2001/XMLSchema#anyURI"),
        ),
      ],
    },
    {
      id: "https://example.org/gastro/mark",
      name: "Mark Bistro",
      extra: [
        rdfRow("https://example.org/gastro/mark", "https://example.org/gastro/mark", "https://schema.org/sdLicense", { type: "bnode", value: "_:licMark" }),
        rdfRow("https://example.org/gastro/mark", "_:licMark", "https://schema.org/license", uri("https://creativecommons.org/publicdomain/mark/1.0/deed.de")),
        rdfRow("https://example.org/gastro/mark", "https://example.org/gastro/mark", "https://schema.org/publisher", lit("Tourismus GmbH")),
      ],
    },
    {
      id: "https://example.org/gastro/attr-only",
      name: "Quelle ohne Lizenzlink",
      extra: [
        rdfRow("https://example.org/gastro/attr-only", "https://example.org/gastro/attr-only", "https://schema.org/publisher", lit("Stadtmarketing Beispiel")),
      ],
    },
    {
      id: "https://example.org/gastro/bare",
      name: "Schänke ohne Lizenzangabe",
      extra: [],
    },
  ];

  const rows = [];
  for (const [index, venue] of baseVenues.entries()) {
    const geo = `_:geo${index}`;
    rows.push(
      rdfRow(venue.id, venue.id, "http://www.w3.org/1999/02/22-rdf-syntax-ns#type", uri("https://schema.org/Restaurant")),
      rdfRow(venue.id, venue.id, "https://schema.org/name", lit(venue.name, "de")),
      rdfRow(venue.id, venue.id, "https://schema.org/geo", { type: "bnode", value: geo }),
      rdfRow(venue.id, geo, "https://schema.org/latitude", lit("52.52")),
      rdfRow(venue.id, geo, "https://schema.org/longitude", lit("13.405")),
      ...venue.extra,
    );
  }

  const normalized = app.normalizeDztRows(rows, BERLIN, "detail");
  assert.equal(normalized.pois.length, 5, "Alle 5 Betriebe müssen übernommen werden");
  assert.equal(normalized.excluded.filter((entry) => entry.reason === "rights").length, 0);

  const byId = new Map(normalized.pois.map((poi) => [poi.id, poi]));
  const tashHtml = app.renderGastroDatasetLicense(byId.get("https://example.org/gastro/tash").dataLicense);
  assert.match(tashHtml, /CC BY-SA 4\.0/);
  assert.match(tashHtml, /https:\/\/creativecommons\.org\/licenses\/by-sa\/4\.0\//);

  const thuecatHtml = app.renderGastroDatasetLicense(byId.get("https://example.org/gastro/thuecat").dataLicense);
  assert.match(thuecatHtml, /https:\/\/cms\.thuecat\.org\/datenquelle-thuecat/);
  assert.ok(thuecatHtml.includes("<a "), "Nicht-CC-URL muss klickbar bleiben");

  const markHtml = app.renderGastroDatasetLicense(byId.get("https://example.org/gastro/mark").dataLicense);
  assert.match(markHtml, /Public Domain Mark 1\.0/);
  assert.match(markHtml, /Tourismus GmbH/);

  const attrOnlyHtml = app.renderGastroDatasetLicense(byId.get("https://example.org/gastro/attr-only").dataLicense);
  assert.match(attrOnlyHtml, /Stadtmarketing Beispiel/);

  assert.equal(app.renderGastroDatasetLicense({ url: "javascript:alert(1)", attribution: "x" }), "");
});

test("servesCuisine bevorzugt Deutsch und bereinigt mehrsprachige sowie Groß/Klein-Duplikate", () => {
  const app = loadApp();
  const rows = [
    rdfRow("https://example.org/g/1", "https://example.org/g/1", "http://www.w3.org/1999/02/22-rdf-syntax-ns#type", uri("https://schema.org/Restaurant")),
    rdfRow("https://example.org/g/1", "https://example.org/g/1", "https://schema.org/name", lit("Gasthof Eins", "de")),
    rdfRow("https://example.org/g/1", "https://example.org/g/1", "https://schema.org/geo", { type: "bnode", value: "_:g1geo" }),
    rdfRow("https://example.org/g/1", "_:g1geo", "https://schema.org/latitude", lit("50.9")),
    rdfRow("https://example.org/g/1", "_:g1geo", "https://schema.org/longitude", lit("11.0")),
    rdfRow("https://example.org/g/1", "https://example.org/g/1", "https://schema.org/license", uri("https://creativecommons.org/licenses/by/4.0/")),
    rdfRow("https://example.org/g/1", "https://example.org/g/1", "https://schema.org/publisher", lit("Demo")),
    rdfRow("https://example.org/g/1", "https://example.org/g/1", "https://schema.org/servesCuisine", lit("German cuisine", "en")),
    rdfRow("https://example.org/g/1", "https://example.org/g/1", "https://schema.org/servesCuisine", lit("Duitse keuken", "nl")),
    rdfRow("https://example.org/g/1", "https://example.org/g/1", "https://schema.org/servesCuisine", lit("deutsche küche", "de")),
    rdfRow("https://example.org/g/1", "https://example.org/g/1", "https://schema.org/servesCuisine", lit("Deutsche Küche", "de")),
    rdfRow("https://example.org/g/1", "https://example.org/g/1", "https://schema.org/servesCuisine", lit("   ")),

    rdfRow("https://example.org/g/2", "https://example.org/g/2", "http://www.w3.org/1999/02/22-rdf-syntax-ns#type", uri("https://schema.org/Restaurant")),
    rdfRow("https://example.org/g/2", "https://example.org/g/2", "https://schema.org/name", lit("Pizzeria Zwei", "de")),
    rdfRow("https://example.org/g/2", "https://example.org/g/2", "https://schema.org/geo", { type: "bnode", value: "_:g2geo" }),
    rdfRow("https://example.org/g/2", "_:g2geo", "https://schema.org/latitude", lit("50.9")),
    rdfRow("https://example.org/g/2", "_:g2geo", "https://schema.org/longitude", lit("11.0")),
    rdfRow("https://example.org/g/2", "https://example.org/g/2", "https://schema.org/license", uri("https://creativecommons.org/licenses/by/4.0/")),
    rdfRow("https://example.org/g/2", "https://example.org/g/2", "https://schema.org/publisher", lit("Demo")),
    rdfRow("https://example.org/g/2", "https://example.org/g/2", "https://schema.org/servesCuisine", lit("italienisch")),
    rdfRow("https://example.org/g/2", "https://example.org/g/2", "https://schema.org/servesCuisine", lit("Italienisch")),
    rdfRow("https://example.org/g/2", "https://example.org/g/2", "https://schema.org/servesCuisine", lit("Pizza")),
  ];

  const { pois } = app.normalizeDztRows(rows, ERFURT, "detail");
  const byId = new Map(pois.map((poi) => [poi.id, poi]));
  assert.deepEqual(Array.from(byId.get("https://example.org/g/1").cuisines), ["Deutsche Küche"]);
  assert.deepEqual(Array.from(byId.get("https://example.org/g/2").cuisines), ["Italienisch", "Pizza"]);
});

test("stateMatchesText findet Betriebsarten, ignoriert Akzente und kombiniert Mehrwort-Anfragen über Felder", () => {
  const app = loadApp();
  const beerGarden = {
    id: "1",
    name: "Waldschänke",
    types: ["https://odta.io/voc/BeerGarden"],
    address: { locality: "Freiburg" },
    cuisines: [],
  };
  const cafe = {
    id: "2",
    name: "Café Engelbecken",
    types: ["https://schema.org/CafeOrCoffeeShop"],
    address: { locality: "Berlin", street: "Bethaniendamm 2" },
    cuisines: [],
  };
  const restaurant = {
    id: "3",
    name: "Trattoria Roma",
    types: ["https://schema.org/Restaurant"],
    address: { locality: "Berlin" },
    cuisines: ["Italienisch"],
  };

  assert.equal(app.stateMatchesText(beerGarden, "biergarten"), true);
  assert.equal(app.stateMatchesText(cafe, "cafe"), true);
  assert.equal(app.stateMatchesText(restaurant, "roma berlin"), true);
  assert.equal(app.stateMatchesText(restaurant, "roma hamburg"), false);
});

test("renderGastroHeroDetails formatiert Markdown und Entitäten sicher ohne rohes HTML oder Emojis", () => {
  const app = loadApp();
  const html = app.renderGastroHeroDetails({
    id: "https://example.org/g/1",
    name: "Osteria Test",
    types: ["https://schema.org/Restaurant", "https://schema.org/CafeOrCoffeeShop"],
    cuisines: ["Italienisch"],
    description: "## Hinweise &amp; Küche\n\nHausgemachte **Pasta** und [Speisekarte](https://example.org/menu).\n\n<b>Ungeparscht</b> & [Bad](javascript:alert(1))",
    address: { street: "Markt 1", postalCode: "10115", locality: "Berlin" },
    telephones: ["+49 30 12345"],
    websites: ["https://example.org"],
    hours: [],
    images: [{ url: "https://example.org/foto.jpg", title: "Innenraum" }],
    dataLicense: { url: "https://creativecommons.org/licenses/by/4.0/", attribution: "Demo" },
  }, "t1");

  assert.match(html, /<h[3-5][^>]*>Hinweise &amp; Küche<\/h[3-5]>/);
  assert.match(html, /<strong>Pasta<\/strong>/);
  assert.match(html, /<a href="https:\/\/example\.org\/menu"[^>]*rel="noopener noreferrer"[^>]*>Speisekarte<\/a>/);
  assert.doesNotMatch(html, /&amp;amp;/);
  assert.doesNotMatch(html, /<b>Ungeparscht<\/b>/);
  assert.match(html, /&lt;b&gt;Ungeparscht&lt;\/b&gt;/);
  assert.doesNotMatch(html, /javascript:/);
  assert.doesNotMatch(html, /[🔍☕🍽🍲📞🌐]/u);
});

test("renderGastroCatalog zeigt bei mehr als 24 Treffern Zähler und Mehr-anzeigen-Schaltfläche", () => {
  const app = loadApp();
  const pois = Array.from({ length: 30 }, (_, index) => ({
    id: `https://example.org/g/${index + 1}`,
    name: `Betrieb ${index + 1}`,
    types: ["https://schema.org/Restaurant"],
    address: { locality: "Berlin" },
    cuisines: [],
    images: [],
  }));
  const view = { pois, allCount: 30, areaCount: 30 };
  const state = { visible: { catalog: 24, list: 24 }, selectedId: null };
  const html = app.renderGastroCatalog(view, state);

  assert.match(html, /24 von 30/);
  assert.match(html, /data-gf-catalog-show-more/);
  assert.match(html, /Mehr anzeigen/);
});

test("filterNotice erscheint in updateGastroStatus wenn aktive Auswahl herausgefiltert wird", () => {
  const app = loadApp();
  const state = app.createGastroState("https://proxy.opendatagermany.io/api/ts/v1/kg/sparql", { ort: "Berlin", lat: 52.52, lng: 13.405, radiusKm: 25 });
  state.byId.set("https://example.org/cafe", {
    id: "https://example.org/cafe",
    name: "Café Eins",
    types: ["https://schema.org/CafeOrCoffeeShop"],
    lat: 52.52,
    lng: 13.405,
    distanceKm: 0.1,
    cuisines: [],
    images: [],
  });
  state.byId.set("https://example.org/rest", {
    id: "https://example.org/rest",
    name: "Restaurant Zwei",
    types: ["https://schema.org/Restaurant"],
    lat: 52.521,
    lng: 13.405,
    distanceKm: 0.2,
    cuisines: [],
    images: [],
  });
  state.page.done = true;
  state.selectedId = "https://example.org/cafe";

  const statusEl = { textContent: "" };
  const fakeRoot = {
    querySelector: (selector) => (selector === '[data-gf="status"]' ? statusEl : null),
    querySelectorAll: () => [],
  };

  app.applyGastroFilterChange(state, fakeRoot, { type: "restaurant" });
  assert.equal(state.selectedId, null);
  assert.match(statusEl.textContent, /Auswahl liegt nicht mehr im aktuellen Filter/);

  app.applyGastroFilterChange(state, fakeRoot, { type: "all" });
  assert.doesNotMatch(statusEl.textContent, /Auswahl liegt nicht mehr im aktuellen Filter/);
});

test("Betriebsart-Filter ist ein kompaktes Dropdown (data-gf-type) ohne Mehrzeilen-Pillen", () => {
  const app = loadApp();
  const fakeRoot = { innerHTML: "", classList: { add() {} } };
  app.renderGastroShell(fakeRoot, { config: {}, runtime: { uid: "t-drop" } });
  assert.match(fakeRoot.innerHTML, /<select[^>]+data-gf-type/);
  assert.doesNotMatch(fakeRoot.innerHTML, /gf-filter-buttons/);

  const options = app.renderGastroTypeFilterOptions(
    { all: 10, restaurant: 6, cafe: 4, snack: 0, beergarden: 0, bar: 0 },
    { all: 10, restaurant: 6, cafe: 4, snack: 0, beergarden: 0, bar: 0 },
    "all",
  );
  assert.match(options, /value="all"[^>]*selected[^>]*>Alle \(10\)</);
  assert.match(options, /value="restaurant"[^>]*>Restaurants \(6\)</);
  assert.match(options, /value="cafe"[^>]*>Cafés &amp; Eis \(4\)</);
  assert.doesNotMatch(options, /value="snack"/);
});
