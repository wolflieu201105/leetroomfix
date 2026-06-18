const DEFAULT_BACKEND_URL = "http://localhost:3000";
const input = document.querySelector("#app-url");
const save = document.querySelector("#save");
const status = document.querySelector("#status");

chrome.storage.sync.get({ appUrl: DEFAULT_BACKEND_URL }, ({ appUrl }) => {
  input.value = appUrl.replace(/\/app$/, "");
});

save.addEventListener("click", async () => {
  const appUrl = normalizeBaseUrl(input.value);
  await chrome.storage.sync.set({ appUrl });
  input.value = appUrl;
  status.textContent = "Saved";
  setTimeout(() => {
    status.textContent = "";
  }, 1200);
});

function normalizeBaseUrl(value) {
  const trimmed = String(value || DEFAULT_BACKEND_URL).trim().replace(/\/app$/, "");
  return trimmed.replace(/\/$/, "") || DEFAULT_BACKEND_URL;
}
