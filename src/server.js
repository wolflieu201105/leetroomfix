import http from "node:http";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";

const __dirname = dirname(fileURLToPath(import.meta.url));
const publicDir = join(__dirname, "../public");
const PORT = Number(process.env.PORT || 3000);

const clients = new Map();
const rooms = new Map();
const LEETCODE_GRAPHQL_URL = "https://leetcode.com/graphql/";
const QUESTION_CACHE_MS = 6 * 60 * 60 * 1000;
const MAX_GENERATED_QUESTIONS = 30;
const EMPTY_ROOM_TTL_MS = 5 * 60 * 1000;
let questionCache = {
  loadedAt: 0,
  questions: [],
  topics: [],
  loadingPromise: null
};
const finalSubmissionStatuses = new Set([
  "Accepted",
  "Wrong Answer",
  "Compile Error",
  "Runtime Error",
  "Time Limit Exceeded",
  "Memory Limit Exceeded",
  "Output Limit Exceeded"
]);
const allowedSubmissionStatuses = new Set(["Submitted", ...finalSubmissionStatuses]);

const staticTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8"
};

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", `http://${req.headers.host}`);

    if (url.pathname === "/health") {
      sendJson(res, 200, {
        ok: true,
        clients: clients.size,
        rooms: rooms.size
      });
      return;
    }

    if (url.pathname === "/api/rooms") {
      sendJson(res, 200, {
        rooms: [...rooms.values()].map((room) => ({
          id: room.id,
          createdAt: room.createdAt,
          players: [...room.clients].length
        }))
      });
      return;
    }

    if (url.pathname === "/") {
      redirect(res, "/app");
      return;
    }

    if (url.pathname === "/app") {
      await sendFile(res, "app.html");
      return;
    }

    if (url.pathname.startsWith("/assets/")) {
      await sendFile(res, url.pathname.slice(1));
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  } catch (error) {
    console.error(error);
    sendJson(res, 500, { error: "Internal server error" });
  }
});

const wss = new WebSocketServer({ server, path: "/ws" });

wss.on("connection", (socket) => {
  const client = {
    id: randomUUID(),
    identity: null,
    name: "Guest",
    roomId: null,
    socket
  };

  clients.set(client.id, client);

  send(socket, {
    type: "connected",
    clientId: client.id
  });

  socket.on("message", (rawMessage) => {
    handleSocketMessage(client, socket, rawMessage).catch((error) => {
      console.error(error);
      send(socket, {
        type: "error",
        message: error.message || "Something went wrong."
      });
    });
  });

  socket.on("close", () => {
    leaveRoom(client);
    clients.delete(client.id);
  });
});

server.listen(PORT, () => {
  console.log(`LeetRooms-style backend listening on port ${PORT}`);
});

