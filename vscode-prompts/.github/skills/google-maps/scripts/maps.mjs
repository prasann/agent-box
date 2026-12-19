import { readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

const API_URL = "https://places.googleapis.com/v1/places";
const FIELDS = [
  "id",
  "displayName",
  "formattedAddress",
  "location",
  "googleMapsUri",
  "attributions",
];
const USAGE = `Usage:
  node maps.mjs search --query "place and city"
  node maps.mjs details --place-id "PLACE_ID"

Requires GOOGLE_MAPS_API_KEY and Places API (New).
Set the environment variable or add it to the skill's .env file.`;

function isNonemptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

export function getApiKey(env = process.env, readFile = readFileSync) {
  if (isNonemptyString(env.GOOGLE_MAPS_API_KEY)) {
    return env.GOOGLE_MAPS_API_KEY;
  }

  let contents;
  try {
    contents = readFile(new URL("../.env", import.meta.url), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw new Error("Cannot read the Google Maps skill's .env file.");
  }

  const entries = contents.split(/\r?\n/).filter((line) => /^\s*GOOGLE_MAPS_API_KEY\s*=/.test(line));
  if (entries.length > 1) {
    throw new Error("The Google Maps skill's .env file has duplicate GOOGLE_MAPS_API_KEY entries.");
  }
  if (entries.length === 0) return undefined;
  const match = entries[0].match(/^\s*GOOGLE_MAPS_API_KEY\s*=\s*([A-Za-z0-9_-]+)\s*$/);
  if (!match) {
    throw new Error("Invalid GOOGLE_MAPS_API_KEY in the skill's .env file; use an unquoted value on one line.");
  }
  return match[1];
}

function normalizePlace(place) {
  if (!place || typeof place !== "object" || Array.isArray(place)) {
    throw new Error("Google Maps returned an invalid place.");
  }
  const location = place.location;
  const validLocation =
    location &&
    typeof location.latitude === "number" &&
    Number.isFinite(location.latitude) &&
    location.latitude >= -90 &&
    location.latitude <= 90 &&
    typeof location.longitude === "number" &&
    Number.isFinite(location.longitude) &&
    location.longitude >= -180 &&
    location.longitude <= 180;
  let validUri = false;
  if (isNonemptyString(place.googleMapsUri)) {
    try {
      validUri = new URL(place.googleMapsUri).protocol === "https:";
    } catch {
      validUri = false;
    }
  }

  const normalized = {
    id: isNonemptyString(place.id) ? place.id : null,
    name: isNonemptyString(place.displayName?.text) ? place.displayName.text : null,
    address: isNonemptyString(place.formattedAddress) ? place.formattedAddress : null,
    location: validLocation
      ? { latitude: location.latitude, longitude: location.longitude }
      : null,
    googleMapsUri: validUri ? place.googleMapsUri : null,
    attributions: Array.isArray(place.attributions)
      ? place.attributions.map(({ provider, providerUri }) => ({
          provider: isNonemptyString(provider) ? provider : null,
          providerUri: isNonemptyString(providerUri) ? providerUri : null,
        }))
      : [],
  };
  normalized.missing = ["id", "name", "address", "location", "googleMapsUri"].filter(
    (field) => normalized[field] === null,
  );
  return normalized;
}

export async function lookup(command, value, { apiKey, fetchFn = fetch } = {}) {
  if (command !== "search" && command !== "details") {
    throw new Error("Unknown command. Use search or details.");
  }
  if (!isNonemptyString(value)) {
    throw new Error(command === "search" ? "A search query is required." : "A place ID is required.");
  }
  if (command === "details" && (value === "." || value === ".." || /[\s/]/.test(value))) {
    throw new Error("Provide a single Place ID, not a resource name or URL.");
  }
  if (!isNonemptyString(apiKey)) {
    throw new Error("GOOGLE_MAPS_API_KEY is not set in the environment or the skill's .env file.");
  }

  const isSearch = command === "search";
  const url = isSearch ? `${API_URL}:searchText` : `${API_URL}/${encodeURIComponent(value)}`;
  const headers = {
    "Content-Type": "application/json",
    "X-Goog-Api-Key": apiKey,
    "X-Goog-FieldMask": FIELDS.map((field) => (isSearch ? `places.${field}` : field)).join(","),
  };
  let response;
  try {
    response = await fetchFn(url, {
      method: isSearch ? "POST" : "GET",
      headers,
      ...(isSearch ? { body: JSON.stringify({ textQuery: value.trim() }) } : {}),
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new Error("Google Maps request failed or timed out; check the network and try again.");
  }

  if (!response.ok) {
    throw new Error(`Google Maps request failed (HTTP ${response.status}); check the key, API access, billing, and quota.`);
  }

  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error("Google Maps returned invalid JSON.");
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("Google Maps returned an invalid response.");
  }
  if (isSearch) {
    if (data.places !== undefined && !Array.isArray(data.places)) {
      throw new Error("Google Maps returned an invalid places list.");
    }
    return { places: (data.places ?? []).map(normalizePlace) };
  }
  return { place: normalizePlace(data) };
}

export async function main(args, env = process.env) {
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    return USAGE;
  }
  const [command, flag, value] = args;
  if (
    args.length !== 3 ||
    (command !== "search" && command !== "details") ||
    flag !== (command === "search" ? "--query" : "--place-id") ||
    !isNonemptyString(value)
  ) {
    throw new Error(`Invalid arguments.\n${USAGE}`);
  }
  return JSON.stringify(await lookup(command, value, { apiKey: getApiKey(env) }), null, 2);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    console.log(await main(process.argv.slice(2)));
  } catch (error) {
    console.error(`Error: ${error.message}`);
    process.exitCode = 1;
  }
}
