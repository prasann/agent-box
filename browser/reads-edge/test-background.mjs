import assert from "node:assert/strict"
import { test } from "node:test"

const events = () => ({ addListener() {} })
let onMessage
let state
let roots
let sent
let nativeAvailable
globalThis.chrome = {
  runtime: {
    id: "reads-test",
    onMessage: { addListener(listener) { onMessage = listener } },
    onStartup: events(), onInstalled: events(),
    async sendNativeMessage(host, message) {
      if (!nativeAvailable) throw new Error("Native host offline")
      sent.push(message.snapshot)
      return { ok: true }
    },
  },
  storage: { local: {
    async get(keys) {
      return Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(key => [key, state[key]]))
    },
    async set(values) { Object.assign(state, values) },
    async remove(key) { delete state[key] },
  } },
  bookmarks: {
    async getSubTree(id) {
      if (!roots[id]) throw new Error("Folder unavailable")
      return [roots[id]]
    },
    onCreated: events(), onChanged: events(), onMoved: events(), onRemoved: events(),
  },
  alarms: { onAlarm: events(), async create() {} },
}
const { flatten } = await import("./background.js")

function reset() {
  state = { profileId: "test-profile", revision: 1, folderId: "17" }
  roots = {
    "17": { id: "17", title: "Reads", children: [
      { id: "19", title: "Reading", url: "https://example.org/reading" },
    ] },
    "21": { id: "21", title: "Personal", children: [
      { id: "22", title: "Personal reading", url: "https://example.org/personal" },
    ] },
    "30": { id: "30", title: "Excluded", children: [
      { id: "31", title: "Excluded reading", url: "https://example.org/excluded" },
    ] },
  }
  sent = []
  nativeAvailable = true
}

function message(value) {
  return new Promise(resolve => onMessage(value, { id: chrome.runtime.id }, resolve))
}

test("snapshot includes only selected subtree HTTP bookmarks and preserves exact URLs", () => {
  const items = flatten({ id: "17", title: "Reads", children: [
    { id: "18", title: "Reference", children: [
      { id: "19", title: "API", url: "https://example.org/docs?version=1#auth", dateAdded: 1000 },
    ] },
    { id: "20", title: "Not a reading", url: "edge://settings" },
  ] })
  assert.equal(items.length, 1)
  assert.equal(items[0].folder_path, "Reads/Reference")
  assert.equal(items[0].url, "https://example.org/docs?version=1#auth")
  assert.equal(items[0].item_id, "19")
})

test("adding a folder previews without changing selection and syncs the complete union", async () => {
  reset()
  const preview = await message({ action: "preview", folderIds: ["21", "17"] })
  assert.equal(preview.ok, true)
  assert.equal(state.folderId, "17")
  assert.equal(sent.length, 0)
  assert.deepEqual(preview.result.items.map(item => item.item_id), ["19", "22"])
  const accepted = await message({ action: "accept", snapshot: preview.result })
  assert.equal(accepted.ok, true)
  assert.deepEqual(state.folderIds, ["17", "21"])
  assert.equal(state.folderId, undefined)
  assert.equal(state.pending, undefined)
  await message({ action: "sync" })
  assert.equal(sent.length, 2)
  assert.deepEqual(sent[1].items.map(item => item.item_id), ["19", "22"])
  assert.equal(sent[1].folder_id, preview.result.folder_id)
})

test("legacy folder selection is retained and overlapping folders do not duplicate bookmarks", async () => {
  reset()
  await message({ action: "sync" })
  assert.equal(sent[0].folder_id, "17")
  roots["17"].children.push(roots["21"])
  const preview = await message({ action: "preview", folderIds: ["21", "17", "17"] })
  assert.deepEqual(preview.result.folder_ids, ["17", "21"])
  assert.deepEqual(preview.result.items.map(item => item.item_id), ["19", "22"])
})

test("unavailable folders and changed previews cannot replace the accepted collection", async () => {
  reset()
  const preview = await message({ action: "preview", folderIds: ["17", "21"] })
  roots["21"].children = []
  const changed = await message({ action: "accept", snapshot: preview.result })
  assert.equal(changed.ok, false)
  assert.match(changed.error, /changed after preview/)
  assert.equal(state.folderId, "17")
  state.folderIds = ["17", "missing"]
  const failed = await message({ action: "sync" })
  assert.match(failed.result.lastError, /unavailable/)
  assert.equal(sent.length, 0)
  assert.equal(state.pending, undefined)
  const empty = await message({ action: "preview", folderIds: [] })
  assert.equal(empty.ok, false)
})

test("offline native host retains the complete selection until successful retry", async () => {
  reset()
  nativeAvailable = false
  const preview = await message({ action: "preview", folderIds: ["17", "21"] })
  await message({ action: "accept", snapshot: preview.result })
  assert.equal(state.lastError, "Native host offline")
  assert.deepEqual(state.pending.items.map(item => item.item_id), ["19", "22"])
  nativeAvailable = true
  await message({ action: "sync" })
  assert.equal(state.pending, undefined)
  assert.equal(state.lastError, null)
  assert.deepEqual(sent[0].items.map(item => item.item_id), ["19", "22"])
})