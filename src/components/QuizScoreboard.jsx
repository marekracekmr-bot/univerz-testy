import { useEffect, useState } from "react";
import { supabase } from "../supabase/supabaseClient";

function normalizeAnswersMap(raw) {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw;
  }
  return {};
}

function QuizScoreboard({ initialRoom, onLeave }) {
  const [room, setRoom] = useState(initialRoom);
  const [players, setPlayers] = useState([]);

  async function loadRoom(id) {
    if (!id) return;
    const { data, error } = await supabase
      .from("quiz_rooms")
      .select("*")
      .eq("id", id)
      .maybeSingle();

    if (!error && data) {
      setRoom(data);
    }
  }

  async function loadPlayers(id) {
    if (!id) return;
    const { data, error } = await supabase
      .from("quiz_players")
      .select("*")
      .eq("room_id", id)
      .order("joined_at", { ascending: true });

    if (!error && data) {
      setPlayers(data);
    }
  }

  useEffect(() => {
    const roomId = room?.id;
    if (!roomId) return;

    loadRoom(roomId);
    loadPlayers(roomId);

    const playersChannel = supabase
      .channel(`scoreboard-players-${roomId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "quiz_players",
          filter: `room_id=eq.${roomId}`
        },
        (payload) => {
          if (payload.eventType === "UPDATE" && payload.new) {
            setPlayers((prev) =>
              prev.map((p) => (p.id === payload.new.id ? payload.new : p))
            );
          } else {
            loadPlayers(roomId);
          }
        }
      )
      .subscribe();

    const roomChannel = supabase
      .channel(`scoreboard-room-${roomId}`)
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "quiz_rooms",
          filter: `id=eq.${roomId}`
        },
        (payload) => {
          setRoom(payload.new);
        }
      )
      .subscribe();

    const interval = setInterval(() => {
      loadRoom(roomId);
      loadPlayers(roomId);
    }, 1500);

    return () => {
      clearInterval(interval);
      supabase.removeChannel(playersChannel);
      supabase.removeChannel(roomChannel);
    };
  }, [room?.id]);

  const totalQuestions = Number(room?.total_questions || 0);
  const testRunning = room?.status === "running";
  const testFinished = room?.status === "finished";

  function formatNumber(val) {
    const num = Math.round(Number(val || 0) * 100) / 100;
    return Number.isInteger(num) ? String(num) : num.toFixed(1).replace(".", ",");
  }

  function formatPlayerName(name) {
    return String(name || "").trim().slice(0, 8);
  }

  function getPlayerScoreText(player) {
    const answersMap = normalizeAnswersMap(player.current_answer);
    const answerEntries = Object.values(answersMap);
    const answeredCount = answerEntries.length;

    const pointsFromMap = answerEntries.reduce(
      (sum, item) => sum + Number(item?.points || 0),
      0
    );

    const points =
      Math.round(Math.max(Number(player.score || 0), pointsFromMap) * 100) / 100;

    const gradedCount = answerEntries.filter(
      (item) => item?.graded !== false
    ).length;
    const denominator = testFinished ? totalQuestions : gradedCount;

    const lostPoints = Math.max(
      0,
      Math.round((denominator - points) * 100) / 100
    );

    const percentage =
      denominator > 0 ? Math.round((points / denominator) * 100) : 0;

    return {
      correctText: formatNumber(points),
      wrongText: formatNumber(lostPoints),
      points,
      answeredCount,
      isFinishedPlayer: totalQuestions > 0 && answeredCount >= totalQuestions,
      total: totalQuestions,
      percentage
    };
  }

  const completedPlayersCount = players.filter(
    (p) => getPlayerScoreText(p).isFinishedPlayer
  ).length;

  const sortedPlayers = [...players].sort((a, b) => {
    const scoreA = getPlayerScoreText(a);
    const scoreB = getPlayerScoreText(b);
    if (scoreB.points !== scoreA.points) {
      return scoreB.points - scoreA.points;
    }
    return scoreB.percentage - scoreA.percentage;
  });

  const leaderPlayer = sortedPlayers.length > 0 ? sortedPlayers[0] : null;
  const leaderScore = leaderPlayer ? getPlayerScoreText(leaderPlayer) : null;
  const leaderName =
    leaderPlayer && leaderScore && leaderScore.points > 0
      ? formatPlayerName(leaderPlayer.name)
      : "—";

  return (
    <div className="app">
      <h1>📺 Priebežné výsledky</h1>
      <h2>📝 {room?.title || "Test"}</h2>

      <div
        style={{
          margin: "15px auto",
          padding: "16px",
          maxWidth: "560px",
          border: "2px solid #cbd5e1",
          borderRadius: "14px",
          background: "#ffffff"
        }}
      >
        <p style={{ margin: "4px 0", color: "#475569", fontSize: "16px" }}>
          {testFinished ? "🏆 Víťaz testu:" : "Zatiaľ je na tom najlepšie:"}
        </p>

        <div
          style={{
            fontSize: "38px",
            fontWeight: "bold",
            color: "#15803d",
            margin: "6px 0"
          }}
        >
          {leaderName}
        </div>

        <hr />

        {/* ČAKÁREŇ */}
        {!testRunning && !testFinished && (
          <>
            <h3 style={{ margin: "8px 0" }}>
              👥 Pripojení žiaci: {players.length}
            </h3>

            {players.length === 0 ? (
              <p>⏳ Čakáme na pripojenie žiakov...</p>
            ) : (
              <div
                style={{
                  marginTop: "10px",
                  display: "flex",
                  flexDirection: "column",
                  gap: "6px"
                }}
              >
                {sortedPlayers.map((player, index) => (
                  <div
                    key={player.id}
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      padding: "8px 12px",
                      border: "1px solid #cbd5e1",
                      borderRadius: "8px",
                      background: "#f8fafc",
                      fontSize: "17px"
                    }}
                  >
                    <strong>
                      {index + 1}. {formatPlayerName(player.name)}
                    </strong>
                    <span
                      style={{
                        color: "#16a34a",
                        fontWeight: "600",
                        fontSize: "14px"
                      }}
                    >
                      Pripravený
                    </span>
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        {/* PREBIEHAJÚCI TEST */}
        {testRunning && (
          <>
            <div
              style={{
                margin: "10px 0 14px",
                padding: "8px 12px",
                border: "2px solid #4caf50",
                borderRadius: "10px",
                fontSize: "16px"
              }}
            >
              Dokončili test: <strong>{completedPlayersCount}</strong> z{" "}
              <strong>{players.length}</strong>
            </div>

            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: "6px",
                textAlign: "left"
              }}
            >
              {sortedPlayers.map((player, index) => {
                const score = getPlayerScoreText(player);
                return (
                  <div
                    key={player.id}
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      padding: "8px 12px",
                      border: score.isFinishedPlayer
                        ? "1px solid #66bb6a"
                        : "1px solid #90caf9",
                      borderRadius: "8px",
                      background: score.isFinishedPlayer ? "#c8e6c9" : "#e3f2fd",
                      fontSize: "17px"
                    }}
                  >
                    <strong>
                      {index + 1}. {formatPlayerName(player.name)}{" "}
                      <span
                        style={{
                          fontWeight: "normal",
                          fontSize: "14px",
                          color: "#334155"
                        }}
                      >
                        ({score.answeredCount}/{score.total})
                      </span>
                    </strong>

                    <span>
                      <span style={{ color: "#1b5e20", fontWeight: "bold" }}>
                        {score.correctText}
                      </span>
                      {" / "}
                      <span style={{ color: "#b71c1c", fontWeight: "bold" }}>
                        {score.wrongText}
                      </span>
                      {" / "}
                      <strong>{score.total}</strong>{" "}
                      <span style={{ color: "#0f172a", fontWeight: "bold" }}>
                        ({score.percentage} %)
                      </span>
                    </span>
                  </div>
                );
              })}
            </div>
          </>
        )}

        {/* TEST UKONČENÝ */}
        {testFinished && (
          <>
            <h2>🏁 Test je ukončený</h2>
            <h3>🏆 Konečné poradie</h3>

            <div
              style={{
                marginTop: "10px",
                display: "flex",
                flexDirection: "column",
                gap: "6px"
              }}
            >
              {sortedPlayers.map((player, index) => {
                const score = getPlayerScoreText(player);
                return (
                  <div
                    key={player.id}
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      padding: "8px 12px",
                      border: "1px solid #cbd5e1",
                      borderRadius: "8px",
                      background: "#f8fafc",
                      fontSize: "17px"
                    }}
                  >
                    <strong>
                      {index + 1}. {formatPlayerName(player.name)}
                    </strong>

                    <span>
                      <span style={{ color: "#16a34a", fontWeight: "bold" }}>
                        {score.correctText}
                      </span>
                      {" / "}
                      <span style={{ color: "#dc2626", fontWeight: "bold" }}>
                        {score.wrongText}
                      </span>
                      {" / "}
                      <strong>{score.total}</strong>{" "}
                      <span style={{ color: "#0f172a", fontWeight: "bold" }}>
                        ({score.percentage} %)
                      </span>
                    </span>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>

      <button onClick={onLeave}>⬅ Späť na úvod</button>
    </div>
  );
}

export default QuizScoreboard;