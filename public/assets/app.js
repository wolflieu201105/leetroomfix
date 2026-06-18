const connection = document.querySelector("#connection");
const lobby = document.querySelector("#lobby");
const roomView = document.querySelector("#room-view");
const nameInput = document.querySelector("#name");
const roomInput = document.querySelector("#room");
const createButton = document.querySelector("#create");
const joinButton = document.querySelector("#join");
const leaveButton = document.querySelector("#leave");
const copyRoomButton = document.querySelector("#copy-room");
const roomCode = document.querySelector("#room-code");
const players = document.querySelector("#players");
const messages = document.querySelector("#messages");
const chat = document.querySelector("#chat");
const messageInput = document.querySelector("#message");

const protocol = location.protocol === "https:" ? "wss:" : "ws:";
const socket = new WebSocket(`${protocol}//${location.host}/ws`);

let currentRoom = null;

nameInput.value = localStorage.getItem("leetrooms-lite-name") || "";

socket.addEventListener("open", () => {
  connection.textContent = "Connected";
});

socket.addEventListener("close", () => {
  connection.textContent = "Disconnected";
});

socket.addEventListener("message", (event) => {
  const message = JSON.parse(event.data);

  if (message.type === "joined-room") {
    setRoom(message.room);
    return;
  }

  if (message.type === "room-state") {
    setRoom(message.room);
    return;
  }

  if (message.type === "chat" || message.type === "system") {
    addMessage(message);
    return;
  }

  if (message.type === "left-room") {
    currentRoom = null;
    lobby.hidden = false;
    roomView.hidden = true;
    leaveButton.hidden = true;
    messages.replaceChildren();
    return;
  }

  if (message.type === "error") {
    addMessage({
      type: "system",
      text: message.message,
      sentAt: new Date().toISOString()
    });
  }
});

createButton.addEventListener("click", () => {
  persistName();
  send({ type: "create-room", name: displayName() });
});

joinButton.addEventListener("click", () => {
  persistName();
  send({
    type: "join-room",
    name: displayName(),
    roomId: roomInput.value
  });
});

leaveButton.addEventListener("click", () => {
  send({ type: "leave-room" });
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
  send({ type: "chat", text: messageInput.value });
  messageInput.value = "";
  messageInput.focus();
});

function setRoom(room) {
  currentRoom = room;
  lobby.hidden = true;
  roomView.hidden = false;
  leaveButton.hidden = false;
  roomCode.textContent = room.id;
  roomInput.value = room.id;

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

function addMessage(message) {
  const item = document.createElement("li");
  item.className = `message ${message.type === "system" ? "system" : ""}`;

  if (message.type === "system") {
    item.textContent = message.text;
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

function send(payload) {
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(payload));
  }
}

function displayName() {
  return nameInput.value.trim() || "Guest";
}

function persistName() {
  localStorage.setItem("leetrooms-lite-name", displayName());
}
