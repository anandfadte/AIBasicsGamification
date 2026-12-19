const express = require("express");
const http = require("http");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { WebSocketServer } = require("ws");
const QUESTIONS = require("./questions");

const PORT = process.env.PORT || 3000;

const app = express();
app.use(express.json());

// Serve static frontend files from repo root (also compatible with GitHub Pages deploy-from-branch)
const PUBLIC_FILES = {
  "/": "index.html",
  "/index.html": "index.html",
  "/styles.css": "styles.css",
  "/app.js": "app.js",
  "/questions.json": "questions.json"
};
for (const [route, filename] of Object.entries(PUBLIC_FILES)) {
  app.get(route, (req, res) => {
    res.sendFile(path.join(__dirname, filename));
  });
}

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

// In-memory store of live quiz rooms keyed by 6-digit PIN
const rooms = new Map();

const AVATARS = ["⚡", "🧠", "⚙️", "🔬", "📡", "🧮", "🛰️", "🔭", "💡", "🧬", "🤖", "📐"];
const BADGE_COLORS = [
  "#6366f1", "#0ea5e9", "#10b981", "#f59e0b",
  "#ec4899", "#8b5cf6", "#14b8a6", "#f97316"
];

function generatePin() {
  let pin;
  do {
    pin = String(Math.floor(100000 + Math.random() * 900000));
  } while (rooms.has(pin));
  return pin;
}

function getLocalIPv4Addresses() {
  const nets = os.networkInterfaces();
  const addresses = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === "IPv4" && !net.internal) {
        addresses.push(net.address);
      }
    }
  }
  return addresses;
}

function createRoom() {
  const pin = generatePin();
  const hostSecret = crypto.randomBytes(12).toString("hex");
  const room = {
    pin,
    hostSecret,
    hostWs: null,
    state: "lobby", // 'lobby' | 'question' | 'reveal' | 'finished'
    currentIndex: -1,
    questionStartedAt: null,
    questionEndsAt: null,
    timerHandle: null,
    players: new Map(), // playerId -> player object
    answers: new Map(), // current question: playerId -> { optionIndex, elapsedMs, isCorrect, points }
    questionStats: [],  // summary per completed question
    createdAt: Date.now()
  };
  rooms.set(pin, room);
  return room;
}

function sendJson(ws, payload) {
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify(payload));
  }
}

function getRankedPlayers(room) {
  return Array.from(room.players.values())
    .map((p) => ({
      id: p.id,
      name: p.name,
      avatar: p.avatar,
      color: p.color,
      score: p.score,
      streak: p.streak,
      correctCount: p.correctCount,
      totalResponseMs: p.totalResponseMs,
      connected: Boolean(p.ws && p.ws.readyState === 1)
    }))
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.totalResponseMs - b.totalResponseMs;
    });
}

function broadcastPlayers(room) {
  const ranked = getRankedPlayers(room);
  const payload = {
    type: "roster_update",
    pin: room.pin,
    state: room.state,
    playerCount: ranked.length,
    players: ranked
  };
  sendJson(room.hostWs, payload);
  for (const player of room.players.values()) {
    sendJson(player.ws, payload);
  }
}

function clearRoomTimer(room) {
  if (room.timerHandle) {
    clearTimeout(room.timerHandle);
    room.timerHandle = null;
  }
}

function startQuestion(room, index) {
  clearRoomTimer(room);
  if (index >= QUESTIONS.length) {
    finishGame(room);
    return;
  }

  const q = QUESTIONS[index];
  room.state = "question";
  room.currentIndex = index;
  room.answers.clear();
  room.questionStartedAt = Date.now();
  room.questionEndsAt = room.questionStartedAt + q.timeLimit * 1000;

  const basePayload = {
    type: "question_start",
    questionIndex: index,
    totalQuestions: QUESTIONS.length,
    topic: q.topic,
    question: q.question,
    codeSnippet: q.codeSnippet || null,
    options: q.options,
    timeLimit: q.timeLimit,
    startedAt: room.questionStartedAt,
    endsAt: room.questionEndsAt,
    answeredCount: 0,
    totalPlayers: room.players.size
  };

  sendJson(room.hostWs, basePayload);
  for (const player of room.players.values()) {
    sendJson(player.ws, basePayload);
  }

  room.timerHandle = setTimeout(() => {
    revealAnswer(room);
  }, q.timeLimit * 1000 + 150);
}

