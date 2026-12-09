const nameInput = document.getElementById("name");
const statusBox = document.getElementById("status");

async function refresh() {
  const { profileName = "", windowMode = "separate" } = await chrome.storage.local.get(["profileName", "windowMode"]);
  nameInput.value = profileName;
  document.getElementById("mode").value = windowMode;
  const status = await chrome.runtime.sendMessage({ type: "status" });
  statusBox.innerHTML = "";
  const line = document.createElement("div");
  line.className = status.connected ? "ok" : "bad";
  line.textContent = status.connected ? "● Connected to the MCP server (native host)" : "● Native host not connected";
  statusBox.append(line);
  const detail = document.createElement("div");
  detail.textContent = `Profile name in use: ${status.name}${status.email ? `\nEmail: ${status.email}` : ""}`
    + (status.connected ? "" : `\nError: ${status.lastError ?? "?"}\nRun "npm run setup" in the project folder, then click Reconnect.`);
  statusBox.append(detail);
}

document.getElementById("save").addEventListener("click", async () => {
  await chrome.storage.local.set({ profileName: nameInput.value.trim(), windowMode: document.getElementById("mode").value });
  setTimeout(refresh, 300);
});
document.getElementById("reconnect").addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "reconnect" });
  setTimeout(refresh, 800);
});
refresh();
