const test = require("node:test");
const assert = require("node:assert/strict");
const { loadApp, loadAppWithFixtures } = require("./helpers.cjs");

const REGION = { ort: "Berlin", lat: 52.52, lng: 13.405, radiusKm: 25 };
const RESTAURANT = "https://schema.org/Restaurant";
const CAFE = "https://schema.org/CafeOrCoffeeShop";

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function normalize(api, rows, stage = "detail") {
  return plain(api.normalizeDztRows(rows, REGION, stage));
}

test("Standard-Fixtures behalten einen lesbaren Namen", () => {
  const api = loadAppWithFixtures();
  const result = normalize(api, api.makeGastroRows());
  assert.equal(result.pois[0].name, "Synthetic Restaurant");
});

test("nur die exakten Gastronomie-Typen werden zugelassen", () => {
  const api = loadAppWithFixtures();
  const rejected = api.makeGastroRows({ types: ["https://schema.org/FoodEstablishment"] });
  const bar = api.makeGastroRows({ id: "https://example.org/bar", types: ["https://odta.io/voc/Inn", "https://schema.org/LodgingBusiness"] });
  const result = normalize(api, [...rejected, ...bar]);
  assert.equal(result.pois.length, 0);
  assert.deepEqual(result.sourceIds, [
    "https://example.org/gastro/0001",
    "https://example.org/bar",
  ]);
  assert.equal(result.excluded.length, 2);
});

test("mehrere Typen und vervielfachte Tripel ergeben genau einen Betrieb", () => {
  const api = loadAppWithFixtures();
  const rows = api.makeGastroRows({ types: [RESTAURANT, CAFE] });
  const result = normalize(api, [...rows, ...rows]);
  assert.equal(result.pois.length, 1);
  assert.equal(result.pois[0].types.length, 2);
  assert.deepEqual(result.sourceIds, ["https://example.org/gastro/0001"]);
});

test("ein fehlender Quell-Identifikator wird nicht ersetzt", () => {
  const api = loadAppWithFixtures();
  const result = normalize(api, api.makeGastroRows({ omitIdTerm: true }));
  assert.equal(result.pois.length, 0);
  assert.deepEqual(result.sourceIds, []);
  assert.equal(result.excluded[0].reason, "id");
});

test("Sprachauswahl bevorzugt Deutsch, dann neutral und erst danach andere Sprachen", () => {
  const api = loadAppWithFixtures();
  const preferred = normalize(api, api.makeGastroRows({
    names: [
      { value: "English name", lang: "en" },
      { value: "Neutral name", lang: "" },
      { value: "Deutscher Name", lang: "de" },
    ],
  })).pois[0];
  assert.equal(preferred.name, "Deutscher Name");

  const neutral = normalize(api, api.makeGastroRows({
    names: [
      { value: "English name", lang: "en" },
      { value: "Neutral name", lang: "" },
    ],
  })).pois[0];
  assert.equal(neutral.name, "Neutral name");

  const missing = normalize(api, api.makeGastroRows({ name: null })).pois[0];
  assert.equal(missing.name, "Name nicht angegeben");
});