async function handleSocketMessage(client, socket, rawMessage) {
    const message = parseMessage(rawMessage);

    if (!message) {
      send(socket, { type: "error", message: "Invalid JSON message." });
      return;
    }

    if (message.type === "get-settings-options") {
      applyClientIdentity(client, message);
      const bank = await getQuestionBank();
      send(socket, {
        type: "settings-options",
        topics: bank.topics
      });
      return;
    }

    if (message.type === "create-room") {
      applyClientIdentity(client, message);
      joinRoom(client, createRoomId());
      return;
    }

    if (message.type === "generate-room") {
      applyClientIdentity(client, message);
      const settings = normalizeRoomSettings(message.settings);
      const bank = await getQuestionBank();
      const questions = generateQuestions(bank.questions, settings);
      const room = createRoom(createRoomId(), {
        questions,
        settings
      });
      joinRoom(client, room.id);
      return;
    }

    if (message.type === "join-room") {
      applyClientIdentity(client, message);
      const roomId = normalizeRoomId(message.roomId);

      if (!rooms.has(roomId)) {
        send(socket, {
          type: "error",
          message: `Room ${roomId} does not exist. Create a room first.`
        });
        return;
      }

      joinRoom(client, roomId);
      return;
    }

    if (message.type === "leave-room") {
      applyClientIdentity(client, message);
      leaveRoom(client);
      send(socket, { type: "left-room" });
      return;
    }

    if (message.type === "chat") {
      applyClientIdentity(client, message);
      if (!client.roomId) {
        send(socket, { type: "error", message: "Join a room before chatting." });
        return;
      }

      const text = String(message.text || "").trim().slice(0, 500);
      if (!text) return;

      broadcastRoom(client.roomId, {
        type: "chat",
        id: randomUUID(),
        clientId: client.id,
        name: client.name,
        roomId: client.roomId,
        text,
        sentAt: new Date().toISOString()
      });
      return;
    }

    if (message.type === "submission") {
      applyClientIdentity(client, message);
      if (!client.roomId) return;

      const submission = normalizeSubmission(message.submission);
      if (!submission) return;

      const payload = {
        type: "submission",
        id: randomUUID(),
        clientId: getMemberId(client),
        name: client.name,
        roomId: client.roomId,
        ...submission,
        sentAt: new Date().toISOString()
      };

      const completionMessage = recordSubmissionResult(client, payload);
      if (completionMessage !== false) {
        broadcastRoom(client.roomId, payload);
        if (completionMessage) {
          broadcastRoom(client.roomId, completionMessage);
        }
        broadcastRoomState(client.roomId);
      }
      return;
    }

    if (message.type === "get-friend-presence") {
      const requested = Array.isArray(message.friends)
        ? message.friends.map(String).filter(Boolean).slice(0, 200)
        : [];
      const connectedIdentities = new Set(
        [...clients.values()].map((c) => c.identity).filter(Boolean)
      );
      send(socket, {
        type: "friend-presence",
        online: requested.filter((id) => connectedIdentities.has(id))
      });
      return;
    }

    if (message.type === "friend-request") {
      applyClientIdentity(client, message);
      const toIdentity = normalizeIdentity(message.toIdentity);
      if (!toIdentity) {
        send(socket, { type: "error", message: "Invalid friend request target." });
        return;
      }
      const targets = findAllClientsByIdentity(toIdentity).filter((t) => t.id !== client.id);
      if (!targets.length) {
        send(socket, { type: "error", message: "That player is not currently connected." });
        return;
      }
      for (const target of targets) {
        send(target.socket, {
          type: "friend-request",
          fromIdentity: client.identity,
          fromName: client.name
        });
      }
      return;
    }

    if (message.type === "friend-accept") {
      applyClientIdentity(client, message);
      const toIdentity = normalizeIdentity(message.toIdentity);
      if (!toIdentity) return;
      const targets = findAllClientsByIdentity(toIdentity).filter((t) => t.id !== client.id);
      for (const target of targets) {
        send(target.socket, {
          type: "friend-accepted",
          fromIdentity: client.identity,
          fromName: client.name
        });
      }
      return;
    }

    send(socket, { type: "error", message: `Unknown message type: ${message.type}` });
}

async function sendFile(res, relativePath) {
  const safePath = normalize(relativePath).replace(/^(\.\.[/\\])+/, "");
  const filePath = join(publicDir, safePath);
  const body = await readFile(filePath);
  const contentType = staticTypes[extname(filePath)] || "application/octet-stream";
  res.writeHead(200, { "content-type": contentType });
  res.end(body);
}

function sendJson(res, status, payload) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

function redirect(res, location) {
  res.writeHead(302, { location });
  res.end();
}

function parseMessage(rawMessage) {
  try {
    return JSON.parse(rawMessage.toString());
  } catch {
    return null;
  }
}

function createRoomId() {
  return randomUUID().slice(0, 8).toUpperCase();
}

function normalizeRoomId(roomId) {
  const value = String(roomId || "").trim().toUpperCase();
  return value || createRoomId();
}

function normalizeName(name) {
  const value = String(name || "").trim().slice(0, 32);
  return value || "Guest";
}

function normalizeIdentity(identity) {
  const value = String(identity || "").trim();
  return value || null;
}

function applyClientIdentity(client, message) {
  const identity = normalizeIdentity(message.identity);
  if (identity) {
    client.identity = identity;
  }

  client.name = normalizeName(message.name || client.name);
}

function normalizeSubmission(submission) {
  if (!submission || typeof submission !== "object") return null;

  const submissionId = String(submission.submissionId || "").trim();
  const status = String(submission.status || "").trim().slice(0, 64);

  if (!submissionId || !status) return null;
  if (!allowedSubmissionStatuses.has(status)) return null;

  return {
    submissionId,
    questionSlug: String(submission.questionSlug || "").trim().slice(0, 100) || null,
    status,
    accepted: Boolean(submission.accepted),
    url: String(submission.url || "").trim().slice(0, 500) || null,
    capturedAt: String(submission.capturedAt || new Date().toISOString())
  };
}

