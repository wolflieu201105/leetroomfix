const DEFAULT_BACKEND_URL = "http://localhost:3000";
const SAVED_ROOM_KEY = "leetroomsLiteRoom";
const CLIENT_IDENTITY_KEY = "leetroomsLiteIdentity";

const connection = document.querySelector("#connection");
const lobby = document.querySelector("#lobby");
const lobbyError = document.querySelector("#lobby-error");
const roomView = document.querySelector("#room-view");
const nameInput = document.querySelector("#name");
const roomInput = document.querySelector("#room");
const createButton = document.querySelector("#create");
const joinButton = document.querySelector("#join");
const leaveButton = document.querySelector("#leave");
const settingsOpen = document.querySelector("#settings-open");
const settingsClose = document.querySelector("#settings-close");
const settingsDialog = document.querySelector("#settings-dialog");
const settingsForm = document.querySelector("#settings-form");
const settingsError = document.querySelector("#settings-error");
const easyCount = document.querySelector("#easy-count");
const mediumCount = document.querySelector("#medium-count");
const hardCount = document.querySelector("#hard-count");
const topicsList = document.querySelector("#topics-list");
const topicsAll = document.querySelector("#topics-all");
const topicsNone = document.querySelector("#topics-none");
const themeToggle = document.querySelector("#theme-toggle");
const copyRoomButton = document.querySelector("#copy-room");
const roomCode = document.querySelector("#room-code");
const questionCount = document.querySelector("#question-count");
const questions = document.querySelector("#questions");
const scoreboard = document.querySelector("#scoreboard");
const players = document.querySelector("#players");
const messages = document.querySelector("#messages");
const chat = document.querySelector("#chat");
const messageInput = document.querySelector("#message");

let socket = null;
let currentRoom = null;
let currentBackendUrl = DEFAULT_BACKEND_URL;
let clientIdentity = null;
let pendingAutoJoinRoomId = null;
let topics = [];
let selectedTopics = new Set();
let topicsInitialized = false;

const congratsLines = [
  "finished {problem}, congrats",
  "cleared {problem}, clean work",
  "solved {problem}, nicely done",
  "got {problem} accepted, we take those",
  "wrapped up {problem}, strong finish",
  "beat {problem}, no notes"
];

const roastLines = [
  "failed {problem}, bleh ({status})",
  "missed {problem}, the judge was not impressed ({status})",
  "got smacked by {problem} ({status})",
  "fumbled {problem}, try again ({status})",
  "{problem} said no ({status})",
  "did not survive {problem} ({status})"
];

nameInput.value = localStorage.getItem("leetrooms-lite-name") || "";

start();

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "sync" && changes.appUrl) {
    connect(changes.appUrl.newValue);
  }
  if (area === "sync" && changes.darkMode) {
    setDarkMode(changes.darkMode.newValue);
  }
});

window.addEventListener("message", (event) => {
  if (event.data?.source !== "leetrooms-lite-content") return;
  send({
    type: "submission",
    identity: clientIdentity,
    submission: event.data.event
  });
});

createButton.addEventListener("click", () => {
  clearLobbyError();
  persistName();
  sendWithIdentity({ type: "create-room", name: displayName() });
});

joinButton.addEventListener("click", () => {
  clearLobbyError();
  persistName();
  pendingAutoJoinRoomId = null;
  sendWithIdentity({
    type: "join-room",
    name: displayName(),
    roomId: roomInput.value
  });
});

leaveButton.addEventListener("click", async () => {
  await clearSavedRoom();
  sendWithIdentity({ type: "leave-room" });
});

settingsOpen.addEventListener("click", () => {
  clearSettingsError();
  settingsDialog.showModal();
  if (!topics.length) {
    send({ type: "get-settings-options" });
  }
});

settingsClose.addEventListener("click", () => {
  settingsDialog.close();
});

topicsAll.addEventListener("click", () => {
  selectedTopics = new Set(topics.map((topic) => topic.slug));
  renderTopics();
});

