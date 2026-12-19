(() => {
  const OPTION_KEYS = ["A", "B", "C", "D"];
  const OPTION_COLORS = ["#4f46e5", "#059669", "#d97706", "#e11d48"];

  const state = {
    mode: "landing", // 'landing' | 'host' | 'student' | 'solo'
    ws: null,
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

  // ==================== LANDING & DISCOVERY ====================
  async function loadServerInfo() {
    try {
      const res = await fetch("./api/info");
      if (!res.ok) return;
      const contentType = res.headers.get("content-type") || "";
      if (!contentType.includes("application/json")) return;
      const info = await res.json();
      state.serverInfo = info;
      renderActiveRooms(info.activeRooms || []);
    } catch {
      // Ignore transient poll errors or static hosting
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
    if (state.ws && state.ws.readyState === 1) {
      state.ws.send(JSON.stringify(payload));
    }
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
    try {
      const res = await fetch("./api/rooms", { method: "POST" });
      if (!res.ok) throw new Error("No backend");
      const data = await res.json();
      state.mode = "host";
      state.pin = data.pin;
      state.hostSecret = data.hostSecret;
      openWebSocket(() => {
        wsSend({ type: "host_connect", pin: data.pin, hostSecret: data.hostSecret });
      });
    } catch {
      alert("Live multiplayer rooms require running the Node.js server (`npm start` or Render/Railway). You can use Solo Practice Mode directly on static hosting!");
    }
  }

  function renderHostLobby(players) {
    $("hostPinDisplay").textContent = `${state.pin.slice(0, 3)} ${state.pin.slice(3)}`;
    const joinUrl = `${location.origin}/?pin=${state.pin}`;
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

  $("joinForm").addEventListener("submit", (e) => {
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

    openWebSocket(() => {
      wsSend({ type: "student_join", pin, name, playerId: savedPlayerId });
    });
  });

  $("hostCreateBtn").addEventListener("click", createHostRoom);
  $("soloStartBtn").addEventListener("click", startSoloPractice);

  $("copyJoinLinkBtn").addEventListener("click", async () => {
    const url = `${location.origin}/?pin=${state.pin}`;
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