function revealAnswer(room) {
  if (room.state !== "question") return;
  clearRoomTimer(room);
  room.state = "reveal";

  const q = QUESTIONS[room.currentIndex];
  const counts = [0, 0, 0, 0];
  let correctPlayers = 0;

  for (const ans of room.answers.values()) {
    if (ans.optionIndex >= 0 && ans.optionIndex < 4) {
      counts[ans.optionIndex] += 1;
    }
    if (ans.isCorrect) correctPlayers += 1;
  }

  // Reset streak for players who did not answer
  for (const player of room.players.values()) {
    if (!room.answers.has(player.id)) {
      player.streak = 0;
    }
  }

  room.questionStats[room.currentIndex] = {
    id: q.id,
    topic: q.topic,
    question: q.question,
    correctIndex: q.correctIndex,
    counts,
    totalAnswered: room.answers.size,
    correctPlayers
  };

  const leaderboard = getRankedPlayers(room);

  sendJson(room.hostWs, {
    type: "question_reveal",
    questionIndex: room.currentIndex,
    totalQuestions: QUESTIONS.length,
    correctIndex: q.correctIndex,
    explanation: q.explanation,
    counts,
    totalAnswered: room.answers.size,
    totalPlayers: room.players.size,
    leaderboard
  });

  for (const player of room.players.values()) {
    const ans = room.answers.get(player.id);
    const rank = leaderboard.findIndex((p) => p.id === player.id) + 1;
    sendJson(player.ws, {
      type: "question_reveal",
      questionIndex: room.currentIndex,
      totalQuestions: QUESTIONS.length,
      correctIndex: q.correctIndex,
      explanation: q.explanation,
      counts,
      leaderboard: leaderboard.slice(0, 5),
      personal: {
        answered: Boolean(ans),
        selectedOption: ans ? ans.optionIndex : null,
        isCorrect: ans ? ans.isCorrect : false,
        pointsEarned: ans ? ans.points : 0,
        streakBonus: ans ? ans.streakBonus : 0,
        totalScore: player.score,
        streak: player.streak,
        rank
      }
    });
  }
}

function finishGame(room) {
  clearRoomTimer(room);
  room.state = "finished";
  const leaderboard = getRankedPlayers(room);

  const payload = {
    type: "game_finished",
    totalQuestions: QUESTIONS.length,
    leaderboard,
    questionStats: room.questionStats
  };

  sendJson(room.hostWs, payload);
  for (const player of room.players.values()) {
    const rank = leaderboard.findIndex((p) => p.id === player.id) + 1;
    sendJson(player.ws, {
      ...payload,
      personalRank: rank,
      personalScore: player.score,
      personalCorrect: player.correctCount
    });
  }
}

function resetGameToLobby(room) {
  clearRoomTimer(room);
  room.state = "lobby";
  room.currentIndex = -1;
  room.answers.clear();
  room.questionStats = [];
  for (const player of room.players.values()) {
    player.score = 0;
    player.streak = 0;
    player.correctCount = 0;
    player.totalResponseMs = 0;
  }
  const ranked = getRankedPlayers(room);
  const payload = {
    type: "game_reset",
    pin: room.pin,
    players: ranked
  };
  sendJson(room.hostWs, payload);
  for (const player of room.players.values()) {
    sendJson(player.ws, payload);
  }
}

function handleStudentAnswer(room, player, optionIndex) {
  if (room.state !== "question") return;
  if (room.answers.has(player.id)) return;
  if (typeof optionIndex !== "number" || optionIndex < 0 || optionIndex > 3) return;

  const q = QUESTIONS[room.currentIndex];
  const now = Date.now();
  const totalMs = q.timeLimit * 1000;
  const elapsedMs = Math.max(0, Math.min(totalMs, now - room.questionStartedAt));
  const remainingMs = Math.max(0, totalMs - elapsedMs);
  const isCorrect = optionIndex === q.correctIndex;

  let points = 0;
  let streakBonus = 0;
  if (isCorrect) {
    player.streak += 1;
    player.correctCount += 1;
    const speedScore = 600 + Math.round(400 * (remainingMs / totalMs));
    streakBonus = Math.min(player.streak - 1, 5) * 50;
    points = speedScore + streakBonus;
    player.score += points;
  } else {
    player.streak = 0;
  }
  player.totalResponseMs += elapsedMs;

  room.answers.set(player.id, {
    optionIndex,
    elapsedMs,
    isCorrect,
    points,
    streakBonus
  });

  sendJson(player.ws, {
    type: "answer_locked",
    optionIndex,
    answeredCount: room.answers.size,
    totalPlayers: room.players.size
  });

  const countUpdate = {
    type: "answer_progress",
    answeredCount: room.answers.size,
    totalPlayers: room.players.size
  };
  sendJson(room.hostWs, countUpdate);
  for (const p of room.players.values()) {
    if (p.id !== player.id) {
      sendJson(p.ws, countUpdate);
    }
  }

  // Auto-reveal if every connected player has answered
  const connectedCount = Array.from(room.players.values()).filter(
    (p) => p.ws && p.ws.readyState === 1
  ).length;
  if (connectedCount > 0 && room.answers.size >= connectedCount) {
    setTimeout(() => {
      if (room.state === "question") {
        revealAnswer(room);
      }
    }, 350);
  }
}