topicsNone.addEventListener("click", () => {
  selectedTopics = new Set();
  renderTopics();
});

settingsForm.addEventListener("submit", (event) => {
  event.preventDefault();
  clearSettingsError();
  persistName();

  sendWithIdentity({
    type: "generate-room",
    name: displayName(),
    settings: {
      easy: easyCount.value,
      medium: mediumCount.value,
      hard: hardCount.value,
      topics: [...selectedTopics]
    }
  });
});

themeToggle.addEventListener("click", async () => {
  const nextDarkMode = !document.body.classList.contains("dark");
  await chrome.storage.sync.set({ darkMode: nextDarkMode });
  setDarkMode(nextDarkMode);
});

copyRoomButton.addEventListener("click", async () => {
  if (!currentRoom) return;
  await navigator.clipboard.writeText(currentRoom.id);
  copyRoomButton.textContent = "Copied";
  setTimeout(() => {
    copyRoomButton.textContent = "Copy";
  }, 1000);
});

chat.addEventListener("submit", (event) => {
  event.preventDefault();
  sendWithIdentity({ type: "chat", text: messageInput.value });
  messageInput.value = "";
  messageInput.focus();
});

async function start() {
  clientIdentity = await getClientIdentity();
  const settings = await chrome.storage.sync.get({
    appUrl: DEFAULT_BACKEND_URL,
    darkMode: false
  });
  setDarkMode(settings.darkMode);
  connect(settings.appUrl);
}

function connect(baseUrl) {
  if (socket) socket.close();

  currentBackendUrl = normalizeBaseUrl(baseUrl);
  const wsUrl = toWebSocketUrl(baseUrl);
  connection.textContent = `Connecting to ${new URL(baseUrl).host}...`;
  socket = new WebSocket(wsUrl);

  socket.addEventListener("open", () => {
    connection.textContent = "Connected";
    sendWithIdentity({ type: "get-settings-options" });
    autoJoinSavedRoom();
  });

  socket.addEventListener("close", () => {
    connection.textContent = "Disconnected";
  });

  socket.addEventListener("error", () => {
    connection.textContent = "Connection failed";
  });

  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);

    if (message.type === "joined-room") {
      pendingAutoJoinRoomId = null;
      clearLobbyError();
      setRoom(message.room);
      saveCurrentRoom(message.room.id);
      return;
    }

    if (message.type === "room-state") {
      setRoom(message.room);
      return;
    }

    if (message.type === "settings-options") {
      setTopics(message.topics || []);
      return;
    }

    if (message.type === "chat" || message.type === "system" || message.type === "submission") {
      addMessage(message);
      return;
    }

    if (message.type === "left-room") {
      currentRoom = null;
      pendingAutoJoinRoomId = null;
      lobby.hidden = false;
      roomView.hidden = true;
      leaveButton.hidden = true;
      messages.replaceChildren();
      return;
    }

    if (message.type === "error") {
      if (pendingAutoJoinRoomId) {
        clearSavedRoom();
        pendingAutoJoinRoomId = null;
        showLobbyError("Saved room no longer exists. Create or join a room.");
        return;
      }

      if (settingsDialog.open) {
        showSettingsError(message.message);
        return;
      }

      if (!currentRoom) {
        showLobbyError(message.message);
        return;
      }

      addMessage({
        type: "system",
        text: message.message,
        sentAt: new Date().toISOString()
      });
    }
  });
}

function toWebSocketUrl(baseUrl) {
  const url = new URL(normalizeBaseUrl(baseUrl));
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = "/ws";
  url.search = "";
  url.hash = "";
  return url.toString();
}

function normalizeBaseUrl(baseUrl) {
  return String(baseUrl || DEFAULT_BACKEND_URL).trim().replace(/\/$/, "") || DEFAULT_BACKEND_URL;
}

