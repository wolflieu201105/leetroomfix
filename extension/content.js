init();

async function init() {
  if (document.querySelector("#leetrooms-lite-panel")) return;

  const settings = await chrome.storage.sync.get({
    panelOpen: true
  });

  const iframe = document.createElement("iframe");
  iframe.id = "leetrooms-lite-panel";
  iframe.src = chrome.runtime.getURL("panel.html");
  iframe.allow = "clipboard-read; clipboard-write";

  const handle = document.createElement("button");
  handle.id = "leetrooms-lite-handle";
  handle.type = "button";
  handle.textContent = "Rooms";
  handle.title = "Toggle LeetRooms Lite";

  document.body.append(iframe, handle);
  document.body.classList.toggle("leetrooms-lite-closed", !settings.panelOpen);
  injectLeetCodeListener();

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.data?.source !== "leetrooms-lite-listener") return;
    iframe.contentWindow?.postMessage(
      {
        source: "leetrooms-lite-content",
        event: event.data.event
      },
      chrome.runtime.getURL("")
    );
  });

  handle.addEventListener("click", async () => {
    const isClosed = document.body.classList.toggle("leetrooms-lite-closed");
    await chrome.storage.sync.set({ panelOpen: !isClosed });
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "sync") return;
    if (changes.panelOpen) {
      document.body.classList.toggle("leetrooms-lite-closed", !changes.panelOpen.newValue);
    }
  });
}

function injectLeetCodeListener() {
  if (document.querySelector("#leetrooms-lite-listener")) return;

  const script = document.createElement("script");
  script.id = "leetrooms-lite-listener";
  script.src = chrome.runtime.getURL("leetcode-listener.js");
  script.onload = () => script.remove();
  (document.head || document.documentElement).append(script);
}
