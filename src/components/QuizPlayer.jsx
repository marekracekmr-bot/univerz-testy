import { useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "../supabase/supabaseClient";
import { calculateQuestionPoints } from "./QuizOrganizer";

const SESSION_STORAGE_KEY = "skolsky_test_active_session";

function normalizeAnswersMap(raw) {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw;
  }
  return {};
}

function createSeededRandom(seedStr) {
  let hash = 2166136261;
  for (let i = 0; i < seedStr.length; i++) {
    hash ^= seedStr.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }

  return function nextRandom() {
    hash += 0x6d2b79f5;
    let t = Math.imul(hash ^ (hash >>> 15), 1 | hash);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function QuizPlayer({ room, player, onLeave }) {
  const [currentRoom, setCurrentRoom] = useState(room);
  const [currentPlayer, setCurrentPlayer] = useState(player);

  const initialAnswers = normalizeAnswersMap(player?.current_answer);
  const [localAnswers, setLocalAnswers] = useState(initialAnswers);
  const [questionIndex, setQuestionIndex] = useState(
    Object.keys(initialAnswers).length
  );

  const [checkedIndices, setCheckedIndices] = useState([]);
  const [textAnswer, setTextAnswer] = useState("");
  const [showingFeedback, setShowingFeedback] = useState(false);
  const [lastFeedback, setLastFeedback] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  const feedbackTimerRef = useRef(null);

  // =========================================
  // REALTIME + ZÁLOŽNÁ KONTROLA + OBNOVA PO PREBUDENÍ DISPLEJA
  // =========================================

  useEffect(() => {
    if (!currentRoom?.id || !currentPlayer?.id) return;

    const roomId = currentRoom.id;
    const playerId = currentPlayer.id;

    const checkState = async () => {
      const { data: roomData } = await supabase
        .from("quiz_rooms")
        .select("*")
        .eq("id", roomId)
        .maybeSingle();

      if (roomData) {
        setCurrentRoom(roomData);
        if (roomData.status === "finished") {
          try {
            localStorage.removeItem(SESSION_STORAGE_KEY);
          } catch {
            // ignorujeme
          }
        }
      }

      const { data: playerData } = await supabase
        .from("quiz_players")
        .select("*")
        .eq("id", playerId)
        .maybeSingle();

      if (playerData) {
        setCurrentPlayer(playerData);
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        checkState();
      }
    };

    checkState();
    const interval = setInterval(checkState, 1500);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("online", checkState);

    const roomChannel = supabase
      .channel(`quiz-player-room-${roomId}`)
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "quiz_rooms",
          filter: `id=eq.${roomId}`
        },
        (payload) => {
          setCurrentRoom(payload.new);
        }
      )
      .subscribe();

    const playerChannel = supabase
      .channel(`quiz-player-self-${playerId}`)
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "quiz_players",
          filter: `id=eq.${playerId}`
        },
        (payload) => {
          setCurrentPlayer(payload.new);
        }
      )
      .subscribe();

    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("online", checkState);
      supabase.removeChannel(roomChannel);
      supabase.removeChannel(playerChannel);
    };
  }, [currentRoom?.id, currentPlayer?.id]);

  // Vyčistenie časovača pri odchode z komponentu
  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current) {
        clearTimeout(feedbackTimerRef.current);
      }
    };
  }, []);

  // Synchronizácia odpovedí (vrátane bodov, ktoré medzitým pridelil učiteľ)
  useEffect(() => {
    const dbMap = normalizeAnswersMap(currentPlayer?.current_answer);
    const dbKeys = Object.keys(dbMap);
    if (dbKeys.length === 0) return;

    setLocalAnswers((prev) => {
      const merged = { ...prev };
      let changed = false;

      for (const key of dbKeys) {
        if (!merged[key]) {
          merged[key] = dbMap[key];
          changed = true;
        } else if (dbMap[key]?.graded && !merged[key]?.graded) {
          merged[key] = dbMap[key];
          changed = true;
        } else if (
          dbMap[key]?.graded &&
          Number(dbMap[key]?.points || 0) !== Number(merged[key]?.points || 0)
        ) {
          merged[key] = dbMap[key];
          changed = true;
        }
      }

      return changed ? merged : prev;
    });

    if (!showingFeedback && dbKeys.length > questionIndex) {
      setQuestionIndex(dbKeys.length);
    }
  }, [currentPlayer?.current_answer, showingFeedback, questionIndex]);

  // =========================================
  // INDIVIDUÁLNE ROZHÁDZANIE PORADIA OTÁZOK PRE TOHTO ŽIAKA
  // =========================================

  const shuffledQuestions = useMemo(() => {
    const rawQuestions = Array.isArray(currentRoom?.question_data)
      ? currentRoom.question_data
      : [];

    const items = rawQuestions.map((q, originalQuestionIndex) => ({
      ...q,
      originalQuestionIndex
    }));

    const nextRandom = createSeededRandom(
      `${currentPlayer?.id || ""}-questions-order`
    );

    for (let i = items.length - 1; i > 0; i--) {
      const j = Math.floor(nextRandom() * (i + 1));
      [items[i], items[j]] = [items[j], items[i]];
    }

    return items;
  }, [currentRoom?.question_data, currentPlayer?.id]);

  const totalQuestions =
    shuffledQuestions.length || Number(currentRoom?.total_questions || 0);
  const currentQ =
    questionIndex >= 0 && questionIndex < shuffledQuestions.length
      ? shuffledQuestions[questionIndex]
      : null;

  // =========================================
  // INDIVIDUÁLNE ROZHÁDZANIE ODPOVEDÍ PRE TOHTO ŽIAKA
  // =========================================

  const shuffledPlayerOptions = useMemo(() => {
    if (!currentQ || currentQ.type === "text" || !Array.isArray(currentQ.options)) {
      return [];
    }

    const items = currentQ.options.map((text, originalIndex) => ({
      text,
      originalIndex
    }));

    const nextRandom = createSeededRandom(
      `${currentPlayer?.id || ""}-q-${currentQ.originalQuestionIndex}`
    );

    for (let i = items.length - 1; i > 0; i--) {
      const j = Math.floor(nextRandom() * (i + 1));
      [items[i], items[j]] = [items[j], items[i]];
    }

    return items;
  }, [currentQ, currentPlayer?.id]);

  // =========================================
  // ZAŠKRTÁVANIE / ODŠKRTÁVANIE KVAČKY
  // =========================================

  function toggleOption(originalOptionIndex) {
    if (
      submitting ||
      showingFeedback ||
      currentRoom?.status !== "running"
    ) {
      return;
    }

    setCheckedIndices((prev) =>
      prev.includes(originalOptionIndex)
        ? prev.filter((idx) => idx !== originalOptionIndex)
        : [...prev, originalOptionIndex]
    );
  }

  // =========================================
  // ODOSLANIE ODPOVEDE + 2 SEKUNDY SPÄTNÁ VÄZBA + PRECHOD ĎALEJ
  // =========================================

  async function handleSubmitAnswer() {
    if (
      submitting ||
      showingFeedback ||
      currentRoom?.status !== "running" ||
      !currentQ
    ) {
      return;
    }

    const isTextQuestion = currentQ.type === "text";

    if (isTextQuestion && !textAnswer.trim()) {
      return;
    }

    setSubmitting(true);

    // Pred odoslaním si načítame najčerstvejšie dáta hráča, aby sme neprepísali body z učiteľovho hodnotenia
    const { data: freshPlayer } = await supabase
      .from("quiz_players")
      .select("*")
      .eq("id", currentPlayer.id)
      .maybeSingle();

    const existingMap = normalizeAnswersMap(
      freshPlayer?.current_answer ?? currentPlayer?.current_answer
    );

    let newAnswerEntry;
    let feedbackPayload;

    if (isTextQuestion) {
      const cleanedText = textAnswer.trim();
      newAnswerEntry = {
        type: "text",
        text: cleanedText,
        points: 0,
        graded: false
      };
      feedbackPayload = {
        type: "text",
        submittedText: cleanedText
      };
    } else {
      const chosenIndices = [...checkedIndices];
      const correctIndices = Array.isArray(currentQ.correctIndices)
        ? currentQ.correctIndices.map(Number)
        : [];
      const earnedPoints = calculateQuestionPoints(chosenIndices, correctIndices);

      newAnswerEntry = {
        type: "choice",
        selected: chosenIndices,
        points: earnedPoints,
        graded: true
      };
      feedbackPayload = {
        type: "choice",
        chosenIndices,
        correctIndices,
        earnedPoints
      };
    }

    // Ukladáme pod pôvodným indexom otázky z DB, aby učiteľovi sedela otázka pri bodovaní
    const dbQuestionKey = String(currentQ.originalQuestionIndex);

    const mergedAnswers = {
      ...existingMap,
      ...localAnswers,
      [dbQuestionKey]: newAnswerEntry
    };

    // Zachováme prípadné už obodované položky zo servera
    for (const key of Object.keys(existingMap)) {
      if (existingMap[key]?.graded) {
        mergedAnswers[key] = existingMap[key];
      }
    }

    const totalScore =
      Math.round(
        Object.values(mergedAnswers).reduce(
          (sum, item) => sum + Number(item?.points || 0),
          0
        ) * 100
      ) / 100;

    const allDone = Object.keys(mergedAnswers).length >= totalQuestions;

    setLocalAnswers(mergedAnswers);
    setLastFeedback(feedbackPayload);
    setShowingFeedback(true);

    try {
      const { data, error } = await supabase
        .from("quiz_players")
        .update({
          current_answer: mergedAnswers,
          score: totalScore,
          answered: allDone
        })
        .eq("id", currentPlayer.id)
        .select()
        .single();

      if (!error && data) {
        setCurrentPlayer(data);
      }
    } catch (err) {
      console.error("Chyba pri odoslaní odpovede:", err);
    } finally {
      setSubmitting(false);
    }

    feedbackTimerRef.current = setTimeout(() => {
      setShowingFeedback(false);
      setLastFeedback(null);
      setCheckedIndices([]);
      setTextAnswer("");
      setQuestionIndex((prev) => prev + 1);
    }, 2000);
  }

  // =========================================
  // ODCHOD Z TESTU
  // =========================================

  async function handleLeave() {
    if (currentPlayer?.id && currentRoom?.status === "waiting") {
      await supabase
        .from("quiz_players")
        .delete()
        .eq("id", currentPlayer.id);
    }
    onLeave();
  }

  function formatPoints(val) {
    const num = Math.round(Number(val || 0) * 100) / 100;
    return Number.isInteger(num) ? String(num) : num.toFixed(1).replace(".", ",");
  }

  const testRunning = currentRoom?.status === "running";
  const testFinished = currentRoom?.status === "finished";

  const effectiveAnswers = {
    ...localAnswers,
    ...normalizeAnswersMap(currentPlayer?.current_answer)
  };

  const liveScore =
    Math.round(
      Object.values(effectiveAnswers).reduce(
        (sum, item) => sum + Number(item?.points || 0),
        0
      ) * 100
    ) / 100;

  const ungradedCount = Object.values(effectiveAnswers).filter(
    (item) => item?.type === "text" && !item?.graded
  ).length;

  // =========================================
  // 1. ČAKÁREŇ
  // =========================================

  if (!testRunning && !testFinished) {
    return (
      <div className="app">
        <h1>👤 {currentPlayer?.name}</h1>
        <h2>📝 {currentRoom?.title || "Test"}</h2>

        <div className="card">
          <p>
            Kód testu: <strong>{currentRoom?.room_code}</strong>
          </p>
          <hr />
          <h2>⏳ Čakáme na spustenie testu...</h2>
          <p>Učiteľ zatiaľ test nespustil. Sleduj obrazovku.</p>
        </div>

        <button onClick={handleLeave}>⬅ Opustiť test</button>
      </div>
    );
  }

  // =========================================
  // 2. ŽIAK UŽ DOKONČIL VŠETKY OTÁZKY (ČAKÁ NA UKONČENIE UČITEĽOM)
  // =========================================

  if (testRunning && !showingFeedback && questionIndex >= totalQuestions) {
    return (
      <div className="app">
        <div className="top-bar">
          <span>
            👤 <strong>{currentPlayer?.name}</strong>
          </span>
          <span>
            Hotovo:{" "}
            <strong>
              {totalQuestions} / {totalQuestions}
            </strong>
          </span>
          <span>
            ✅ <strong>{formatPoints(liveScore)}</strong>
          </span>
        </div>

        <div className="card">
          <h2>✅ Odpovedal si na všetky otázky!</h2>
          <p>
            Aktuálne započítané body:{" "}
            <strong>
              {formatPoints(liveScore)} / {totalQuestions}
            </strong>
          </p>
          {ungradedCount > 0 && (
            <p style={{ color: "#b45309", fontWeight: "600" }}>
              ✍️ Čaká sa ešte na obodovanie textových odpovedí učiteľom ({ungradedCount}).
            </p>
          )}
          <p style={{ color: "#475569" }}>
            ⏳ Počkaj, kým učiteľ ukončí test pre celú triedu...
          </p>
        </div>
      </div>
    );
  }

  // =========================================
  // 3. PREBIEHAJÚCI TEST – AKTUÁLNA OTÁZKA ŽIAKA
  // =========================================

  if (testRunning && currentQ) {
    const isTextQuestion = currentQ.type === "text";

    const chosenIndices =
      showingFeedback && lastFeedback?.type === "choice"
        ? lastFeedback.chosenIndices
        : checkedIndices;

    const correctIndices =
      showingFeedback && lastFeedback?.type === "choice"
        ? lastFeedback.correctIndices
        : Array.isArray(currentQ.correctIndices)
        ? currentQ.correctIndices.map(Number)
        : [];

    const earnedPoints =
      showingFeedback && lastFeedback?.type === "choice"
        ? lastFeedback.earnedPoints
        : 0;

    return (
      <div className="app">
        <div className="top-bar">
          <span>
            👤 <strong>{currentPlayer?.name}</strong>
          </span>
          <span>
            Otázka{" "}
            <strong>
              {questionIndex + 1} / {totalQuestions}
            </strong>
          </span>
          <span>
            ✅ <strong>{formatPoints(liveScore)}</strong>
          </span>
        </div>

        <div
          key={`player-q-${currentQ.originalQuestionIndex}`}
          className="card question-card"
        >
          <h2 className="question-text">{currentQ.text}</h2>

          <p className="multi-hint">
            {isTextQuestion
              ? "Napíš svoju odpoveď textom (oboduje ju učiteľ):"
              : "Zaškrtni všetky správne odpovede (môže byť jedna, viacero, alebo žiadna):"}
          </p>

          {currentQ.image && (
            <img
              src={currentQ.image}
              alt="Obrázok k otázke"
              className="question-image"
            />
          )}

          {isTextQuestion ? (
            <div>
              <textarea
                rows={4}
                value={textAnswer}
                onChange={(e) => setTextAnswer(e.target.value)}
                disabled={showingFeedback || submitting}
                placeholder="Sem napíš svoju odpoveď..."
                style={{
                  width: "100%",
                  padding: "12px",
                  fontSize: "17px",
                  fontFamily: "inherit",
                  borderRadius: "10px",
                  border: "2px solid #94a3b8",
                  backgroundColor: showingFeedback ? "#f1f5f9" : "#ffffff",
                  color: "#0f172a",
                  resize: "vertical"
                }}
              />
            </div>
          ) : (
            <div className="options-list">
              {shuffledPlayerOptions.map((item) => {
                const isChecked = showingFeedback
                  ? chosenIndices.includes(item.originalIndex)
                  : checkedIndices.includes(item.originalIndex);

                const isActuallyCorrect = correctIndices.includes(
                  item.originalIndex
                );

                let btnClass = "option-btn";

                if (!showingFeedback && isChecked) {
                  btnClass += " option-selected";
                }

                if (showingFeedback) {
                  if (isActuallyCorrect && isChecked) {
                    btnClass += " option-correct";
                  } else if (!isActuallyCorrect && isChecked) {
                    btnClass += " option-wrong";
                  } else if (isActuallyCorrect && !isChecked) {
                    btnClass += " option-missed";
                  } else {
                    btnClass += " option-disabled";
                  }
                }

                return (
                  <button
                    type="button"
                    key={item.originalIndex}
                    className={btnClass}
                    disabled={showingFeedback || submitting}
                    onClick={() => toggleOption(item.originalIndex)}
                  >
                    <span className="option-checkbox">
                      {isChecked ? "☑" : "☐"}
                    </span>
                    <span className="option-label">{item.text}</span>
                  </button>
                );
              })}
            </div>
          )}

          {!showingFeedback && (
            <button
              type="button"
              onClick={handleSubmitAnswer}
              disabled={submitting || (isTextQuestion && !textAnswer.trim())}
              className="primary-btn"
              style={{ marginTop: "18px" }}
            >
              {submitting ? "⏳ Odosielam..." : "✔ Odoslať odpoveď"}
            </button>
          )}

          {showingFeedback && lastFeedback?.type === "text" && (
            <div className="feedback-banner feedback-ok">
              <strong>✅ Odpoveď bola odoslaná učiteľovi!</strong>
              <div style={{ marginTop: "6px", fontSize: "14px" }}>
                Tvoja odpoveď: <em>„{lastFeedback.submittedText}“</em>
              </div>
            </div>
          )}

          {showingFeedback && lastFeedback?.type !== "text" && (
            <div
              className={`feedback-banner ${
                earnedPoints === 1
                  ? "feedback-ok"
                  : earnedPoints > 0
                  ? "feedback-partial"
                  : "feedback-bad"
              }`}
            >
              {earnedPoints === 1 ? (
                <strong>✅ ÚPLNE SPRÁVNE! (+1 bod)</strong>
              ) : earnedPoints > 0 ? (
                <strong>
                  ⚠️ ČIASTOČNE SPRÁVNE (+{formatPoints(earnedPoints)} b.)
                </strong>
              ) : (
                <strong>❌ NESPRÁVNE (0 b.)</strong>
              )}

              <div style={{ marginTop: "6px", fontSize: "14px" }}>
                Správne riešenie:{" "}
                <strong>
                  {correctIndices.length > 0
                    ? correctIndices
                        .map((idx) => currentQ.options[idx])
                        .join(" | ")
                    : "Nezaškrtnúť žiadnu možnosť"}
                </strong>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  // =========================================
  // 4. KONIEC TESTU – VYHODNOTENIE
  // =========================================

  if (testFinished) {
    const score =
      Math.round(Number(currentPlayer?.score ?? liveScore) * 100) / 100;
    const percentage =
      totalQuestions > 0 ? Math.round((score / totalQuestions) * 100) : 0;

    return (
      <div className="app">
        <h1>🏆 Vyhodnotenie</h1>
        <h2>👤 {currentPlayer?.name}</h2>

        <div className="card">
          <div style={{ fontSize: "20px", margin: "10px 0" }}>
            Získané body:{" "}
            <strong>
              {formatPoints(score)} / {totalQuestions}
            </strong>
          </div>

          <div
            style={{
              fontSize: "36px",
              fontWeight: "bold",
              color: percentage >= 50 ? "#2e7d32" : "#c62828",
              margin: "12px 0"
            }}
          >
            {percentage} %
          </div>

          {ungradedCount > 0 && (
            <p style={{ color: "#b45309", fontSize: "14px" }}>
              Poznámka: Učiteľ ešte neobodoval {ungradedCount} textovú odpoveď.
            </p>
          )}
        </div>

        <button onClick={onLeave}>⬅ Späť na úvod</button>
      </div>
    );
  }

  return (
    <div className="app">
      <h2>⏳ Načítavam...</h2>
    </div>
  );
}

export default QuizPlayer;