function setRoom(room) {
  currentRoom = room;
  lobby.hidden = true;
  roomView.hidden = false;
  leaveButton.hidden = false;
  roomCode.textContent = room.id;
  roomInput.value = room.id;
  settingsDialog.close();

  renderQuestions(room.questions || []);
  renderScoreboard(room);

  players.replaceChildren(
    ...room.players.map((player) => {
      const item = document.createElement("span");
      item.className = "player";
      item.textContent = player.name;
      return item;
    })
  );

  messages.replaceChildren();
  for (const message of room.messages) {
    addMessage(message);
  }
}

async function autoJoinSavedRoom() {
  const saved = await getSavedRoom();
  if (!saved || saved.backendUrl !== currentBackendUrl) return;

  const savedAt = Number(saved.savedAt || 0);
  const oneDay = 24 * 60 * 60 * 1000;
  if (Date.now() - savedAt > oneDay) {
    await clearSavedRoom();
    return;
  }

  pendingAutoJoinRoomId = saved.roomId;
  nameInput.value = saved.name || nameInput.value;
  sendWithIdentity({
    type: "join-room",
    name: saved.name || displayName(),
    roomId: saved.roomId
  });
}

async function getSavedRoom() {
  const result = await chrome.storage.local.get(SAVED_ROOM_KEY);
  return result[SAVED_ROOM_KEY] || null;
}

async function saveCurrentRoom(roomId) {
  await chrome.storage.local.set({
    [SAVED_ROOM_KEY]: {
      roomId,
      name: displayName(),
      backendUrl: currentBackendUrl,
      savedAt: Date.now()
    }
  });
}

async function clearSavedRoom() {
  await chrome.storage.local.remove(SAVED_ROOM_KEY);
}

function renderQuestions(roomQuestions) {
  questionCount.textContent = `${roomQuestions.length}`;

  if (!roomQuestions.length) {
    questions.replaceChildren(emptyQuestionItem());
    return;
  }

  questions.replaceChildren(
    ...roomQuestions.map((question, index) => {
      const item = document.createElement("li");
      const link = document.createElement("a");
      const difficulty = document.createElement("span");

      item.className = `question question-${question.difficulty.toLowerCase()}`;
      link.href = question.url;
      link.target = "_blank";
      link.rel = "noreferrer";
      link.textContent = `Q${index + 1}. ${question.title}`;
      difficulty.className = "question-difficulty";
      difficulty.textContent = question.difficulty;

      item.append(link, difficulty);
      return item;
    })
  );
}

function emptyQuestionItem() {
  const item = document.createElement("li");
  item.className = "question-empty";
  item.textContent = "No generated questions for this room.";
  return item;
}

function renderScoreboard(room) {
  const roomQuestions = room.questions || [];
  const roomPlayers = room.players || [];

  if (!roomQuestions.length || !roomPlayers.length) {
    scoreboard.textContent = "No dashboard data yet.";
    return;
  }

  const table = document.createElement("table");
  const thead = document.createElement("thead");
  const tbody = document.createElement("tbody");
  const headerRow = document.createElement("tr");
  const questionHeader = document.createElement("th");

  questionHeader.textContent = "Question";
  headerRow.append(questionHeader);

  for (const player of roomPlayers) {
    const header = document.createElement("th");
    header.textContent = player.name;
    header.title = player.name;
    headerRow.append(header);
  }

  thead.append(headerRow);

  roomQuestions.forEach((question, index) => {
    const row = document.createElement("tr");
    const questionCell = document.createElement("th");
    questionCell.textContent = `Q${index + 1}`;
    questionCell.title = question.title;
    row.append(questionCell);

    for (const player of roomPlayers) {
      const cell = document.createElement("td");
      const status = room.scoreboard?.[player.id]?.[question.titleSlug] || "none";
      cell.className = `score score-${status}`;
      cell.textContent = formatScoreStatus(status);
      row.append(cell);
    }

    tbody.append(row);
  });

  table.append(thead, tbody);
  scoreboard.replaceChildren(table);
}

