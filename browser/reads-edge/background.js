const HOST = "com.agentbox.reads"
let running = false
let sequence = Promise.resolve()

function serialized(action) {
  const result = sequence.then(action)
  sequence = result.catch(() => {})
  return result
}

async function identity() {
  const state = await chrome.storage.local.get(["profileId", "revision"])
  if (!state.profileId) {
    state.profileId = crypto.randomUUID()
    await chrome.storage.local.set({ profileId: state.profileId })
  }
  return state
}

export function flatten(node, path = []) {
  if (node.url) {
    if (!/^https?:\/\//i.test(node.url)) return []
    return [{ item_id: node.id, url: node.url, title: node.title || node.url,
      folder_path: path.join("/"), saved_at: node.dateAdded ? new Date(node.dateAdded).toISOString() : null }]
  }
  return (node.children || []).flatMap(child => flatten(child, [...path, node.title]))
}

async function selectedFolders() {
  const { folderIds, folderId } = await chrome.storage.local.get(["folderIds", "folderId"])
  return folderIds ?? (folderId ? [folderId] : [])
}

async function snapshot(folderIds) {
  if (!Array.isArray(folderIds) || !folderIds.length ||
      folderIds.some(id => typeof id !== "string" || !id)) {
    throw new Error("Select at least one reading folder")
  }
  const ids = [...new Set(folderIds)].sort()
  const folderId = ids.length === 1 ? ids[0] : `folders:${JSON.stringify(ids)}`
  if (folderId.length > 512) throw new Error("Too many selected folders")
  const roots = await Promise.all(ids.map(async id => {
    const [root] = await chrome.bookmarks.getSubTree(id)
    if (!root || root.url) throw new Error("Selected bookmark folder is unavailable")
    return root
  }))
  const items = new Map()
  for (const root of roots) {
    for (const item of flatten(root)) {
      if (!items.has(item.item_id)) items.set(item.item_id, item)
    }
  }
  const state = await identity()
  const revision = Math.max(Date.now(), (state.revision || 0) + 1)
  await chrome.storage.local.set({ revision })
  return { source_id: "edge", profile_id: state.profileId, folder_id: folderId,
    folder_ids: ids, revision, complete: true, items: [...items.values()] }
}

async function sendPending() {
  if (running) return
  running = true
  try {
    const { pending } = await chrome.storage.local.get("pending")
    if (!pending) return
    const response = await chrome.runtime.sendNativeMessage(HOST, { action: "snapshot", snapshot: pending })
    if (!response?.ok) throw new Error(response?.error || "Native host rejected snapshot")
    const current = await chrome.storage.local.get("pending")
    if (current.pending?.revision === pending.revision) {
      await chrome.storage.local.remove("pending")
      await chrome.storage.local.set({ lastSync: new Date().toISOString(), lastError: null })
    }
  } catch (error) {
    await chrome.storage.local.set({ lastError: error.message })
  } finally {
    running = false
  }
}

async function reconcile() {
  try {
    const folderIds = await selectedFolders()
    if (!folderIds.length) return
    const complete = await snapshot(folderIds)
    await chrome.storage.local.set({ pending: complete })
    await sendPending()
  } catch (error) {
    await chrome.storage.local.set({ lastError: error.message })
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return false
  const action = async () => {
    if (message.action === "preview") return snapshot(message.folderIds)
    if (message.action === "accept") {
      const current = await snapshot(message.snapshot.folder_ids)
      if (JSON.stringify(current.items) !== JSON.stringify(message.snapshot.items)) {
        throw new Error("Bookmarks changed after preview; preview the folders again")
      }
      await chrome.storage.local.set({ folderIds: current.folder_ids, pending: current })
      await chrome.storage.local.remove("folderId")
      await chrome.alarms.create("reads-reconcile", { periodInMinutes: 1 })
      await sendPending()
      return chrome.storage.local.get(["lastSync", "lastError", "pending"])
    }
    if (message.action === "sync") { await reconcile(); return chrome.storage.local.get(["lastSync", "lastError", "pending"]) }
    if (message.action === "capture") {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
      const folderIds = await selectedFolders()
      if (!folderIds.length) throw new Error("No accepted Reads folders")
      const selected = await snapshot(folderIds)
      if (!selected.items.some(item => item.url === tab.url)) throw new Error("Current tab is not saved in the selected Reads folders")
      const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id },
        func: () => ({ url: location.href, html: document.documentElement.outerHTML }) })
      if (new TextEncoder().encode(result.html).length > 800000) throw new Error("Rendered page exceeds the 800 KB capture limit")
      const response = await chrome.runtime.sendNativeMessage(HOST, { action: "capture", ...result })
      if (!response?.ok) throw new Error(response?.error || "Capture rejected")
      return response.result
    }
    throw new Error("Unsupported extension action")
  }
  serialized(action).then(result => respond({ ok: true, result })).catch(error => respond({ ok: false, error: error.message }))
  return true
})

for (const event of [chrome.bookmarks.onCreated, chrome.bookmarks.onChanged, chrome.bookmarks.onMoved, chrome.bookmarks.onRemoved]) {
  event.addListener(() => { void serialized(reconcile) })
}
chrome.alarms.onAlarm.addListener(alarm => { if (alarm.name === "reads-reconcile") void serialized(reconcile) })
chrome.runtime.onStartup.addListener(() => { void serialized(reconcile) })
chrome.runtime.onInstalled.addListener(() => { void chrome.alarms.create("reads-reconcile", { periodInMinutes: 1 }); void serialized(reconcile) })