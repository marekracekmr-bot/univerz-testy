import { useState } from "react";
import { supabase } from "./supabase/supabaseClient";
import QuizOrganizer from "./components/QuizOrganizer";
import QuizPlayer from "./components/QuizPlayer";
import QuizScoreboard from "./components/QuizScoreboard";
import { validateCleanText } from "./utils/profanityFilter";
import "./App.css";

function App() {
  const [mode, setMode] = useState("home"); // "home" | "organizer" | "player" | "scoreboard-login" | "scoreboard"
  const [name, setName] = useState("");
  const [roomCode, setRoomCode] = useState("");
  const [scoreboardCode, setScoreboardCode] = useState("");

  const [room, setRoom] = useState(null);
  const [player, setPlayer] = useState(null);

  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleJoinRoom(e) {
    e.preventDefault();
    setMessage("");

    const trimmedName = name.trim().slice(0, 8);
    if (!trimmedName) {
      setMessage("Zadaj svoje meno.");
      return;
    }

    const nameError = validateCleanText(trimmedName, "Meno");
    if (nameError) {
      setMessage(nameError);
      return;
    }

    const cleanCode = roomCode.trim().toUpperCase();
    if (!cleanCode) {
      setMessage("Zadaj kód testu.");
      return;
    }

    setLoading(true);

    try {
      const { data: roomData, error: roomError } = await supabase
        .from("quiz_rooms")
        .select("*")
        .eq("room_code", cleanCode)
        .maybeSingle();

      if (roomError) throw roomError;

      if (!roomData) {
        setMessage("Test s týmto kódom neexistuje.");
        return;
      }

      if (roomData.status === "finished") {
        setMessage("Tento test už bol ukončený.");
        return;
      }

      if (roomData.status !== "waiting") {
        setMessage("Test už prebieha, nie je možné sa pripojiť.");
        return;
      }

      const { data: playerData, error: playerError } = await supabase
        .from("quiz_players")
        .insert([
          {
            room_id: roomData.id,
            name: trimmedName,
            score: 0,
            current_answer: null,
            answered: false
          }
        ])
        .select()
        .single();

      if (playerError) throw playerError;

      setRoom(roomData);
      setPlayer(playerData);
      setMode("player");
    } catch (err) {
      console.error("Chyba pri pripájaní:", err);
      setMessage("Nepodarilo sa pripojiť k testu. " + (err?.message || ""));
    } finally {
      setLoading(false);
    }
  }

  async function handleOpenScoreboard(e) {
    e.preventDefault();
    setMessage("");

    // Prijme formát napr. "A7K9-V" aj "A7K9V" aj "A7K9"
    const normalizedCode = scoreboardCode
      .trim()
      .toUpperCase()
      .replace(/-?V$/, "");

    if (!normalizedCode) {
      setMessage("Zadaj kód pre zobrazenie výsledkov.");
      return;
    }

    setLoading(true);

    try {
      const { data: roomData, error: roomError } = await supabase
        .from("quiz_rooms")
        .select("*")
        .eq("room_code", normalizedCode)
        .maybeSingle();

      if (roomError) throw roomError;

      if (!roomData) {
        setMessage("Test s týmto kódom neexistuje.");
        return;
      }

      setRoom(roomData);
      setMode("scoreboard");
    } catch (err) {
      console.error("Chyba pri otváraní tabule:", err);
      setMessage("Nepodarilo sa načítať výsledky. " + (err?.message || ""));
    } finally {
      setLoading(false);
    }
  }

  function handleLeavePlayer() {
    setRoom(null);
    setPlayer(null);
    setMode("home");
    setMessage("");
  }

  function handleLeaveScoreboard() {
    setRoom(null);
    setScoreboardCode("");
    setMode("home");
    setMessage("");
  }

  if (mode === "organizer") {
    return <QuizOrganizer goBack={() => setMode("home")} />;
  }

  if (mode === "player" && room && player) {
    return (
      <QuizPlayer
        room={room}
        player={player}
        onLeave={handleLeavePlayer}
      />
    );
  }

  if (mode === "scoreboard" && room) {
    return (
      <QuizScoreboard
        initialRoom={room}
        onLeave={handleLeaveScoreboard}
      />
    );
  }

  if (mode === "scoreboard-login") {
    return (
      <div className="app">
        <h1>📺 Tabuľa výsledkov</h1>
        <p>Zadaj kód výsledkov z obrazovky organizátora (napr. ABCD-V):</p>

        <form onSubmit={handleOpenScoreboard} className="card">
          <label className="field-label">Kód výsledkov:</label>
          <input
            type="text"
            maxLength={8}
            value={scoreboardCode}
            onChange={(e) => setScoreboardCode(e.target.value.toUpperCase())}
            className="text-input code-input"
            autoFocus
          />

          <button type="submit" disabled={loading} className="primary-btn">
            {loading ? "⏳ Načítavam..." : "📊 Zobraziť výsledky"}
          </button>

          {message && <p className="error-text">{message}</p>}
        </form>

        <div style={{ marginTop: "24px" }}>
          <button
            onClick={() => {
              setMessage("");
              setMode("home");
            }}
            className="organizer-link-btn"
          >
            ⬅ Späť na úvod
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="app">
      <h1>📝 Školský test</h1>
      <p>Zadaj svoje meno a kód testu od učiteľa.</p>

      <form onSubmit={handleJoinRoom} className="card">
        <label className="field-label">Tvoje meno (max. 8 písmen):</label>
        <input
          type="text"
          maxLength={8}
          value={name}
          onChange={(e) => setName(e.target.value.slice(0, 8))}
          className="text-input"
        />

        <label className="field-label">Kód testu:</label>
        <input
          type="text"
          maxLength={6}
          value={roomCode}
          onChange={(e) => setRoomCode(e.target.value.toUpperCase())}
          className="text-input code-input"
        />

        <button type="submit" disabled={loading} className="primary-btn">
          {loading ? "⏳ Pripájam..." : "🚀 Pripojiť sa k testu"}
        </button>

        {message && <p className="error-text">{message}</p>}
      </form>

      <div
        style={{
          marginTop: "40px",
          display: "flex",
          justifyContent: "center",
          gap: "12px",
          flexWrap: "wrap"
        }}
      >
        <button
          onClick={() => {
            setMessage("");
            setMode("scoreboard-login");
          }}
          className="organizer-link-btn"
        >
          📺 Tabuľa výsledkov
        </button>

        <button
          onClick={() => {
            setMessage("");
            setMode("organizer");
          }}
          className="organizer-link-btn"
        >
          👑 Organizátor (Učiteľ)
        </button>
      </div>
    </div>
  );
}

export default App;