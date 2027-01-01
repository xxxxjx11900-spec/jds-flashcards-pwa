(function () {
  "use strict";
  const DATA = window.JDS_DATA;
  const STORAGE_KEY = "jds_26fall_progress_v1";
  const WRONG_REQUIRED_PASSES = 3;

  const defaultProgress = () => ({
    qState: {},          // id -> "ok" | "fuzzy" | "wrong"
    wrongBook: {},       // id -> { passCount: 0..2, required: 3, wrongCount: 1+, addedAt, lastWrongAt, lastPassAt }
    wrongGraduated: {},  // id -> { graduatedAt, totalWrongCount }
    fcState: {},         // id -> "ok" | "wrong"
    lastStudy: null,     // { deck, title, round, qid, qPreview, chLabel, idx, total, ch, onlyA, strategy, queueIds, updatedAt }
    deckCursors: {},     // deckId -> same snapshot as lastStudy
    deckRounds: {},      // deckId -> current round number (1, 2, 3...)
    lastWrongBook: null, // { qid, qPreview, chLabel, idx, total, round, filter, queueIds, updatedAt }
    wbRound: 1,          // current round number in independent Wrong Book system
    lastFlashcard: null, // { id, qPreview, chLabel, cat, ch, unmasteredOnly, shuffled, idx, total, updatedAt }
    todayDate: todayStr(),
    todayCount: 0,
    strategy: "second_half", // "balanced" | "second_half" | "high_risk"
    chapterFilter: "all",
    onlyWrong: false,
    onlyA: false,
    autoNext: false,
  });

  function todayStr() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  function normalizeProgress(rawObj) {
    const parsed = Object.assign(defaultProgress(), rawObj || {});
    parsed.qState = parsed.qState && typeof parsed.qState === "object" ? parsed.qState : {};
    parsed.wrongBook = parsed.wrongBook && typeof parsed.wrongBook === "object" ? parsed.wrongBook : {};
    parsed.wrongGraduated = parsed.wrongGraduated && typeof parsed.wrongGraduated === "object" ? parsed.wrongGraduated : {};
    parsed.fcState = parsed.fcState && typeof parsed.fcState === "object" ? parsed.fcState : {};
    parsed.deckCursors = parsed.deckCursors && typeof parsed.deckCursors === "object" ? parsed.deckCursors : {};
    parsed.deckRounds = parsed.deckRounds && typeof parsed.deckRounds === "object" ? parsed.deckRounds : {};
    parsed.wbRound = Math.max(1, Number(parsed.wbRound) || 1);

    // Migrate & reconcile qState <-> wrongBook
    for (const [qid, st] of Object.entries(parsed.qState)) {
      if (st === "wrong" && !parsed.wrongBook[qid]) {
        parsed.wrongBook[qid] = {
          passCount: 0,
          required: WRONG_REQUIRED_PASSES,
          wrongCount: 1,
          addedAt: Date.now(),
        };
      }
    }
    for (const [qid, wb] of Object.entries(parsed.wrongBook)) {
      const req = (wb && wb.required) || WRONG_REQUIRED_PASSES;
      const pass = (wb && Number(wb.passCount)) || 0;
      if (pass >= req) {
        delete parsed.wrongBook[qid];
        parsed.wrongGraduated[qid] = parsed.wrongGraduated[qid] || { graduatedAt: Date.now(), totalWrongCount: (wb && wb.wrongCount) || 1 };
        parsed.qState[qid] = "ok";
      } else {
        parsed.wrongBook[qid] = Object.assign({ passCount: 0, required: WRONG_REQUIRED_PASSES, wrongCount: 1, addedAt: Date.now() }, wb, { passCount: pass, required: req });
        parsed.qState[qid] = "wrong";
      }
    }
    // Remove legacy wrong_book cursor from normal deckCursors
    if (parsed.deckCursors.wrong_book) delete parsed.deckCursors.wrong_book;
    if (parsed.lastStudy && parsed.lastStudy.deck === "wrong_book") parsed.lastStudy = null;

    if (parsed.todayDate !== todayStr()) {
      parsed.todayDate = todayStr();
      parsed.todayCount = 0;
    }
    return parsed;
  }

  function loadProgress() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultProgress();
      return normalizeProgress(JSON.parse(raw));
    } catch {
      return defaultProgress();
    }
  }

  function updateNavWrongBadge() {
    const badge = document.querySelector("#nav-wb-badge");
    if (!badge) return;
    const cnt = Object.keys(state.prog.wrongBook || {}).filter((id) => isInWrongBook(id)).length;
    badge.textContent = String(cnt);
    badge.classList.toggle("hidden", cnt === 0);
  }

  function saveProgress() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state.prog));
    } catch {}
    updateNavWrongBadge();
  }

  const state = {
    view: "home",
    prog: loadProgress(),
    // Flashcards
    fcCat: "all",
    fcCh: "all",
    fcUnmasteredOnly: false,
    fcShuffled: false,
    fcOrder: DATA.flashcards.map((c) => c.id),
    fcIdx: 0,
    fcFlipped: false,
    fcPendingResume: null,
    // System 1: Normal Study (with correction gate & per-round shuffling)
    studyDeck: "smart",
    studyTitle: "智能冲刺",
    studyRound: 1,
    studyQueue: [],
    studyIdx: 0,
    studyRoundComplete: false,
    studyAnswered: {}, // qid -> { submitted, vals, okFlags, ok, revealed, hint, needCorrection, correcting, correctedOnce, choice }
    // System 2: Independent Wrong-Book System (3 passes to release, shuffled every round)
    wbMode: "list",    // "list" | "drill"
    wbFilter: "all",   // "all" | "0" | "1" | "2" | "graduated"
    wbQueue: [],
    wbIdx: 0,
    wbAnswered: {},    // qid -> { submitted, vals, okFlags, ok, revealed, hint, choice, wbResult }
    // Mock exam
    mockActive: null,
    // Cheat sheet
    cheatTab: "errata",
  };

  // ===== SHUFFLE, WRONG-BOOK & CHECKPOINT HELPERS =====
  function shuffleArray(items, prevIds = null) {
    const arr = items.slice();
    if (arr.length <= 1) return arr;
    const isSame = (cand) => {
      if (!Array.isArray(prevIds) || !prevIds.length) return false;
      const candIds = cand.map((x) => x.id);
      if (candIds.length === prevIds.length && candIds.every((id, i) => id === prevIds[i])) return true;
      if (candIds.length > 1 && candIds[0] === prevIds[0]) return true;
      return false;
    };
    for (let attempt = 0; attempt < 6; attempt++) {
      for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
      }
      if (!isSame(arr)) break;
    }
    if (isSame(arr) && arr.length > 1) {
      [arr[0], arr[arr.length - 1]] = [arr[arr.length - 1], arr[0]];
    }
    return arr;
  }

  function getWrongEntry(qid) {
    const wb = state.prog.wrongBook && state.prog.wrongBook[qid];
    if (!wb) return null;
    const req = wb.required || WRONG_REQUIRED_PASSES;
    return wb.passCount < req ? wb : null;
  }

  function isInWrongBook(qid) {
    return Boolean(getWrongEntry(qid));
  }

  function getActiveWrongQuestions() {
    return DATA.questions.filter((q) => isInWrongBook(q.id));
  }

  function addToWrongBook(qid) {
    if (!state.prog.wrongBook) state.prog.wrongBook = {};
    const existing = getWrongEntry(qid);
    let isNew = false;
    if (existing) {
      existing.wrongCount = (existing.wrongCount || 1) + 1;
      existing.lastWrongAt = Date.now();
    } else {
      isNew = true;
      if (state.prog.wrongGraduated && state.prog.wrongGraduated[qid]) {
        delete state.prog.wrongGraduated[qid];
      }
      state.prog.wrongBook[qid] = {
        passCount: 0,
        required: WRONG_REQUIRED_PASSES,
        wrongCount: 1,
        addedAt: Date.now(),
        lastWrongAt: Date.now(),
      };
    }
    state.prog.qState[qid] = "wrong";
    saveProgress();
    return { entry: state.prog.wrongBook[qid], isNew };
  }

  // ONLY called inside the independent Wrong-Book System!
  function recordWrongBookPass(qid) {
    const wb = getWrongEntry(qid);
    if (!wb) {
      state.prog.qState[qid] = "ok";
      saveProgress();
      return { released: true, passCount: WRONG_REQUIRED_PASSES, required: WRONG_REQUIRED_PASSES };
    }
    const req = wb.required || WRONG_REQUIRED_PASSES;
    wb.passCount = (wb.passCount || 0) + 1;
    wb.lastPassAt = Date.now();
    if (wb.passCount >= req) {
      const totalWrongCount = wb.wrongCount || 1;
      delete state.prog.wrongBook[qid];
      if (!state.prog.wrongGraduated) state.prog.wrongGraduated = {};
      state.prog.wrongGraduated[qid] = { graduatedAt: Date.now(), totalWrongCount };
      state.prog.qState[qid] = "ok";
      saveProgress();
      return { released: true, passCount: req, required: req };
    }
    state.prog.qState[qid] = "wrong";
    saveProgress();
    return { released: false, passCount: wb.passCount, required: req };
  }

  function getDeckTitle(deck) {
    if (deck === "smart") {
      const stratLabels = { balanced: "智能冲刺·均衡", second_half: "智能冲刺·4–7章", high_risk: "智能冲刺·高危平替" };
      return stratLabels[state.prog.strategy] || "智能冲刺";
    }
    const deckMeta = DATA.meta.decks.find((d) => d.id === deck);
    return deckMeta ? deckMeta.title : "刷题";
  }

  function saveStudyCheckpoint() {
    const q = state.studyQueue[state.studyIdx];
    if (!q || state.studyRoundComplete) return;
    const snap = {
      deck: state.studyDeck,
      title: state.studyTitle,
      round: state.studyRound || 1,
      qid: q.id,
      qPreview: q.q.replace(/\s+/g, " ").slice(0, 26),
      chLabel: q.chLabel,
      idx: state.studyIdx,
      total: state.studyQueue.length,
      ch: state.prog.chapterFilter,
      onlyA: Boolean(state.prog.onlyA),
      strategy: state.prog.strategy,
      queueIds: state.studyQueue.map((x) => x.id),
      updatedAt: Date.now(),
    };
    state.prog.lastStudy = snap;
    if (!state.prog.deckCursors) state.prog.deckCursors = {};
    state.prog.deckCursors[state.studyDeck] = snap;
    saveProgress();
  }

  function saveWrongBookCheckpoint() {
    const q = state.wbQueue[state.wbIdx];
    if (!q) return;
    state.prog.lastWrongBook = {
      qid: q.id,
      qPreview: q.q.replace(/\s+/g, " ").slice(0, 26),
      chLabel: q.chLabel,
      idx: state.wbIdx,
      total: state.wbQueue.length,
      round: state.prog.wbRound || 1,
      filter: state.wbFilter,
      queueIds: state.wbQueue.map((x) => x.id),
      updatedAt: Date.now(),
    };
    saveProgress();
  }

  function saveFlashcardCheckpoint(card, total) {
    if (!card) return;
    state.fcPendingResume = null;
    state.prog.lastFlashcard = {
      id: card.id,
      qPreview: card.q.replace(/\s+/g, " ").slice(0, 24),
      chLabel: card.chLabel,
      cat: state.fcCat,
      ch: state.fcCh,
      unmasteredOnly: Boolean(state.fcUnmasteredOnly),
      shuffled: Boolean(state.fcShuffled),
      idx: state.fcIdx,
      total: total,
      updatedAt: Date.now(),
    };
    saveProgress();
  }

  function fmtAgo(ts) {
    if (!ts) return "";
    const diff = Math.max(0, Math.floor((Date.now() - ts) / 60000));
    if (diff < 1) return "刚刚";
    if (diff < 60) return `${diff}分钟前`;
    const h = Math.floor(diff / 60);
    if (h < 24) return `${h}小时前`;
    return `${Math.floor(h / 24)}天前`;
  }

  function checkQueueAllMastered() {
    if (!state.studyQueue.length) return false;
    const allOk = state.studyQueue.every((x) => state.prog.qState[x.id] === "ok" && !isInWrongBook(x.id));
    if (allOk) {
      showToast(`🎉 恭喜！「${state.studyTitle}」整套题已全部掌握！`);
    }
    return allOk;
  }

  // ===== UTILITIES =====
  function $(sel) { return document.querySelector(sel); }
  function $$(sel) { return Array.from(document.querySelectorAll(sel)); }

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $("#toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 1700);
  }

  function bumpToday() {
    if (state.prog.todayDate !== todayStr()) {
      state.prog.todayDate = todayStr();
      state.prog.todayCount = 0;
    }
    state.prog.todayCount += 1;
    saveProgress();
  }

  function normalizeAns(s) {
    return String(s || "")
      .trim()
      .toLowerCase()
      .replace(/[\s\u3000《》<>「」『』“”"‘’'（）()【】\[\]、，,。\.：:；;—\-]/g, "")
      .replace(/①/g, "1").replace(/②/g, "2").replace(/③/g, "3").replace(/④/g, "4").replace(/⑤/g, "5");
  }

  function checkBlank(userRaw, target, aliasesMap) {
    const u = normalizeAns(userRaw);
    if (!u) return false;
    const t = normalizeAns(target);
    if (u === t) return true;
    const alts = (aliasesMap && aliasesMap[target]) || [];
    for (const a of alts) {
      if (u === normalizeAns(a)) return true;
    }
    // Common safe equivalences
    if (t.endsWith("条约") && u + "条约" === t) return true;
    if (t.endsWith("起义") && u + "起义" === t) return true;
    if (t.endsWith("运动") && u + "运动" === t) return true;
    if (t.endsWith("战争") && u + "战争" === t) return true;
    if (t.endsWith("之战") && u + "之战" === t) return true;
    if (t.endsWith("银行") && u + "银行" === t) return true;
    if (t.endsWith("铁路") && u + "铁路" === t) return true;
    if (t === "奕䜣" && u === "奕訢") return true;
    if (t === "奕訢" && u === "奕䜣") return true;
    if (t === "陆徵祥" && u === "陆征祥") return true;
    if (t === "陆征祥" && u === "陆徵祥") return true;
    return false;
  }

  function updateCountdown() {
    const target = new Date(DATA.meta.examDate);
    const now = new Date();
    const diffDays = Math.max(0, Math.ceil((target - now) / (1000 * 60 * 60 * 24)));
    $("#countdown-text").textContent = diffDays === 0 ? "今天 1.6 开考加油！" : `距 ${DATA.meta.examLabel} 剩 ${diffDays} 天`;
  }

  function countStats() {
    const qTotal = DATA.questions.length;
    const fcTotal = DATA.flashcards.length;
    let qDone = 0, qWrong = 0;
    for (const q of DATA.questions) {
      if (isInWrongBook(q.id)) {
        qWrong++;
      } else if (state.prog.qState[q.id] === "ok") {
        qDone++;
      }
    }
    let fcDone = 0, fcWrong = 0;
    for (const c of DATA.flashcards) {
      const st = state.prog.fcState[c.id];
      if (st === "ok") fcDone++;
      else if (st === "wrong") fcWrong++;
    }
    const pct = (((qDone + fcDone) / (qTotal + fcTotal)) * 100).toFixed(1);
    return { qTotal, qDone, qWrong, fcTotal, fcDone, fcWrong, pct, totalWrong: qWrong + fcWrong };
  }

  // ===== NAVIGATION =====
  function switchView(v) {
    state.view = v;
    $$(".nav-tab").forEach((b) => b.classList.toggle("active", b.dataset.view === v));
    $$(".view").forEach((el) => el.classList.toggle("active", el.id === `view-${v}`));
    updateNavWrongBadge();
    if (v === "home") renderHome();
    else if (v === "flashcards") renderFlashcards();
    else if (v === "study") {
      if (!state.studyQueue.length) {
        if (state.prog.lastStudy) {
          openResumeModal(state.prog.lastStudy, () => startStudyFresh("smart", null, true), "🔀 打乱顺序，开启新一轮智能冲刺");
          state.view = "home";
          $$(".nav-tab").forEach((b) => b.classList.toggle("active", b.dataset.view === "home"));
          $$(".view").forEach((el) => el.classList.toggle("active", el.id === "view-home"));
          renderHome();
          return;
        }
        startStudyFresh("smart");
      } else {
        renderStudy();
      }
    } else if (v === "wrongbook") {
      renderWrongBook();
    } else if (v === "mock") renderMock();
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  function openResumeModal(snap, onFresh, freshLabel = "🔀 重新打乱顺序，开启新一轮") {
    const titleEl = $("#resume-modal-title");
    const bodyEl = $("#resume-modal-body");
    const qObj = DATA.questions.find((x) => x.id === snap.qid);
    const preview = qObj ? qObj.q.replace(/\s+/g, " ").slice(0, 42) : (snap.qPreview || "");
    const roundTxt = snap.round ? `第${snap.round}轮 · ` : "";
    const posText = `${roundTxt}第 ${(snap.idx || 0) + 1} / ${snap.total || "?"} 题`;
    const ago = fmtAgo(snap.updatedAt);

    titleEl.textContent = `🔖 继续「${snap.title || getDeckTitle(snap.deck)}」？`;
    bodyEl.innerHTML = `
      <div class="resume-snapshot">
        <div><strong>上次做到：</strong>${esc(posText)} · <span class="badge badge-soft">${esc(snap.chLabel || "")}</span> <span class="fc-id">#${esc(snap.qid)}</span> ${ago ? `<span style="color:var(--muted);font-size:12px;">(${ago})</span>` : ""}</div>
        <div class="resume-snapshot-q">“${esc(preview)}${preview.length >= 42 ? "…" : ""}”</div>
      </div>
      <div class="resume-modal-btns">
        <button class="btn btn-primary" id="btn-resume-continue" type="button">▶ 按上次进度继续（从第 ${(snap.idx || 0) + 1}/${snap.total || "?"} 题接着做）</button>
        <button class="btn btn-soft" id="btn-resume-fresh" type="button">${esc(freshLabel)}</button>
      </div>
    `;
    openModal("modal-resume");
    $("#btn-resume-continue").onclick = () => {
      closeModal("modal-resume");
      resumeFromSnapshot(snap);
    };
    $("#btn-resume-fresh").onclick = () => {
      closeModal("modal-resume");
      onFresh();
    };
  }

  function openDeckWithResumePrompt(deck) {
    const cur = state.prog.deckCursors && state.prog.deckCursors[deck];
    const hasValidCur = cur && cur.qid && DATA.questions.some((q) => q.id === cur.qid);
    if (hasValidCur) {
      const nextRound = (cur.round || 1) + 1;
      openResumeModal(cur, () => startStudyFresh(deck, null, true), `🔀 打乱题目顺序，开启第 ${nextRound} 轮`);
    } else {
      startStudyFresh(deck, null, false);
    }
  }

  function resumeFromSnapshot(snap) {
    if (!snap || !snap.deck) { startStudyFresh("smart"); return; }
    state.studyDeck = snap.deck;
    state.studyTitle = snap.title || getDeckTitle(snap.deck);
    state.studyRound = snap.round || (state.prog.deckRounds && state.prog.deckRounds[snap.deck]) || 1;
    state.studyRoundComplete = false;
    if (snap.ch !== undefined) state.prog.chapterFilter = snap.ch;
    state.prog.onlyA = Boolean(snap.onlyA);
    if (snap.strategy) state.prog.strategy = snap.strategy;

    const qById = new Map(DATA.questions.map((q) => [q.id, q]));
    let queue = [];
    if (Array.isArray(snap.queueIds) && snap.queueIds.length) {
      queue = snap.queueIds.map((id) => qById.get(id)).filter(Boolean);
    }
    if (!queue.length) {
      queue = buildStudyQueue(snap.deck);
    }
    let idx = queue.findIndex((q) => q.id === snap.qid);
    if (idx < 0) idx = Math.min(snap.idx || 0, Math.max(0, queue.length - 1));
    state.studyQueue = queue;
    state.studyIdx = idx;
    state.studyAnswered = {};
    saveProgress();
    switchView("study");
    if (queue.length) {
      showToast(`🔖 已按上次进度继续：第${state.studyRound}轮 · 第 ${idx + 1}/${queue.length} 题`);
    }
  }

  // ===== VIEW 1: HOME =====
  function renderHome() {
    const st = countStats();
    const chVal = state.prog.chapterFilter;
    const onlyA = state.prog.onlyA;

    const filterCount = (deckId) => {
      const pool = DATA.questions.filter((q) => {
        if (q.type !== deckId) return false;
        if (chVal !== "all" && String(q.ch) !== String(chVal)) return false;
        if (onlyA && q.level === "B") return false;
        return true;
      });
      const wrong = pool.filter((q) => isInWrongBook(q.id)).length;
      const done = pool.filter((q) => state.prog.qState[q.id] === "ok" && !isInWrongBook(q.id)).length;
      const mastered = pool.length > 0 && done === pool.length && wrong === 0;
      return { total: pool.length, done, wrong, mastered, pct: pool.length ? Math.round((done / pool.length) * 100) : 0 };
    };

    const chOptions = [`<option value="all">全书 导论–第7章 (${DATA.questions.length}题)</option>`];
    for (let c = 0; c <= 7; c++) {
      const cnt = DATA.questions.filter((q) => q.ch === c).length;
      chOptions.push(`<option value="${c}" ${String(chVal) === String(c) ? "selected" : ""}>${DATA.meta.chapters[c]} (${cnt}题)</option>`);
    }

    const deckHtml = DATA.meta.decks.map((d) => {
      const m = filterCount(d.id);
      const cur = state.prog.deckCursors && state.prog.deckCursors[d.id];
      const curChip = cur ? `<span class="cursor-tag">至第${(cur.idx || 0) + 1}题</span>` : "";
      return `
        <button class="deck-tile ${m.mastered ? "deck-mastered" : (d.highlight ? "highlight" : "")}" data-deck="${d.id}" type="button">
          <div class="deck-tile-top">
            <span class="deck-title">${esc(d.title)}</span>
            ${m.mastered ? `<span class="badge badge-ok">✓ 已掌握</span>` : `<span class="deck-badge">${esc(d.badge)}</span>`}
          </div>
          <div class="deck-desc">${esc(d.desc)}</div>
          <div class="thin-bar"><div class="thin-bar-fill" style="width:${m.pct}%"></div></div>
          <div class="deck-meta">
            <span>${m.done}/${m.total} ${curChip}</span>
            ${m.mastered ? `<span class="mastered-tag">✓ 掌握</span>` : (m.wrong > 0 ? `<span class="wrong-tag">错 ${m.wrong}</span>` : `<span>${m.pct}%</span>`)}
          </div>
        </button>`;
    }).join("");

    const lastS = state.prog.lastStudy;
    const lastFc = state.prog.lastFlashcard;
    const lastWb = state.prog.lastWrongBook;
    const activeWrongCnt = st.qWrong;
    let resumeCardHtml = "";
    if (lastS && lastS.qid) {
      const ago = fmtAgo(lastS.updatedAt);
      const rTxt = lastS.round ? `第${lastS.round}轮 · ` : "";
      resumeCardHtml = `
        <div class="resume-card">
          <div class="resume-info">
            <div class="resume-title">
              <span>🔖 上次做到：${esc(lastS.title || getDeckTitle(lastS.deck))} · ${rTxt}第 ${(lastS.idx || 0) + 1}/${lastS.total || "?"} 题</span>
              ${ago ? `<span class="badge badge-soft">${ago}</span>` : ""}
            </div>
            <div class="resume-sub">#${esc(lastS.qid)} · ${esc(lastS.chLabel || "")} · ${esc(lastS.qPreview || "")}</div>
          </div>
          <div class="resume-actions">
            <button class="btn btn-primary" id="btn-home-resume" type="button">▶ 按上次进度继续</button>
            ${activeWrongCnt > 0 && lastWb ? `<button class="btn btn-danger-soft" id="btn-home-resume-wb" type="button">📕 继续错题本 (${activeWrongCnt})</button>` : ""}
            ${lastFc && lastFc.id ? `<button class="btn btn-soft" id="btn-home-resume-fc" type="button">🃏 继续翻卡</button>` : ""}
          </div>
        </div>
      `;
    } else if (lastFc && lastFc.id) {
      resumeCardHtml = `
        <div class="resume-card">
          <div class="resume-info">
            <div class="resume-title">🃏 上次翻卡：第 ${(lastFc.idx || 0) + 1}/${lastFc.total || "?"} 张（#${esc(lastFc.id)}）</div>
            <div class="resume-sub">${esc(lastFc.chLabel || "")} · ${esc(lastFc.qPreview || "")}</div>
          </div>
          <div class="resume-actions">
            <button class="btn btn-primary" id="btn-home-resume-fc" type="button">▶ 按上次进度继续翻卡</button>
          </div>
        </div>
      `;
    }

    $("#view-home").innerHTML = `
      <div class="hero-card">
        <div class="hero-top">
          <div class="hero-pct-wrap">
            <span class="hero-pct">${st.pct}%</span>
            <span class="hero-label">全书客观题冲刺进度</span>
          </div>
          <div class="hero-pills">
            <span class="hero-pill">今 ${state.prog.todayCount}</span>
            <button class="hero-pill clickable" id="btn-hero-wrong" type="button">📕 错题本 ${st.qWrong}</button>
          </div>
        </div>
        <div class="hero-bar"><div class="hero-bar-fill" style="width:${st.pct}%"></div></div>
        <div class="hero-bottom">
          <span class="hero-stats">刷题 ${st.qDone}/${st.qTotal} · 翻卡 ${st.fcDone}/${st.fcTotal}</span>
          <button class="hero-cta" id="btn-smart-start" type="button">${lastS ? "▶ 智能冲刺 / 续刷" : "▶ 智能开刷"}</button>
        </div>
      </div>

      ${resumeCardHtml}

      <div class="strategy-bar">
        <button class="strategy-btn ${state.prog.strategy === "balanced" ? "active" : ""}" data-strat="balanced" type="button">⚖️ 全书均衡</button>
        <button class="strategy-btn ${state.prog.strategy === "second_half" ? "active" : ""}" data-strat="second_half" type="button">⚡ 4–7章冲刺</button>
        <button class="strategy-btn ${state.prog.strategy === "high_risk" ? "active" : ""}" data-strat="high_risk" type="button">🎯 高危平替</button>
      </div>

      <div class="deck-grid">${deckHtml}</div>

      <div class="filter-card">
        <select class="select-input" id="home-ch-select">${chOptions.join("")}</select>
        <label class="check-label"><input type="checkbox" id="home-only-a" ${state.prog.onlyA ? "checked" : ""} /> 仅★A级</label>
        <button class="btn btn-danger-soft" id="home-open-wb" type="button" style="padding:6px 12px;font-size:13px;">📕 错题本 (${st.qWrong})</button>
      </div>

      <div class="home-tip">
        <span><strong>双系统规则：</strong>普通刷题写错自动加入 <strong>📕 错题本</strong> 且须当场写对 1 遍才解锁下一题；在独立 <strong>📕 错题</strong> 系统中每题反复写对 <strong>满 3 遍</strong> 才会移出并显示「✓ 已掌握」。每轮顺序自动随机打乱！</span>
      </div>
    `;

    const resumeBtn = $("#btn-home-resume");
    if (resumeBtn) resumeBtn.onclick = () => resumeFromSnapshot(state.prog.lastStudy);
    const resumeWbBtn = $("#btn-home-resume-wb");
    if (resumeWbBtn) resumeWbBtn.onclick = () => resumeWrongBook();
    const resumeFcBtn = $("#btn-home-resume-fc");
    if (resumeFcBtn) resumeFcBtn.onclick = () => resumeFlashcardFromSaved(state.prog.lastFlashcard);

    $("#btn-smart-start").onclick = () => openDeckWithResumePrompt("smart");
    $("#btn-hero-wrong").onclick = () => { state.wbMode = "list"; switchView("wrongbook"); };
    $("#home-open-wb").onclick = () => { state.wbMode = "list"; switchView("wrongbook"); };
    $$(".strategy-btn").forEach((b) => {
      b.onclick = () => {
        state.prog.strategy = b.dataset.strat;
        saveProgress();
        renderHome();
        const names = { balanced: "全书均衡模式", second_half: "优先刷第4–7章（占60%空！）", high_risk: "专攻高危平替/地理/融合题" };
        showToast("已切换：" + names[state.prog.strategy]);
      };
    });
    $$(".deck-tile").forEach((b) => {
      b.onclick = () => openDeckWithResumePrompt(b.dataset.deck);
    });
    $("#home-ch-select").onchange = (e) => {
      state.prog.chapterFilter = e.target.value;
      saveProgress();
      renderHome();
    };
    $("#home-only-a").onchange = (e) => {
      state.prog.onlyA = e.target.checked;
      saveProgress();
      renderHome();
    };
  }

  function resumeFlashcardFromSaved(saved) {
    if (!saved || !saved.id) { switchView("flashcards"); return; }
    state.fcCat = saved.cat || "all";
    state.fcCh = saved.ch !== undefined ? saved.ch : "all";
    state.fcUnmasteredOnly = Boolean(saved.unmasteredOnly);
    state.fcShuffled = false;
    state.fcOrder = DATA.flashcards.map((c) => c.id);
    const list = getFilteredFlashcards();
    const idx = list.findIndex((c) => c.id === saved.id);
    state.fcIdx = idx >= 0 ? idx : Math.min(saved.idx || 0, Math.max(0, list.length - 1));
    state.fcFlipped = false;
    state.fcPendingResume = null;
    switchView("flashcards");
    showToast(`🃏 已恢复到上次翻卡：第 ${state.fcIdx + 1}/${list.length} 张`);
  }

  // ===== VIEW 2: 3D FLASHCARDS =====
  function getFilteredFlashcards() {
    const mapById = new Map(DATA.flashcards.map((c) => [c.id, c]));
    return state.fcOrder
      .map((id) => mapById.get(id))
      .filter((c) => {
        if (!c) return false;
        if (state.fcCat !== "all" && c.cat !== state.fcCat) return false;
        if (state.fcCh !== "all" && String(c.ch) !== String(state.fcCh)) return false;
        if (state.fcUnmasteredOnly && state.prog.fcState[c.id] === "ok") return false;
        return true;
      });
  }

  function renderFlashcards() {
    const list = getFilteredFlashcards();
    if (state.fcIdx >= list.length) state.fcIdx = Math.max(0, list.length - 1);
    const card = list[state.fcIdx];

    const catPills = DATA.meta.flashcardCategories.map((cat) => {
      const cnt = cat.id === "all" ? DATA.flashcards.length : DATA.flashcards.filter((c) => c.cat === cat.id).length;
      return `<button class="cat-pill ${state.fcCat === cat.id ? "active" : ""}" data-fccat="${cat.id}" type="button">${esc(cat.label)} (${cnt})</button>`;
    }).join("");

    const chOpts = [`<option value="all">全部章节 (${DATA.flashcards.length})</option>`];
    for (let c = 0; c <= 7; c++) {
      const cnt = DATA.flashcards.filter((x) => x.ch === c).length;
      chOpts.push(`<option value="${c}" ${String(state.fcCh) === String(c) ? "selected" : ""}>${DATA.meta.chShort[c]} (${cnt})</option>`);
    }

    const scopeCards = DATA.flashcards.filter((c) => (state.fcCat === "all" || c.cat === state.fcCat) && (state.fcCh === "all" || String(c.ch) === String(state.fcCh)));
    const masteredInScope = scopeCards.filter((c) => state.prog.fcState[c.id] === "ok").length;
    const pct = list.length ? Math.round(((state.fcIdx + 1) / list.length) * 100) : 0;

    let cardHtml = "";
    if (!card) {
      cardHtml = `
        <div class="empty-state">
          <p style="font-size:18px;font-weight:700;color:var(--ok);margin:0 0 8px;">🎉 当前筛选下全部已记住！</p>
          <p style="margin:0 0 14px;">取消勾选“未会”或切换其他章节/分类继续冲刺。</p>
          <button class="btn btn-primary" id="btn-fc-showall" type="button">查看全部卡片</button>
        </div>`;
    } else {
      const isMastered = state.prog.fcState[card.id] === "ok";
      const isWrong = state.prog.fcState[card.id] === "wrong";
      const srcBadgeClass = card.level === "PAST" ? "badge-danger" : "badge-accent";
      const longAns = card.a.length > 42 || card.a.includes("\n");
      cardHtml = `
        <div class="fc-scene" id="fc-scene">
          <div class="fc-card ${state.fcFlipped ? "flipped" : ""}" id="fc-card">
            <div class="fc-face fc-front">
              <div class="fc-head">
                <div class="fc-head-left">
                  <span class="badge badge-primary">${esc(card.chLabel)}</span>
                  <span class="badge ${srcBadgeClass}">${esc(card.source)}</span>
                  ${isMastered ? `<span class="badge badge-ok">✓ 已会</span>` : isWrong ? `<span class="badge badge-danger">✕ 没记住</span>` : ""}
                </div>
                <span class="fc-id">#${esc(card.id)}</span>
              </div>
              <div class="fc-body">
                <div class="fc-q">${esc(card.q)}</div>
              </div>
              <div class="fc-foot">点击翻面</div>
            </div>

            <div class="fc-face fc-back">
              <div class="fc-head">
                <div class="fc-head-left">
                  <span class="badge badge-primary">参考答案</span>
                  <span class="badge ${srcBadgeClass}">${esc(card.source)}</span>
                </div>
                <span class="fc-id">#${esc(card.id)}</span>
              </div>
              <div class="fc-body">
                <div class="fc-a ${longAns ? "long-ans" : ""}">${esc(card.a)}</div>
                ${card.note ? `<div class="fc-note">${esc(card.note)}</div>` : ""}
              </div>
              <div class="fc-foot">点击翻回 · 左右滑切卡</div>
            </div>
          </div>
        </div>

        <div class="fc-actions">
          <button class="fc-nav-btn" id="fc-prev" type="button" aria-label="上一张">‹</button>
          <button class="fc-act-btn fc-act-forget" id="fc-forget" type="button">✕ 没记住</button>
          <button class="fc-act-btn fc-act-know" id="fc-know" type="button">✓ 已记住</button>
          <button class="fc-nav-btn" id="fc-next" type="button" aria-label="下一张">›</button>
        </div>
        <div class="fc-kbd-hint">快捷键：空格 翻面 · ←/→ 切卡 · 1 没记住 · 2 已记住</div>
      `;
    }

    let fcResumeBannerHtml = "";
    if (state.fcPendingResume && state.fcPendingResume.id && (!card || card.id !== state.fcPendingResume.id)) {
      const pr = state.fcPendingResume;
      fcResumeBannerHtml = `
        <div class="fc-resume-banner">
          <span>🔖 上次翻到：第 ${(pr.idx || 0) + 1}/${pr.total || "?"} 张（#${esc(pr.id)} · ${esc(pr.chLabel || "")}）</span>
          <div style="display:flex;gap:6px;">
            <button class="btn btn-primary" id="btn-fc-resume-go" type="button" style="padding:4px 10px;font-size:12.5px;">▶ 按上次进度继续</button>
            <button class="mini-btn" id="btn-fc-resume-dismiss" type="button" style="height:28px;min-width:28px;">✕</button>
          </div>
        </div>`;
    }

    $("#view-flashcards").innerHTML = `
      ${fcResumeBannerHtml}
      <div class="pill-strip">${catPills}</div>
      <div class="fc-toolbar">
        <select class="select-input" id="fc-ch-select" style="padding:5px 8px;font-size:13px;">${chOpts.join("")}</select>
        <span class="fc-counter">${list.length ? `${state.fcIdx + 1}/${list.length}` : "0/0"}</span>
        <span class="mastery-pill">会 ${masteredInScope}/${scopeCards.length}</span>
        <span class="fc-spacer"></span>
        <label class="check-label" style="font-size:12.5px;"><input type="checkbox" id="fc-unmastered" ${state.fcUnmasteredOnly ? "checked" : ""} /> 未会</label>
        <button class="mini-btn ${state.fcShuffled ? "active" : ""}" id="fc-shuffle" type="button" title="${state.fcShuffled ? "恢复按章顺序" : "随机打乱顺序"}">${state.fcShuffled ? "📖 顺序" : "🔀 打乱"}</button>
        <button class="mini-btn" id="fc-reset" type="button" title="重置本组进度">↺</button>
      </div>
      <div class="thin-bar"><div class="thin-bar-fill" style="width:${pct}%"></div></div>
      ${cardHtml}
    `;

    const fcResumeGo = $("#btn-fc-resume-go");
    if (fcResumeGo) fcResumeGo.onclick = () => resumeFlashcardFromSaved(state.fcPendingResume);
    const fcResumeDis = $("#btn-fc-resume-dismiss");
    if (fcResumeDis) fcResumeDis.onclick = () => { state.fcPendingResume = null; renderFlashcards(); };

    $$(".cat-pill").forEach((b) => {
      b.onclick = () => {
        state.fcCat = b.dataset.fccat;
        state.fcIdx = 0;
        state.fcFlipped = false;
        state.fcPendingResume = null;
        renderFlashcards();
      };
    });
    $("#fc-ch-select").onchange = (e) => {
      state.fcCh = e.target.value;
      state.fcIdx = 0;
      state.fcFlipped = false;
      state.fcPendingResume = null;
      renderFlashcards();
    };
    $("#fc-unmastered").onchange = (e) => {
      state.fcUnmasteredOnly = e.target.checked;
      state.fcIdx = 0;
      state.fcFlipped = false;
      state.fcPendingResume = null;
      renderFlashcards();
    };
    $("#fc-shuffle").onclick = () => {
      if (state.fcShuffled) {
        state.fcOrder = DATA.flashcards.map((c) => c.id);
        state.fcShuffled = false;
        showToast("📖 已恢复按教材章节顺序");
      } else {
        state.fcOrder = DATA.flashcards.map((c) => c.id);
        for (let i = state.fcOrder.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [state.fcOrder[i], state.fcOrder[j]] = [state.fcOrder[j], state.fcOrder[i]];
        }
        state.fcShuffled = true;
        showToast("🔀 已随机打乱翻卡顺序（再点可恢复按章顺序）");
      }
      state.fcIdx = 0;
      state.fcFlipped = false;
      renderFlashcards();
    };
    $("#fc-reset").onclick = () => {
      if (!confirm("确定重置当前筛选范围内卡片的“已记住”标记吗？")) return;
      scopeCards.forEach((c) => delete state.prog.fcState[c.id]);
      saveProgress();
      state.fcIdx = 0;
      state.fcFlipped = false;
      showToast("↺ 已重置本组翻卡进度");
      renderFlashcards();
    };

    if (!card) {
      $("#btn-fc-showall").onclick = () => {
        state.fcUnmasteredOnly = false;
        state.fcIdx = 0;
        renderFlashcards();
      };
      return;
    }

    const fcEl = $("#fc-card");
    fcEl.onclick = () => {
      state.fcFlipped = !state.fcFlipped;
      fcEl.classList.toggle("flipped", state.fcFlipped);
      saveFlashcardCheckpoint(card, list.length);
    };

    // Touch swipe left/right
    let touchX = 0;
    $("#fc-scene").addEventListener("touchstart", (e) => { touchX = e.touches[0].clientX; }, { passive: true });
    $("#fc-scene").addEventListener("touchend", (e) => {
      const dx = e.changedTouches[0].clientX - touchX;
      if (Math.abs(dx) > 55) {
        fcMove(dx < 0 ? 1 : -1);
      }
    }, { passive: true });

    $("#fc-prev").onclick = () => fcMove(-1);
    $("#fc-next").onclick = () => fcMove(1);
    $("#fc-forget").onclick = () => fcRate(card.id, "wrong");
    $("#fc-know").onclick = () => fcRate(card.id, "ok");
  }

  function fcMove(delta) {
    const list = getFilteredFlashcards();
    if (!list.length) return;
    state.fcIdx = (state.fcIdx + delta + list.length) % list.length;
    state.fcFlipped = false;
    saveFlashcardCheckpoint(list[state.fcIdx], list.length);
    renderFlashcards();
  }

  function fcRate(id, status) {
    state.prog.fcState[id] = status;
    bumpToday();
    state.fcFlipped = false;
    showToast(status === "ok" ? "✓ 已标为记住" : "✕ 已标记没记住，稍后重刷");
    const list = getFilteredFlashcards();
    if (status === "ok" && state.fcUnmasteredOnly) {
      // Current card removed from list, index naturally points to next
      if (state.fcIdx >= list.length) state.fcIdx = 0;
    } else if (list.length) {
      state.fcIdx = (state.fcIdx + 1) % list.length;
    }
    if (list[state.fcIdx]) saveFlashcardCheckpoint(list[state.fcIdx], list.length);
    renderFlashcards();
  }

  // ===== VIEW 3: NORMAL STUDY / PRACTICE (SYSTEM 1) =====
  // Every round shuffles randomly; wrong answer adds to independent Wrong Book & requires 1 correction right here before Next unlocks.
  function buildStudyQueue(deck, prevIds = null) {
    const chVal = state.prog.chapterFilter;
    const onlyA = state.prog.onlyA;

    const pool = DATA.questions.filter((q) => {
      if (deck !== "smart" && q.type !== deck) return false;
      if (chVal !== "all" && String(q.ch) !== String(chVal)) return false;
      if (onlyA && q.level === "B") return false;
      return true;
    });

    if (deck === "smart") {
      const strat = state.prog.strategy;
      if (strat === "second_half") {
        const hi = shuffleArray(pool.filter((q) => q.ch >= 4), prevIds);
        const lo = shuffleArray(pool.filter((q) => q.ch < 4), prevIds);
        return hi.concat(lo);
      } else if (strat === "high_risk") {
        const hi = shuffleArray(pool.filter((q) => q.type === "fusion" || q.type === "geo" || q.type === "past" || q.trap === "2026高危平替"), prevIds);
        const lo = shuffleArray(pool.filter((q) => !(q.type === "fusion" || q.type === "geo" || q.type === "past" || q.trap === "2026高危平替")), prevIds);
        return hi.concat(lo);
      }
    }
    return shuffleArray(pool, prevIds);
  }

  function startStudyFresh(deck, jumpToId = null, incrementRound = false) {
    const prevCur = state.prog.deckCursors && state.prog.deckCursors[deck];
    const prevIds = prevCur && Array.isArray(prevCur.queueIds) ? prevCur.queueIds : null;
    if (!state.prog.deckRounds) state.prog.deckRounds = {};
    const curRound = Number(state.prog.deckRounds[deck]) || 1;
    const nextRound = incrementRound ? curRound + 1 : curRound;
    state.prog.deckRounds[deck] = nextRound;

    state.studyDeck = deck;
    state.studyTitle = getDeckTitle(deck);
    state.studyRound = nextRound;
    state.studyRoundComplete = false;
    state.studyQueue = buildStudyQueue(deck, prevIds);
    state.studyIdx = 0;
    state.studyAnswered = {};

    if (jumpToId) {
      const idx = state.studyQueue.findIndex((q) => q.id === jumpToId);
      if (idx >= 0) state.studyIdx = idx;
      else {
        const target = DATA.questions.find((q) => q.id === jumpToId);
        if (target) {
          state.studyQueue = [target, ...state.studyQueue];
          state.studyIdx = 0;
        }
      }
    }
    saveProgress();
    switchView("study");
    if (incrementRound && state.studyQueue.length) {
      showToast(`🔀 已打乱顺序，开启第 ${nextRound} 轮刷题！`);
    }
  }

  function startStudy(deck, jumpToId = null) {
    startStudyFresh(deck, jumpToId, false);
  }

  function renderPromptWithBlanks(qText, revealedBlanks, okFlags) {
    let idx = 0;
    return esc(qText).replace(/_{2,}/g, () => {
      const i = idx++;
      if (revealedBlanks && revealedBlanks[i] !== undefined) {
        const col = okFlags && okFlags[i] === false ? "var(--danger)" : "var(--ok)";
        return `<span class="blank-slot" style="color:${col};border-color:${col};">${esc(revealedBlanks[i])}</span>`;
      }
      return `<span class="blank-slot">（${i + 1}）</span>`;
    });
  }

  function renderStudy() {
    const queue = state.studyQueue;
    if (state.studyIdx >= queue.length) state.studyIdx = Math.max(0, queue.length - 1);
    const q = queue[state.studyIdx];
    const activeWrongTotal = getActiveWrongQuestions().length;
    const pct = state.studyRoundComplete ? 100 : (queue.length ? Math.round(((state.studyIdx + 1) / queue.length) * 100) : 0);

    if (q && !state.studyRoundComplete) saveStudyCheckpoint();

    const headerHtml = `
      <div class="sub-header">
        <button class="mini-btn" id="study-back" type="button">← 试卷</button>
        <span class="sub-title">${esc(state.studyTitle)}</span>
        <span class="badge badge-soft">第${state.studyRound}轮 · ${queue.length ? `${state.studyIdx + 1} / ${queue.length}` : "0 / 0"}</span>
        <span class="fc-spacer"></span>
        <button class="mini-btn" id="study-reshuffle" type="button" title="重新打乱顺序开始新一轮">🔀 换序</button>
        <button class="mini-btn ${activeWrongTotal > 0 ? "active" : ""}" id="study-go-wb" type="button">📕 错题 ${activeWrongTotal}</button>
        <button class="mini-btn" id="study-prev" type="button">‹</button>
        <button class="mini-btn" id="study-next" type="button">›</button>
      </div>
      <div class="thin-bar"><div class="thin-bar-fill" style="width:${pct}%"></div></div>
    `;

    if (!q) {
      $("#view-study").innerHTML = headerHtml + `
        <div class="empty-state" style="margin-top:14px;">
          <p style="font-size:17px;font-weight:700;margin:0 0 8px;">当前筛选条件下暂无题目</p>
          <p style="margin:0 0 14px;">可以回首页放宽章节或★A级筛选。</p>
          <button class="btn btn-primary" id="study-reset-filter" type="button">返回试卷页</button>
        </div>`;
      $("#study-back").onclick = () => switchView("home");
      $("#study-reset-filter").onclick = () => switchView("home");
      return;
    }

    if (state.studyRoundComplete) {
      const doneInDeck = queue.filter((x) => state.prog.qState[x.id] === "ok" && !isInWrongBook(x.id)).length;
      const wrongInDeck = queue.filter((x) => isInWrongBook(x.id)).length;
      $("#view-study").innerHTML = headerHtml + `
        <div class="empty-state" style="margin-top:14px;">
          <p style="font-size:19px;font-weight:800;color:var(--primary-dark);margin:0 0 8px;">🎉 第 ${state.studyRound} 轮刷完啦！</p>
          <p style="margin:0 0 14px;">本套共 ${queue.length} 题：已掌握 <strong>${doneInDeck}</strong> 题 · 错题本待攻克 <strong>${wrongInDeck}</strong> 题。</p>
          <div class="action-row" style="justify-content:center;">
            <button class="btn btn-primary" id="btn-next-round" type="button">🔀 打乱顺序，开启第 ${state.studyRound + 1} 轮</button>
            ${activeWrongTotal > 0 ? `<button class="btn btn-danger-soft" id="btn-round-wb" type="button">📕 去错题本攻克 (${activeWrongTotal}题)</button>` : ""}
            <button class="btn btn-soft" id="btn-round-home" type="button">← 返回试卷首页</button>
          </div>
        </div>`;
      $("#study-back").onclick = () => switchView("home");
      $("#study-go-wb").onclick = () => { state.wbMode = "list"; switchView("wrongbook"); };
      $("#study-reshuffle").onclick = () => startStudyFresh(state.studyDeck, null, true);
      $("#btn-next-round").onclick = () => startStudyFresh(state.studyDeck, null, true);
      const wbBtn = $("#btn-round-wb");
      if (wbBtn) wbBtn.onclick = () => { state.wbMode = "list"; switchView("wrongbook"); };
      $("#btn-round-home").onclick = () => switchView("home");
      return;
    }

    const inWb = isInWrongBook(q.id);
    const qst = state.prog.qState[q.id];
    const typeLabels = { fill: "核心填空", fusion: "选择变填空", geo: "地理条约", mcq: "分章单选", past: "真题/平替", cloze: "史料/论述" };
    const stateBadge = inWb
      ? `<span class="badge badge-danger">✕ 已入错题本</span>`
      : qst === "ok"
        ? `<span class="badge badge-ok">✓ 已掌握</span>`
        : qst === "fuzzy"
          ? `<span class="badge badge-accent">△ 模糊</span>`
          : `<span class="badge badge-muted">未学</span>`;
    const lvlBadge = q.level === "A" ? `<span class="badge badge-accent">★A级必背</span>` : q.level === "PAST" ? `<span class="badge badge-danger">2025真题</span>` : `<span class="badge badge-muted">B级补漏</span>`;
    const trapBadge = q.trap ? `<span class="badge badge-danger">${esc(q.trap)}</span>` : "";

    const ansState = state.studyAnswered[q.id] || {};
    const needCorrection = Boolean(ansState.needCorrection);
    const correcting = Boolean(ansState.correcting);
    const correctedOnce = Boolean(ansState.correctedOnce);

    let correctionBannerHtml = "";
    if (correcting) {
      correctionBannerHtml = `<div class="correction-banner"><strong>✍️ 订正模式：</strong>本题已记录为错误并加入「📕 错题本」，请在本页亲手写对一遍即可解锁下一题！</div>`;
    } else if (correctedOnce) {
      correctionBannerHtml = `<div class="correction-banner done"><strong>✓ 当场订正通过！已解锁下一题</strong>（本题仍保留在独立「📕 错题」系统中，去那里反复写对满 3 遍才会放出错题本并标为掌握）</div>`;
    }

    let interactiveHtml = "";

    if (q.type === "mcq") {
      const letters = ["A", "B", "C", "D"];
      const optsHtml = q.options.map((opt, idx) => {
        const L = letters[idx];
        let cls = "";
        if (ansState.submitted) {
          if (L === q.answer && ansState.choice === L) cls = "correct";
          else if (L === q.answer) cls = "correct-reveal";
          else if (ansState.choice === L) cls = "wrong";
        }
        return `<button class="opt-btn ${cls}" data-opt="${L}" type="button" ${ansState.submitted ? "disabled" : ""}>
          <span class="opt-key">${L}</span><span>${esc(opt)}</span>
        </button>`;
      }).join("");
      let fbHtml = "";
      if (ansState.submitted) {
        if (!ansState.ok) {
          fbHtml = `
            <div class="feedback-box bad"><strong>✕ 答错了！已记录为错误并加入「📕 错题本」</strong><br>请先重新选对正确答案订正一遍，再进入下一题。<br>${esc(q.explain)}</div>
            <div class="action-row" style="margin-top:10px;">
              <button class="btn btn-primary" id="btn-choice-correct" type="button">✍️ 重新选对以解锁下一题</button>
              <button class="btn btn-locked" id="btn-after-next-locked" type="button">🔒 请先订正再下一题</button>
            </div>`;
        } else {
          const okMsg = correctedOnce
            ? "✓ 订正选对！已解锁下一题（请去「📕 错题」系统写满 3 遍出本）"
            : inWb
              ? "✓ 本页答对！已解锁下一题（本题仍在「📕 错题」中，需去错题本写满 3 遍出本）"
              : "✓ 回答正确！一次过关，已标为「✓ 已掌握」";
          fbHtml = `
            <div class="feedback-box ok"><strong>${okMsg}</strong><br>${esc(q.explain)}</div>
            <div class="action-row" style="margin-top:10px;">
              <button class="btn btn-primary" id="btn-after-next" type="button">下一题 →</button>
            </div>`;
        }
      }
      interactiveHtml = `<p class="q-prompt">${esc(q.q)}</p><div class="option-list">${optsHtml}</div>${fbHtml}`;
    } else if (q.type === "fusion") {
      const nums = ["①", "②", "③", "④", "⑤"];
      const optsHtml = q.options.map((opt, idx) => {
        let cls = "";
        if (ansState.submitted) {
          if (idx === q.answerIndex && ansState.choice === idx) cls = "correct";
          else if (idx === q.answerIndex) cls = "correct-reveal";
          else if (ansState.choice === idx) cls = "wrong";
        }
        return `<button class="opt-btn ${cls}" data-fopt="${idx}" type="button" ${ansState.submitted ? "disabled" : ""}>
          <span class="opt-key">${nums[idx]}</span><span>${esc(opt.replace(/^[①②③④⑤]\s*/, ""))}</span>
        </button>`;
      }).join("");
      let fbHtml = "";
      if (ansState.submitted) {
        if (!ansState.ok) {
          fbHtml = `
            <div class="feedback-box bad"><strong>✕ 答错了（应选 ${nums[q.answerIndex]}）！已加入「📕 错题本」</strong><br>请先重新选对一遍订正，即可解锁下一题。<br>${esc(q.explain)}</div>
            <div class="action-row" style="margin-top:10px;">
              <button class="btn btn-primary" id="btn-choice-correct" type="button">✍️ 重新选对以解锁下一题</button>
              <button class="btn btn-locked" id="btn-after-next-locked" type="button">🔒 请先订正再下一题</button>
            </div>`;
        } else {
          const okMsg = correctedOnce
            ? "✓ 订正选对！已解锁下一题（请去「📕 错题」系统写满 3 遍出本）"
            : inWb
              ? "✓ 本页秒杀！已解锁下一题（本题仍在「📕 错题」中，需去错题本写满 3 遍出本）"
              : "✓ 秒杀正确！一次过关，已标为「✓ 已掌握」";
          fbHtml = `
            <div class="feedback-box ok"><strong>${okMsg}</strong><br>${esc(q.explain)}</div>
            <div class="action-row" style="margin-top:10px;">
              <button class="btn btn-primary" id="btn-after-next" type="button">下一题 →</button>
            </div>`;
        }
      }
      interactiveHtml = `<p class="q-prompt">${esc(q.q)}</p><div class="option-list">${optsHtml}</div>${fbHtml}`;
    } else if (q.type === "cloze") {
      const revAll = Boolean(ansState.revealAll);
      let bIdx = 0;
      const htmlCloze = esc(q.clozeText).replace(/【([^】]+)】/g, (_, inner) => {
        const i = bIdx++;
        const isRev = revAll || (ansState.revealedSet && ansState.revealedSet[i]);
        return `<span class="cloze-blank ${isRev ? "revealed" : ""}" data-cblank="${i}">${inner}</span>`;
      });
      interactiveHtml = `
        <p class="q-prompt">${esc(q.q)}</p>
        <div class="cloze-box">${htmlCloze}</div>
        <div class="action-row">
          <button class="btn btn-soft" id="btn-cloze-toggle" type="button">${revAll ? "🙈 全部遮住再背" : "👁 展开全部关键词"}</button>
          <button class="btn btn-primary" id="btn-after-next" type="button">下一题 →</button>
        </div>
        ${q.note ? `<div class="feedback-box info" style="margin-top:10px;">💡 ${esc(q.note)}</div>` : ""}
      `;
    } else {
      // Fill-in-the-blank (fill / geo / past)
      const submitted = Boolean(ansState.submitted);
      const revealed = Boolean(ansState.revealed);
      const vals = ansState.vals || q.blanks.map(() => "");
      const okFlags = ansState.okFlags || [];
      const promptHtml = renderPromptWithBlanks(q.q, (submitted || revealed) ? q.blanks : null, submitted ? okFlags : null);

      const inputsHtml = q.blanks.map((target, i) => {
        const cls = submitted ? (okFlags[i] ? "input-ok" : "input-bad") : "";
        const hintPh = ansState.hint
          ? `首字提示：“${target[0]}” (${target.length}字)`
          : correcting
            ? `第 ${i + 1} 空：请默写正确答案订正（回车提交）`
            : `第 ${i + 1} 空：输入精准名词后回车秒判`;
        return `
          <div class="fill-row">
            <span class="fill-idx">第 ${i + 1} 空</span>
            <input type="text" class="text-input fill-input ${cls}" data-bidx="${i}" value="${esc(vals[i] || "")}" placeholder="${esc(hintPh)}" ${(submitted || revealed) ? "readonly" : ""} autocomplete="off" />
          </div>`;
      }).join("");

      let fbHtml = "";
      let actionHtml = "";
      if (submitted) {
        if (!ansState.ok) {
          fbHtml = `<div class="feedback-box bad"><strong>✕ 写错了！已记录为错误并自动加入「📕 错题本」</strong><br>本页需亲手写对订正 1 遍才能解锁下一题；错题本中需另写对满 3 遍才会移出。<br>${esc(q.explain)}</div>`;
          actionHtml = `
            <button class="btn btn-primary" id="btn-fill-correct" type="button">✍️ 遮住答案，订正写对这一遍</button>
            <button class="btn btn-locked" id="btn-after-next-locked" type="button">🔒 请先写对订正再下一题</button>
          `;
        } else {
          const okMsg = correctedOnce
            ? "✓ 订正写对！已解锁下一题（本题留在「📕 错题」中，去错题本写满 3 遍才标为掌握）"
            : inWb
              ? "✓ 本页写对！已解锁下一题（本题仍在「📕 错题」中，请去顶部「📕 错题」写满 3 遍出本）"
              : "✓ 全对！一次过关，已标为「✓ 已掌握」";
          fbHtml = `<div class="feedback-box ok"><strong>${okMsg}</strong><br>${esc(q.explain)}</div>`;
          actionHtml = `
            <button class="btn btn-primary" id="btn-after-next" type="button">下一题 →</button>
            <button class="btn btn-soft" id="btn-fill-retry" type="button">↺ 再默一遍</button>
          `;
        }
      } else if (revealed) {
        fbHtml = `<div class="feedback-box info"><strong>参考答案：</strong>${esc(q.blanks.join("；"))}<br>已记录为错误并加入「📕 错题本」，请记住后点下方按钮遮住答案亲手写对一遍即可解锁下一题！<br>${esc(q.explain)}</div>`;
        actionHtml = `
          <button class="btn btn-primary" id="btn-fill-correct" type="button">✍️ 遮住答案，订正写对这一遍</button>
          <button class="btn btn-locked" id="btn-after-next-locked" type="button">🔒 请先写对订正再下一题</button>
        `;
      } else {
        actionHtml = `
          <button class="btn btn-primary" id="btn-fill-submit" type="button">${correcting ? "✓ 提交订正（写对解锁下一题）" : "✓ 提交秒判"}</button>
          <button class="btn btn-amber" id="btn-fill-hint" type="button">💡 首字提示</button>
          <button class="btn" id="btn-fill-reveal" type="button">${correcting ? "👁 再看一眼答案" : "👁 不会/看答案"}</button>
        `;
      }

      interactiveHtml = `
        <p class="q-prompt">${promptHtml}</p>
        <div class="fill-inputs">${inputsHtml}</div>
        <div class="action-row">${actionHtml}</div>
        ${fbHtml}
      `;
    }

    const okBtnLocked = Boolean(needCorrection || inWb);
    const okBtnLabel = needCorrection
      ? "🔒 请先订正写对"
      : inWb
        ? "🔒 去错题本写满3遍"
        : "✓ 已掌握";

    $("#view-study").innerHTML = `
      ${headerHtml}
      <div class="q-card">
        <div class="q-tags">
          <span class="badge badge-primary">${typeLabels[q.type]}</span>
          <span class="badge badge-soft">${esc(q.chLabel)}</span>
          ${lvlBadge}
          ${trapBadge}
          ${stateBadge}
          <span class="fc-id">#${esc(q.id)}</span>
        </div>
        ${correctionBannerHtml}
        ${interactiveHtml}
        <div class="q-source">来源：${esc(q.source)}</div>
      </div>

      <div class="rating-bar">
        <button class="rate-btn rate-forget" id="rate-wrong" type="button">✕ 记错/入错题本</button>
        <button class="rate-btn rate-fuzzy" id="rate-fuzzy" type="button">△ 模糊</button>
        <button class="rate-btn ${okBtnLocked ? "rate-locked" : "rate-ok"}" id="rate-ok" type="button">${okBtnLabel}</button>
      </div>
    `;

    // Wire study navigation
    $("#study-back").onclick = () => switchView("home");
    $("#study-go-wb").onclick = () => { state.wbMode = "list"; switchView("wrongbook"); };
    $("#study-reshuffle").onclick = () => {
      if (confirm("重新打乱本套题顺序并开启新一轮吗？")) {
        startStudyFresh(state.studyDeck, null, true);
      }
    };
    const moveStudy = (delta) => {
      if (!queue.length) return;
      if (delta > 0 && needCorrection) {
        showToast("✍️ 本题写错了，请先在本页亲手订正写对一遍，再进入下一题！");
        return;
      }
      if (delta > 0 && state.studyIdx === queue.length - 1) {
        state.studyRoundComplete = true;
        renderStudy();
        return;
      }
      state.studyIdx = (state.studyIdx + delta + queue.length) % queue.length;
      renderStudy();
    };
    $("#study-prev").onclick = () => moveStudy(-1);
    $("#study-next").onclick = () => moveStudy(1);

    const afterNext = $("#btn-after-next");
    if (afterNext) {
      afterNext.onclick = () => moveStudy(1);
      if (ansState.submitted && ansState.ok) afterNext.focus();
    }
    const lockedNext = $("#btn-after-next-locked");
    if (lockedNext) {
      lockedNext.onclick = () => showToast("✍️ 请先点「遮住答案，订正写对这一遍」写对后再进入下一题！");
    }
    const choiceCorrectBtn = $("#btn-choice-correct");
    if (choiceCorrectBtn) {
      choiceCorrectBtn.onclick = () => {
        state.studyAnswered[q.id] = { needCorrection: true, correcting: true };
        renderStudy();
      };
    }

    // Wire mastery bar
    $("#rate-wrong").onclick = () => {
      addToWrongBook(q.id);
      bumpToday();
      if (q.type === "fill" || q.type === "geo" || q.type === "past") {
        state.studyAnswered[q.id] = { revealed: true, needCorrection: true };
        showToast("📕 已加入错题本！请看答案后订正写对一遍再下一题");
        renderStudy();
      } else {
        showToast("📕 已加入错题本，去顶部「📕 错题」写满 3 遍出本");
        if (!needCorrection) moveStudy(1);
      }
    };
    $("#rate-fuzzy").onclick = () => {
      if (needCorrection) {
        showToast("✍️ 请先在本页写对订正一遍，再进入下一题！");
        return;
      }
      if (isInWrongBook(q.id)) {
        showToast("📕 本题已在错题本中，请去顶部「📕 错题」写对满 3 遍出本");
        moveStudy(1);
        return;
      }
      state.prog.qState[q.id] = "fuzzy";
      bumpToday();
      showToast("△ 已标为模糊");
      moveStudy(1);
    };
    $("#rate-ok").onclick = () => {
      if (needCorrection) {
        showToast("✍️ 请先在本页写对订正一遍，再进入下一题！");
        return;
      }
      if (isInWrongBook(q.id)) {
        showToast("🔒 本题在「📕 错题本」中，需去顶部「📕 错题」写对满 3 遍才能标为掌握！");
        return;
      }
      state.prog.qState[q.id] = "ok";
      bumpToday();
      showToast("✓ 已标为掌握");
      checkQueueAllMastered();
      moveStudy(1);
    };

    // Wire question type interactions
    if (q.type === "mcq") {
      $$(".opt-btn[data-opt]").forEach((btn) => {
        btn.onclick = () => {
          const choice = btn.dataset.opt;
          const ok = choice === q.answer;
          if (ok) {
            if (!correcting && !isInWrongBook(q.id)) {
              state.prog.qState[q.id] = "ok";
              saveProgress();
            }
            state.studyAnswered[q.id] = { submitted: true, choice, ok: true, needCorrection: false, correcting: false, correctedOnce: correcting };
            bumpToday();
            if (!isInWrongBook(q.id)) checkQueueAllMastered();
            renderStudy();
            if (state.prog.autoNext && !correcting) {
              setTimeout(() => {
                if (state.view === "study" && state.studyQueue[state.studyIdx]?.id === q.id) moveStudy(1);
              }, 650);
            }
          } else {
            addToWrongBook(q.id);
            state.studyAnswered[q.id] = { submitted: true, choice, ok: false, needCorrection: true, correcting: false };
            bumpToday();
            renderStudy();
          }
        };
      });
    } else if (q.type === "fusion") {
      $$(".opt-btn[data-fopt]").forEach((btn) => {
        btn.onclick = () => {
          const choice = Number(btn.dataset.fopt);
          const ok = choice === q.answerIndex;
          if (ok) {
            if (!correcting && !isInWrongBook(q.id)) {
              state.prog.qState[q.id] = "ok";
              saveProgress();
            }
            state.studyAnswered[q.id] = { submitted: true, choice, ok: true, needCorrection: false, correcting: false, correctedOnce: correcting };
            bumpToday();
            if (!isInWrongBook(q.id)) checkQueueAllMastered();
            renderStudy();
            if (state.prog.autoNext && !correcting) {
              setTimeout(() => {
                if (state.view === "study" && state.studyQueue[state.studyIdx]?.id === q.id) moveStudy(1);
              }, 700);
            }
          } else {
            addToWrongBook(q.id);
            state.studyAnswered[q.id] = { submitted: true, choice, ok: false, needCorrection: true, correcting: false };
            bumpToday();
            renderStudy();
          }
        };
      });
    } else if (q.type === "cloze") {
      $$(".cloze-blank").forEach((el) => {
        el.onclick = () => {
          const cur = state.studyAnswered[q.id] || { revealedSet: {} };
          cur.revealedSet = cur.revealedSet || {};
          cur.revealedSet[el.dataset.cblank] = !cur.revealedSet[el.dataset.cblank];
          state.studyAnswered[q.id] = cur;
          el.classList.toggle("revealed", cur.revealedSet[el.dataset.cblank]);
        };
      });
      $("#btn-cloze-toggle").onclick = () => {
        const cur = state.studyAnswered[q.id] || {};
        cur.revealAll = !cur.revealAll;
        cur.revealedSet = {};
        state.studyAnswered[q.id] = cur;
        renderStudy();
      };
    } else {
      // Fill inputs
      const inputs = $$(".fill-input");
      if (!ansState.submitted && !ansState.revealed && inputs[0]) inputs[0].focus();
      const doSubmit = () => {
        const vals = inputs.map((inp) => inp.value);
        const okFlags = q.blanks.map((t, i) => checkBlank(vals[i], t, q.aliases));
        const allOk = okFlags.every(Boolean);
        if (allOk) {
          if (!correcting && !isInWrongBook(q.id)) {
            state.prog.qState[q.id] = "ok";
            saveProgress();
          }
          state.studyAnswered[q.id] = { submitted: true, vals, okFlags, ok: true, needCorrection: false, correcting: false, correctedOnce: correcting };
          bumpToday();
          if (!isInWrongBook(q.id)) checkQueueAllMastered();
        } else {
          addToWrongBook(q.id);
          state.studyAnswered[q.id] = { submitted: true, vals, okFlags, ok: false, needCorrection: true, correcting: false };
          bumpToday();
        }
        renderStudy();
      };
      inputs.forEach((inp, i) => {
        inp.addEventListener("keydown", (e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            if (i + 1 < inputs.length) inputs[i + 1].focus();
            else doSubmit();
          }
        });
      });
      const subBtn = $("#btn-fill-submit");
      if (subBtn) subBtn.onclick = doSubmit;
      const correctBtn = $("#btn-fill-correct");
      if (correctBtn) {
        correctBtn.onclick = () => {
          state.studyAnswered[q.id] = { needCorrection: true, correcting: true };
          renderStudy();
        };
      }
      const retryBtn = $("#btn-fill-retry");
      if (retryBtn) retryBtn.onclick = () => { delete state.studyAnswered[q.id]; renderStudy(); };
      const hintBtn = $("#btn-fill-hint");
      if (hintBtn) hintBtn.onclick = () => {
        const vals = inputs.map((inp) => inp.value);
        state.studyAnswered[q.id] = Object.assign({}, ansState, { vals, hint: true });
        renderStudy();
      };
      const revBtn = $("#btn-fill-reveal");
      if (revBtn) revBtn.onclick = () => {
        const vals = inputs.map((inp) => inp.value);
        addToWrongBook(q.id);
        state.studyAnswered[q.id] = { vals, revealed: true, needCorrection: true, correcting: false };
        renderStudy();
      };
    }
  }

  // ===== VIEW 4: INDEPENDENT WRONG-BOOK SYSTEM (SYSTEM 2) =====
  // Completely separate system: every question here must be written right 3 times (0/3 -> 3/3) to be released & marked mastered.
  // Every round automatically re-shuffles the remaining wrong questions into a brand-new order.
  function renderWrongBookPips(passCount, required = WRONG_REQUIRED_PASSES) {
    return Array.from({ length: required }, (_, i) => {
      const done = i < passCount;
      return `<span class="wb-pip ${done ? "done" : ""}">${done ? "✓" : "○"} 第${i + 1}遍</span>`;
    }).join("");
  }

  function startWrongBookDrill(startQid = null, incrementRound = false) {
    let pool = getActiveWrongQuestions();
    if (!pool.length) {
      state.wbMode = "list";
      renderWrongBook();
      showToast("🎉 错题本目前为空！");
      return;
    }
    if (state.wbFilter === "0" || state.wbFilter === "1" || state.wbFilter === "2") {
      const targetPass = Number(state.wbFilter);
      const sub = pool.filter((q) => (getWrongEntry(q.id)?.passCount || 0) === targetPass);
      if (sub.length) pool = sub;
    }
    const prevIds = state.prog.lastWrongBook && Array.isArray(state.prog.lastWrongBook.queueIds) ? state.prog.lastWrongBook.queueIds : null;
    if (incrementRound) {
      state.prog.wbRound = (Number(state.prog.wbRound) || 1) + 1;
      saveProgress();
    }
    let shuffled = shuffleArray(pool, prevIds);
    if (startQid) {
      const target = shuffled.find((q) => q.id === startQid);
      if (target) {
        shuffled = [target, ...shuffled.filter((q) => q.id !== startQid)];
      }
    }
    state.wbQueue = shuffled;
    state.wbIdx = 0;
    state.wbAnswered = {};
    state.wbMode = "drill";
    switchView("wrongbook");
    if (incrementRound) {
      showToast(`🔀 错题本已重新打乱顺序，开启第 ${state.prog.wbRound} 轮攻克！`);
    }
  }

  function resumeWrongBook() {
    const snap = state.prog.lastWrongBook;
    const active = getActiveWrongQuestions();
    if (!active.length) {
      state.wbMode = "list";
      switchView("wrongbook");
      showToast("🎉 错题本已清空！");
      return;
    }
    if (!snap || !Array.isArray(snap.queueIds) || !snap.queueIds.length) {
      startWrongBookDrill(null, false);
      return;
    }
    const qById = new Map(active.map((q) => [q.id, q]));
    let queue = snap.queueIds.map((id) => qById.get(id)).filter(Boolean);
    const inQ = new Set(queue.map((q) => q.id));
    const extras = shuffleArray(active.filter((q) => !inQ.has(q.id)));
    queue = queue.concat(extras);
    if (!queue.length) {
      startWrongBookDrill(null, false);
      return;
    }
    let idx = queue.findIndex((q) => q.id === snap.qid);
    if (idx < 0) idx = Math.min(snap.idx || 0, Math.max(0, queue.length - 1));
    state.wbQueue = queue;
    state.wbIdx = idx;
    state.wbAnswered = {};
    state.wbMode = "drill";
    switchView("wrongbook");
    showToast(`🔖 已恢复错题本进度：第 ${idx + 1}/${queue.length} 题`);
  }

  function renderWrongBook() {
    if (state.wbMode === "drill") renderWrongBookDrill();
    else renderWrongBookList();
  }

  function renderWrongBookList() {
    const active = getActiveWrongQuestions();
    const gradIds = Object.keys(state.prog.wrongGraduated || {});
    const gradQuestions = gradIds
      .map((id) => DATA.questions.find((q) => q.id === id))
      .filter(Boolean)
      .sort((a, b) => (state.prog.wrongGraduated[b.id]?.graduatedAt || 0) - (state.prog.wrongGraduated[a.id]?.graduatedAt || 0));

    const c0 = active.filter((q) => (getWrongEntry(q.id)?.passCount || 0) === 0).length;
    const c1 = active.filter((q) => (getWrongEntry(q.id)?.passCount || 0) === 1).length;
    const c2 = active.filter((q) => (getWrongEntry(q.id)?.passCount || 0) === 2).length;
    const lastWb = state.prog.lastWrongBook;
    const canResumeWb = Boolean(active.length && lastWb && lastWb.qid && active.some((q) => q.id === lastWb.qid));

    const filters = [
      { id: "all", label: `全部待攻克 (${active.length})` },
      { id: "0", label: `0/3 未开始 (${c0})` },
      { id: "1", label: `1/3 差两遍 (${c1})` },
      { id: "2", label: `2/3 差一遍 (${c2})` },
      { id: "graduated", label: `✅ 已放出错题本 (${gradQuestions.length})` },
    ];
    const pillsHtml = filters.map((f) =>
      `<button class="cat-pill ${state.wbFilter === f.id ? "active" : ""}" data-wbfilter="${f.id}" type="button">${esc(f.label)}</button>`
    ).join("");

    let listHtml = "";
    if (state.wbFilter === "graduated") {
      if (!gradQuestions.length) {
        listHtml = `<div class="empty-state"><p style="font-weight:700;margin:0 0 6px;">还没有写满 3 遍移出的错题</p><p style="margin:0;">在错题本里把每道错题反复写对 3 遍，就会出现在这里并标记为「✓ 已掌握」！</p></div>`;
      } else {
        listHtml = `<div class="wb-list">${gradQuestions.map((q) => {
          const ansPreview = q.blanks ? q.blanks.join("；") : (q.options ? (q.answer || `选项${q.answerIndex + 1}`) : "主观题骨架");
          return `
            <div class="wb-list-card graduated-card">
              <div class="wb-list-top">
                <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
                  <span class="badge badge-ok">✓ 写满 3/3 遍已移出</span>
                  <span class="badge badge-soft">${esc(q.chLabel)}</span>
                </div>
                <span class="fc-id">#${esc(q.id)}</span>
              </div>
              <div class="wb-list-q">${esc(q.q)}</div>
              <div class="wb-list-meta">
                <span style="color:var(--ok);font-weight:600;">答：${esc(ansPreview)}</span>
                <span class="wb-pips">${renderWrongBookPips(3, 3)}</span>
              </div>
            </div>`;
        }).join("")}</div>`;
      }
    } else {
      const shown = state.wbFilter === "all"
        ? active
        : active.filter((q) => (getWrongEntry(q.id)?.passCount || 0) === Number(state.wbFilter));
      if (!shown.length) {
        listHtml = `
          <div class="empty-state">
            <p style="font-size:17px;font-weight:700;color:var(--ok);margin:0 0 8px;">${active.length === 0 ? "🎉 太棒了！当前错题本为空" : "当前进度分类下暂无错题"}</p>
            <p style="margin:0 0 14px;">${active.length === 0 ? "在「📝 刷题」中遇到写错的填空题会自动收录到这里，每题写对满 3 遍即可移出。" : "切换上方筛选查看其他待攻克错题。"}</p>
            <button class="btn btn-primary" id="wb-go-study" type="button">去刷题 →</button>
          </div>`;
      } else {
        listHtml = `<div class="wb-list">${shown.map((q) => {
          const wb = getWrongEntry(q.id);
          const pass = wb ? wb.passCount : 0;
          const req = (wb && wb.required) || WRONG_REQUIRED_PASSES;
          return `
            <button class="wb-list-card" data-wbqid="${q.id}" type="button">
              <div class="wb-list-top">
                <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
                  <span class="badge badge-danger">待巩固 ${pass}/${req}</span>
                  <span class="badge badge-soft">${esc(q.chLabel)}</span>
                  <span class="fc-id">#${esc(q.id)}</span>
                </div>
                <span class="wb-pips">${renderWrongBookPips(pass, req)}</span>
              </div>
              <div class="wb-list-q">${esc(q.q)}</div>
              <div class="wb-list-meta">
                <span>累计错 ${(wb && wb.wrongCount) || 1} 次 · 还需写对 ${req - pass} 遍放出错题本</span>
                <span style="color:var(--danger);font-weight:700;">开始攻克 →</span>
              </div>
            </button>`;
        }).join("")}</div>`;
      }
    }

    $("#view-wrongbook").innerHTML = `
      <div class="wb-hero-card">
        <div class="wb-hero-top">
          <div>
            <div class="wb-hero-title">📕 独立错题本攻克系统</div>
            <div class="wb-hero-sub">与普通刷题独立 · 每题须在此反复写对 <strong>3 遍</strong> 才能放出错题本并显示「✓ 已掌握」 · 每轮随机打乱顺序</div>
          </div>
          <span class="hero-pill">第 ${state.prog.wbRound || 1} 轮</span>
        </div>
        <div class="wb-hero-stats">
          <div style="font-size:13px;opacity:0.95;">待攻克 <strong>${active.length}</strong> 题 · 已写满 3 遍移出 <strong>${gradQuestions.length}</strong> 题</div>
          <div class="wb-hero-actions">
            ${canResumeWb ? `<button class="wb-hero-cta" id="btn-wb-resume" type="button">▶ 按上次错题进度继续</button>` : ""}
            ${active.length > 0 ? `<button class="wb-hero-cta ${canResumeWb ? "secondary" : ""}" id="btn-wb-start-shuffled" type="button">🔀 ${canResumeWb ? "打乱顺序重开一轮" : "随机打乱开始攻克"}</button>` : ""}
          </div>
        </div>
      </div>

      <div class="pill-strip">${pillsHtml}</div>
      ${listHtml}
    `;

    const resBtn = $("#btn-wb-resume");
    if (resBtn) resBtn.onclick = () => resumeWrongBook();
    const startBtn = $("#btn-wb-start-shuffled");
    if (startBtn) startBtn.onclick = () => startWrongBookDrill(null, canResumeWb);
    const goStudy = $("#wb-go-study");
    if (goStudy) goStudy.onclick = () => switchView("home");

    $$("[data-wbfilter]").forEach((b) => {
      b.onclick = () => {
        state.wbFilter = b.dataset.wbfilter;
        renderWrongBookList();
      };
    });
    $$(".wb-list-card[data-wbqid]").forEach((b) => {
      b.onclick = () => startWrongBookDrill(b.dataset.wbqid, false);
    });
  }

  function renderWrongBookDrill() {
    const queue = state.wbQueue;
    if (state.wbIdx >= queue.length) state.wbIdx = Math.max(0, queue.length - 1);
    const q = queue[state.wbIdx];
    const activeRemain = getActiveWrongQuestions().length;
    const pct = queue.length ? Math.round(((state.wbIdx + 1) / queue.length) * 100) : 0;

    if (q) saveWrongBookCheckpoint();

    const headerHtml = `
      <div class="wb-drill-header">
        <button class="mini-btn" id="wb-back-list" type="button">← 错题本</button>
        <span class="sub-title">📕 错题本攻克 · 第${state.prog.wbRound || 1}轮</span>
        <span class="badge badge-danger">${queue.length ? `${state.wbIdx + 1} / ${queue.length}` : "0 / 0"}</span>
        <span class="fc-spacer"></span>
        <button class="mini-btn" id="wb-reshuffle" type="button" title="立刻重新打乱错题顺序">🔀 换序</button>
        <button class="mini-btn" id="wb-prev" type="button">‹</button>
        <button class="mini-btn" id="wb-next" type="button">›</button>
      </div>
      <div class="thin-bar"><div class="thin-bar-fill" style="width:${pct}%;background:var(--danger);"></div></div>
    `;

    if (!q) {
      $("#view-wrongbook").innerHTML = headerHtml + `
        <div class="empty-state" style="margin-top:14px;">
          <p style="font-size:19px;font-weight:800;color:var(--ok);margin:0 0 8px;">🎉 错题本已全部写满 3 遍清空通关！</p>
          <p style="margin:0 0 14px;">所有错题均已正式移出错题本并升级为「✓ 已掌握」，快回首页看你的绿标进度吧！</p>
          <div class="action-row" style="justify-content:center;">
            <button class="btn btn-primary" id="wb-done-list" type="button">查看已移出成就</button>
            <button class="btn btn-soft" id="wb-done-home" type="button">返回试卷首页</button>
          </div>
        </div>`;
      $("#wb-back-list").onclick = () => { state.wbMode = "list"; renderWrongBook(); };
      $("#wb-done-list").onclick = () => { state.wbFilter = "graduated"; state.wbMode = "list"; renderWrongBook(); };
      $("#wb-done-home").onclick = () => switchView("home");
      return;
    }

    const wb = getWrongEntry(q.id);
    const ansState = state.wbAnswered[q.id] || {};
    const justReleased = Boolean(ansState.wbResult && ansState.wbResult.released);
    const curPass = justReleased ? WRONG_REQUIRED_PASSES : (wb ? wb.passCount : 0);
    const req = (wb && wb.required) || WRONG_REQUIRED_PASSES;
    const left = Math.max(0, req - curPass);

    const stripHtml = justReleased
      ? `<div class="wb-strip graduated">
           <span><strong>🎉 写满 3/3 遍！正式放出错题本</strong>，本题状态已升级为「✓ 已掌握」</span>
           <span class="wb-pips">${renderWrongBookPips(3, 3)}</span>
         </div>`
      : `<div class="wb-strip">
           <span><strong>📕 错题出本进度：</strong>还需写对 <strong>${left}</strong> 遍才能放出错题本（共需 ${req} 遍）</span>
           <span class="wb-pips">${renderWrongBookPips(curPass, req)}</span>
         </div>`;

    const typeLabels = { fill: "核心填空", fusion: "选择变填空", geo: "地理条约", mcq: "分章单选", past: "真题/平替", cloze: "史料/论述" };
    let interactiveHtml = "";

    if (q.type === "mcq") {
      const letters = ["A", "B", "C", "D"];
      const optsHtml = q.options.map((opt, idx) => {
        const L = letters[idx];
        let cls = "";
        if (ansState.submitted) {
          if (L === q.answer && ansState.choice === L) cls = "correct";
          else if (L === q.answer) cls = "correct-reveal";
          else if (ansState.choice === L) cls = "wrong";
        }
        return `<button class="opt-btn ${cls}" data-wbopt="${L}" type="button" ${ansState.submitted ? "disabled" : ""}>
          <span class="opt-key">${L}</span><span>${esc(opt)}</span>
        </button>`;
      }).join("");
      let fbHtml = "";
      if (ansState.submitted) {
        const fbCls = justReleased ? "ok" : (ansState.ok ? "info" : "bad");
        const fbTitle = justReleased
          ? "🎉 第 3/3 遍答对！正式放出错题本并标为「✓ 已掌握」"
          : ansState.ok
            ? `✓ 第 ${curPass}/${req} 遍答对！还需再对 ${left} 遍即可放出错题本`
            : `✕ 又选错了！进度保持 ${curPass}/${req} 遍，请记住解析再练`;
        fbHtml = `
          <div class="feedback-box ${fbCls}"><strong>${fbTitle}</strong><br>${esc(q.explain)}</div>
          <div class="action-row" style="margin-top:10px;">
            <button class="btn btn-primary" id="btn-wb-next-item" type="button">${activeRemain > 0 ? "下一道错题 →" : "完成本轮 ✓"}</button>
            ${!justReleased ? `<button class="btn btn-soft" id="btn-wb-retry" type="button">↺ 马上重练第 ${curPass + 1}/${req} 遍</button>` : ""}
          </div>`;
      }
      interactiveHtml = `<p class="q-prompt">${esc(q.q)}</p><div class="option-list">${optsHtml}</div>${fbHtml}`;
    } else if (q.type === "fusion") {
      const nums = ["①", "②", "③", "④", "⑤"];
      const optsHtml = q.options.map((opt, idx) => {
        let cls = "";
        if (ansState.submitted) {
          if (idx === q.answerIndex && ansState.choice === idx) cls = "correct";
          else if (idx === q.answerIndex) cls = "correct-reveal";
          else if (ansState.choice === idx) cls = "wrong";
        }
        return `<button class="opt-btn ${cls}" data-wbfopt="${idx}" type="button" ${ansState.submitted ? "disabled" : ""}>
          <span class="opt-key">${nums[idx]}</span><span>${esc(opt.replace(/^[①②③④⑤]\s*/, ""))}</span>
        </button>`;
      }).join("");
      let fbHtml = "";
      if (ansState.submitted) {
        const fbCls = justReleased ? "ok" : (ansState.ok ? "info" : "bad");
        const fbTitle = justReleased
          ? "🎉 第 3/3 遍秒杀！正式放出错题本并标为「✓ 已掌握」"
          : ansState.ok
            ? `✓ 第 ${curPass}/${req} 遍答对！还需再对 ${left} 遍放出错题本`
            : `✕ 答错了（应选 ${nums[q.answerIndex]}），进度保持 ${curPass}/${req} 遍`;
        fbHtml = `
          <div class="feedback-box ${fbCls}"><strong>${fbTitle}</strong><br>${esc(q.explain)}</div>
          <div class="action-row" style="margin-top:10px;">
            <button class="btn btn-primary" id="btn-wb-next-item" type="button">${activeRemain > 0 ? "下一道错题 →" : "完成本轮 ✓"}</button>
            ${!justReleased ? `<button class="btn btn-soft" id="btn-wb-retry" type="button">↺ 马上重练第 ${curPass + 1}/${req} 遍</button>` : ""}
          </div>`;
      }
      interactiveHtml = `<p class="q-prompt">${esc(q.q)}</p><div class="option-list">${optsHtml}</div>${fbHtml}`;
    } else if (q.type === "cloze") {
      const revAll = Boolean(ansState.revealAll);
      let bIdx = 0;
      const htmlCloze = esc(q.clozeText).replace(/【([^】]+)】/g, (_, inner) => {
        const i = bIdx++;
        const isRev = revAll || (ansState.revealedSet && ansState.revealedSet[i]);
        return `<span class="cloze-blank ${isRev ? "revealed" : ""}" data-wbcblank="${i}">${inner}</span>`;
      });
      interactiveHtml = `
        <p class="q-prompt">${esc(q.q)}</p>
        <div class="cloze-box">${htmlCloze}</div>
        <div class="action-row">
          <button class="btn btn-soft" id="btn-wb-cloze-toggle" type="button">${revAll ? "🙈 全部遮住再背" : "👁 展开全部关键词"}</button>
          ${!justReleased ? `<button class="btn btn-primary" id="btn-wb-cloze-pass" type="button">✓ 本遍背熟通过（记第 ${curPass + 1}/${req} 遍）</button>` : `<button class="btn btn-primary" id="btn-wb-next-item" type="button">下一道错题 →</button>`}
        </div>
        ${q.note ? `<div class="feedback-box info" style="margin-top:10px;">💡 ${esc(q.note)}</div>` : ""}
      `;
    } else {
      // Fill-in-the-blank inside independent Wrong Book
      const submitted = Boolean(ansState.submitted);
      const revealed = Boolean(ansState.revealed);
      const vals = ansState.vals || q.blanks.map(() => "");
      const okFlags = ansState.okFlags || [];
      const promptHtml = renderPromptWithBlanks(q.q, (submitted || revealed) ? q.blanks : null, submitted ? okFlags : null);

      const inputsHtml = q.blanks.map((target, i) => {
        const cls = submitted ? (okFlags[i] ? "input-ok" : "input-bad") : "";
        const hintPh = ansState.hint ? `首字提示：“${target[0]}” (${target.length}字)` : `第 ${i + 1} 空：错题本第 ${curPass + 1}/${req} 遍默写（回车提交）`;
        return `
          <div class="fill-row">
            <span class="fill-idx">第 ${i + 1} 空</span>
            <input type="text" class="text-input wb-fill-input ${cls}" data-wbbidx="${i}" value="${esc(vals[i] || "")}" placeholder="${esc(hintPh)}" ${(submitted || revealed) ? "readonly" : ""} autocomplete="off" />
          </div>`;
      }).join("");

      let fbHtml = "";
      let actionHtml = "";
      if (submitted) {
        if (justReleased) {
          fbHtml = `<div class="feedback-box ok"><strong>🎉 写满 3/3 遍！已正式放出错题本，状态升级为「✓ 已掌握」</strong><br>${esc(q.explain)}</div>`;
          actionHtml = `<button class="btn btn-primary" id="btn-wb-next-item" type="button">${activeRemain > 0 ? "下一道错题 →" : "全部清空 ✓"}</button>`;
        } else if (ansState.ok) {
          fbHtml = `<div class="feedback-box info"><strong>✓ 第 ${curPass}/${req} 遍写对！</strong>还需再写对 <strong>${left}</strong> 遍才能放出错题本。<br>${esc(q.explain)}</div>`;
          actionHtml = `
            <button class="btn btn-primary" id="btn-wb-next-item" type="button">下一道错题（轮换打乱巩固）→</button>
            <button class="btn btn-soft" id="btn-wb-retry" type="button">✍️ 遮住答案，立刻再写第 ${curPass + 1}/${req} 遍</button>
          `;
        } else {
          fbHtml = `<div class="feedback-box bad"><strong>✕ 写错了！进度仍为 ${curPass}/${req} 遍</strong>，请看清答案后再默写。<br>${esc(q.explain)}</div>`;
          actionHtml = `
            <button class="btn btn-primary" id="btn-wb-retry" type="button">✍️ 遮住答案，重写第 ${curPass + 1}/${req} 遍</button>
            <button class="btn btn-soft" id="btn-wb-next-item" type="button">下一道错题 →</button>
          `;
        }
      } else if (revealed) {
        fbHtml = `<div class="feedback-box info"><strong>参考答案：</strong>${esc(q.blanks.join("；"))}<br>${esc(q.explain)}</div>`;
        actionHtml = `
          <button class="btn btn-primary" id="btn-wb-retry" type="button">✍️ 遮住答案，默写第 ${curPass + 1}/${req} 遍</button>
          <button class="btn btn-soft" id="btn-wb-next-item" type="button">下一道错题 →</button>
        `;
      } else {
        actionHtml = `
          <button class="btn btn-primary" id="btn-wb-submit" type="button">✓ 提交检验（第 ${curPass + 1}/${req} 遍）</button>
          <button class="btn btn-amber" id="btn-wb-hint" type="button">💡 首字提示</button>
          <button class="btn" id="btn-wb-reveal" type="button">👁 看答案</button>
        `;
      }

      interactiveHtml = `
        <p class="q-prompt">${promptHtml}</p>
        <div class="fill-inputs">${inputsHtml}</div>
        <div class="action-row">${actionHtml}</div>
        ${fbHtml}
      `;
    }

    $("#view-wrongbook").innerHTML = `
      ${headerHtml}
      <div class="q-card wb-drill-card ${justReleased ? "graduated" : ""}">
        <div class="q-tags">
          <span class="badge badge-danger">📕 错题本</span>
          <span class="badge badge-primary">${typeLabels[q.type]}</span>
          <span class="badge badge-soft">${esc(q.chLabel)}</span>
          <span class="fc-id">#${esc(q.id)}</span>
        </div>
        ${stripHtml}
        ${interactiveHtml}
        <div class="q-source">来源：${esc(q.source)}</div>
      </div>
    `;

    // Wire Wrong-Book drill navigation
    $("#wb-back-list").onclick = () => { state.wbMode = "list"; renderWrongBook(); };
    $("#wb-reshuffle").onclick = () => startWrongBookDrill(null, true);

    const moveWb = (delta) => {
      if (!state.wbQueue.length) return;
      const curQ = state.wbQueue[state.wbIdx];
      const wasReleased = curQ && !isInWrongBook(curQ.id);
      if (wasReleased) {
        state.wbQueue.splice(state.wbIdx, 1);
      }

      const remainingActive = getActiveWrongQuestions();
      if (!remainingActive.length) {
        state.wbQueue = [];
        state.wbIdx = 0;
        state.prog.lastWrongBook = null;
        saveProgress();
        renderWrongBookDrill();
        return;
      }

      if (delta > 0 && (state.wbQueue.length === 0 || (!wasReleased && state.wbIdx === state.wbQueue.length - 1) || (wasReleased && state.wbIdx >= state.wbQueue.length))) {
        const prevIds = [curQ ? curQ.id : "", ...state.wbQueue.map((x) => x.id)].filter(Boolean);
        state.prog.wbRound = (Number(state.prog.wbRound) || 1) + 1;
        state.wbQueue = shuffleArray(remainingActive, prevIds);
        state.wbIdx = 0;
        state.wbAnswered = {};
        saveProgress();
        showToast(`🔀 本轮错题结束！已重新打乱顺序，进入第 ${state.prog.wbRound} 轮（余 ${remainingActive.length} 题）`);
        renderWrongBookDrill();
        return;
      }

      if (!state.wbQueue.length) {
        state.wbQueue = shuffleArray(remainingActive);
        state.wbIdx = 0;
      } else if (wasReleased) {
        if (delta >= 0) state.wbIdx = state.wbIdx % state.wbQueue.length;
        else state.wbIdx = (state.wbIdx - 1 + state.wbQueue.length) % state.wbQueue.length;
      } else {
        state.wbIdx = (state.wbIdx + delta + state.wbQueue.length) % state.wbQueue.length;
      }

      const nextQ = state.wbQueue[state.wbIdx];
      if (nextQ && isInWrongBook(nextQ.id)) {
        delete state.wbAnswered[nextQ.id];
      }
      renderWrongBookDrill();
    };

    $("#wb-prev").onclick = () => moveWb(-1);
    $("#wb-next").onclick = () => moveWb(1);
    const nextItemBtn = $("#btn-wb-next-item");
    if (nextItemBtn) {
      nextItemBtn.onclick = () => moveWb(1);
      if (ansState.submitted && ansState.ok) nextItemBtn.focus();
    }
    const wbRetryBtn = $("#btn-wb-retry");
    if (wbRetryBtn) wbRetryBtn.onclick = () => { delete state.wbAnswered[q.id]; renderWrongBookDrill(); };

    // Wire Wrong-Book question interactions
    if (q.type === "mcq") {
      $$(".opt-btn[data-wbopt]").forEach((btn) => {
        btn.onclick = () => {
          const choice = btn.dataset.wbopt;
          const ok = choice === q.answer;
          let wbResult = null;
          if (ok) wbResult = recordWrongBookPass(q.id);
          else addToWrongBook(q.id);
          state.wbAnswered[q.id] = { submitted: true, choice, ok, wbResult };
          bumpToday();
          renderWrongBookDrill();
        };
      });
    } else if (q.type === "fusion") {
      $$(".opt-btn[data-wbfopt]").forEach((btn) => {
        btn.onclick = () => {
          const choice = Number(btn.dataset.wbfopt);
          const ok = choice === q.answerIndex;
          let wbResult = null;
          if (ok) wbResult = recordWrongBookPass(q.id);
          else addToWrongBook(q.id);
          state.wbAnswered[q.id] = { submitted: true, choice, ok, wbResult };
          bumpToday();
          renderWrongBookDrill();
        };
      });
    } else if (q.type === "cloze") {
      $$(".cloze-blank[data-wbcblank]").forEach((el) => {
        el.onclick = () => {
          const cur = state.wbAnswered[q.id] || { revealedSet: {} };
          cur.revealedSet = cur.revealedSet || {};
          cur.revealedSet[el.dataset.wbcblank] = !cur.revealedSet[el.dataset.wbcblank];
          state.wbAnswered[q.id] = cur;
          el.classList.toggle("revealed", cur.revealedSet[el.dataset.wbcblank]);
        };
      });
      const ct = $("#btn-wb-cloze-toggle");
      if (ct) ct.onclick = () => {
        const cur = state.wbAnswered[q.id] || {};
        cur.revealAll = !cur.revealAll;
        cur.revealedSet = {};
        state.wbAnswered[q.id] = cur;
        renderWrongBookDrill();
      };
      const cp = $("#btn-wb-cloze-pass");
      if (cp) cp.onclick = () => {
        const wbResult = recordWrongBookPass(q.id);
        state.wbAnswered[q.id] = { submitted: true, ok: true, wbResult };
        bumpToday();
        renderWrongBookDrill();
      };
    } else {
      const inputs = $$(".wb-fill-input");
      if (!ansState.submitted && !ansState.revealed && inputs[0]) inputs[0].focus();
      const doWbSubmit = () => {
        const vals = inputs.map((inp) => inp.value);
        const okFlags = q.blanks.map((t, i) => checkBlank(vals[i], t, q.aliases));
        const allOk = okFlags.every(Boolean);
        let wbResult = null;
        if (allOk) wbResult = recordWrongBookPass(q.id);
        else addToWrongBook(q.id);
        state.wbAnswered[q.id] = { submitted: true, vals, okFlags, ok: allOk, wbResult };
        bumpToday();
        renderWrongBookDrill();
      };
      inputs.forEach((inp, i) => {
        inp.addEventListener("keydown", (e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            if (i + 1 < inputs.length) inputs[i + 1].focus();
            else doWbSubmit();
          }
        });
      });
      const sb = $("#btn-wb-submit");
      if (sb) sb.onclick = doWbSubmit;
      const hb = $("#btn-wb-hint");
      if (hb) hb.onclick = () => {
        const vals = inputs.map((inp) => inp.value);
        state.wbAnswered[q.id] = Object.assign({}, ansState, { vals, hint: true });
        renderWrongBookDrill();
      };
      const rb = $("#btn-wb-reveal");
      if (rb) rb.onclick = () => {
        const vals = inputs.map((inp) => inp.value);
        state.wbAnswered[q.id] = { vals, revealed: true };
        renderWrongBookDrill();
      };
    }
  }

  // ===== VIEW 4: MOCK EXAM =====
  function buildRandomMockPaper() {
    // Strictly 4+4+4+4+4+6+4 = 30 blanks from fill + geo pools (A-tier prioritized)
    const quotas = { 1: 4, 2: 4, 3: 4, 4: 4, 5: 4, 6: 6, 7: 4 };
    const picked = [];
    for (let ch = 1; ch <= 7; ch++) {
      let cands = DATA.questions.filter((q) => (q.type === "fill" || q.type === "geo") && q.ch === ch && q.level === "A");
      if (cands.length < quotas[ch]) {
        cands = DATA.questions.filter((q) => (q.type === "fill" || q.type === "geo") && q.ch === ch);
      }
      // Shuffle
      cands = cands.slice().sort(() => Math.random() - 0.5).slice(0, quotas[ch]);
      cands.forEach((q) => {
        picked.push({
          id: "MR_" + q.id,
          origId: q.id,
          no: picked.length + 1,
          ch: q.ch,
          chLabel: q.chLabel,
          q: q.q,
          blanks: q.blanks,
          aliases: q.aliases || {},
          explain: q.explain,
          source: q.source,
        });
      });
    }
    return {
      id: "MR_" + Date.now(),
      title: "全书随机抽题模考（30题）",
      subtitle: "按 4+4+4+4+4+6+4 真实章节配比动态组卷 · 25分钟闭卷",
      durationMin: 25,
      questions: picked,
    };
  }

  function startMockPaper(paper) {
    stopMockTimer();
    state.mockActive = {
      paper,
      idx: 0,
      answers: {}, // qid -> [str, ...]
      submitted: false,
      secLeft: (paper.durationMin || 25) * 60,
      timerId: null,
      results: null,
    };
    state.mockActive.timerId = setInterval(() => {
      if (!state.mockActive || state.mockActive.submitted) { stopMockTimer(); return; }
      state.mockActive.secLeft -= 1;
      const tEl = $("#mock-timer");
      if (tEl) tEl.textContent = fmtTime(state.mockActive.secLeft);
      if (state.mockActive.secLeft <= 0) {
        submitMock();
      }
    }, 1000);
    renderMock();
  }

  function stopMockTimer() {
    if (state.mockActive && state.mockActive.timerId) {
      clearInterval(state.mockActive.timerId);
      state.mockActive.timerId = null;
    }
  }

  function fmtTime(sec) {
    const s = Math.max(0, sec);
    return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  }

  function submitMock() {
    const m = state.mockActive;
    if (!m || m.submitted) return;
    stopMockTimer();
    m.submitted = true;
    let totalOk = 0;
    const byCh = {};
    const perQ = {};
    const wrongItems = [];
    for (let c = 1; c <= 7; c++) byCh[c] = { ok: 0, total: 0 };

    for (const q of m.paper.questions) {
      const vals = m.answers[q.id] || q.blanks.map(() => "");
      const okFlags = q.blanks.map((t, i) => checkBlank(vals[i], t, q.aliases));
      const ok = okFlags.every(Boolean);
      perQ[q.id] = { ok, okFlags };
      if (byCh[q.ch]) {
        byCh[q.ch].total += 1;
        if (ok) byCh[q.ch].ok += 1;
      }
      if (ok) totalOk += 1;
      else wrongItems.push(q);
    }
    m.results = { totalOk, total: m.paper.questions.length, byCh, perQ, wrongItems };
    bumpToday();
    renderMock();
  }

  function renderMock() {
    const container = $("#view-mock");
    if (!state.mockActive) {
      const cards = DATA.mockPapers.map((p) => `
        <button class="paper-card" data-pid="${p.id}" type="button">
          <div class="deck-tile-top">
            <span class="paper-title">${esc(p.title)}</span>
            <span class="badge badge-primary">30空 · ${p.durationMin}分</span>
          </div>
          <div class="paper-sub">${esc(p.subtitle)}</div>
        </button>`).join("");
      container.innerHTML = `
        <div class="info-banner" style="margin-bottom:12px;">
          <strong>🎯 30空闭卷模考说明：</strong>严格模拟老师 <code>4+4+4+4+4+6+4 = 30</code> 题章节配比，25 分钟倒计时打字作答，交卷即时出分章成绩单并支持一键导入错题本！
        </div>
        <div class="paper-grid">
          ${cards}
          <button class="paper-card" id="btn-mock-random" type="button" style="border-color:#9ecfc1;background:linear-gradient(180deg,#f3faf7 0%,#fff 100%);">
            <div class="deck-tile-top">
              <span class="paper-title">🎲 全书随机抽题模考（无限组卷）</span>
              <span class="badge badge-accent">动态 30 空</span>
            </div>
            <div class="paper-sub">每次从全书核心填空与地理条约题库按真实章节配比随机抽 30 题！</div>
          </button>
        </div>
      `;
      $$(".paper-card[data-pid]").forEach((b) => {
        b.onclick = () => {
          const paper = DATA.mockPapers.find((p) => p.id === b.dataset.pid);
          if (paper) startMockPaper(paper);
        };
      });
      $("#btn-mock-random").onclick = () => startMockPaper(buildRandomMockPaper());
      return;
    }

    const m = state.mockActive;
    const qs = m.paper.questions;
    const q = qs[m.idx];
    const vals = m.answers[q.id] || q.blanks.map(() => "");

    const dotsHtml = qs.map((item, i) => {
      const hasVal = (m.answers[item.id] || []).some((v) => v && v.trim());
      let cls = "";
      if (m.submitted) cls = m.results.perQ[item.id].ok ? "ok" : "bad";
      else if (hasVal) cls = "done";
      if (i === m.idx) cls += " active";
      return `<button class="q-dot ${cls}" data-midx="${i}" type="button">${i + 1}</button>`;
    }).join("");

    let reportHtml = "";
    if (m.submitted) {
      const r = m.results;
      const cells = Object.entries(r.byCh).map(([ch, s]) => `
        <div class="report-cell">
          <strong>${DATA.meta.chShort[ch]}</strong><br>
          <span style="color:${s.ok === s.total ? "var(--ok)" : "var(--danger)"};font-weight:700;">${s.ok} / ${s.total}</span>
        </div>`).join("");
      reportHtml = `
        <div class="report-card">
          <div class="report-score-row">
            <div>
              <div class="report-big">${r.totalOk} / ${r.total} 分</div>
              <div style="font-size:13px;color:var(--muted);">正确率 ${Math.round((r.totalOk / r.total) * 100)}% ${r.totalOk >= 26 ? "· 稳拿优水准！" : r.totalOk >= 22 ? "· 很稳，消灭红点即可冲优！" : "· 重点回补下方红字章节！"}</div>
            </div>
            ${r.wrongItems.length ? `<button class="btn btn-primary" id="btn-import-wrong" type="button">📥 将本次 ${r.wrongItems.length} 道错题加入错题本</button>` : `<span class="badge badge-ok" style="font-size:13px;padding:6px 12px;">🎉 满分通关！</span>`}
          </div>
          <div class="report-grid">${cells}</div>
        </div>`;
    }

    const qRes = m.submitted ? m.results.perQ[q.id] : null;
    const promptHtml = renderPromptWithBlanks(q.q, m.submitted ? q.blanks : null, qRes ? qRes.okFlags : null);
    const inputsHtml = q.blanks.map((t, i) => {
      const cls = m.submitted ? (qRes.okFlags[i] ? "input-ok" : "input-bad") : "";
      return `
        <div class="fill-row">
          <span class="fill-idx">第 ${i + 1} 空</span>
          <input type="text" class="text-input mock-input ${cls}" data-mbidx="${i}" value="${esc(vals[i] || "")}" placeholder="请输入答案..." ${m.submitted ? "readonly" : ""} autocomplete="off" />
        </div>`;
    }).join("");

    container.innerHTML = `
      <div class="mock-topbar">
        <span style="font-weight:700;">${esc(m.paper.title)}</span>
        <div style="display:flex;align-items:center;gap:8px;">
          <span class="timer-pill" id="mock-timer">${m.submitted ? "已交卷" : fmtTime(m.secLeft)}</span>
          <button class="mini-btn" id="mock-change" type="button">换卷</button>
          ${!m.submitted ? `<button class="btn btn-primary" id="mock-submit" type="button" style="padding:5px 12px;">交卷估分</button>` : ""}
        </div>
      </div>
      ${reportHtml}
      <div class="dot-strip">${dotsHtml}</div>
      <div class="q-card">
        <div class="q-tags">
          <span class="badge badge-primary">第 ${m.idx + 1} / ${qs.length} 题</span>
          <span class="badge badge-soft">${esc(q.chLabel)}</span>
          ${m.submitted ? (qRes.ok ? `<span class="badge badge-ok">✓ 得分</span>` : `<span class="badge badge-danger">✕ 0分</span>`) : ""}
        </div>
        <p class="q-prompt">${promptHtml}</p>
        <div class="fill-inputs">${inputsHtml}</div>
        ${m.submitted ? `<div class="feedback-box ${qRes.ok ? "ok" : "bad"}"><strong>${qRes.ok ? "✓ 回答正确" : "✕ 答案有误"}</strong><br>${esc(q.explain)}</div>` : ""}
        <div class="q-source">来源：${esc(q.source)}</div>
      </div>
      <div class="mock-footer">
        <button class="btn" id="mock-prev" type="button" ${m.idx === 0 ? "disabled" : ""}>← 上一题</button>
        <span style="font-weight:700;color:var(--muted);">${m.idx + 1} / ${qs.length}</span>
        <button class="btn btn-soft" id="mock-next" type="button" ${m.idx === qs.length - 1 ? "disabled" : ""}>下一题 →</button>
      </div>
    `;

    $("#mock-change").onclick = () => {
      if (!m.submitted && !confirm("当前考试尚未交卷，确定换卷吗？")) return;
      stopMockTimer();
      state.mockActive = null;
      renderMock();
    };
    const subBtn = $("#mock-submit");
    if (subBtn) subBtn.onclick = () => { if (confirm("确定现在交卷估分吗？")) submitMock(); };

    $$(".q-dot").forEach((d) => {
      d.onclick = () => { m.idx = Number(d.dataset.midx); renderMock(); };
    });
    $("#mock-prev").onclick = () => { if (m.idx > 0) { m.idx -= 1; renderMock(); } };
    $("#mock-next").onclick = () => { if (m.idx + 1 < qs.length) { m.idx += 1; renderMock(); } };

    const minps = $$(".mock-input");
    if (!m.submitted && minps[0]) minps[0].focus();
    minps.forEach((inp, i) => {
      inp.addEventListener("input", () => {
        if (!m.answers[q.id]) m.answers[q.id] = q.blanks.map(() => "");
        m.answers[q.id][i] = inp.value;
        // Live update dot state
        const dot = $(`.q-dot[data-midx="${m.idx}"]`);
        if (dot) dot.classList.toggle("done", m.answers[q.id].some((v) => v.trim()));
      });
      inp.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          if (i + 1 < minps.length) minps[i + 1].focus();
          else if (m.idx + 1 < qs.length) { m.idx += 1; renderMock(); }
        }
      });
    });

    const impBtn = $("#btn-import-wrong");
    if (impBtn) {
      impBtn.onclick = () => {
        let added = 0;
        m.results.wrongItems.forEach((wq) => {
          // Match back to main question bank by origId or prompt match
          let targetId = wq.origId;
          if (!targetId) {
            const found = DATA.questions.find((x) => x.q.includes(wq.q.slice(0, 16)) || (x.blanks && wq.blanks && x.blanks.join("|") === wq.blanks.join("|") && x.ch === wq.ch));
            if (found) targetId = found.id;
          }
          if (targetId) {
            addToWrongBook(targetId);
            added++;
          }
        });
        saveProgress();
        showToast(`📥 已将 ${added} 道错题加入错题本（每题需写对满 3 遍掌握）！`);
      };
    }
  }

  // ===== MODALS: SEARCH / CHEAT SHEET / SETTINGS =====
  function openModal(id) {
    $(`#${id}`).classList.remove("hidden");
    if (id === "modal-search") {
      renderSearch();
      setTimeout(() => $("#search-input").focus(), 40);
    } else if (id === "modal-cheat") {
      renderCheatSheet();
    } else if (id === "modal-settings") {
      $("#opt-auto-next").checked = Boolean(state.prog.autoNext);
      $("#opt-only-a").checked = Boolean(state.prog.onlyA);
    }
  }

  function closeModal(id) {
    $(`#${id}`).classList.add("hidden");
  }

  function renderSearch() {
    const kw = $("#search-input").value.trim().toLowerCase();
    const scope = $("#search-scope").value;
    const resEl = $("#search-results");
    const metaEl = $("#search-meta");
    if (!kw) {
      metaEl.textContent = `全库共 ${DATA.flashcards.length} 张翻卡 + ${DATA.questions.length} 道刷题，输入关键词秒查`;
      resEl.innerHTML = "";
      return;
    }

    const hits = [];
    if (scope === "all" || scope === "fc") {
      DATA.flashcards.forEach((c) => {
        if (`${c.q} ${c.a} ${c.note} ${c.source} ${c.id}`.toLowerCase().includes(kw)) {
          hits.push({ kind: "fc", id: c.id, tag: `🃏 翻卡 · ${c.chLabel}`, title: c.q, sub: `答：${c.a}`, ok: state.prog.fcState[c.id] === "ok" });
        }
      });
    }
    if (scope !== "fc") {
      DATA.questions.forEach((q) => {
        if (scope !== "all" && q.type !== scope) return;
        const blob = `${q.q} ${(q.blanks || []).join(" ")} ${(q.options || []).join(" ")} ${q.explain || ""} ${q.clozeText || ""} ${q.source} ${q.id}`.toLowerCase();
        if (blob.includes(kw)) {
          const ansPreview = q.blanks ? q.blanks.join("；") : (q.options ? (q.answer || `序号${q.answerIndex + 1}`) : "点击展开骨架");
          hits.push({ kind: "q", qType: q.type, id: q.id, tag: `📝 ${q.chLabel} · ${q.source}`, title: q.q, sub: `答：${ansPreview}`, ok: state.prog.qState[q.id] === "ok" });
        }
      });
    }

    metaEl.textContent = `找到 ${hits.length} 条结果${hits.length > 60 ? "（仅展示前 60 条）" : ""}`;
    resEl.innerHTML = hits.slice(0, 60).map((h) => `
      <button class="search-item" data-skind="${h.kind}" data-sid="${h.id}" data-sqtype="${h.qType || ""}" type="button">
        <div style="display:flex;justify-content:space-between;gap:8px;margin-bottom:4px;">
          <span class="badge badge-soft">${esc(h.tag)}</span>
          <span class="fc-id">${h.ok ? "✓已会 " : ""}#${esc(h.id)}</span>
        </div>
        <div style="font-weight:700;font-size:13.5px;margin-bottom:3px;">${esc(h.title.slice(0, 90))}</div>
        <div style="font-size:12.5px;color:var(--primary-dark);">${esc(h.sub.slice(0, 80))}</div>
      </button>
    `).join("");

    $$(".search-item").forEach((b) => {
      b.onclick = () => {
        closeModal("modal-search");
        if (b.dataset.skind === "fc") {
          state.fcCat = "all";
          state.fcCh = "all";
          state.fcUnmasteredOnly = false;
          const list = getFilteredFlashcards();
          const idx = list.findIndex((c) => c.id === b.dataset.sid);
          state.fcIdx = idx >= 0 ? idx : 0;
          state.fcFlipped = false;
          switchView("flashcards");
        } else {
          state.prog.chapterFilter = "all";
          state.prog.onlyWrong = false;
          state.prog.onlyA = false;
          startStudy(b.dataset.sqtype, b.dataset.sid);
        }
      };
    });
  }

  function renderCheatSheet() {
    const sheets = DATA.cheatSheets;
    const keys = Object.keys(sheets);
    $("#cheat-tabs").innerHTML = keys.map((k) =>
      `<button class="cat-pill ${state.cheatTab === k ? "active" : ""}" data-ctab="${k}" type="button">${esc(sheets[k].title)}</button>`
    ).join("");
    const cur = sheets[state.cheatTab];
    $("#cheat-body").innerHTML = cur.items.map((it) => `
      <div class="cheat-item">
        <span class="badge badge-accent">${esc(it.tag)}</span>
        <div class="cheat-item-title">${esc(it.title)}</div>
        <div class="cheat-item-body">${esc(it.body)}</div>
      </div>
    `).join("");
    $$("[data-ctab]").forEach((b) => {
      b.onclick = () => { state.cheatTab = b.dataset.ctab; renderCheatSheet(); };
    });
  }

  // ===== INIT & GLOBAL LISTENERS =====
  function init() {
    updateCountdown();

    $("#btn-home-brand").onclick = () => switchView("home");
    $$(".nav-tab").forEach((b) => { b.onclick = () => switchView(b.dataset.view); });
    $("#btn-search").onclick = () => openModal("modal-search");
    $("#btn-cheat").onclick = () => openModal("modal-cheat");
    $("#btn-settings").onclick = () => openModal("modal-settings");

    $$(".modal-close").forEach((b) => { b.onclick = () => closeModal(b.dataset.close); });
    $$(".modal-backdrop").forEach((bd) => {
      bd.addEventListener("click", (e) => { if (e.target === bd) closeModal(bd.id); });
    });

    $("#search-input").addEventListener("input", renderSearch);
    $("#search-scope").addEventListener("change", renderSearch);

    $("#opt-auto-next").onchange = (e) => { state.prog.autoNext = e.target.checked; saveProgress(); showToast("已保存偏好"); };
    $("#opt-only-a").onchange = (e) => { state.prog.onlyA = e.target.checked; saveProgress(); if (state.view === "home") renderHome(); showToast("已保存偏好"); };

    $("#btn-export").onclick = () => {
      const blob = new Blob([JSON.stringify(state.prog, null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `近代史刷题进度_${todayStr()}.json`;
      a.click();
      showToast("📤 已导出进度备份文件");
    };
    $("#btn-import").onclick = () => $("#import-file").click();
    $("#import-file").onchange = (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(reader.result);
          state.prog = normalizeProgress(parsed);
          saveProgress();
          closeModal("modal-settings");
          renderHome();
          showToast("📥 进度导入成功！");
        } catch {
          showToast("✕ 文件格式无效");
        }
      };
      reader.readAsText(file);
    };
    $("#btn-reset-all").onclick = () => {
      if (!confirm("确定清空所有刷题、翻卡与错题记录吗？此操作不可撤销。")) return;
      state.prog = defaultProgress();
      state.studyAnswered = {};
      state.studyQueue = [];
      state.wbQueue = [];
      state.wbAnswered = {};
      state.wbMode = "list";
      state.fcPendingResume = null;
      saveProgress();
      closeModal("modal-settings");
      switchView("home");
      showToast("🗑️ 已清空全部记录");
    };

    // Keyboard shortcuts for Flashcards
    document.addEventListener("keydown", (e) => {
      const tag = document.activeElement && document.activeElement.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (!$("#modal-search").classList.contains("hidden") || !$("#modal-cheat").classList.contains("hidden") || !$("#modal-settings").classList.contains("hidden") || !$("#modal-resume").classList.contains("hidden")) {
        if (e.key === "Escape") { closeModal("modal-search"); closeModal("modal-cheat"); closeModal("modal-settings"); closeModal("modal-resume"); }
        return;
      }
      if (state.view === "flashcards") {
        const list = getFilteredFlashcards();
        const card = list[state.fcIdx];
        if (!card) return;
        if (e.code === "Space") { e.preventDefault(); state.fcFlipped = !state.fcFlipped; $("#fc-card")?.classList.toggle("flipped", state.fcFlipped); saveFlashcardCheckpoint(card, list.length); }
        else if (e.key === "ArrowLeft") fcMove(-1);
        else if (e.key === "ArrowRight") fcMove(1);
        else if (e.key === "1") fcRate(card.id, "wrong");
        else if (e.key === "2") fcRate(card.id, "ok");
      }
    });

    // Safe Service Worker registration only over HTTP(S), force check for latest v4 cache
    if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
      navigator.serviceWorker.register("./sw.js").then((reg) => reg.update().catch(() => {})).catch(() => {});
    }

    // Stash last flashcard for optional resume banner without overwriting on initial open
    if (state.prog.lastFlashcard && state.prog.lastFlashcard.id) {
      state.fcPendingResume = Object.assign({}, state.prog.lastFlashcard);
    }

    updateNavWrongBadge();
    renderHome();
  }

  init();
})();
