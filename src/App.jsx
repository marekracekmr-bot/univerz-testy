import { useEffect, useState } from "react";
import { supabase } from "./supabase/supabaseClient";
import QuizOrganizer from "./components/QuizOrganizer";
import QuizPlayer from "./components/QuizPlayer";
import { validateCleanText } from "./utils/profanityFilter";
import "./App.css";

const SESSION_STORAGE_KEY = "skolsky_test_active_session";

function savePlayerSession(roomId, playerId) {
  try {
    localStorage.setItem(
      SESSION_STORAGE_KEY,
      JSON.stringify({ roomId, playerId })
    );
  } catch {
    // ignorujeme chybu úložiska
  }
}

function clearPlayerSession() {
  try {
    localStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // ignorujeme chybu úložiska
  }
}

function App() {
  const [mode, setMode] = useState("home"); // "home" | "organizer" | "player"
  const [name, setName] = useState("");
  const [roomCode, setRoomCode] = useState("");

  const [room, setRoom] = useState(null);
  const [player, setPlayer] = useState(null);

  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);
  const [restoringSession, setRestoringSession] = useState(true);

  // =========================================
  // AUTOMATICKÉ OBNOVENIE RELÁCIE PO REFRESHI STRÁNKY
  // =========================================
  useEffect(() => {
    let isMounted = true;

    async function restorePreviousSession() {
      try {
        const raw = localStorage.getItem(SESSION_STORAGE_KEY);
        if (!raw) {
          if (isMounted) setRestoringSession(false);
          return;
        }

        const parsed = JSON.parse(raw);
        if (!parsed?.roomId || !parsed?.playerId) {
          clearPlayerSession();
          if (isMounted) setRestoringSession(false);
          return;
        }

        const [{ data: roomData }, { data: playerData }] = await Promise.all([
          supabase
            .from("quiz_rooms")
            .select("*")
            .eq("id", parsed.roomId)
            .maybeSingle(),
          supabase
            .from("quiz_players")
            .select("*")
            .eq("id", parsed.playerId)
            .maybeSingle()
        ]);

        if (!isMounted) return;

        // Obnovíme iba ak test ešte neskončil a hráč stále v databáze existuje
        if (
          roomData &&
          playerData &&
          roomData.status !== "finished" &&
          playerData.room_id === roomData.id
        ) {
          setRoom(roomData);
          setPlayer(playerData);
          setMode("player");
        } else {
          clearPlayerSession();
        }
      } catch {
        clearPlayerSession();
      } finally {
        if (isMounted) setRestoringSession(false);
      }
    }

    restorePreviousSession();

    return () => {
      isMounted = false;
    };
  }, []);

  // =========================================
  // PRIPOJENIE / NÁVRAT DO TESTU PODĽA MENA A KÓDU
  // =========================================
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

      // Skontrolujeme, či už žiak s týmto menom v tejto miestnosti existuje (napr. ho vyhodilo)
      const { data: existingPlayers, error: existingError } = await supabase
        .from("quiz_players")
        .select("*")
        .eq("room_id", roomData.id);

      if (existingError) throw existingError;

      const matchedPlayer = (existingPlayers || []).find(
        (p) =>
          String(p.name || "").trim().toLowerCase() ===
          trimmedName.toLowerCase()
      );

      if (matchedPlayer) {
        // Žiak už bol v teste -> vrátime ho presne tam, kde skončil
        savePlayerSession(roomData.id, matchedPlayer.id);
        setRoom(roomData);
        setPlayer(matchedPlayer);
        setMode("player");
        return;
      }

      // Ak test už beží a žiak v ňom predtým nebol, nového nepustíme
      if (roomData.status !== "waiting") {
        setMessage(
          "Test už prebieha. Ak ťa vyhodilo, zadaj presne to isté meno, s ktorým si sa pripojil na začiatku."
        );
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

      savePlayerSession(roomData.id, playerData.id);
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

  function handleLeavePlayer() {
    clearPlayerSession();
    setRoom(null);
    setPlayer(null);
    setMode("home");
    setMessage("");
  }

  if (restoringSession) {
    return (
      <div className="app">
        <h2>⏳ Obnovujem pripojenie k testu...</h2>
      </div>
    );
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

      <div style={{ marginTop: "40px" }}>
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