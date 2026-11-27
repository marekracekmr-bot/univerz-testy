import { useEffect, useMemo, useState } from "react";
import { supabase } from "../supabase/supabaseClient";
import { calculateQuestionPoints } from "./QuizOrganizer";

function QuizPlayer({ room, player, onLeave }) {
  const [currentRoom, setCurrentRoom] = useState(room);
  const [currentPlayer, setCurrentPlayer] = useState(player);
  const [checkedIndices, setCheckedIndices] = useState([]);
  const [submittedIndices, setSubmittedIndices] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  // =========================================
  // REALTIME + ZÁLOŽNÁ KONTROLA MIESTNOSTI A HRÁČA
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

    checkState();
    const interval = setInterval(checkState, 1000);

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
      supabase.removeChannel(roomChannel);
      supabase.removeChannel(playerChannel);
    };
  }, [currentRoom?.id, currentPlayer?.id]);

  // Vynulovanie zaškrtnutých kvačiek pri prechode na ďalšiu otázku
  useEffect(() => {
    setCheckedIndices([]);
    setSubmittedIndices(null);
  }, [currentRoom?.current_question]);

  // =========================================
  // VÝPOČET AKTUÁLNEJ OTÁZKY
  // =========================================

  const currentQuestionNumber = Number(currentRoom?.current_question || 0);
  const totalQuestions = Number(currentRoom?.total_questions || 0);
  const questions = Array.isArray(currentRoom?.question_data)
    ? currentRoom.question_data
    : [];
  const currentQ =
    currentQuestionNumber > 0 ? questions[currentQuestionNumber - 1] : null;

  // =========================================
  // INDIVIDUÁLNE ROZHÁDZANIE ODPOVEDÍ PRE TOHTO ŽIAKA
  // =========================================

  const shuffledPlayerOptions = useMemo(() => {
    if (!currentQ || !Array.isArray(currentQ.options)) return [];

    const items = currentQ.options.map((text, originalIndex) => ({
      text,
      originalIndex
    }));

    const seedStr = `${currentPlayer?.id || ""}-q-${currentQuestionNumber}`;
    let hash = 2166136261;
    for (let i = 0; i < seedStr.length; i++) {
      hash ^= seedStr.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }

    function nextRandom() {
      hash += 0x6d2b79f5;
      let t = Math.imul(hash ^ (hash >>> 15), 1 | hash);
      t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }

    for (let i = items.length - 1; i > 0; i--) {
      const j = Math.floor(nextRandom() * (i + 1));
      [items[i], items[j]] = [items[j], items[i]];
    }

    return items;
  }, [currentQ, currentPlayer?.id, currentQuestionNumber]);

  // =========================================
  // ZAŠKRTÁVANIE / ODŠKRTÁVANIE KVAČKY
  // =========================================

  function toggleOption(originalOptionIndex) {
    if (
      submitting ||
      currentPlayer?.answered ||
      submittedIndices !== null ||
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
  // ODOSLANIE ODPOVEDE DO DATABÁZY
  // =========================================

  async function handleSubmitAnswer() {
    if (
      submitting ||
      currentPlayer?.answered ||
      submittedIndices !== null ||
      currentRoom?.status !== "running"
    ) {
      return;
    }

    const finalSelection = [...checkedIndices];
    setSubmittedIndices(finalSelection);
    setSubmitting(true);

    try {
      const { data, error } = await supabase
        .from("quiz_players")
        .update({
          current_answer: finalSelection,
          answered: true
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
  // 2. PREBIEHAJÚCI TEST
  // =========================================

  if (testRunning && currentQ) {
    const hasAnswered =
      currentPlayer?.answered || submittedIndices !== null;

    const chosenIndices =
      submittedIndices !== null
        ? submittedIndices
        : Array.isArray(currentPlayer?.current_answer)
        ? currentPlayer.current_answer.map(Number)
        : [];

    const correctIndices = Array.isArray(currentQ.correctIndices)
      ? currentQ.correctIndices.map(Number)
      : [];

    const earnedPoints = hasAnswered
      ? calculateQuestionPoints(chosenIndices, correctIndices)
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
              {currentQuestionNumber} / {totalQuestions}
            </strong>
          </span>
          <span>
            ✅ <strong>{formatPoints(currentPlayer?.score ?? 0)}</strong>
          </span>
        </div>

        <div
          key={`player-q-${currentQuestionNumber}`}
          className="card question-card"
        >
          <h2 className="question-text">{currentQ.text}</h2>

          <p className="multi-hint">
            Zaškrtni všetky správne odpovede (môže byť jedna, viacero, alebo žiadna):
          </p>

          {currentQ.image && (
            <img
              src={currentQ.image}
              alt="Obrázok k otázke"
              className="question-image"
            />
          )}

          <div className="options-list">
            {shuffledPlayerOptions.map((item) => {
              const isChecked = hasAnswered
                ? chosenIndices.includes(item.originalIndex)
                : checkedIndices.includes(item.originalIndex);

              const isActuallyCorrect = correctIndices.includes(
                item.originalIndex
              );

              let btnClass = "option-btn";

              if (!hasAnswered && isChecked) {
                btnClass += " option-selected";
              }

              if (hasAnswered) {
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
                  disabled={hasAnswered}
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

          {!hasAnswered && (
            <button
              type="button"
              onClick={handleSubmitAnswer}
              disabled={submitting}
              className="primary-btn"
              style={{ marginTop: "18px" }}
            >
              {submitting ? "⏳ Odosielam..." : "✔ Odoslať odpoveď"}
            </button>
          )}

          {hasAnswered && (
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

              <div style={{ marginTop: "8px", fontSize: "14px" }}>
                ⏳ Čakaj na ďalšiu otázku...
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  // =========================================
  // 3. KONIEC TESTU – VYHODNOTENIE
  // =========================================

  if (testFinished) {
    const score = Math.round(Number(currentPlayer?.score || 0) * 100) / 100;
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