test("Bildangaben bleiben objektbezogen und werden nicht von der Datensatzlizenz abgeleitet", () => {
  const api = loadAppWithFixtures();
  const rows = api.makeGastroRows({
    licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/",
    images: [
      { id: "a", url: "https://example.org/a.jpg", licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/" },
      { id: "b", url: "https://example.org/b.jpg", credit: "Testurheber", licenseUrl: "https://creativecommons.org/licenses/by/4.0/" },
      { id: "c", url: "https://example.org/c.jpg" },
    ],
  });
  const result = normalize(api, rows);
  // Nutzerentscheidung 27.10.2026: alle Bilder mit URL werden verwendet.
  assert.equal(result.pois[0].images.length, 3);
  assert.deepEqual(Array.from(result.pois[0].images, (image) => image.url), [
    "https://example.org/a.jpg",
    "https://example.org/b.jpg",
    "https://example.org/c.jpg",
  ]);
  assert.equal(result.pois[0].images[1].credit, "Testurheber");
  assert.equal(result.pois[0].images[2].licenseUrl, "", "keine Bildlizenz aus der Datensatzlizenz");
});

test("unbekannte oder fehlende Datensatzlizenzen behalten den Betrieb ohne Sperre", () => {
  const api = loadAppWithFixtures();
  for (const licenseUrl of [null, "https://example.org/unknown-license"]) {
    const result = normalize(api, api.makeGastroRows({ licenseUrl }));
    assert.equal(result.pois.length, 1);
    assert.equal(result.excluded.length, 0);
  }
});

test("mehrwertige Küchen und sichere Kontakte bleiben erhalten", () => {
  const api = loadAppWithFixtures();
  const rows = api.makeGastroRows({
    cuisines: ["deutsch", "international", { value: "https://schema.org/ItalianCuisine", type: "uri" }],
    websites: ["https://example.org/menu", "javascript:alert(1)", "//evil.example", "mailto:test@example.org"],
    telephones: ["+49 30 123456", "<script>", "030 987654"],
  });
  const poi = normalize(api, rows).pois[0];
  assert.deepEqual(poi.cuisines, ["deutsch", "international"]);
  assert.deepEqual(poi.websites, ["https://example.org/menu"]);
  assert.deepEqual(poi.telephones, ["+49 30 123456", "030 987654"]);
});

test("Punktkoordinaten werden validiert und widersprüchliche Geometrie wird verworfen", () => {
  const api = loadAppWithFixtures();
  const cases = [
    [[{ lat: null, lng: null }], "coordinates"],
    [[{ lat: "", lng: 13.4 }], "coordinates"],
    [[{ lat: 52.8, lng: 13.4 }], "outside"],
    [[{ lat: 52.52, lng: 13.405 }, { lat: 53, lng: 14 }], "coordinates"],
  ];
  for (const [geoPoints, reason] of cases) {
    const result = normalize(api, api.makeGastroRows({ geoPoints }));
    assert.equal(result.pois.length, 0);
    assert.equal(result.excluded[0].reason, reason);
  }
  const valid = normalize(api, api.makeGastroRows()).pois[0];
  assert.equal(valid.lat, 52.52);
  assert.equal(valid.lng, 13.405);
  assert.ok(valid.distanceKm >= 0);
});

test("Adressen, Beschreibung und Öffnungszeiten werden als Detaildaten aufbereitet", () => {
  const api = loadAppWithFixtures();
  const rows = api.makeGastroRows({
    address: { street: "Hauptstraße 5", postalCode: "10115", locality: "Berlin" },
    description: "Seasonal cuisine",
    hours: [{ days: ["Monday", "Tuesday"], opens: "11:00", closes: "14:00" }],
  });
  const poi = normalize(api, rows, "detail").pois[0];
  assert.equal(poi.address.street, "Hauptstraße 5");
  assert.equal(poi.address.postalCode, "10115");
  assert.equal(poi.address.locality, "Berlin");
  assert.equal(poi.description, "Seasonal cuisine");
  assert.deepEqual(poi.openingHours[0].days, [
    "https://schema.org/Monday",
    "https://schema.org/Tuesday",
  ]);
  assert.equal(poi.openingHours[0].opens, "11:00");
});

test("die Übersicht behält höchstens ein Bild", () => {
  const api = loadAppWithFixtures();
  const rows = api.makeGastroRows({
    images: [
      { url: "https://example.org/b.jpg", licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/" },
      { url: "https://example.org/a.jpg", licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/" },
    ],
  });
  const poi = normalize(api, rows, "overview").pois[0];
  assert.equal(poi.images.length, 1);
  assert.equal(poi.images[0].url, "https://example.org/a.jpg");
});

test("die Übersicht bindet das Prädikat auch im Root-Zweig", () => {
  const api = loadApp();
  const overview = api.buildOverviewQuery(REGION);
  assert.match(overview, /BIND\(\?rootPredicate AS \?predicate\)/);
});

test("Übersichts- und Detailabfrage trennen IDs, Geometrie und ausführliche Felder", () => {
  const api = loadApp();
  const overview = api.buildOverviewQuery(REGION, "https://example.org/after?x=1");
  assert.equal(overview.includes("\\nPREFIX"), false);
  assert.match(overview, /^PREFIX schema: <https:\/\/schema\.org\/>\nPREFIX rdf:/);
  const inner = overview.match(/SELECT DISTINCT \?id WHERE \{([\s\S]*?)\} ORDER BY STR\(\?id\) LIMIT 200/)[1];
  assert.match(overview, /LIMIT 200/);
  assert.equal((overview.match(/LIMIT 200/g) || []).length, 1);
  assert.match(inner, /VALUES \?targetType \{ <https:\/\/schema\.org\/Restaurant> /);
  // Umkreis über Koordinatenfilter: Die DZT-Umkreissuche (dzt-geo-shapes) liefert bei
  // gleicher Abfrage schwankende Teilmengen (gemessen 2026-12-01).
  assert.doesNotMatch(overview, /geo_shape|dzt-geo-shapes|connectors\/elasticsearch/);
  assert.match(inner, /\?id a \?targetType ; schema:geo \?geoNode/);
  assert.match(inner, /xsd:double\(\?geoLat\) >= 52\.28\d* && xsd:double\(\?geoLat\) <= 52\.75\d*/);
  assert.match(inner, /xsd:double\(\?geoLng\) >= 13\.02\d* && xsd:double\(\?geoLng\) <= 13\.78\d*/);
  assert.match(inner, /\* 0\.608\d*\)/);
  assert.match(overview, /PREFIX xsd: <http:\/\/www\.w3\.org\/2001\/XMLSchema#>/);
  assert.match(inner, /https:\/\/example\.org\/after\?x=1/);
  assert.doesNotMatch(inner, /schema:name|schema:description/);
  assert.doesNotMatch(overview, /schema:description/);
  assert.equal(overview.includes("> . ?s ?p ?o"), false);

  const detail = api.buildDetailQuery("https://example.org/gastro/0001");
  assert.match(detail, /VALUES \?id \{ <https:\/\/example\.org\/gastro\/0001> \}/);
  assert.match(detail, /schema:openingHoursSpecification/);
  assert.doesNotMatch(detail, /BIND\(\?subject AS \?subject\)/);
  assert.equal((detail.match(/LIMIT 200/g) || []).length, 0);
  assert.throws(() => api.buildDetailQuery("https://example.org/x> . ?s ?p ?o"), /IRI/);
});

test("Quell-IDs werden nach Unicode-Codepoints und sicherer IRI-Syntax validiert", () => {
  const api = loadApp();
  assert.ok(api.compareSourceIds("z", "ä") < 0);
  assert.ok(api.compareSourceIds("é", "e") > 0);
  assert.equal(api.sparqlIri("https://example.org/a%20b"), "<https://example.org/a%20b>");
  for (const value of [
    "javascript:alert(1)",
    "//example.org/x",
    "https://user:pass@example.org/x",
    "https://example.org/x y",
    "https://example.org/x\\y",
    "https://example.org/x`y",
  ]) {
    assert.throws(() => api.sparqlIri(value), /IRI/);
  }
});

test("der Koordinatenfilter der Übersicht umschließt den ganzen Suchkreis", () => {
  const api = loadApp();
  for (const region of [REGION, { lat: 48.7758, lng: 9.1829, radiusKm: 100 }, { lat: 54.8, lng: 9.4, radiusKm: 5 }]) {
    const box = api.gastroRegionBox(region);
    // Punkte genau auf dem Kreisrand in alle vier Himmelsrichtungen liegen im Rechteck.
    const dLat = region.radiusKm / 111.195;
    const dLng = dLat / Math.cos((region.lat * Math.PI) / 180);
    assert.ok(box.minLat <= region.lat - dLat && box.maxLat >= region.lat + dLat);
    assert.ok(box.minLng <= region.lng - dLng && box.maxLng >= region.lng + dLng);
    // Das Rechteck bleibt eng: höchstens 5 % Zuschlag je Seite.
    assert.ok(box.maxLat - region.lat <= dLat * 1.05);
    assert.ok(box.maxLng - region.lng <= dLng * 1.05);
  }
});
