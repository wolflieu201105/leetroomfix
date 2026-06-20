const DEFAULT_BACKEND_URL = "http://localhost:3000";
const SAVED_ROOM_KEY = "leetroomsLiteRoom";
const CLIENT_IDENTITY_KEY = "leetroomsLiteIdentity";
const FRIENDS_KEY = "leetroomsLiteFriends";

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
const githubStatus = null; // removed
const friendToast = document.querySelector("#friend-toast");
const friendToastText = document.querySelector("#friend-toast-text");
const friendAcceptBtn = document.querySelector("#friend-accept-btn");
const friendDeclineBtn = document.querySelector("#friend-decline-btn");
const friendsList = document.querySelector("#friends-list");
const tabRoomsBtn = document.querySelector("#tab-rooms-btn");
const tabFriendsBtn = document.querySelector("#tab-friends-btn");
const tabRooms = document.querySelector("#tab-rooms");
const tabFriends = document.querySelector("#tab-friends");
const friendsBadge = document.querySelector("#friends-badge");
const friendsOnlineCount = document.querySelector("#friends-online-count");

let socket = null;
let currentRoom = null;
let currentBackendUrl = DEFAULT_BACKEND_URL;
let clientIdentity = null;
let pendingAutoJoinRoomId = null;
let topics = [];
let selectedTopics = new Set();
let topicsInitialized = false;
let pendingFriendRequest = null;
let lastOnlineIdentities = new Set();
let presenceInterval = null;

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

detectAndFillName();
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

friendAcceptBtn.addEventListener("click", handleFriendAccept);
friendDeclineBtn.addEventListener("click", handleFriendDecline);
tabRoomsBtn.addEventListener("click", () => switchTab("rooms"));
tabFriendsBtn.addEventListener("click", () => switchTab("friends"));

