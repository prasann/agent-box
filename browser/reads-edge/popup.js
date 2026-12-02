const folders = document.querySelector("#folders")
const status = document.querySelector("#status")
const items = document.querySelector("#items")
const accept = document.querySelector("#accept")
let preview = null
let selectionChanged = false
const state = await chrome.storage.local.get(["folderIds", "folderId", "lastSync", "lastError", "pending"])
const selected = new Set(state.folderIds ?? (state.folderId ? [state.folderId] : []))

async function send(message) {
  const response = await chrome.runtime.sendMessage(message)
  if (!response?.ok) throw new Error(response?.error || "Extension request failed")
  if (response.result?.lastError) throw new Error(response.result.lastError)
  return response.result
}

function showFolders(node, depth = 0) {
  if (node.url) return
  if (node.id !== "0") {
    const label = document.createElement("label")
    label.style.paddingLeft = `${Math.max(0, depth - 1) * 12}px`
    const checkbox = document.createElement("input")
    checkbox.type = "checkbox"
    checkbox.value = node.id
    checkbox.checked = selected.has(node.id)
    label.append(checkbox, `${node.title || "Bookmarks"} [${node.id}]`)
    folders.append(label)
  }
  for (const child of node.children || []) showFolders(child, depth + 1)
}

const [tree] = await chrome.bookmarks.getTree()
showFolders(tree)
status.textContent = state.lastError || (state.pending ? "Sync pending" : state.lastSync ? `Last sync: ${new Date(state.lastSync).toLocaleString()}` : "Not connected")
folders.addEventListener("change", () => {
  selectionChanged = true
  preview = null
  accept.hidden = true
  items.replaceChildren()
  status.textContent = "Selection changed. Preview and accept to apply; Sync now uses the last accepted folders."
})

for (const action of ["preview", "accept", "sync", "capture"]) {
  document.querySelector(`#${action}`).addEventListener("click", async event => {
    const buttons = [...document.querySelectorAll("button")]
    const checkboxes = [...folders.querySelectorAll("input")]
    for (const control of [...buttons, ...checkboxes]) control.disabled = true
    status.textContent = "Working..."
    try {
      if (action === "preview") {
        preview = await send({ action, folderIds: checkboxes.filter(input => input.checked).map(input => input.value) })
        items.replaceChildren()
        for (const item of preview.items) {
          const row = document.createElement("li")
          row.textContent = `${item.title} — ${item.folder_path}`
          items.append(row)
        }
        status.textContent = `${preview.items.length} bookmarks across ${preview.folder_ids.length} selected folders`
        accept.hidden = false
      } else {
        if (action === "accept" && !preview) throw new Error("Preview the folders first")
        if (action === "sync" && selectionChanged) throw new Error("Preview and accept the changed selection first")
        const result = await send({ action, snapshot: preview })
        status.textContent = action === "capture" ? "Captured locally" : result?.pending ? "Sync pending" : "Snapshot accepted"
        if (action === "accept") { accept.hidden = true; selectionChanged = false }
      }
    } catch (error) { status.textContent = error.message }
    finally { for (const control of [...buttons, ...checkboxes]) control.disabled = false }
  })
}