function normalizeRoomSettings(settings) {
  const raw = settings && typeof settings === "object" ? settings : {};
  const easy = clampInteger(raw.easy, 0, MAX_GENERATED_QUESTIONS);
  const medium = clampInteger(raw.medium, 0, MAX_GENERATED_QUESTIONS);
  const hard = clampInteger(raw.hard, 0, MAX_GENERATED_QUESTIONS);
  const total = easy + medium + hard;
  const topics = Array.isArray(raw.topics)
    ? raw.topics.map((topic) => String(topic).trim()).filter(Boolean)
    : [];

  if (total < 1) {
    throw new Error("Choose at least one question.");
  }

  if (total > MAX_GENERATED_QUESTIONS) {
    throw new Error(`Choose ${MAX_GENERATED_QUESTIONS} questions or fewer.`);
  }

  if (topics.length < 1) {
    throw new Error("Choose at least one topic.");
  }

  return { easy, medium, hard, topics };
}

function clampInteger(value, min, max) {
  const number = Number.parseInt(value, 10);
  if (!Number.isFinite(number)) return min;
  return Math.min(max, Math.max(min, number));
}

async function getQuestionBank() {
  const now = Date.now();
  if (questionCache.questions.length && now - questionCache.loadedAt < QUESTION_CACHE_MS) {
    return questionCache;
  }

  if (!questionCache.loadingPromise) {
    questionCache.loadingPromise = loadQuestionBank().finally(() => {
      questionCache.loadingPromise = null;
    });
  }

  return questionCache.loadingPromise;
}

async function loadQuestionBank() {
  const questions = [];
  const limit = 100;
  let skip = 0;
  let total = Infinity;

  while (skip < total) {
    const page = await fetchLeetCodeQuestions(skip, limit);
    total = page.total;
    questions.push(...page.questions.filter((question) => !question.paidOnly));
    skip += limit;
  }

  const topics = buildTopics(questions);
  questionCache = {
    loadedAt: Date.now(),
    questions,
    topics,
    loadingPromise: null
  };
  return questionCache;
}

async function fetchLeetCodeQuestions(skip, limit) {
  const response = await fetch(LEETCODE_GRAPHQL_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "referer": "https://leetcode.com/problemset/"
    },
    body: JSON.stringify({
      operationName: "problemsetQuestionList",
      variables: {
        categorySlug: "",
        skip,
        limit
      },
      query: `
        query problemsetQuestionList($categorySlug: String, $limit: Int, $skip: Int) {
          problemsetQuestionListV2(categorySlug: $categorySlug, limit: $limit, skip: $skip) {
            total: totalLength
            questions {
              difficulty
              frontendQuestionId: questionFrontendId
              paidOnly
              title
              titleSlug
              topicTags {
                name
                slug
              }
            }
          }
        }
      `
    })
  });

  if (!response.ok) {
    throw new Error(`LeetCode question fetch failed with ${response.status}.`);
  }

  const payload = await response.json();
  const list = payload.data?.problemsetQuestionListV2;

  if (!list?.questions) {
    throw new Error("LeetCode returned an unexpected question list response.");
  }

  return {
    total: Number(list.total || 0),
    questions: list.questions.map(normalizeQuestion).filter(Boolean)
  };
}

function normalizeQuestion(question) {
  if (!question?.titleSlug || !question?.title || !question?.difficulty) return null;

  return {
    id: String(question.frontendQuestionId || question.titleSlug),
    title: String(question.title),
    titleSlug: String(question.titleSlug),
    difficulty: normalizeDifficulty(question.difficulty),
    paidOnly: Boolean(question.paidOnly),
    topics: Array.isArray(question.topicTags)
      ? question.topicTags
          .map((topic) => ({
            name: String(topic.name || topic.slug || ""),
            slug: String(topic.slug || topic.name || "")
          }))
          .filter((topic) => topic.slug)
      : [],
    url: `https://leetcode.com/problems/${question.titleSlug}/`
  };
}