async function start() {
  clientIdentity = await getClientIdentity();
  const settings = await chrome.storage.sync.get({
    appUrl: DEFAULT_BACKEND_URL,
    darkMode: false
  });
  setDarkMode(settings.darkMode);
  connect(settings.appUrl);
  renderFriendsList();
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
    startPresencePolling();
  });

  socket.addEventListener("close", () => {
    connection.textContent = "Disconnected";
    stopPresencePolling();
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

    if (message.type === "friend-presence") {
      lastOnlineIdentities = new Set(message.online || []);
      renderFriendsList();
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
      renderFriendsList();
      return;
    }

    if (message.type === "friend-request") {
      showFriendRequestToast(message.fromIdentity, message.fromName);
      return;
    }

    if (message.type === "friend-accepted") {
      saveFriend(message.fromIdentity, message.fromName).then(() => {
        if (currentRoom) renderPlayers(currentRoom.players);
        renderFriendsList();
      });
      if (currentRoom) {
        addMessage({
          type: "system",
          text: `\u2713 ${message.fromName} accepted your friend request!`,
          sentAt: new Date().toISOString()
        });
      }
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

  renderPlayers(room.players);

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

async function pollFriendPresence() {
  const friends = await getFriends();
  const identities = Object.keys(friends);
  if (!identities.length) return;
  sendWithIdentity({ type: "get-friend-presence", friends: identities });
}

function startPresencePolling() {
  stopPresencePolling();
  pollFriendPresence();
  presenceInterval = setInterval(pollFriendPresence, 300_000);
}

function stopPresencePolling() {
  if (presenceInterval) {
    clearInterval(presenceInterval);
    presenceInterval = null;
  }
  lastOnlineIdentities = new Set();
}

async function getFriends() {
  const result = await chrome.storage.local.get(FRIENDS_KEY);
  return result[FRIENDS_KEY] || {};
}

async function saveFriend(identity, name) {
  if (!identity) return;
  const friends = await getFriends();
  friends[identity] = { name, addedAt: Date.now() };
  await chrome.storage.local.set({ [FRIENDS_KEY]: friends });
}

async function renderPlayers(roomPlayers) {
  const friends = await getFriends();
  players.replaceChildren(
    ...roomPlayers.map((player) => {
      const pill = document.createElement("div");
      pill.className = "player-pill";

      const nameEl = document.createElement("span");
      nameEl.className = "player-name";
      nameEl.textContent = player.name;
      pill.append(nameEl);

      const playerIdentity = player.identity || player.id;

      if (friends[playerIdentity]) {
        const star = document.createElement("span");
        star.className = "friend-star";
        star.title = "Friend";
        star.textContent = "\u2605";
        pill.append(star);
      } else if (playerIdentity !== clientIdentity) {
        const btn = document.createElement("button");
        btn.className = "friend-add-btn";
        btn.type = "button";
        btn.textContent = "+ Friend";
        btn.addEventListener("click", () => {
          sendWithIdentity({ type: "friend-request", toIdentity: playerIdentity });
          btn.textContent = "Sent!";
          btn.disabled = true;
        });
        pill.append(btn);
      }

      return pill;
    })
  );
}

async function renderFriendsList() {
  if (!friendsList) return;
  const friends = await getFriends();
  const entries = Object.entries(friends);

  const onlineCount = entries.filter(([id]) => lastOnlineIdentities.has(id)).length;

  // Update Friends tab badge and header count
  if (friendsBadge) {
    friendsBadge.hidden = onlineCount === 0;
    friendsBadge.textContent = String(onlineCount);
  }
  if (friendsOnlineCount) {
    friendsOnlineCount.textContent = onlineCount > 0 ? `${onlineCount} online` : "";
  }

  if (!entries.length) {
    friendsList.innerHTML = '<span class="friends-empty">No friends yet. Add someone from a room!</span>';
    return;
  }

  // Sort: online friends first
  entries.sort(([idA], [idB]) => {
    return (lastOnlineIdentities.has(idA) ? 0 : 1) - (lastOnlineIdentities.has(idB) ? 0 : 1);
  });

  friendsList.replaceChildren(
    ...entries.map(([identity, { name }]) => {
      const isOnline = lastOnlineIdentities.has(identity);
      const item = document.createElement("div");
      item.className = `friend-item${isOnline ? " online" : ""}`;

      const dot = document.createElement("span");
      dot.className = `presence-dot${isOnline ? " online" : " offline"}`;
      dot.title = isOnline ? "Online on LeetCode" : "Offline";

      const nameEl = document.createElement("span");
      nameEl.textContent = name;

      item.append(dot, nameEl);
      return item;
    })
  );
}

function showFriendRequestToast(fromIdentity, fromName) {
  pendingFriendRequest = { fromIdentity, fromName };
  friendToastText.textContent = `${fromName} wants to be your friend`;
  friendToast.hidden = false;
}

function hideFriendToast() {
  friendToast.hidden = true;
  pendingFriendRequest = null;
}

async function handleFriendAccept() {
  if (!pendingFriendRequest) return;
  const { fromIdentity, fromName } = pendingFriendRequest;
  hideFriendToast();
  await saveFriend(fromIdentity, fromName);
  sendWithIdentity({ type: "friend-accept", toIdentity: fromIdentity });
  renderFriendsList();
  if (currentRoom) {
    renderPlayers(currentRoom.players);
    addMessage({
      type: "system",
      text: `You and ${fromName} are now friends!`,
      sentAt: new Date().toISOString()
    });
  }
}

function handleFriendDecline() {
  hideFriendToast();
}

function switchTab(tab) {
  const isRooms = tab === "rooms";
  tabRoomsBtn.classList.toggle("active", isRooms);
  tabFriendsBtn.classList.toggle("active", !isRooms);
  tabRoomsBtn.setAttribute("aria-selected", String(isRooms));
  tabFriendsBtn.setAttribute("aria-selected", String(!isRooms));
  tabRooms.hidden = !isRooms;
  tabFriends.hidden = isRooms;
  if (!isRooms) renderFriendsList();
}

async function detectLeetCodeUsername() {
  try {
    const response = await fetch("https://leetcode.com/graphql/", {
      method: "POST",
      credentials: "include",
      headers: {
        "content-type": "application/json",
        "referer": "https://leetcode.com/"
      },
      body: JSON.stringify({ query: "{ userStatus { username isSignedIn } }" })
    });
    if (!response.ok) return null;
    const data = await response.json();
    const status = data?.data?.userStatus;
    return (status?.isSignedIn && status?.username) ? status.username : null;
  } catch {
    return null;
  }
}

async function detectGitHubUsername() {
  try {
    const response = await fetch("https://github.com", {
      credentials: "include",
      cache: "no-store"
    });
    if (!response.ok) return null;
    const html = await response.text();
    // Try both attribute orders GitHub may use
    const match =
      html.match(/<meta[^>]+name=["']user-login["'][^>]+content=["']([^"']+)["']/) ||
      html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']user-login["']/);
    return match?.[1] || null;
  } catch {
    return null;
  }
}

async function detectAndFillName() {
  const savedName = localStorage.getItem("leetrooms-lite-name");
  if (savedName) {
    nameInput.value = savedName;
    return;
  }

  const lcUsername = await detectLeetCodeUsername();
  if (lcUsername) {
    nameInput.value = lcUsername;
    return;
  }

  const ghUsername = await detectGitHubUsername();
  if (ghUsername) {
    nameInput.value = ghUsername;
  }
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
