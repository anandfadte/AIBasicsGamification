(() => {
  const OPTION_KEYS = ["A", "B", "C", "D"];
  const OPTION_COLORS = ["#4f46e5", "#059669", "#d97706", "#e11d48"];

  const AVATARS = ["⚡", "🧠", "⚙️", "🔬", "📡", "🧮", "🛰️", "🔭", "💡", "🧬", "🤖", "📐"];
  const BADGE_COLORS = [
    "#6366f1", "#0ea5e9", "#10b981", "#f59e0b",
    "#ec4899", "#8b5cf6", "#14b8a6", "#f97316"
  ];
  const PEER_ICE_CONFIG = {
    iceServers: [
      { urls: "stun:stun.l.google.com:19302" },
      { urls: "stun:stun1.l.google.com:19302" }
    ]
  };

  const state = {
    mode: "landing", // 'landing' | 'host' | 'student' | 'solo'
    backendMode: null, // 'node' | 'peer'
    ws: null,
    peer: null,
    peerConn: null,
    peerHost: null,
    pin: null,
    hostSecret: null,
    playerId: null,
    playerName: null,
    playerAvatar: null,
    playerColor: null,
    totalQuestions: 12,
    currentQuestion: null,
    selectedOption: null,
    locked: false,
    timerInterval: null,
    serverInfo: null,
    lastLeaderboard: [],
    lastQuestionStats: [],
    solo: {
      questions: [],
      index: 0,
      score: 0,
      streak: 0,
      correctCount: 0,
      startedAt: 0,
      stats: []
    }
  };

  // DOM helpers
  const $ = (id) => document.getElementById(id);
  const views = {
    landing: $("viewLanding"),
    hostLobby: $("viewHostLobby"),
    studentLobby: $("viewStudentLobby"),
    quiz: $("viewQuiz"),
    results: $("viewResults")
  };

  function showView(key) {
    Object.entries(views).forEach(([name, el]) => {
      el.classList.toggle("active", name === key);
    });
  }

  function updateTopbar() {
    const statusWrap = $("topbarStatus");
    const badge = $("topbarBadge");
    if (state.mode === "landing") {
      statusWrap.classList.add("hidden");
      return;
    }
    statusWrap.classList.remove("hidden");
    if (state.mode === "host") {
      badge.textContent = `HOST · PIN ${state.pin}`;
    } else if (state.mode === "student") {
      badge.textContent = `${state.playerAvatar || "⚡"} ${state.playerName} · PIN ${state.pin}`;
    } else if (state.mode === "solo") {
      badge.textContent = `SOLO PRACTICE · ${state.solo.score} pts`;
    }
  }

  function clearCountdown() {
    if (state.timerInterval) {
      clearInterval(state.timerInterval);
      state.timerInterval = null;
    }
  }

  function startCountdown(endsAt, totalSeconds) {
    clearCountdown();
    const fill = $("timerBarFill");
    const text = $("timerText");

    const tick = () => {
      const remainingMs = Math.max(0, endsAt - Date.now());
      const pct = Math.max(0, Math.min(100, (remainingMs / (totalSeconds * 1000)) * 100));
      const secs = Math.ceil(remainingMs / 1000);
      fill.style.width = `${pct}%`;
      fill.classList.toggle("urgent", secs <= 5);
      text.textContent = `${secs}s`;
      if (remainingMs <= 0) {
        clearCountdown();
      }
    };

    tick();
    state.timerInterval = setInterval(tick, 100);
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function getBaseUrl() {
    const cleanPath = location.pathname.replace(/index\.html$/, "");
    return `${location.origin}${cleanPath.endsWith("/") ? cleanPath : `${cleanPath}/`}`;
  }

  // ==================== LANDING & DISCOVERY ====================
  async function loadServerInfo() {
    try {
      const res = await fetch("./api/info");
      if (!res.ok) {
        state.backendMode = "peer";
        return;
      }
      const contentType = res.headers.get("content-type") || "";
      if (!contentType.includes("application/json")) {
        state.backendMode = "peer";
        return;
      }
      const info = await res.json();
      state.backendMode = "node";
      state.serverInfo = info;
      renderActiveRooms(info.activeRooms || []);
    } catch {
      state.backendMode = "peer";
    }
  }

  function renderActiveRooms(activeRooms) {
    const bar = $("activeRoomsBar");
    if (!activeRooms.length) {
      bar.classList.add("hidden");
      bar.innerHTML = "";
      return;
    }
    bar.classList.remove("hidden");
    bar.innerHTML = activeRooms
      .map(
        (r) => `
        <button type="button" class="room-quick-chip" data-pin="${escapeHtml(r.pin)}">
          <span>🟢 Live Room PIN: <strong>${escapeHtml(r.pin)}</strong></span>
          <span>(${r.playerCount} ${r.playerCount === 1 ? "student" : "students"} · Tap to fill)</span>
        </button>
      `
      )
      .join("");

    bar.querySelectorAll(".room-quick-chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        $("pinInput").value = btn.dataset.pin;
        $("nameInput").focus();
      });
    });
  }

  function showJoinError(msg) {
    const el = $("joinError");
    if (!msg) {
      el.classList.add("hidden");
      el.textContent = "";
      return;
    }
    el.textContent = msg;
    el.classList.remove("hidden");
  }

  // ==================== WEBSOCKET CONNECTION ====================
  function openWebSocket(onOpen) {
    if (state.ws && state.ws.readyState <= 1) {
      state.ws.close();
    }
    const protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${protocol}//${location.host}`);
    state.ws = ws;

    ws.addEventListener("open", () => {
      if (onOpen) onOpen(ws);
    });

    ws.addEventListener("message", (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      handleServerMessage(msg);
    });

    ws.addEventListener("error", () => {
      if (state.mode === "student") {
        showJoinError("Live multiplayer requires the Node.js server (npm start). Try Solo Practice Mode on static hosting!");
        $("joinSubmitBtn").disabled = false;
      }
    });
  }

  function wsSend(payload) {
    if (state.backendMode === "peer") {
      if (state.mode === "host" && state.peerHost) {
        handlePeerHostCommand(payload);
      } else if (state.mode === "student" && state.peerConn && state.peerConn.open) {
        state.peerConn.send(payload);
      }
      return;
    }
    if (state.ws && state.ws.readyState === 1) {
      state.ws.send(JSON.stringify(payload));
    }
  }

  // ==================== SERVERLESS PEERJS MULTIPLAYER ====================
  function cleanupPeer() {
    if (state.peerHost && state.peerHost.timerHandle) {
      clearTimeout(state.peerHost.timerHandle);
    }
    if (state.peerConn) {
      try { state.peerConn.close(); } catch {}
      state.peerConn = null;
    }
    if (state.peer) {
      try { state.peer.destroy(); } catch {}
      state.peer = null;
    }
    state.peerHost = null;
  }

  function peerSend(conn, payload) {
    if (conn && conn.open) {
      conn.send(payload);
    }
  }

  function getPeerRankedPlayers(room) {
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
        connected: Boolean(p.conn && p.conn.open)
      }))
      .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.totalResponseMs - b.totalResponseMs));
  }

  function peerBroadcastPlayers(room) {
    const ranked = getPeerRankedPlayers(room);
    const payload = {
      type: "roster_update",
      pin: room.pin,
      state: room.state,
      playerCount: ranked.length,
      players: ranked
    };
    handleServerMessage(payload);
    for (const p of room.players.values()) {
      peerSend(p.conn, payload);
    }
  }

  function peerStartQuestion(room, index) {
    if (room.timerHandle) {
      clearTimeout(room.timerHandle);
      room.timerHandle = null;
    }
    if (index >= room.questions.length) {
      peerFinishGame(room);
      return;
    }
    const q = room.questions[index];
    room.state = "question";
    room.currentIndex = index;
    room.answers.clear();
    room.questionStartedAt = Date.now();
    room.questionEndsAt = room.questionStartedAt + q.timeLimit * 1000;

    const payload = {
      type: "question_start",
      questionIndex: index,
      totalQuestions: room.questions.length,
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
    handleServerMessage(payload);
    for (const p of room.players.values()) {
      peerSend(p.conn, payload);
    }

    room.timerHandle = setTimeout(() => {
      peerRevealAnswer(room);
    }, q.timeLimit * 1000 + 150);
  }

  function peerRevealAnswer(room) {
    if (room.state !== "question") return;
    if (room.timerHandle) {
      clearTimeout(room.timerHandle);
      room.timerHandle = null;
    }
    room.state = "reveal";

    const q = room.questions[room.currentIndex];
    const counts = [0, 0, 0, 0];
    let correctPlayers = 0;
    for (const ans of room.answers.values()) {
      if (ans.optionIndex >= 0 && ans.optionIndex < 4) counts[ans.optionIndex] += 1;
      if (ans.isCorrect) correctPlayers += 1;
    }
    for (const p of room.players.values()) {
      if (!room.answers.has(p.id)) p.streak = 0;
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

    const leaderboard = getPeerRankedPlayers(room);
    handleServerMessage({
      type: "question_reveal",
      questionIndex: room.currentIndex,
      totalQuestions: room.questions.length,
      correctIndex: q.correctIndex,
      explanation: q.explanation,
      counts,
      totalAnswered: room.answers.size,
      totalPlayers: room.players.size,
      leaderboard
    });

    for (const p of room.players.values()) {
      const ans = room.answers.get(p.id);
      const rank = leaderboard.findIndex((item) => item.id === p.id) + 1;
      peerSend(p.conn, {
        type: "question_reveal",
        questionIndex: room.currentIndex,
        totalQuestions: room.questions.length,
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
          totalScore: p.score,
          streak: p.streak,
          rank
        }
      });
    }
  }

  function peerFinishGame(room) {
    if (room.timerHandle) {
      clearTimeout(room.timerHandle);
      room.timerHandle = null;
    }
    room.state = "finished";
    const leaderboard = getPeerRankedPlayers(room);
    const payload = {
      type: "game_finished",
      totalQuestions: room.questions.length,
      leaderboard,
      questionStats: room.questionStats
    };
    handleServerMessage(payload);
    for (const p of room.players.values()) {
      const rank = leaderboard.findIndex((item) => item.id === p.id) + 1;
      peerSend(p.conn, {
        ...payload,
        personalRank: rank,
        personalScore: p.score,
        personalCorrect: p.correctCount
      });
    }
  }

  function handlePeerHostCommand(msg) {
    const room = state.peerHost;
    if (!room) return;
    if (msg.type === "start_quiz" && room.state === "lobby") {
      peerStartQuestion(room, 0);
    } else if (msg.type === "end_question" && room.state === "question") {
      peerRevealAnswer(room);
    } else if (msg.type === "next_question" && room.state === "reveal") {
      peerStartQuestion(room, room.currentIndex + 1);
    } else if (msg.type === "play_again") {
      if (room.timerHandle) clearTimeout(room.timerHandle);
      room.state = "lobby";
      room.currentIndex = -1;
      room.answers.clear();
      room.questionStats = [];
      for (const p of room.players.values()) {
        p.score = 0;
        p.streak = 0;
        p.correctCount = 0;
        p.totalResponseMs = 0;
      }
      const ranked = getPeerRankedPlayers(room);
      const resetPayload = { type: "game_reset", pin: room.pin, players: ranked };
      handleServerMessage(resetPayload);
      for (const p of room.players.values()) peerSend(p.conn, resetPayload);
    } else if (msg.type === "kick_player") {
      const target = room.players.get(msg.playerId);
      if (target) {
        peerSend(target.conn, { type: "kicked", message: "You were removed from the lobby by the host." });
        try { if (target.conn) target.conn.close(); } catch {}
        room.players.delete(msg.playerId);
        peerBroadcastPlayers(room);
      }
    }
  }

  function handlePeerStudentMessage(room, conn, msg) {
    if (msg.type === "student_join") {
      const rawName = String(msg.name || "").trim().replace(/\s+/g, " ");
      if (!rawName || rawName.length > 24) {
        peerSend(conn, { type: "join_error", message: "Please enter a name between 1 and 24 characters." });
        return;
      }
      let player = null;
      if (msg.playerId && room.players.has(msg.playerId)) {
        player = room.players.get(msg.playerId);
      } else {
        for (const existing of room.players.values()) {
          if (existing.name.toLowerCase() === rawName.toLowerCase()) {
            if (existing.conn && existing.conn.open) {
              peerSend(conn, {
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
          peerSend(conn, { type: "join_error", message: "This quiz has already finished." });
          return;
        }
        const playerId = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
        const idx = room.players.size;
        player = {
          id: playerId,
          name: rawName,
          avatar: AVATARS[idx % AVATARS.length],
          color: BADGE_COLORS[idx % BADGE_COLORS.length],
          score: 0,
          streak: 0,
          correctCount: 0,
          totalResponseMs: 0,
          conn
        };
        room.players.set(playerId, player);
      } else {
        player.conn = conn;
        player.name = rawName;
      }

      conn._playerId = player.id;
      const ranked = getPeerRankedPlayers(room);
      peerSend(conn, {
        type: "student_joined",
        pin: room.pin,
        playerId: player.id,
        name: player.name,
        avatar: player.avatar,
        color: player.color,
        score: player.score,
        state: room.state,
        totalQuestions: room.questions.length,
        players: ranked
      });

      if (room.state === "question") {
        const q = room.questions[room.currentIndex];
        peerSend(conn, {
          type: "question_start",
          questionIndex: room.currentIndex,
          totalQuestions: room.questions.length,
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
      }
      peerBroadcastPlayers(room);
      return;
    }

    if (msg.type === "submit_answer" && conn._playerId) {
      const player = room.players.get(conn._playerId);
      if (!player || room.state !== "question" || room.answers.has(player.id)) return;
      const opt = msg.optionIndex;
      if (typeof opt !== "number" || opt < 0 || opt > 3) return;

      const q = room.questions[room.currentIndex];
      const totalMs = q.timeLimit * 1000;
      const elapsedMs = Math.max(0, Math.min(totalMs, Date.now() - room.questionStartedAt));
      const remainingMs = Math.max(0, totalMs - elapsedMs);
      const isCorrect = opt === q.correctIndex;
      let points = 0;
      let streakBonus = 0;
      if (isCorrect) {
        player.streak += 1;
        player.correctCount += 1;
        streakBonus = Math.min(player.streak - 1, 5) * 50;
        points = 600 + Math.round(400 * (remainingMs / totalMs)) + streakBonus;
        player.score += points;
      } else {
        player.streak = 0;
      }
      player.totalResponseMs += elapsedMs;
      room.answers.set(player.id, { optionIndex: opt, elapsedMs, isCorrect, points, streakBonus });

      peerSend(conn, {
        type: "answer_locked",
        optionIndex: opt,
        answeredCount: room.answers.size,
        totalPlayers: room.players.size
      });
      const countUpdate = {
        type: "answer_progress",
        answeredCount: room.answers.size,
        totalPlayers: room.players.size
      };
      handleServerMessage(countUpdate);
      for (const p of room.players.values()) {
        if (p.id !== player.id) peerSend(p.conn, countUpdate);
      }

      const connectedCount = Array.from(room.players.values()).filter((p) => p.conn && p.conn.open).length;
      if (connectedCount > 0 && room.answers.size >= connectedCount) {
        setTimeout(() => {
          if (room.state === "question") peerRevealAnswer(room);
        }, 350);
      }
    }
  }

  async function createPeerHostRoom() {
    if (typeof Peer === "undefined") {
      alert("PeerJS could not load. Please check your internet connection and refresh.");
      return;
    }
    cleanupPeer();
    const res = await fetch("./questions.json");
    const questions = await res.json();

    const btn = $("hostCreateBtn");
    btn.disabled = true;
    btn.textContent = "Creating Room…";

    const tryOpen = (attemptsLeft) => {
      const pin = String(Math.floor(100000 + Math.random() * 900000));
      const peer = new Peer(`aq-room-${pin}`, { debug: 0, config: PEER_ICE_CONFIG });
      state.peer = peer;

      peer.on("open", () => {
        btn.disabled = false;
        btn.textContent = "Create Live Room";
        state.mode = "host";
        state.backendMode = "peer";
        const room = {
          pin,
          questions,
          state: "lobby",
          currentIndex: -1,
          questionStartedAt: null,
          questionEndsAt: null,
          timerHandle: null,
          players: new Map(),
          answers: new Map(),
          questionStats: []
        };
        state.peerHost = room;

        peer.on("connection", (conn) => {
          conn.on("data", (msg) => {
            if (msg && typeof msg === "object") {
              handlePeerStudentMessage(room, conn, msg);
            }
          });
          conn.on("close", () => {
            if (conn._playerId && room.players.has(conn._playerId)) {
              const p = room.players.get(conn._playerId);
              if (p.conn === conn) {
                p.conn = null;
                peerBroadcastPlayers(room);
              }
            }
          });
        });

        handleServerMessage({
          type: "host_ready",
          pin,
          totalQuestions: questions.length,
          players: []
        });
      });

      peer.on("error", (err) => {
        if (err && err.type === "unavailable-id" && attemptsLeft > 0) {
          peer.destroy();
          tryOpen(attemptsLeft - 1);
          return;
        }
        btn.disabled = false;
        btn.textContent = "Create Live Room";
        alert("Could not initialize live room signaling. Please try again.");
      });
    };

    tryOpen(5);
  }

  function joinPeerRoom(pin, name, savedPlayerId) {
    if (typeof Peer === "undefined") {
      showJoinError("PeerJS could not load. Please check your internet connection.");
      $("joinSubmitBtn").disabled = false;
      return;
    }
    cleanupPeer();
    const peer = new Peer({ debug: 0, config: PEER_ICE_CONFIG });
    state.peer = peer;
    let settled = false;

    const failJoin = (msg) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutId);
      showJoinError(msg);
      $("joinSubmitBtn").disabled = false;
      cleanupPeer();
    };

    const timeoutId = setTimeout(() => {
      failJoin(`Could not connect to room ${pin}. Verify the 6-digit PIN and ensure the Host Lobby is open.`);
    }, 10000);

    peer.on("open", () => {
      const conn = peer.connect(`aq-room-${pin}`, { reliable: true });
      state.peerConn = conn;

      conn.on("open", () => {
        settled = true;
        clearTimeout(timeoutId);
        conn.send({ type: "student_join", pin, name, playerId: savedPlayerId });
      });

      conn.on("data", (msg) => {
        if (msg && typeof msg === "object") {
          handleServerMessage(msg);
        }
      });

      conn.on("close", () => {
        if (!settled) {
          failJoin(`Connection to room ${pin} closed.`);
        }
      });
    });

    peer.on("error", (err) => {
      if (err && err.type === "peer-unavailable") {
        failJoin(`No live room found with PIN ${pin}. Ask your host to open Create Live Room.`);
      } else {
        failJoin("Unable to reach live room signaling. Please retry.");
      }
    });
  }

  function handleServerMessage(msg) {
    switch (msg.type) {
      case "error":
      case "join_error":
        showJoinError(msg.message);
        $("joinSubmitBtn").disabled = false;
        break;

      case "kicked":
        alert(msg.message || "Removed by host.");
        resetToHome();
        break;

      case "host_ready":
        state.pin = msg.pin;
        state.totalQuestions = msg.totalQuestions;
        updateTopbar();
        renderHostLobby(msg.players || []);
        showView("hostLobby");
        break;

      case "student_joined":
        showJoinError("");
        $("joinSubmitBtn").disabled = false;
        state.pin = msg.pin;
        state.playerId = msg.playerId;
        state.playerName = msg.name;
        state.playerAvatar = msg.avatar;
        state.playerColor = msg.color;
        state.totalQuestions = msg.totalQuestions;
        sessionStorage.setItem(
          "aq_student",
          JSON.stringify({ pin: msg.pin, playerId: msg.playerId, name: msg.name })
        );
        updateTopbar();
        renderStudentLobby(msg.players || []);
        if (msg.state === "lobby") {
          showView("studentLobby");
        }
        break;

      case "roster_update":
        if (state.mode === "host") {
          renderHostLobby(msg.players || []);
        } else if (state.mode === "student") {
          renderStudentLobby(msg.players || []);
        }
        break;

      case "question_start":
        renderQuestionStart(msg);
        break;

      case "answer_progress":
        $("quizStatBadge").textContent = `${msg.answeredCount} / ${msg.totalPlayers} answered`;
        break;

      case "answer_locked":
        state.locked = true;
        state.selectedOption = msg.optionIndex;
        highlightSelectedOption(msg.optionIndex);
        $("answerLockedNotice").classList.remove("hidden");
        $("quizStatBadge").textContent = `${msg.answeredCount} / ${msg.totalPlayers} answered`;
        break;

      case "question_reveal":
        renderQuestionReveal(msg);
        break;

      case "game_finished":
        renderFinalResults(msg);
        break;

      case "game_reset":
        clearCountdown();
        if (state.mode === "host") {
          renderHostLobby(msg.players || []);
          showView("hostLobby");
        } else if (state.mode === "student") {
          renderStudentLobby(msg.players || []);
          showView("studentLobby");
        }
        break;
    }
  }

  // ==================== HOST LOBBY ====================
  async function createHostRoom() {
    if (state.backendMode === "peer") {
      await createPeerHostRoom();
      return;
    }
    try {
      const res = await fetch("./api/rooms", { method: "POST" });
      const contentType = res.headers.get("content-type") || "";
      if (!res.ok || !contentType.includes("application/json")) {
        throw new Error("No backend");
      }
      const data = await res.json();
      state.backendMode = "node";
      state.mode = "host";
      state.pin = data.pin;
      state.hostSecret = data.hostSecret;
      openWebSocket(() => {
        wsSend({ type: "host_connect", pin: data.pin, hostSecret: data.hostSecret });
      });
    } catch {
      state.backendMode = "peer";
      await createPeerHostRoom();
    }
  }

  function renderHostLobby(players) {
    $("hostPinDisplay").textContent = `${state.pin.slice(0, 3)} ${state.pin.slice(3)}`;
    const joinUrl = `${getBaseUrl()}?pin=${state.pin}`;
    $("hostJoinUrl").textContent = joinUrl;

    const lanHint = $("hostLanHint");
    const ips = state.serverInfo?.localIPs || [];
    if (ips.length && (location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
      const port = location.port ? `:${location.port}` : "";
      lanHint.textContent = `Classroom Wi-Fi URL: http://${ips[0]}${port}/?pin=${state.pin}`;
      lanHint.classList.remove("hidden");
    } else {
      lanHint.classList.add("hidden");
    }

    $("hostLobbyCount").textContent = String(players.length);
    const grid = $("hostRosterGrid");
    if (!players.length) {
      grid.innerHTML = `<div class="empty-state">Waiting for students to join using PIN <strong>${escapeHtml(
        state.pin
      )}</strong>…</div>`;
      return;
    }

    grid.innerHTML = players
      .map(
        (p) => `
      <div class="student-pill ${p.connected ? "" : "offline"}">
        <span class="avatar-dot" style="background:${escapeHtml(p.color)}">${escapeHtml(p.avatar)}</span>
        <span>${escapeHtml(p.name)}</span>
        <button class="kick-btn" type="button" data-kick="${escapeHtml(p.id)}" title="Remove student">×</button>
      </div>
    `
      )
      .join("");

    grid.querySelectorAll("[data-kick]").forEach((btn) => {
      btn.addEventListener("click", () => {
        wsSend({ type: "kick_player", playerId: btn.dataset.kick });
      });
    });
  }

  // ==================== STUDENT LOBBY ====================
  function renderStudentLobby(players) {
    const heroBadge = $("studentBadgeDisplay");
    heroBadge.style.background = state.playerColor || "#4f46e5";
    heroBadge.innerHTML = `<span>${escapeHtml(state.playerAvatar || "⚡")}</span><span>${escapeHtml(
      state.playerName || ""
    )}</span>`;

    $("studentLobbyPin").textContent = state.pin;
    $("studentLobbyCount").textContent = String(players.length);

    $("studentClassmatesGrid").innerHTML = players
      .map(
        (p) => `
      <div class="student-pill ${p.connected ? "" : "offline"}">
        <span class="avatar-dot" style="background:${escapeHtml(p.color)}">${escapeHtml(p.avatar)}</span>
        <span>${escapeHtml(p.name)}</span>
      </div>
    `
      )
      .join("");
  }

  // ==================== QUIZ RENDERING ====================
  function renderQuestionStart(msg) {
    state.currentQuestion = msg;
    state.selectedOption = null;
    state.locked = false;

    showView("quiz");
    $("revealPanel").classList.add("hidden");
    $("answerLockedNotice").classList.add("hidden");
    $("studentPersonalBanner").classList.add("hidden");
    $("hostRevealActions").classList.add("hidden");
    $("soloRevealActions").classList.add("hidden");

    $("quizProgressBadge").textContent = `Q${msg.questionIndex + 1} / ${msg.totalQuestions}`;
    $("quizTopicBadge").textContent = msg.topic;
    $("questionText").textContent = msg.question;

    const snippetEl = $("questionSnippet");
    if (msg.codeSnippet) {
      snippetEl.querySelector("code").textContent = msg.codeSnippet;
      snippetEl.classList.remove("hidden");
    } else {
      snippetEl.classList.add("hidden");
    }

    if (state.mode === "host") {
      $("hostEndEarlyBtn").classList.remove("hidden");
      $("quizStatBadge").textContent = `${msg.answeredCount || 0} / ${msg.totalPlayers || 0} answered`;
    } else if (state.mode === "student") {
      $("hostEndEarlyBtn").classList.add("hidden");
      $("quizStatBadge").textContent = `${msg.answeredCount || 0} / ${msg.totalPlayers || 0} answered`;
    } else if (state.mode === "solo") {
      $("hostEndEarlyBtn").classList.add("hidden");
      $("quizStatBadge").textContent = `Score: ${state.solo.score}`;
    }

    const canClick = state.mode === "student" || state.mode === "solo";
    const grid = $("optionsGrid");
    grid.innerHTML = msg.options
      .map(
        (opt, i) => `
      <button
        type="button"
        class="option-btn opt-${i}"
        data-opt="${i}"
        ${canClick ? "" : "disabled"}
      >
        <span class="option-shape">${OPTION_KEYS[i]}</span>
        <span class="option-label">${escapeHtml(opt)}</span>
        ${canClick ? `<span class="option-kbd">${i + 1}</span>` : ""}
      </button>
    `
      )
      .join("");

    if (canClick) {
      grid.querySelectorAll(".option-btn").forEach((btn) => {
        btn.addEventListener("click", () => selectOption(Number(btn.dataset.opt)));
      });
    }

    startCountdown(msg.endsAt, msg.timeLimit);
  }

  function highlightSelectedOption(idx) {
    $("optionsGrid")
      .querySelectorAll(".option-btn")
      .forEach((btn, i) => {
        btn.disabled = true;
        btn.classList.toggle("selected", i === idx);
        btn.classList.toggle("dimmed", i !== idx);
      });
  }

  function selectOption(optionIndex) {
    if (state.locked) return;
    if (state.mode === "student") {
      state.locked = true;
      state.selectedOption = optionIndex;
      highlightSelectedOption(optionIndex);
      wsSend({ type: "submit_answer", optionIndex });
    } else if (state.mode === "solo") {
      handleSoloAnswer(optionIndex);
    }
  }

  function renderQuestionReveal(msg) {
    clearCountdown();
    $("hostEndEarlyBtn").classList.add("hidden");
    $("answerLockedNotice").classList.add("hidden");
    $("timerBarFill").style.width = "0%";
    $("timerText").textContent = "0s";

    // Mark options
    $("optionsGrid")
      .querySelectorAll(".option-btn")
      .forEach((btn, i) => {
        btn.disabled = true;
        btn.classList.remove("dimmed");
        if (i === msg.correctIndex) {
          btn.classList.add("is-correct");
        } else if (i !== state.selectedOption) {
          btn.classList.add("dimmed");
        }
      });

    // Student personal result banner
    const banner = $("studentPersonalBanner");
    if (msg.personal) {
      const p = msg.personal;
      banner.classList.remove("hidden", "correct", "wrong");
      if (p.isCorrect) {
        banner.classList.add("correct");
        const streakLabel = p.streak > 1 ? ` · 🔥 ${p.streak}x Streak` : "";
        banner.innerHTML = `
          <span>✓ Correct! +${p.pointsEarned} pts${streakLabel}</span>
          <span>Total: ${p.totalScore} pts (Rank #${p.rank})</span>
        `;
      } else {
        banner.classList.add("wrong");
        const reason = p.answered
          ? `Not quite — Correct answer was ${OPTION_KEYS[msg.correctIndex]}`
          : `Time's up! Correct answer was ${OPTION_KEYS[msg.correctIndex]}`;
        banner.innerHTML = `
          <span>✕ ${reason}</span>
          <span>Total: ${p.totalScore} pts (Rank #${p.rank})</span>
        `;
      }
    } else {
      banner.classList.add("hidden");
    }

    // Reveal panel
    $("revealPanel").classList.remove("hidden");
    $("revealExplanation").textContent = msg.explanation;

    const counts = msg.counts || [0, 0, 0, 0];
    const totalVotes = counts.reduce((a, b) => a + b, 0);
    const correctVotes = counts[msg.correctIndex] || 0;
    const pct = totalVotes > 0 ? Math.round((correctVotes / totalVotes) * 100) : 0;
    $("revealAccuracyPill").textContent =
      state.mode === "solo"
        ? `Correct Answer: ${OPTION_KEYS[msg.correctIndex]}`
        : `${correctVotes}/${totalVotes} correct (${pct}%)`;

    const maxCount = Math.max(1, ...counts);
    $("distributionBars").innerHTML = counts
      .map((c, i) => {
        const widthPct = Math.round((c / maxCount) * 100);
        const mark = i === msg.correctIndex ? " ✓" : "";
        return `
          <div class="dist-row">
            <span class="dist-key" style="background:${OPTION_COLORS[i]}">${OPTION_KEYS[i]}${mark}</span>
            <div class="dist-track">
              <div class="dist-fill" style="width:${widthPct}%; background:${OPTION_COLORS[i]}"></div>
            </div>
            <span class="dist-count">${c}</span>
          </div>
        `;
      })
      .join("");

    const lb = (msg.leaderboard || []).slice(0, 5);
    $("miniLeaderboard").innerHTML = lb.length
      ? lb
          .map(
            (p, idx) => `
          <div class="lb-row ${p.id === state.playerId ? "me" : ""}">
            <div class="lb-left">
              <span class="lb-rank">#${idx + 1}</span>
              <span>${escapeHtml(p.avatar || "⚡")}</span>
              <span class="lb-name">${escapeHtml(p.name)}</span>
            </div>
            <span class="lb-score">${p.score}</span>
          </div>
        `
          )
          .join("")
      : `<div class="muted-text">No scores recorded yet.</div>`;

    const isLast = msg.questionIndex + 1 >= msg.totalQuestions;
    if (state.mode === "host") {
      $("hostRevealActions").classList.remove("hidden");
      $("hostNextBtn").textContent = isLast ? "Show Final Podium 🏆" : "Next Question →";
    } else if (state.mode === "solo") {
      $("soloRevealActions").classList.remove("hidden");
      $("soloNextBtn").textContent = isLast ? "See Final Results 🏆" : "Next Question →";
    }
  }

  // ==================== FINAL PODIUM & RESULTS ====================
  function renderFinalResults(msg) {
    clearCountdown();
    showView("results");

    const leaderboard = msg.leaderboard || [];
    state.lastLeaderboard = leaderboard;
    state.lastQuestionStats = msg.questionStats || [];

    const personalCard = $("personalSummaryCard");
    if (state.mode === "student" || state.mode === "solo") {
      const rank = state.mode === "solo" ? 1 : msg.personalRank || 1;
      const score = state.mode === "solo" ? state.solo.score : msg.personalScore || 0;
      const correct = state.mode === "solo" ? state.solo.correctCount : msg.personalCorrect || 0;
      personalCard.classList.remove("hidden");
      personalCard.innerHTML = `
        <div class="summary-stat">
          <strong>#${rank}</strong>
          <span>Your Rank</span>
        </div>
        <div class="summary-stat">
          <strong>${score}</strong>
          <span>Total Points</span>
        </div>
        <div class="summary-stat">
          <strong>${correct} / ${msg.totalQuestions}</strong>
          <span>Accuracy</span>
        </div>
      `;
    } else {
      personalCard.classList.add("hidden");
    }

    $("resultsHeadline").textContent =
      state.mode === "solo" ? "Solo Practice Complete!" : "Final Class Standings";
    $("resultsSubline").textContent =
      state.mode === "solo"
        ? `You answered ${state.solo.correctCount} out of ${msg.totalQuestions} Prompt Engineering questions correctly.`
        : `${leaderboard.length} engineering ${leaderboard.length === 1 ? "student" : "students"} competed across ${msg.totalQuestions} questions.`;

    // Podium (order: 2nd, 1st, 3rd on desktop)
    const podium = $("podiumGrid");
    const top3 = leaderboard.slice(0, 3);
    if (!top3.length) {
      podium.innerHTML = "";
    } else {
      const displayOrder = [
        top3[1] ? { player: top3[1], place: 2, medal: "🥈" } : null,
        top3[0] ? { player: top3[0], place: 1, medal: "🏆" } : null,
        top3[2] ? { player: top3[2], place: 3, medal: "🥉" } : null
      ].filter(Boolean);

      podium.innerHTML = displayOrder
        .map(
          ({ player, place, medal }) => `
        <div class="podium-card place-${place}">
          <div class="podium-medal">${medal}</div>
          <div class="podium-name">${escapeHtml(player.avatar || "⚡")} ${escapeHtml(player.name)}</div>
          <div class="podium-score">${player.score} pts</div>
          <div class="podium-meta">${player.correctCount}/${msg.totalQuestions} correct</div>
        </div>
      `
        )
        .join("");
    }

    $("fullLeaderboardTable").innerHTML = leaderboard.length
      ? leaderboard
          .map(
            (p, i) => `
          <div class="lb-row ${p.id === state.playerId ? "me" : ""}">
            <div class="lb-left">
              <span class="lb-rank">#${i + 1}</span>
              <span>${escapeHtml(p.avatar || "⚡")}</span>
              <span class="lb-name">${escapeHtml(p.name)}</span>
            </div>
            <span class="lb-score">${p.score} pts · ${p.correctCount}/${msg.totalQuestions}</span>
          </div>
        `
          )
          .join("")
      : `<div class="muted-text">No participants.</div>`;

    $("questionBreakdownList").innerHTML = (msg.questionStats || [])
      .map((qs, idx) => {
        const total = qs.totalAnswered || 0;
        const acc = total > 0 ? Math.round((qs.correctPlayers / total) * 100) : 0;
        return `
          <div class="breakdown-item">
            <div class="breakdown-top">
              <span>Q${idx + 1}: ${escapeHtml(qs.topic)}</span>
              <span>${qs.correctPlayers}/${total} (${acc}%)</span>
            </div>
            <div class="breakdown-q">${escapeHtml(qs.question)}</div>
          </div>
        `;
      })
      .join("");

    // Host controls on results screen
    const isHost = state.mode === "host";
    $("exportCsvBtn").classList.toggle("hidden", !isHost);
    $("playAgainBtn").classList.toggle("hidden", !isHost);
  }

  function exportResultsCsv() {
    const rows = [["Rank", "Name", "Score", "Correct", "TotalResponseSeconds"]];
    state.lastLeaderboard.forEach((p, idx) => {
      rows.push([
        idx + 1,
        `"${String(p.name).replace(/"/g, '""')}"`,
        p.score,
        p.correctCount,
        (p.totalResponseMs / 1000).toFixed(2)
      ]);
    });
    const csv = rows.map((r) => r.join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `transformer-quiz-pin-${state.pin || "results"}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  // ==================== SOLO PRACTICE MODE ====================
  async function startSoloPractice() {
    try {
      let questions = null;
      try {
        const res = await fetch("./api/solo/questions");
        if (res.ok && (res.headers.get("content-type") || "").includes("application/json")) {
          const data = await res.json();
          questions = data.questions;
        }
      } catch {
        // Fallback to static questions.json for GitHub Pages
      }
      if (!questions) {
        const staticRes = await fetch("./questions.json");
        if (!staticRes.ok) throw new Error("Failed to load questions");
        questions = await staticRes.json();
      }
      state.mode = "solo";
      state.playerId = "solo-me";
      state.solo = {
        questions: questions || [],
        index: 0,
        score: 0,
        streak: 0,
        correctCount: 0,
        startedAt: 0,
        stats: []
      };
      updateTopbar();
      launchSoloQuestion(0);
    } catch {
      alert("Unable to load questions.");
    }
  }

  function launchSoloQuestion(idx) {
    const q = state.solo.questions[idx];
    if (!q) {
      renderFinalResults({
        totalQuestions: state.solo.questions.length,
        leaderboard: [
          {
            id: "solo-me",
            name: "You (Solo Practice)",
            avatar: "⚡",
            score: state.solo.score,
            correctCount: state.solo.correctCount,
            totalResponseMs: 0
          }
        ],
        questionStats: state.solo.stats
      });
      return;
    }

    state.solo.index = idx;
    state.solo.startedAt = Date.now();
    const endsAt = state.solo.startedAt + q.timeLimit * 1000;

    renderQuestionStart({
      questionIndex: idx,
      totalQuestions: state.solo.questions.length,
      topic: q.topic,
      question: q.question,
      codeSnippet: q.codeSnippet,
      options: q.options,
      timeLimit: q.timeLimit,
      endsAt
    });

    // Auto-reveal if solo timer runs out
    const watchTimer = setInterval(() => {
      if (state.mode !== "solo" || state.locked || state.solo.index !== idx) {
        clearInterval(watchTimer);
        return;
      }
      if (Date.now() >= endsAt) {
        clearInterval(watchTimer);
        handleSoloAnswer(null);
      }
    }, 200);
  }

  function handleSoloAnswer(optionIndex) {
    if (state.locked) return;
    state.locked = true;
    state.selectedOption = optionIndex;

    const q = state.solo.questions[state.solo.index];
    const totalMs = q.timeLimit * 1000;
    const elapsedMs = Math.min(totalMs, Date.now() - state.solo.startedAt);
    const remainingMs = Math.max(0, totalMs - elapsedMs);
    const answered = optionIndex !== null && optionIndex !== undefined;
    const isCorrect = answered && optionIndex === q.correctIndex;

    let pointsEarned = 0;
    if (isCorrect) {
      state.solo.streak += 1;
      state.solo.correctCount += 1;
      const speed = 600 + Math.round(400 * (remainingMs / totalMs));
      const bonus = Math.min(state.solo.streak - 1, 5) * 50;
      pointsEarned = speed + bonus;
      state.solo.score += pointsEarned;
    } else {
      state.solo.streak = 0;
    }

    const counts = [0, 0, 0, 0];
    if (answered) counts[optionIndex] = 1;

    state.solo.stats[state.solo.index] = {
      id: q.id,
      topic: q.topic,
      question: q.question,
      correctIndex: q.correctIndex,
      counts,
      totalAnswered: answered ? 1 : 0,
      correctPlayers: isCorrect ? 1 : 0
    };

    updateTopbar();
    $("quizStatBadge").textContent = `Score: ${state.solo.score}`;

    renderQuestionReveal({
      questionIndex: state.solo.index,
      totalQuestions: state.solo.questions.length,
      correctIndex: q.correctIndex,
      explanation: q.explanation,
      counts,
      leaderboard: [
        {
          id: "solo-me",
          name: "You",
          avatar: "⚡",
          score: state.solo.score
        }
      ],
      personal: {
        answered,
        selectedOption: optionIndex,
        isCorrect,
        pointsEarned,
        totalScore: state.solo.score,
        streak: state.solo.streak,
        rank: 1
      }
    });
  }

  // ==================== NAVIGATION & EVENTS ====================
  function resetToHome() {
    clearCountdown();
    if (state.ws) {
      state.ws.close();
      state.ws = null;
    }
    cleanupPeer();
    state.mode = "landing";
    state.pin = null;
    state.hostSecret = null;
    state.currentQuestion = null;
    state.locked = false;
    state.selectedOption = null;
    showJoinError("");
    $("joinSubmitBtn").disabled = false;
    updateTopbar();
    showView("landing");
    loadServerInfo();
  }

  $("joinForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    showJoinError("");
    const pin = $("pinInput").value.trim();
    const name = $("nameInput").value.trim();

    if (!/^\d{6}$/.test(pin)) {
      showJoinError("Please enter a valid 6-digit Game PIN.");
      return;
    }
    if (!name) {
      showJoinError("Please enter your name so your instructor & classmates can see you.");
      return;
    }

    $("joinSubmitBtn").disabled = true;
    state.mode = "student";

    // Reuse saved playerId only if rejoining same pin+name
    let savedPlayerId = null;
    try {
      const saved = JSON.parse(sessionStorage.getItem("aq_student") || "null");
      if (saved && saved.pin === pin && saved.name.toLowerCase() === name.toLowerCase()) {
        savedPlayerId = saved.playerId;
      }
    } catch {
      savedPlayerId = null;
    }

    if (!state.backendMode) {
      await loadServerInfo();
    }

    if (state.backendMode === "peer") {
      joinPeerRoom(pin, name, savedPlayerId);
      return;
    }

    openWebSocket(() => {
      wsSend({ type: "student_join", pin, name, playerId: savedPlayerId });
    });
  });

  $("hostCreateBtn").addEventListener("click", createHostRoom);
  $("soloStartBtn").addEventListener("click", startSoloPractice);

  $("copyJoinLinkBtn").addEventListener("click", async () => {
    const url = `${getBaseUrl()}?pin=${state.pin}`;
    try {
      await navigator.clipboard.writeText(url);
      $("copyJoinLinkBtn").textContent = "Copied!";
      setTimeout(() => {
        $("copyJoinLinkBtn").textContent = "Copy Join Link";
      }, 1500);
    } catch {
      prompt("Copy this Join Link:", url);
    }
  });

  $("hostStartQuizBtn").addEventListener("click", () => {
    wsSend({ type: "start_quiz" });
  });

  $("hostEndEarlyBtn").addEventListener("click", () => {
    wsSend({ type: "end_question" });
  });

  $("hostNextBtn").addEventListener("click", () => {
    wsSend({ type: "next_question" });
  });

  $("soloNextBtn").addEventListener("click", () => {
    launchSoloQuestion(state.solo.index + 1);
  });

  $("playAgainBtn").addEventListener("click", () => {
    wsSend({ type: "play_again" });
  });

  $("exportCsvBtn").addEventListener("click", exportResultsCsv);
  $("resultsHomeBtn").addEventListener("click", resetToHome);
  $("leaveSessionBtn").addEventListener("click", resetToHome);
  $("brandBtn").addEventListener("click", resetToHome);

  // Keyboard shortcuts 1-4 during questions
  window.addEventListener("keydown", (e) => {
    if (!views.quiz.classList.contains("active") || state.locked) return;
    if (state.mode !== "student" && state.mode !== "solo") return;
    const idx = ["1", "2", "3", "4"].indexOf(e.key);
    if (idx !== -1) {
      selectOption(idx);
    }
  });

  // Init on page load
  const params = new URLSearchParams(location.search);
  const urlPin = params.get("pin");
  if (urlPin && /^\d{6}$/.test(urlPin.trim())) {
    $("pinInput").value = urlPin.trim();
    $("nameInput").focus();
  }

  loadServerInfo();
  setInterval(() => {
    if (state.mode === "landing") {
      loadServerInfo();
    }
  }, 4000);
})();