function normalizeDifficulty(difficulty) {
  const value = String(difficulty || "").toLowerCase();
  if (value === "easy") return "Easy";
  if (value === "medium") return "Medium";
  if (value === "hard") return "Hard";
  return String(difficulty || "");
}

function buildTopics(questions) {
  const topics = new Map();
  for (const question of questions) {
    for (const topic of question.topics) {
      topics.set(topic.slug, topic);
    }
  }
  return [...topics.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function generateQuestions(questions, settings) {
  const selectedTopics = new Set(settings.topics);
  const eligible = questions.filter(
    (question) => question.topics.some((topic) => selectedTopics.has(topic.slug))
  );

  return [
    ...pickDifficulty(eligible, "Easy", settings.easy),
    ...pickDifficulty(eligible, "Medium", settings.medium),
    ...pickDifficulty(eligible, "Hard", settings.hard)
  ];
}

function pickDifficulty(questions, difficulty, count) {
  if (count === 0) return [];

  const candidates = shuffle(
    questions.filter((question) => question.difficulty === difficulty)
  );

  if (candidates.length < count) {
    throw new Error(`Only ${candidates.length} ${difficulty} questions match those filters.`);
  }

  return candidates.slice(0, count);
}

function shuffle(items) {
  const shuffled = [...items];
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex], shuffled[index]];
  }
  return shuffled;
}

function createRoom(roomId, options = {}) {
  const now = new Date().toISOString();
  const room = {
    id: roomId,
    createdAt: now,
    lastActivityAt: now,
    cleanupTimer: null,
    clients: new Set(),
    members: new Map(),
    scoreboard: {},
    completions: new Set(),
    messages: [],
    questions: options.questions || [],
    settings: options.settings || null
  };
  rooms.set(roomId, room);
  return room;
}

function recordSubmissionResult(client, payload) {
  const room = rooms.get(client.roomId);
  if (!room || payload.status === "Submitted" || !payload.questionSlug) {
    return true;
  }

  const question = room.questions.find((item) => item.titleSlug === payload.questionSlug);
  if (!question) {
    return true;
  }

  const memberId = getMemberId(client);
  room.scoreboard[memberId] ||= {};
  const previous = room.scoreboard[memberId][question.titleSlug];

  if (previous === "accepted") {
    return null;
  }

  room.scoreboard[memberId][question.titleSlug] = payload.accepted ? "accepted" : "attempted";

  if (payload.accepted) {
    return maybeCreateRoomCompletionMessage(room, memberId);
  }

  return null;
}

function maybeCreateRoomCompletionMessage(room, memberId) {
  if (!room.questions.length || room.completions.has(memberId)) return null;

  const memberScores = room.scoreboard[memberId] || {};
  const hasFinished = room.questions.every(
    (question) => memberScores[question.titleSlug] === "accepted"
  );

  if (!hasFinished) return null;

  const member = room.members.get(memberId);
  if (!member) return null;

  const finishedAt = new Date();
  member.finishedAt = finishedAt.toISOString();
  room.completions.add(memberId);

  const elapsedMs = Math.max(0, finishedAt.getTime() - new Date(member.joinedAt).getTime());
  return {
    type: "system",
    text: `${member.name} has finished room in ${formatElapsedTime(elapsedMs)}, Congrats!`,
    sentAt: finishedAt.toISOString()
  };
}

