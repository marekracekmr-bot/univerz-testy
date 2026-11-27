import { useEffect, useMemo, useState } from "react";
import { supabase } from "../supabase/supabaseClient";

function QuizPlayer({ room, player, onLeave }) {
  const [currentRoom, setCurrentRoom] = useState(room);
  const [currentPlayer, setCurrentPlayer] = useState(player);
  const [selectedAnswer, setSelectedAnswer] = useState(null);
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

  // Vynulovanie lokálneho výberu pri prechode na ďalšiu otázku
  useEffect(() => {
    setSelectedAnswer(null);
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

    // Každá možnosť si pamätá svoj pôvodný index z databázy
    const items = currentQ.options.map((text, originalIndex) => ({
      text,
      originalIndex
    }));

    // Deterministické zamiešanie podľa ID žiaka a čísla otázky
    // (každý žiak má iné poradie, ktoré sa mu nemení pri obnove stavu každú sekundu)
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
  // ODOSLANIE ODPOVEDE (POSIEĽA PÔVODNÝ INDEX)
  // =========================================

  async function handleSelectAnswer(originalOptionIndex) {
    if (
      submitting ||
      currentPlayer?.answered ||
      selectedAnswer !== null ||
      currentRoom?.status !== "running"
    ) {
      return;
    }

    setSelectedAnswer(originalOptionIndex);
    setSubmitting(true);

    try {
      const { data, error } = await supabase
        .from("quiz_players")
        .update({
          current_answer: originalOptionIndex,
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
      currentPlayer?.answered || selectedAnswer !== null;
    const chosenOriginalIndex =
      selectedAnswer !== null
        ? selectedAnswer
        : currentPlayer?.current_answer;
    const correctIndex = Number(currentQ.correctIndex);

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
            ✅ <strong>{currentPlayer?.score ?? 0}</strong>
          </span>
        </div>

        <div
          key={`player-q-${currentQuestionNumber}`}
          className="card question-card"
        >
          <h2 className="question-text">{currentQ.text}</h2>

          {currentQ.image && (
            <img
              src={currentQ.image}
              alt="Obrázok k otázke"
              className="question-image"
            />
          )}

          <div className="options-list">
            {shuffledPlayerOptions.map((item, displayIdx) => {
              let btnClass = "option-btn";

              if (hasAnswered) {
                if (item.originalIndex === correctIndex) {
                  btnClass += " option-correct";
                } else if (
                  item.originalIndex === Number(chosenOriginalIndex)
                ) {
                  btnClass += " option-wrong";
                } else {
                  btnClass += " option-disabled";
                }
              }

              const letter = String.fromCharCode(65 + displayIdx);

              return (
                <button
                  key={item.originalIndex}
                  className={btnClass}
                  disabled={hasAnswered}
                  onClick={() => handleSelectAnswer(item.originalIndex)}
                >
                  <span className="option-letter">{letter})</span>
                  <span className="option-label">{item.text}</span>
                </button>
              );
            })}
          </div>

          {hasAnswered && (
            <div
              className={`feedback-banner ${
                Number(chosenOriginalIndex) === correctIndex
                  ? "feedback-ok"
                  : "feedback-bad"
              }`}
            >
              {Number(chosenOriginalIndex) === correctIndex ? (
                <strong>✅ SPRÁVNE!</strong>
              ) : (
                <>
                  <strong>❌ NESPRÁVNE!</strong>
                  <div style={{ marginTop: "4px", fontSize: "14px" }}>
                    Správna odpoveď:{" "}
                    <strong>{currentQ.options[correctIndex]}</strong>
                  </div>
                </>
              )}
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
    const score = Number(currentPlayer?.score || 0);
    const percentage =
      totalQuestions > 0 ? Math.round((score / totalQuestions) * 100) : 0;

    return (
      <div className="app">
        <h1>🏆 Vyhodnotenie</h1>
        <h2>👤 {currentPlayer?.name}</h2>

        <div className="card">
          <div style={{ fontSize: "20px", margin: "10px 0" }}>
            Správne odpovede:{" "}
            <strong>
              {score} / {totalQuestions}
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