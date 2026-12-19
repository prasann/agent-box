import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmdirSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { getApiKey, lookup, main } from "../scripts/maps.mjs";

const script = fileURLToPath(new URL("../scripts/maps.mjs", import.meta.url));
const key = "test-key-not-a-real-credential";
const sample = {
  id: "place-1",
  displayName: { text: "Example Place" },
  formattedAddress: "1 Example Street",
  location: { latitude: 0, longitude: -73.5 },
  googleMapsUri: "https://maps.google.com/?cid=123",
  attributions: [{ provider: "Example provider", providerUri: "https://example.com" }],
};

function response(payload, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => payload };
}

test("loads a skill-local key without evaluating file contents and honors environment precedence", () => {
  assert.equal(getApiKey({ GOOGLE_MAPS_API_KEY: "env-key" }, () => { throw new Error("must not read"); }), "env-key");
  assert.equal(getApiKey({}, () => "# local settings\nGOOGLE_MAPS_API_KEY=file-key\n"), "file-key");
  assert.equal(getApiKey({}, () => "OTHER=value\n"), undefined);
  assert.throws(() => getApiKey({}, () => "GOOGLE_MAPS_API_KEY=$(command)\n"), /Invalid GOOGLE_MAPS_API_KEY/);
  assert.throws(() => getApiKey({}, () => "GOOGLE_MAPS_API_KEY=a\nGOOGLE_MAPS_API_KEY=b\n"), /duplicate/);
  assert.throws(() => getApiKey({}, () => { const error = new Error("secret"); error.code = "EACCES"; throw error; }), /Cannot read/);
});

test("search sends only the query with the required fields and returns candidates", async () => {
  let request;
  const result = await lookup("search", "  Example Place, City  ", {
    apiKey: key,
    fetchFn: async (url, options) => {
      request = { url, ...options };
      return response({ places: [sample, { ...sample, id: "place-2" }] });
    },
  });
  assert.equal(request.url, "https://places.googleapis.com/v1/places:searchText");
  assert.equal(request.method, "POST");
  assert.deepEqual(JSON.parse(request.body), { textQuery: "Example Place, City" });
  assert.equal(request.headers["X-Goog-Api-Key"], key);
  assert.match(request.headers["X-Goog-FieldMask"], /places\.googleMapsUri/);
  assert.match(request.headers["X-Goog-FieldMask"], /places\.attributions/);
  assert.equal(result.places.length, 2);
  assert.equal(result.places[0].googleMapsUri, sample.googleMapsUri);
  assert.deepEqual(result.places[0].location, sample.location);
  assert.deepEqual(result.places[0].attributions, sample.attributions);
  assert.deepEqual(result.places[0].missing, []);
});

test("details requests the chosen ID and preserves the returned place and link", async () => {
  let request;
  const result = await lookup("details", "place-2", {
    apiKey: key,
    fetchFn: async (url, options) => {
      request = { url, ...options };
      return response({ ...sample, id: "place-2", googleMapsUri: "https://maps.google.com/?cid=456" });
    },
  });
  assert.equal(request.url, "https://places.googleapis.com/v1/places/place-2");
  assert.equal(request.method, "GET");
  assert.equal(request.body, undefined);
  assert.match(request.headers["X-Goog-FieldMask"], /googleMapsUri/);
  assert.equal(result.place.id, "place-2");
  assert.equal(result.place.googleMapsUri, "https://maps.google.com/?cid=456");
});

test("empty searches and incomplete details remain explicit", async () => {
  assert.deepEqual(
    await lookup("search", "unknown", { apiKey: key, fetchFn: async () => response({}) }),
    { places: [] },
  );
  const { place } = await lookup("details", "place-1", {
    apiKey: key,
    fetchFn: async () => response({ id: "place-1", location: { latitude: 91, longitude: 0 }, googleMapsUri: "not a URL" }),
  });
  assert.deepEqual(place.missing, ["name", "address", "location", "googleMapsUri"]);
  assert.equal(place.googleMapsUri, null);
});

test("rejects invalid input and surfaces API, network, and malformed-response errors", async () => {
  await assert.rejects(lookup("search", "x", { apiKey: "" }), /GOOGLE_MAPS_API_KEY/);
  await assert.rejects(lookup("details", "../bad", { apiKey: key }), /single Place ID/);
  await assert.rejects(lookup("search", "x", { apiKey: key, fetchFn: async () => response({}, 403) }), /HTTP 403/);
  await assert.rejects(lookup("search", "x", { apiKey: key, fetchFn: async () => { throw new Error(key); } }), /failed or timed out/);
  await assert.rejects(lookup("search", "x", { apiKey: key, fetchFn: async () => response({ places: {} }) }), /invalid places list/);
  await assert.rejects(main(["search", "--query", "x", "extra"], {}), /Invalid arguments/);
});

test("CLI help works without credentials and invalid arguments fail without exposing them", () => {
  assert.match(execFileSync(process.execPath, [script, "--help"], { encoding: "utf8" }), /search --query/);
  const result = spawnSync(process.execPath, [script, "search", "--wrong", "Example"], {
    encoding: "utf8",
    env: { ...process.env, GOOGLE_MAPS_API_KEY: "" },
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /Invalid arguments/);
});

test("CLI runs when invoked through a symlinked skill directory", () => {
  const dir = mkdtempSync(join(tmpdir(), "maps-skill-test-"));
  const link = join(dir, "maps.mjs");
  try {
    symlinkSync(script, link);
    assert.match(execFileSync(process.execPath, [link, "--help"], { encoding: "utf8" }), /search --query/);
  } finally {
    unlinkSync(link);
    rmdirSync(dir);
  }
});
