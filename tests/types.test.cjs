const { test } = require("node:test");
const assert = require("node:assert/strict");
const { loadApp, loadAppWithFixtures } = require("./helpers.cjs");

// Läuft gegen die ausgelieferte app/app.js. Gastronomie-Typen: exakte schema.org- und
// ODTA-Typen der Quelle (Zählung 2026-12-01), keine Stichwörter.
const REGION = { ort: "Berlin", lat: 52.52, lng: 13.405, radiusKm: 25 };
const SOURCE = "https://proxy.opendatagermany.io/api/ts/v1/kg/sparql";

function stateWith(api, typeLists) {
  const state = api.createGastroState(SOURCE, REGION);
  typeLists.forEach((types, index) => {
    const id = `https://example.org/gastro/${String(index).padStart(4, "0")}`;
    const page = api.normalizeDztRows(api.makeGastroRows({ id, types }), REGION, "overview");
    assert.equal(page.pois.length, 1, `Typen ${types.join(", ")} werden übernommen`);
    state.byId.set(id, page.pois[0]);
  });
  return state;
}

test("die Übersicht fragt genau die Gastronomie-Typen aus schema.org und ODTA ab", () => {
  const api = loadApp();
  const uris = Array.from(api.gastroTypeCatalog(), (entry) => entry.uri);
  assert.equal(new Set(uris).size, uris.length);
  for (const expected of [
    "https://schema.org/Restaurant", "https://schema.org/CafeOrCoffeeShop", "https://schema.org/BarOrPub",
    "https://schema.org/IceCreamShop", "https://schema.org/FastFoodRestaurant", "https://schema.org/Biergarten",
    "https://odta.io/voc/FineDiningRestaurant", "https://odta.io/voc/VegetarianRestaurant", "https://odta.io/voc/BeerGarden",
    "https://odta.io/voc/SnackBar", "https://odta.io/voc/AlmOrHut", "https://odta.io/voc/WineBar",
  ]) assert.ok(uris.includes(expected), expected);
  // Zu breit bzw. überwiegend Unterkünfte: bewusst nicht enthalten.
  assert.ok(!uris.includes("https://schema.org/FoodEstablishment"));
  assert.ok(!uris.includes("https://odta.io/voc/Inn"));
  const inner = api.buildOverviewQuery(REGION).match(/SELECT DISTINCT \?id WHERE \{([\s\S]*?)\} ORDER BY STR\(\?id\) LIMIT 200/)[1];
  for (const uri of uris) assert.ok(inner.includes(`<${uri}>`), `Abfrage enthält ${uri}`);
});

test("ein Betrieb nur mit ODTA-Typ wird übernommen, beschriftet und der Gruppe zugeordnet", () => {
  const api = loadAppWithFixtures();
  const state = stateWith(api, [["https://odta.io/voc/FineDiningRestaurant"]]);
  const poi = Array.from(state.byId.values())[0];
  assert.deepEqual(Array.from(api.gastroTypeLabels(poi)), ["Gehobene Küche"]);
  assert.equal(api.stateMatchesType(poi, "restaurant"), true);
  assert.equal(api.stateMatchesType(poi, "cafe"), false);
});

test("gleichnamige Typen aus schema.org und ODTA ergeben ein Etikett", () => {
  const api = loadAppWithFixtures();
  const state = stateWith(api, [["https://odta.io/voc/Bistro", "https://schema.org/Bistro"]]);
  assert.deepEqual(Array.from(api.gastroTypeLabels(Array.from(state.byId.values())[0])), ["Bistro"]);
});

test("Filtergruppen zählen je Gruppe; Gesamtzahlen bleiben vom Textfilter unabhängig", () => {
  const api = loadAppWithFixtures();
  const state = stateWith(api, [
    ["https://schema.org/Restaurant"], ["https://schema.org/IceCreamShop"], ["https://odta.io/voc/SnackBar"],
    ["https://odta.io/voc/BeerGarden"], ["https://schema.org/BarOrPub"], ["https://schema.org/BarOrPub", "https://odta.io/voc/CocktailBar"],
  ]);
  let view = api.deriveGastroView(state);
  assert.deepEqual({ ...view.counts }, { all: 6, restaurant: 1, cafe: 1, snack: 1, beergarden: 1, bar: 2 });
  state.filters.type = "bar";
  assert.equal(api.deriveGastroView(state).pois.length, 2);
  state.filters = { text: "gibt-es-nicht", type: "all", cuisine: "all" };
  view = api.deriveGastroView(state);
  assert.equal(view.counts.bar, 0);
  assert.equal(view.totals.bar, 2);
  assert.equal(view.totals.restaurant, 1);
});

test("die Filterleiste bietet alle Gruppen an", () => {
  const api = loadApp();
  const markup = api.renderGastroTypeFilterButtons();
  for (const [key, label] of [["all", "Alle"], ["restaurant", "Restaurants"], ["cafe", "Cafés &amp; Eis"], ["snack", "Imbiss"], ["beergarden", "Biergärten"], ["bar", "Bars"]]) {
    assert.match(markup, new RegExp(`data-gf-filter="${key}" aria-pressed="${key === "all" ? "true" : "false"}">${label} <span data-gf-count="${key}">0</span>`));
  }
});

test("Kartenmarker: Café-Gruppe mit Tasse, alle anderen Gruppen mit Besteck", () => {
  const api = loadAppWithFixtures();
  const state = stateWith(api, [["https://schema.org/IceCreamShop"], ["https://schema.org/BarOrPub"], ["https://schema.org/Restaurant", "https://schema.org/CafeOrCoffeeShop"]]);
  const [ice, bar, both] = Array.from(state.byId.values());
  assert.match(api.gastroMarkerHtml(ice, false), /gf-marker-cafe/);
  assert.match(api.gastroMarkerHtml(bar, false), /gf-marker-restaurant/);
  assert.match(api.gastroMarkerHtml(both, false), /gf-marker-dual/);
  assert.equal(api.gastroPlaceholderKind(ice), "cafe");
  assert.equal(api.gastroPlaceholderKind(bar), "restaurant");
});