function formatElapsedTime(elapsedMs) {
  const totalSeconds = Math.floor(elapsedMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  return [hours, minutes, seconds]
    .map((value) => String(value).padStart(2, "0"))
    .join(":");
}

function joinRoom(client, roomId) {
  leaveRoom(client);

  const room = rooms.get(roomId) || createRoom(roomId);
  cancelRoomCleanup(room);
  touchRoom(room);
  const memberId = getMemberId(client);
  const existingMember = room.members.get(memberId);
  const isNewMember = !existingMember;
  const previousName = existingMember?.name;

  if (existingMember?.clientId && existingMember.clientId !== client.id) {
    room.clients.delete(existingMember.clientId);
    const previousClient = clients.get(existingMember.clientId);
    if (previousClient && previousClient.roomId === roomId) {
      previousClient.roomId = null;
    }
  }

  room.members.set(memberId, {
    id: memberId,
    clientId: client.id,
    name: client.name,
    joinedAt: existingMember?.joinedAt || new Date().toISOString(),
    finishedAt: existingMember?.finishedAt || null
  });
  room.clients.add(client.id);
  client.roomId = roomId;

  send(client.socket, {
    type: "joined-room",
    room: serializeRoom(room)
  });

  if (isNewMember) {
    broadcastRoom(roomId, {
      type: "system",
      text: `${client.name} joined the room.`,
      sentAt: new Date().toISOString()
    });
  } else if (previousName && previousName !== client.name) {
    broadcastRoom(roomId, {
      type: "system",
      text: `${previousName} is now ${client.name}.`,
      sentAt: new Date().toISOString()
    });
  }

  broadcastRoomState(roomId);
}

function leaveRoom(client) {
  if (!client.roomId) return;

  const roomId = client.roomId;
  const room = rooms.get(roomId);
  client.roomId = null;

  if (!room) return;

  room.clients.delete(client.id);
  const memberId = getMemberId(client);
  const member = room.members.get(memberId);
  if (member?.clientId === client.id) {
    room.members.delete(memberId);
  }
  touchRoom(room);

  if (room.members.size === 0) {
    scheduleRoomCleanup(room);
    return;
  }

  broadcastRoom(roomId, {
    type: "system",
    text: `${client.name} left the room.`,
    sentAt: new Date().toISOString()
  });
  broadcastRoomState(roomId);
}

function broadcastRoomState(roomId) {
  const room = rooms.get(roomId);
  if (!room) return;

  broadcastRoom(roomId, {
    type: "room-state",
    room: serializeRoom(room)
  });
}

function broadcastRoom(roomId, payload) {
  const room = rooms.get(roomId);
  if (!room) return;

  if (payload.type === "submission" && hasSubmissionResult(room, payload)) {
    return;
  }

  if (payload.type === "chat" || payload.type === "system" || payload.type === "submission") {
    touchRoom(room);
    room.messages.push(payload);
    room.messages = room.messages.slice(-50);
  }

  for (const member of room.members.values()) {
    const client = clients.get(member.clientId);
    if (client) send(client.socket, payload);
  }
}

function getMemberId(client) {
  return client.identity || client.id;
}

function findClientByIdentity(identity) {
  if (!identity) return null;
  for (const client of clients.values()) {
    if (client.identity === identity) return client;
  }
  return null;
}

function findAllClientsByIdentity(identity) {
  if (!identity) return [];
  return [...clients.values()].filter((c) => c.identity === identity);
}

function touchRoom(room) {
  room.lastActivityAt = new Date().toISOString();
}

function scheduleRoomCleanup(room) {
  cancelRoomCleanup(room);

  const scheduledAt = room.lastActivityAt;
  room.cleanupTimer = setTimeout(() => {
    const currentRoom = rooms.get(room.id);
    if (!currentRoom) return;

    const isStillEmpty = currentRoom.members.size === 0;
    const hadNoActivitySinceScheduled = currentRoom.lastActivityAt === scheduledAt;

    if (isStillEmpty && hadNoActivitySinceScheduled) {
      rooms.delete(currentRoom.id);
    }
  }, EMPTY_ROOM_TTL_MS);
}

function cancelRoomCleanup(room) {
  if (!room.cleanupTimer) return;
  clearTimeout(room.cleanupTimer);
  room.cleanupTimer = null;
}

function hasSubmissionResult(room, payload) {
  return room.messages.some((message) => {
    if (message.type !== "submission" || message.submissionId !== payload.submissionId) {
      return false;
    }

    if (payload.status === "Submitted") {
      return message.status === "Submitted";
    }

    return finalSubmissionStatuses.has(message.status);
  });
}

function serializeRoom(room) {
  return {
    id: room.id,
    createdAt: room.createdAt,
    lastActivityAt: room.lastActivityAt,
    questions: room.questions,
    settings: room.settings,
    scoreboard: room.scoreboard,
    players: [...room.members.values()].map((member) => {
      return {
        id: member.id,
        identity: member.id,
        name: member.name || "Guest",
        joinedAt: member.joinedAt,
        finishedAt: member.finishedAt
      };
    }),
    messages: room.messages
  };
}

function send(socket, payload) {
  if (socket.readyState === socket.OPEN) {
    socket.send(JSON.stringify(payload));
  }
}