function formatScoreStatus(status) {
  if (status === "accepted") return "✓";
  if (status === "attempted") return "!";
  return "-";
}

function addMessage(message) {
  const item = document.createElement("li");
  item.className = getMessageClassName(message);

  if (message.type === "system") {
    item.textContent = message.text;
  } else if (message.type === "submission") {
    const author = document.createElement("strong");
    const text = document.createElement("span");
    author.textContent = message.name;
    text.textContent = formatSubmissionText(message);
    item.append(author, text);
  } else {
    const author = document.createElement("strong");
    const text = document.createElement("span");
    author.textContent = message.name;
    text.textContent = message.text;
    item.append(author, text);
  }

  messages.append(item);
  messages.scrollTop = messages.scrollHeight;
}

function getMessageClassName(message) {
  const classes = ["message"];

  if (message.type === "system") {
    classes.push("system");
  }

  if (message.type === "submission") {
    classes.push("submission");

    if (message.status === "Submitted") {
      classes.push("submission-pending");
    } else if (message.accepted) {
      classes.push("submission-accepted");
    } else {
      classes.push("submission-failed");
    }
  }

  return classes.join(" ");
}

function send(payload) {
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(payload));
  }
}

function sendWithIdentity(payload) {
  send({
    ...payload,
    identity: clientIdentity
  });
}

async function getClientIdentity() {
  const result = await chrome.storage.local.get(CLIENT_IDENTITY_KEY);
  if (result[CLIENT_IDENTITY_KEY]) {
    return result[CLIENT_IDENTITY_KEY];
  }

  const identity = crypto.randomUUID();
  await chrome.storage.local.set({ [CLIENT_IDENTITY_KEY]: identity });
  return identity;
}

function displayName() {
  return nameInput.value.trim() || "Guest";
}

function persistName() {
  localStorage.setItem("leetrooms-lite-name", displayName());
}

function showLobbyError(message) {
  lobbyError.textContent = message;
}

function clearLobbyError() {
  lobbyError.textContent = "";
}

function showSettingsError(message) {
  settingsError.textContent = message;
}

function clearSettingsError() {
  settingsError.textContent = "";
}

function setTopics(nextTopics) {
  topics = nextTopics;

  if (!topicsInitialized) {
    selectedTopics = new Set(topics.map((topic) => topic.slug));
    topicsInitialized = true;
  }

  renderTopics();
}

function renderTopics() {
  if (!topics.length) {
    topicsList.textContent = "Loading topics...";
    return;
  }

  topicsList.replaceChildren(
    ...topics.map((topic) => {
      const label = document.createElement("label");
      const checkbox = document.createElement("input");
      const text = document.createElement("span");

      label.className = "topic-option";
      checkbox.type = "checkbox";
      checkbox.checked = selectedTopics.has(topic.slug);
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) {
          selectedTopics.add(topic.slug);
        } else {
          selectedTopics.delete(topic.slug);
        }
      });
      text.textContent = topic.name;

      label.append(checkbox, text);
      return label;
    })
  );
}

function setDarkMode(isDarkMode) {
  document.body.classList.toggle("dark", Boolean(isDarkMode));
  themeToggle.textContent = isDarkMode ? "Light" : "Dark";
  themeToggle.setAttribute("aria-pressed", String(Boolean(isDarkMode)));
}

function formatSubmissionText(message) {
  const problem = message.questionSlug || "Problem";
  if (message.status === "Submitted") {
    return `submitted for ${problem}`;
  }

  if (message.accepted) {
    return pickLine(congratsLines, message).replace("{problem}", problem);
  }

  return pickLine(roastLines, message)
    .replace("{problem}", problem)
    .replace("{status}", message.status);
}

function pickLine(lines, message) {
  const seed = `${message.submissionId || ""}:${message.status || ""}`;
  let hash = 0;

  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) >>> 0;
  }

  return lines[hash % lines.length];
}