// REST Endpoints
app.get("/api/info", (req, res) => {
  const activeRooms = Array.from(rooms.values())
    .filter((r) => r.state !== "finished")
    .map((r) => ({
      pin: r.pin,
      state: r.state,
      playerCount: r.players.size
    }));

  res.json({
    port: PORT,
    localIPs: getLocalIPv4Addresses(),
    totalQuestions: QUESTIONS.length,
    activeRooms
  });
});

app.post("/api/rooms", (req, res) => {
  const room = createRoom();
  res.json({
    pin: room.pin,
    hostSecret: room.hostSecret,
    totalQuestions: QUESTIONS.length
  });
});

app.get("/api/rooms/:pin", (req, res) => {
  const room = rooms.get(String(req.params.pin || "").trim());
  if (!room) {
    return res.status(404).json({ error: "Room not found. Check the 6-digit Game PIN." });
  }
  res.json({
    pin: room.pin,
    state: room.state,
    playerCount: room.players.size,
    currentIndex: room.currentIndex,
    totalQuestions: QUESTIONS.length
  });
});

// Solo practice questions endpoint
app.get("/api/solo/questions", (req, res) => {
  res.json({ questions: QUESTIONS });
});

// WebSocket Handling
wss.on("connection", (ws) => {
  let role = null; // 'host' | 'student'
  let boundRoom = null;
  let boundPlayer = null;

  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (msg.type === "host_connect") {
      const room = rooms.get(String(msg.pin || "").trim());
      if (!room || room.hostSecret !== msg.hostSecret) {
        sendJson(ws, { type: "error", message: "Invalid host session or room expired." });
        return;
      }
      role = "host";
      boundRoom = room;
      room.hostWs = ws;

      const ranked = getRankedPlayers(room);
      sendJson(ws, {
        type: "host_ready",
        pin: room.pin,
        state: room.state,
        currentIndex: room.currentIndex,
        totalQuestions: QUESTIONS.length,
        players: ranked,
        questionStats: room.questionStats
      });
      return;
    }

    if (msg.type === "student_join") {
      const pin = String(msg.pin || "").trim();
      const rawName = String(msg.name || "").trim().replace(/\s+/g, " ");
      const room = rooms.get(pin);

      if (!room) {
        sendJson(ws, { type: "join_error", message: "No live game found with that PIN." });
        return;
      }
      if (!rawName || rawName.length < 1 || rawName.length > 24) {
        sendJson(ws, { type: "join_error", message: "Please enter a name between 1 and 24 characters." });
        return;
      }

      // Check if reconnecting by existing token or same name
      let player = null;
      if (msg.playerId && room.players.has(msg.playerId)) {
        player = room.players.get(msg.playerId);
      } else {
        for (const existing of room.players.values()) {
          if (existing.name.toLowerCase() === rawName.toLowerCase()) {
            const isOnline = existing.ws && existing.ws.readyState === 1;
            if (isOnline) {
              sendJson(ws, {
                type: "join_error",
                message: `"${existing.name}" is already in this session. Try adding an initial or number!`
              });
              return;
            }
            player = existing;
            break;
          }
        }
      }

      if (!player) {
        if (room.state === "finished") {
          sendJson(ws, { type: "join_error", message: "This quiz has already finished." });
          return;
        }
        const playerId = crypto.randomBytes(8).toString("hex");
        const index = room.players.size;
        player = {
          id: playerId,
          name: rawName,
          avatar: AVATARS[index % AVATARS.length],
          color: BADGE_COLORS[index % BADGE_COLORS.length],
          score: 0,
          streak: 0,
          correctCount: 0,
          totalResponseMs: 0,
          ws
        };
        room.players.set(playerId, player);
      } else {
        player.ws = ws;
        player.name = rawName;
      }

      role = "student";
      boundRoom = room;
      boundPlayer = player;

      const ranked = getRankedPlayers(room);
      sendJson(ws, {
        type: "student_joined",
        pin: room.pin,
        playerId: player.id,
        name: player.name,
        avatar: player.avatar,
        color: player.color,
        score: player.score,
        state: room.state,
        totalQuestions: QUESTIONS.length,
        players: ranked
      });

      // If game is mid-question, sync student right away
      if (room.state === "question") {
        const q = QUESTIONS[room.currentIndex];
        const existingAns = room.answers.get(player.id);
        sendJson(ws, {
          type: "question_start",
          questionIndex: room.currentIndex,
          totalQuestions: QUESTIONS.length,
          topic: q.topic,
          question: q.question,
          codeSnippet: q.codeSnippet || null,
          options: q.options,
          timeLimit: q.timeLimit,
          startedAt: room.questionStartedAt,
          endsAt: room.questionEndsAt,
          answeredCount: room.answers.size,
          totalPlayers: room.players.size
        });
        if (existingAns) {
          sendJson(ws, {
            type: "answer_locked",
            optionIndex: existingAns.optionIndex,
            answeredCount: room.answers.size,
            totalPlayers: room.players.size
          });
        }
      } else if (room.state === "reveal") {
        const q = QUESTIONS[room.currentIndex];
        const ans = room.answers.get(player.id);
        const rank = ranked.findIndex((p) => p.id === player.id) + 1;
        sendJson(ws, {
          type: "question_reveal",
          questionIndex: room.currentIndex,
          totalQuestions: QUESTIONS.length,
          correctIndex: q.correctIndex,
          explanation: q.explanation,
          counts: room.questionStats[room.currentIndex]?.counts || [0, 0, 0, 0],
          leaderboard: ranked.slice(0, 5),
          personal: {
            answered: Boolean(ans),
            selectedOption: ans ? ans.optionIndex : null,
            isCorrect: ans ? ans.isCorrect : false,
            pointsEarned: ans ? ans.points : 0,
            streakBonus: ans ? ans.streakBonus : 0,
            totalScore: player.score,
            streak: player.streak,
            rank
          }
        });
      }

      broadcastPlayers(room);
      return;
    }

    // Host commands
    if (role === "host" && boundRoom) {
      if (msg.type === "start_quiz") {
        if (boundRoom.state === "lobby") {
          startQuestion(boundRoom, 0);
        }
      } else if (msg.type === "end_question") {
        if (boundRoom.state === "question") {
          revealAnswer(boundRoom);
        }
      } else if (msg.type === "next_question") {
        if (boundRoom.state === "reveal") {
          startQuestion(boundRoom, boundRoom.currentIndex + 1);
        }
      } else if (msg.type === "play_again") {
        resetGameToLobby(boundRoom);
      } else if (msg.type === "kick_player") {
        const target = boundRoom.players.get(msg.playerId);
        if (target) {
          sendJson(target.ws, { type: "kicked", message: "You were removed from the lobby by the host." });
          if (target.ws) target.ws.close();
          boundRoom.players.delete(msg.playerId);
          broadcastPlayers(boundRoom);
        }
      }
      return;
    }

    // Student commands
    if (role === "student" && boundRoom && boundPlayer) {
      if (msg.type === "submit_answer") {
        handleStudentAnswer(boundRoom, boundPlayer, msg.optionIndex);
      }
    }
  });

  ws.on("close", () => {
    if (role === "student" && boundRoom && boundPlayer) {
      if (boundPlayer.ws === ws) {
        boundPlayer.ws = null;
        broadcastPlayers(boundRoom);
      }
    } else if (role === "host" && boundRoom && boundRoom.hostWs === ws) {
      boundRoom.hostWs = null;
    }
  });
});

server.listen(PORT, "0.0.0.0", () => {
  const ips = getLocalIPv4Addresses();
  console.log(`\n  Transformer Kahoot Quiz Server running!`);
  console.log(`  Local:   http://localhost:${PORT}`);
  ips.forEach((ip) => {
    console.log(`  Network: http://${ip}:${PORT}`);
  });
  console.log("");
});
