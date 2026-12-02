import { useEffect, useRef, useState } from "react";
import { supabase } from "../supabase/supabaseClient";
import { parseDocxQuestions } from "../utils/docxParser";

const ORGANIZER_SESSION_KEY = "skolsky_test_organizer_session";

function saveOrganizerSession(roomId, roomCode, role) {
  try {
    localStorage.setItem(
      ORGANIZER_SESSION_KEY,
      JSON.stringify({ roomId, roomCode, role })
    );
  } catch {
    // ignorujeme chybu úložiska
  }
}

function clearOrganizerSession() {
  try {
    localStorage.removeItem(ORGANIZER_SESSION_KEY);
  } catch {
    // ignorujeme chybu úložiska
  }
}

// Pomocná funkcia na spravodlivý výpočet bodov za jednu výberovú otázku (0 až 1 bod)
export function calculateQuestionPoints(selectedIndices, correctIndices) {
  const selected = Array.isArray(selectedIndices)
    ? selectedIndices.map(Number)
    : [];
  const correct = Array.isArray(correctIndices)
    ? correctIndices.map(Number)
    : [];

  if (correct.length === 0) {
    return selected.length === 0 ? 1 : 0;
  }

  let hits = 0;
  let falsePositives = 0;

  for (const idx of selected) {
    if (correct.includes(idx)) {
      hits += 1;
    } else {
      falsePositives += 1;
    }
  }

  const rawPoints = (hits - falsePositives) / correct.length;
  const clamped = Math.max(0, Math.min(1, rawPoints));
  return Math.round(clamped * 100) / 100;
}

function normalizeAnswersMap(raw) {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw;
  }
  return {};
}

function QuizOrganizer({ goBack }) {
  const [entryTab, setEntryTab] = useState("create");
  const [deviceRole, setDeviceRole] = useState("board"); // "board" | "grader"

  const [organizerPassword, setOrganizerPassword] = useState("");
  const [quizTitle, setQuizTitle] = useState("");
  const [joinRoomCodeInput, setJoinRoomCodeInput] = useState("");

  const [parsedQuestions, setParsedQuestions] = useState([]);
  const [parseErrors, setParseErrors] = useState([]);
  const [fileName, setFileName] = useState("");

  const [roomCode, setRoomCode] = useState(null);
  const [roomId, setRoomId] = useState(null);
  const [room, setRoom] = useState(null);
  const [players, setPlayers] = useState([]);

  const [loading, setLoading] = useState(false);
  const [restoring, setRestoring] = useState(true);
  const [starting, setStarting] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [gradingKey, setGradingKey] = useState(null);
  const [error, setError] = useState("");

  const localQuestionsRef = useRef([]);

  // =========================================
  // OBNOVENIE BEŽIACEHO TESTU PO REŠTARTE PC / REFRESHI
  // =========================================

  useEffect(() => {
    let isMounted = true;

    async function restoreOrganizerRoom() {
      try {
        const raw = localStorage.getItem(ORGANIZER_SESSION_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed?.roomId) {
            const { data: roomData } = await supabase
              .from("quiz_rooms")
              .select("*")
              .eq("id", parsed.roomId)
              .maybeSingle();

            if (!isMounted) return;

            if (roomData && roomData.status !== "finished") {
              if (Array.isArray(roomData.question_data)) {
                localQuestionsRef.current = roomData.question_data;
              }
              setDeviceRole(parsed.role || "board");
              setRoomCode(roomData.room_code);
              setRoomId(roomData.id);
              setRoom(roomData);
              setRestoring(false);
              return;
            } else {
              clearOrganizerSession();
            }
          }
        }
      } catch {
        clearOrganizerSession();
      } finally {
        if (isMounted) setRestoring(false);
      }
    }

    restoreOrganizerRoom();

    return () => {
      isMounted = false;
    };
  }, []);

  // =========================================
  // NÁHODNÉ PREMIEŠANIE POLA (FISHER-YATES)
  // =========================================

  function shuffleArray(array) {
    const arr = [...array];
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  // =========================================
  // NÁHODNÉ PREMIEŠANIE OTÁZOK AJ ODPOVEDÍ
  // =========================================

  function prepareRandomizedQuestions(questions) {
    const shuffledQuestions = shuffleArray(questions);

    return shuffledQuestions.map((q) => {
      if (q.type === "text" || !Array.isArray(q.options) || q.options.length === 0) {
        return { ...q };
      }

      const correctSet = new Set(q.correctIndices || []);
      const optionsWithFlag = q.options.map((text, idx) => ({
        text,
        isCorrect: correctSet.has(idx)
      }));

      const shuffledOptions = shuffleArray(optionsWithFlag);
      const newCorrectIndices = [];
      shuffledOptions.forEach((opt, newIdx) => {
        if (opt.isCorrect) {
          newCorrectIndices.push(newIdx);
        }
      });

      return {
        ...q,
        options: shuffledOptions.map((opt) => opt.text),
        correctIndices: newCorrectIndices
      };
    });
  }

  // =========================================
  // NAČÍTANIE WORD (.DOCX) SÚBORU
  // =========================================

  async function handleFileUpload(e) {
    const file = e.target.files?.[0];
    setError("");
    setParseErrors([]);
    setParsedQuestions([]);

    if (!file) {
      setFileName("");
      return;
    }

    setFileName(file.name);

    if (!quizTitle.trim()) {
      const defaultTitle = file.name.replace(/\.docx$/i, "");
      setQuizTitle(defaultTitle);
    }

    try {
      const { questions, errors } = await parseDocxQuestions(file);
      setParsedQuestions(questions);
      setParseErrors(errors);
    } catch (err) {
      console.error("Chyba pri čítaní .docx:", err);
      setError("Nepodarilo sa prečítať Word súbor: " + (err?.message || ""));
    }
  }

  // =========================================
  // NÁHODNÝ KÓD MIESTNOSTI
  // =========================================

  function generateRoomCode() {
    const characters = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let code = "";
    for (let i = 0; i < 4; i++) {
      code += characters.charAt(
        Math.floor(Math.random() * characters.length)
      );
    }
    return code;
  }

  // =========================================
  // NAČÍTANIE MIESTNOSTI A HRÁČOV
  // =========================================

  async function loadRoom(id) {
    if (!id) return;
    const { data, error: roomError } = await supabase
      .from("quiz_rooms")
      .select("*")
      .eq("id", id)
      .single();

    if (!roomError && data) {
      if (Array.isArray(data.question_data) && data.question_data.length > 0) {
        localQuestionsRef.current = data.question_data;
      }
      if (data.status === "finished") {
        clearOrganizerSession();
      }
      setRoom((prev) => ({
        ...(prev || {}),
        ...data,
        question_data:
          Array.isArray(data.question_data) && data.question_data.length > 0
            ? data.question_data
            : localQuestionsRef.current
      }));
    }
  }

  async function loadPlayers(id) {
    if (!id) return;
    const { data, error: playersError } = await supabase
      .from("quiz_players")
      .select("*")
      .eq("room_id", id)
      .order("joined_at", { ascending: true });

    if (!playersError && data) {
      setPlayers(data);
    }
  }

  // =========================================
  // REALTIME + ZÁLOŽNÁ KONTROLA
  // =========================================

  useEffect(() => {
    if (!roomId) return;

    loadRoom(roomId);
    loadPlayers(roomId);

    const playersChannel = supabase
      .channel(`quiz-players-${roomId}`)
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
              prev.map((p) =>
                p.id === payload.new.id ? payload.new : p
              )
            );
          } else {
            loadPlayers(roomId);
          }
        }
      )
      .subscribe();

    const roomChannel = supabase
      .channel(`quiz-room-${roomId}`)
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "quiz_rooms",
          filter: `id=eq.${roomId}`
        },
        (payload) => {
          if (payload.new?.status === "finished") {
            clearOrganizerSession();
          }
          setRoom((prev) => {
            const incomingQuestions = payload.new?.question_data;
            const safeQuestions =
              Array.isArray(incomingQuestions) && incomingQuestions.length > 0
                ? incomingQuestions
                : prev?.question_data || localQuestionsRef.current;

            return {
              ...(prev || {}),
              ...payload.new,
              question_data: safeQuestions
            };
          });
        }
      )
      .subscribe();

    const fallbackInterval = setInterval(() => {
      loadPlayers(roomId);
      loadRoom(roomId);
    }, 2000);

    return () => {
      clearInterval(fallbackInterval);
      supabase.removeChannel(playersChannel);
      supabase.removeChannel(roomChannel);
    };
  }, [roomId]);

  // =========================================
  // 1A. VYTVORENIE MIESTNOSTI (NOTEBOOK)
  // =========================================

  async function createRoom() {
    setError("");

    if (!organizerPassword.trim()) {
      setError("Zadaj heslo organizátora.");
      return;
    }

    if (parsedQuestions.length === 0) {
      setError("Najprv vyber platný Word (.docx) súbor s otázkami.");
      return;
    }

    if (parseErrors.length > 0) {
      setError("Oprav chyby vo Word súbore (pozri zoznam nižšie).");
      return;
    }

    setLoading(true);

    try {
      const { data: passwordCorrect, error: passwordError } =
        await supabase.rpc("check_organizer_password", {
          input_password: organizerPassword.trim()
        });

      if (passwordError) throw passwordError;

      if (passwordCorrect !== true) {
        setError("Nesprávne heslo organizátora.");
        return;
      }

      let code = generateRoomCode();
      let codeExists = true;

      while (codeExists) {
        const { data, error: checkError } = await supabase
          .from("quiz_rooms")
          .select("id")
          .eq("room_code", code)
          .maybeSingle();

        if (checkError) throw checkError;

        if (!data) {
          codeExists = false;
        } else {
          code = generateRoomCode();
        }
      }

      const finalQuestions = prepareRandomizedQuestions(parsedQuestions);
      localQuestionsRef.current = finalQuestions;

      const { data, error: insertError } = await supabase
        .from("quiz_rooms")
        .insert([
          {
            room_code: code,
            title: quizTitle.trim() || "Test",
            total_questions: finalQuestions.length,
            current_question: 0,
            status: "waiting",
            question_data: finalQuestions
          }
        ])
        .select()
        .single();

      if (insertError) throw insertError;

      saveOrganizerSession(data.id, data.room_code, "board");
      setDeviceRole("board");
      setRoomCode(data.room_code);
      setRoomId(data.id);
      setRoom({
        ...data,
        question_data: finalQuestions
      });
      setPlayers([]);
    } catch (err) {
      console.error("Chyba pri vytváraní miestnosti:", err);
      setError("Miestnosť sa nepodarilo vytvoriť. " + (err?.message || ""));
    } finally {
      setLoading(false);
    }
  }

  // =========================================
  // 1B. PRIPOJENIE K EXISTUJÚCEMU TESTU (MOBIL / PO REŠTARTE)
  // =========================================

  async function connectMobileGrader(e, targetRole = "grader") {
    if (e) e.preventDefault();
    setError("");

    const cleanCode = joinRoomCodeInput.trim().toUpperCase();
    if (!cleanCode) {
      setError("Zadaj kód testu.");
      return;
    }

    if (!organizerPassword.trim()) {
      setError("Zadaj heslo organizátora.");
      return;
    }

    setLoading(true);

    try {
      const { data: passwordCorrect, error: passwordError } =
        await supabase.rpc("check_organizer_password", {
          input_password: organizerPassword.trim()
        });

      if (passwordError) throw passwordError;

      if (passwordCorrect !== true) {
        setError("Nesprávne heslo organizátora.");
        return;
      }

      const { data: roomData, error: roomError } = await supabase
        .from("quiz_rooms")
        .select("*")
        .eq("room_code", cleanCode)
        .maybeSingle();

      if (roomError) throw roomError;

      if (!roomData) {
        setError("Test s týmto kódom neexistuje.");
        return;
      }

      if (Array.isArray(roomData.question_data)) {
        localQuestionsRef.current = roomData.question_data;
      }

      if (roomData.status !== "finished") {
        saveOrganizerSession(roomData.id, roomData.room_code, targetRole);
      }

      setDeviceRole(targetRole);
      setRoomCode(roomData.room_code);
      setRoomId(roomData.id);
      setRoom(roomData);
    } catch (err) {
      console.error("Chyba pri pripojení k testu:", err);
      setError("Nepodarilo sa pripojiť k testu. " + (err?.message || ""));
    } finally {
      setLoading(false);
    }
  }

  // =========================================
  // SPUSTENIE TESTU
  // =========================================

  async function startTest() {
    if (!roomId) return;

    if (players.length === 0) {
      setError("Najprv sa musí pripojiť aspoň jeden žiak.");
      return;
    }

    setError("");
    setStarting(true);

    try {
      const { data, error: updateError } = await supabase
        .from("quiz_rooms")
        .update({
          status: "running",
          current_question: 1,
          started_at: new Date().toISOString()
        })
        .eq("id", roomId)
        .select()
        .single();

      if (updateError) throw updateError;

      setRoom((prev) => ({
        ...(prev || {}),
        ...data,
        question_data:
          Array.isArray(data?.question_data) && data.question_data.length > 0
            ? data.question_data
            : localQuestionsRef.current
      }));
    } catch (err) {
      console.error("Chyba pri spúšťaní testu:", err);
      setError("Test sa nepodarilo spustiť. " + (err?.message || ""));
    } finally {
      setStarting(false);
    }
  }

  // =========================================
  // OBODOVANIE TEXTOVEJ ODPOVEDE ŽIAKA (0 / 0,5 / 1)
  // =========================================

  async function gradeTextAnswer(playerId, qIndexKey, awardedPoints) {
    const key = `${playerId}-${qIndexKey}`;
    if (gradingKey === key) return;

    setGradingKey(key);
    setError("");

    try {
      const { data: freshPlayer, error: fetchError } = await supabase
        .from("quiz_players")
        .select("*")
        .eq("id", playerId)
        .single();

      if (fetchError || !freshPlayer) throw fetchError;

      const answersMap = normalizeAnswersMap(freshPlayer.current_answer);
      const targetAnswer = answersMap[qIndexKey];
      if (!targetAnswer) return;

      const updatedAnswers = {
        ...answersMap,
        [qIndexKey]: {
          ...targetAnswer,
          points: Number(awardedPoints),
          graded: true
        }
      };

      const newScore =
        Math.round(
          Object.values(updatedAnswers).reduce(
            (sum, item) => sum + Number(item?.points || 0),
            0
          ) * 100
        ) / 100;

      const { data: updatedPlayer, error: updateError } = await supabase
        .from("quiz_players")
        .update({
          current_answer: updatedAnswers,
          score: newScore
        })
        .eq("id", playerId)
        .select()
        .single();

      if (updateError) throw updateError;

      if (updatedPlayer) {
        setPlayers((prev) =>
          prev.map((p) => (p.id === updatedPlayer.id ? updatedPlayer : p))
        );
      }
    } catch (err) {
      console.error("Chyba pri bodovaní textovej odpovede:", err);
      setError("Nepodarilo sa uložiť hodnotenie odpovede.");
    } finally {
      setGradingKey(null);
    }
  }

  // =========================================
  // UKONČENIE TESTU
  // =========================================

  async function finishTest() {
    if (!roomId || !room) return;

    setError("");
    setFinishing(true);

    try {
      const { data, error: updateError } = await supabase
        .from("quiz_rooms")
        .update({
          status: "finished",
          finished_at: new Date().toISOString()
        })
        .eq("id", roomId)
        .select()
        .single();

      if (updateError) throw updateError;

      clearOrganizerSession();

      setRoom((prev) => ({
        ...(prev || {}),
        ...data,
        question_data:
          Array.isArray(data?.question_data) && data.question_data.length > 0
            ? data.question_data
            : localQuestionsRef.current
      }));
    } catch (err) {
      console.error("Chyba pri ukončení testu:", err);
      setError("Test sa nepodarilo ukončiť. " + (err?.message || ""));
    } finally {
      setFinishing(false);
    }
  }

  // =========================================
  // NÚDZOVÉ ZATVORENIE TESTU A VYMAZANIE RELÁCIE (BEZ F12)
  // =========================================

  async function forceCloseAndReset() {
    const confirmed = window.confirm(
      "Naozaj chceš núdzovo uzavrieť tento test a vymazať uloženú reláciu?"
    );
    if (!confirmed) return;

    setResetting(true);
    setError("");

    try {
      if (roomId && room?.status !== "finished") {
        await supabase
          .from("quiz_rooms")
          .update({
            status: "finished",
            finished_at: new Date().toISOString()
          })
          .eq("id", roomId);
      }
    } catch (err) {
      console.error("Chyba pri núdzovom uzatváraní testu v DB:", err);
    } finally {
      clearOrganizerSession();
      localQuestionsRef.current = [];
      setRoomCode(null);
      setRoomId(null);
      setRoom(null);
      setPlayers([]);
      setParsedQuestions([]);
      setParseErrors([]);
      setFileName("");
      setJoinRoomCodeInput("");
      setResetting(false);
    }
  }

  function handleExitOrganizer() {
    if (room?.status === "finished") {
      clearOrganizerSession();
    }
    goBack();
  }

  // =========================================
  // STAV A PREPOČET VÝSLEDKOV ŽIAKOV
  // =========================================

  const questionsList =
    Array.isArray(room?.question_data) && room.question_data.length > 0
      ? room.question_data
      : localQuestionsRef.current;

  const totalQuestions = Number(room?.total_questions || questionsList.length || 0);
  const testRunning = room?.status === "running";
  const testFinished = room?.status === "finished";

  function formatNumber(val) {
    const num = Math.round(Number(val || 0) * 100) / 100;
    return Number.isInteger(num) ? String(num) : num.toFixed(1).replace(".", ",");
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

    const gradedCount = answerEntries.filter((item) => item?.graded !== false).length;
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

  function formatPlayerName(name) {
    return String(name || "").trim().slice(0, 8);
  }

  const pendingTextSubmissions = [];
  for (const player of players) {
    const answersMap = normalizeAnswersMap(player.current_answer);
    for (const [qIdxKey, ans] of Object.entries(answersMap)) {
      if (ans?.type === "text" && !ans?.graded) {
        const qIdx = Number(qIdxKey);
        const qObj = questionsList[qIdx];
        pendingTextSubmissions.push({
          key: `${player.id}-${qIdxKey}`,
          playerId: player.id,
          playerName: formatPlayerName(player.name),
          qIndexKey: qIdxKey,
          questionNumber: qIdx + 1,
          questionText: qObj?.text || `Otázka č. ${qIdx + 1}`,
          referenceAnswer: qObj?.referenceAnswer || "",
          studentText: ans.text || ""
        });
      }
    }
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

  if (restoring) {
    return (
      <div className="app">
        <h2>⏳ Obnovujem reláciu organizátora...</h2>
      </div>
    );
  }

  // =========================================
  // OBRAZOVKA 2A: MOBILNÝ REŽIM (OPRAVOVANIE TEXTOVÝCH OTÁZOK)
  // =========================================

  if (roomCode && deviceRole === "grader") {
    return (
      <div className="app">
        <h1>📱 Opravovanie (Mobil)</h1>
        <h2>📝 {room?.title || quizTitle}</h2>

        <div
          style={{
            margin: "15px auto",
            padding: "16px",
            maxWidth: "560px",
            border: "2px solid #cbd5e1",
            borderRadius: "12px",
            background: "#fff"
          }}
        >
          <div style={{ fontSize: "15px", color: "#334155" }}>
            Kód testu: <strong>{roomCode}</strong> | Stav:{" "}
            <strong>
              {testFinished
                ? "Ukončený"
                : testRunning
                ? "Prebieha"
                : "Čaká na spustenie"}
            </strong>
          </div>

          <div
            style={{
              margin: "10px 0",
              padding: "8px 12px",
              border: "1px solid #cbd5e1",
              borderRadius: "8px",
              background: "#f8fafc",
              fontSize: "15px"
            }}
          >
            Dokončili celý test: <strong>{completedPlayersCount}</strong> z{" "}
            <strong>{players.length}</strong>
          </div>

          {testRunning && (
            <button
              onClick={finishTest}
              disabled={finishing}
              style={{
                fontSize: "15px",
                padding: "8px 16px",
                marginBottom: "8px"
              }}
            >
              {finishing ? "⏳ Ukončujem..." : "🏁 Ukončiť test"}
            </button>
          )}

          <hr />

          {pendingTextSubmissions.length === 0 ? (
            <div style={{ padding: "20px 10px", color: "#475569" }}>
              <p style={{ fontSize: "17px", fontWeight: "600", margin: "0 0 6px" }}>
                ✅ Žiadne neobodované textové odpovede
              </p>
              <p style={{ fontSize: "14px", margin: 0 }}>
                Keď niektorý žiak odošle textovú odpoveď, zobrazí sa automaticky tu.
              </p>
            </div>
          ) : (
            <div style={{ textAlign: "left" }}>
              <div
                style={{
                  fontWeight: "bold",
                  fontSize: "16px",
                  color: "#92400e",
                  marginBottom: "10px"
                }}
              >
                ✍️ Na vyhodnotenie ({pendingTextSubmissions.length}):
              </div>

              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: "12px"
                }}
              >
                {pendingTextSubmissions.map((item) => {
                  const isBusy = gradingKey === item.key;
                  return (
                    <div
                      key={item.key}
                      style={{
                        padding: "12px",
                        border: "2px solid #f59e0b",
                        borderRadius: "10px",
                        background: "#fffbeb"
                      }}
                    >
                      <div style={{ fontSize: "15px", color: "#1e293b" }}>
                        👤 <strong>{item.playerName}</strong> — Otázka č.{" "}
                        {item.questionNumber}:
                      </div>
                      <div
                        style={{
                          fontSize: "15px",
                          fontWeight: "bold",
                          color: "#0f172a",
                          marginTop: "2px"
                        }}
                      >
                        {item.questionText}
                      </div>

                      {item.referenceAnswer && (
                        <div
                          style={{
                            fontSize: "13px",
                            color: "#15803d",
                            marginTop: "4px"
                          }}
                        >
                          Vzorová odpoveď: {item.referenceAnswer}
                        </div>
                      )}

                      <div
                        style={{
                          margin: "10px 0",
                          padding: "10px",
                          background: "#ffffff",
                          border: "1px solid #cbd5e1",
                          borderRadius: "8px",
                          fontSize: "17px",
                          fontWeight: "600",
                          color: "#0f172a"
                        }}
                      >
                        „{item.studentText}“
                      </div>

                      <div style={{ display: "flex", gap: "8px" }}>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() =>
                            gradeTextAnswer(item.playerId, item.qIndexKey, 0)
                          }
                          style={{
                            flex: 1,
                            padding: "12px",
                            fontSize: "17px",
                            backgroundColor: "#fee2e2",
                            borderColor: "#dc2626",
                            color: "#7f1d1d"
                          }}
                        >
                          0 b.
                        </button>

                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() =>
                            gradeTextAnswer(item.playerId, item.qIndexKey, 0.5)
                          }
                          style={{
                            flex: 1,
                            padding: "12px",
                            fontSize: "17px",
                            backgroundColor: "#fef9c3",
                            borderColor: "#ca8a04",
                            color: "#713f12"
                          }}
                        >
                          0,5 b.
                        </button>

                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() =>
                            gradeTextAnswer(item.playerId, item.qIndexKey, 1)
                          }
                          style={{
                            flex: 1,
                            padding: "12px",
                            fontSize: "17px",
                            backgroundColor: "#dcfce7",
                            borderColor: "#16a34a",
                            color: "#14532d"
                          }}
                        >
                          1 b.
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {error && (
            <p style={{ color: "red", fontWeight: "bold", marginTop: "12px" }}>
              {error}
            </p>
          )}
        </div>

        <div
          style={{
            display: "flex",
            gap: "10px",
            justifyContent: "center",
            flexWrap: "wrap"
          }}
        >
          <button onClick={handleExitOrganizer}>⬅ Späť</button>

          <button
            type="button"
            onClick={forceCloseAndReset}
            disabled={resetting}
            style={{
              backgroundColor: "#fee2e2",
              borderColor: "#dc2626",
              color: "#7f1d1d"
            }}
          >
            {resetting
              ? "⏳ Zatváram..."
              : "🗑️ Zavrieť test a resetovať obrazovku"}
          </button>
        </div>
      </div>
    );
  }

  // =========================================
  // OBRAZOVKA 2B: NOTEBOOK / MONITOR PRE ŽIAKOV
  // =========================================

  if (roomCode && deviceRole === "board") {
    return (
      <div className="app">
        <h1>{testRunning || testFinished ? "📺 Priebežné výsledky" : "👑 Organizátor testu"}</h1>
        <h2>📝 {room?.title || quizTitle}</h2>

        <div
          style={{
            margin: "15px auto",
            padding: "16px",
            maxWidth: "560px",
            border: "2px solid #ccc",
            borderRadius: "12px",
            background: "#fff"
          }}
        >
          {!testRunning && !testFinished ? (
            <>
              <p style={{ margin: "4px 0" }}>Kód testu pre žiakov (aj pre mobil):</p>

              <div
                style={{
                  fontSize: "42px",
                  fontWeight: "bold",
                  letterSpacing: "8px",
                  margin: "8px 0"
                }}
              >
                {roomCode}
              </div>
            </>
          ) : (
            <>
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
            </>
          )}

          <hr />

          {!testRunning && !testFinished && (
            <>
              <p style={{ margin: "4px 0" }}>
                <strong>Počet otázok:</strong> {totalQuestions}
              </p>

              <hr />

              <h3 style={{ margin: "8px 0" }}>
                👥 Pripojení žiaci: {players.length}
              </h3>

              {players.length === 0 ? (
                <p>⏳ Zatiaľ sa nepripojil žiadny žiak.</p>
              ) : (
                <div
                  style={{
                    marginTop: "10px",
                    display: "flex",
                    flexDirection: "column",
                    gap: "4px"
                  }}
                >
                  {sortedPlayers.map((player, index) => (
                    <div
                      key={player.id}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        padding: "6px 10px",
                        border: "1px solid #ccc",
                        borderRadius: "6px",
                        background: "#f5f5f5",
                        fontSize: "15px"
                      }}
                    >
                      <strong>
                        {index + 1}. {formatPlayerName(player.name)}
                      </strong>
                      <span style={{ color: "#666", fontSize: "13px" }}>
                        Pripojený
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {error && (
                <p style={{ color: "red", fontWeight: "bold" }}>{error}</p>
              )}

              <br />

              <button
                onClick={startTest}
                disabled={starting || players.length === 0}
                style={{ fontSize: "18px", padding: "12px 24px" }}
              >
                {starting ? "⏳ Spúšťam test..." : "🚀 Spustiť test"}
              </button>
            </>
          )}

          {testRunning && (
            <>
              <div
                style={{
                  margin: "10px 0 14px",
                  padding: "8px 12px",
                  border: "2px solid #4caf50",
                  borderRadius: "10px",
                  fontSize: "15px"
                }}
              >
                Dokončili celý test: <strong>{completedPlayersCount}</strong> z{" "}
                <strong>{players.length}</strong>
              </div>

              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: "5px",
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
                        padding: "6px 10px",
                        border: score.isFinishedPlayer
                          ? "1px solid #66bb6a"
                          : "1px solid #90caf9",
                        borderRadius: "6px",
                        background: score.isFinishedPlayer ? "#c8e6c9" : "#e3f2fd",
                        fontSize: "16px",
                        lineHeight: "1.25"
                      }}
                    >
                      <strong>
                        {index + 1}. {formatPlayerName(player.name)}{" "}
                        <span
                          style={{
                            fontWeight: "normal",
                            fontSize: "13px",
                            color: "#333"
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
                        <span style={{ color: "#222", fontWeight: "bold" }}>
                          ({score.percentage} %)
                        </span>
                      </span>
                    </div>
                  );
                })}
              </div>

              <button
                onClick={finishTest}
                disabled={finishing}
                style={{
                  fontSize: "16px",
                  padding: "10px 20px",
                  marginTop: "16px"
                }}
              >
                {finishing ? "⏳ Ukončujem..." : "🏁 Ukončiť test"}
              </button>
            </>
          )}

          {testFinished && (
            <>
              <h2>🏁 Test je ukončený</h2>
              <h3>🏆 Konečné poradie</h3>

              <div
                style={{
                  marginTop: "10px",
                  display: "flex",
                  flexDirection: "column",
                  gap: "5px"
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
                        padding: "6px 10px",
                        border: "1px solid #ccc",
                        borderRadius: "6px",
                        background: "#f5f5f5",
                        fontSize: "16px"
                      }}
                    >
                      <strong>
                        {index + 1}. {formatPlayerName(player.name)}
                      </strong>

                      <span>
                        <span style={{ color: "green", fontWeight: "bold" }}>
                          {score.correctText}
                        </span>
                        {" / "}
                        <span style={{ color: "red", fontWeight: "bold" }}>
                          {score.wrongText}
                        </span>
                        {" / "}
                        <strong>{score.total}</strong>{" "}
                        <span style={{ color: "#333", fontWeight: "bold" }}>
                          ({score.percentage} %)
                        </span>
                      </span>
                    </div>
                  );
                })}
              </div>
            </>
          )}

          {error && (testRunning || testFinished) && (
            <p style={{ color: "red", fontWeight: "bold" }}>{error}</p>
          )}
        </div>

        <div
          style={{
            display: "flex",
            gap: "10px",
            justifyContent: "center",
            flexWrap: "wrap"
          }}
        >
          <button onClick={handleExitOrganizer}>⬅ Späť</button>

          <button
            type="button"
            onClick={forceCloseAndReset}
            disabled={resetting}
            style={{
              backgroundColor: "#fee2e2",
              borderColor: "#dc2626",
              color: "#7f1d1d"
            }}
          >
            {resetting
              ? "⏳ Zatváram..."
              : "🗑️ Zavrieť test a resetovať obrazovku"}
          </button>
        </div>
      </div>
    );
  }

  // =========================================
  // OBRAZOVKA 1: VÝBER REŽIMU
  // =========================================

  const imagesCount = parsedQuestions.filter((q) => Boolean(q.image)).length;
  const textQuestionsCount = parsedQuestions.filter((q) => q.type === "text").length;

  return (
    <div className="app">
      <h1>👑 Organizátor testu</h1>

      <div
        style={{
          display: "flex",
          justifyContent: "center",
          gap: "8px",
          margin: "12px auto",
          maxWidth: "520px"
        }}
      >
        <button
          type="button"
          onClick={() => {
            setError("");
            setEntryTab("create");
          }}
          style={{
            flex: 1,
            backgroundColor: entryTab === "create" ? "#2563eb" : "#ffffff",
            color: entryTab === "create" ? "#ffffff" : "#0f172a",
            borderColor: entryTab === "create" ? "#2563eb" : "#94a3b8"
          }}
        >
          💻 Vytvoriť test (Notebook)
        </button>

        <button
          type="button"
          onClick={() => {
            setError("");
            setEntryTab("grader");
          }}
          style={{
            flex: 1,
            backgroundColor: entryTab === "grader" ? "#2563eb" : "#ffffff",
            color: entryTab === "grader" ? "#ffffff" : "#0f172a",
            borderColor: entryTab === "grader" ? "#2563eb" : "#94a3b8"
          }}
        >
          📱 Opravovať / Pripojiť sa
        </button>
      </div>

      {entryTab === "grader" ? (
        <form
          onSubmit={(e) => connectMobileGrader(e, "grader")}
          style={{
            margin: "15px auto",
            padding: "20px",
            maxWidth: "520px",
            border: "2px solid #ccc",
            borderRadius: "12px",
            background: "#fff"
          }}
        >
          <p style={{ marginTop: 0, color: "#475569" }}>
            Zadaj kód testu a heslo organizátora pre pripojenie k bežiacemu testu:
          </p>

          <p>
            <strong>1. Kód testu:</strong>
          </p>
          <input
            type="text"
            maxLength={6}
            value={joinRoomCodeInput}
            onChange={(e) => setJoinRoomCodeInput(e.target.value.toUpperCase())}
            placeholder="Napr. A7K9"
            className="text-input code-input"
            style={{ width: "280px", maxWidth: "90%" }}
          />

          <p style={{ marginTop: "18px" }}>
            <strong>2. Heslo organizátora:</strong>
          </p>
          <input
            type="password"
            value={organizerPassword}
            onChange={(e) => setOrganizerPassword(e.target.value)}
            placeholder="Zadaj heslo"
            autoComplete="off"
            style={{
              fontSize: "18px",
              padding: "10px",
              width: "280px",
              maxWidth: "90%"
            }}
          />

          {error && (
            <p style={{ color: "red", fontWeight: "bold" }}>{error}</p>
          )}

          <div
            style={{
              display: "flex",
              gap: "8px",
              flexWrap: "wrap",
              justifyContent: "center",
              marginTop: "18px"
            }}
          >
            <button
              type="submit"
              disabled={loading}
              style={{
                fontSize: "16px",
                padding: "12px 18px"
              }}
            >
              {loading ? "⏳ Pripájam..." : "✍️ Opravovať (Mobil)"}
            </button>

            <button
              type="button"
              disabled={loading}
              onClick={() => connectMobileGrader(null, "board")}
              style={{
                fontSize: "16px",
                padding: "12px 18px"
              }}
            >
              📺 Otvoriť tabuľu (Notebook)
            </button>
          </div>
        </form>
      ) : (
        <div
          style={{
            margin: "15px auto",
            padding: "20px",
            maxWidth: "520px",
            border: "2px solid #ccc",
            borderRadius: "12px",
            background: "#fff"
          }}
        >
          <p style={{ marginTop: 0, color: "#475569" }}>
            Nahraj súbor z Wordu (.docx) s pripravenými otázkami:
          </p>

          <p>
            <strong>1. Heslo organizátora:</strong>
          </p>
          <input
            type="password"
            value={organizerPassword}
            onChange={(e) => setOrganizerPassword(e.target.value)}
            placeholder="Zadaj heslo"
            autoComplete="off"
            style={{
              fontSize: "18px",
              padding: "10px",
              width: "280px",
              maxWidth: "90%"
            }}
          />

          <p style={{ marginTop: "18px" }}>
            <strong>2. Súbor s otázkami (.docx):</strong>
          </p>
          <input
            type="file"
            accept=".docx"
            onChange={handleFileUpload}
            style={{ fontSize: "16px" }}
          />

          {fileName && (
            <p style={{ fontSize: "14px", color: "#333", marginTop: "8px" }}>
              Vybraný súbor: <strong>{fileName}</strong>
            </p>
          )}

          {parsedQuestions.length > 0 && (
            <div
              style={{
                margin: "12px 0",
                padding: "10px",
                background: "#e8f5e9",
                border: "1px solid #66bb6a",
                borderRadius: "8px",
                fontSize: "15px"
              }}
            >
              ✅ Načítaných otázok: <strong>{parsedQuestions.length}</strong> (z
              toho s obrázkom: <strong>{imagesCount}</strong>, textových:{" "}
              <strong>{textQuestionsCount}</strong>)
            </div>
          )}

          {parseErrors.length > 0 && (
            <div
              style={{
                margin: "12px 0",
                padding: "10px",
                background: "#ffebee",
                border: "1px solid #ef5350",
                borderRadius: "8px",
                textAlign: "left",
                fontSize: "14px",
                color: "#b71c1c"
              }}
            >
              <strong>⚠️ Chyby v dokumente:</strong>
              <ul style={{ margin: "6px 0 0 18px", padding: 0 }}>
                {parseErrors.map((errText, i) => (
                  <li key={i}>{errText}</li>
                ))}
              </ul>
            </div>
          )}

          <p style={{ marginTop: "18px" }}>
            <strong>3. Názov testu (voliteľné):</strong>
          </p>
          <input
            type="text"
            value={quizTitle}
            onChange={(e) => setQuizTitle(e.target.value)}
            placeholder="Napr. Ochrana rastlín - škodcovia"
            style={{
              fontSize: "16px",
              padding: "10px",
              width: "280px",
              maxWidth: "90%"
            }}
          />

          {error && (
            <p style={{ color: "red", fontWeight: "bold" }}>{error}</p>
          )}

          <button
            onClick={createRoom}
            disabled={loading || parsedQuestions.length === 0 || parseErrors.length > 0}
            style={{
              fontSize: "18px",
              padding: "12px 24px",
              marginTop: "18px"
            }}
          >
            {loading ? "⏳ Vytváram test..." : "🚀 Vytvoriť spoločný test"}
          </button>
        </div>
      )}

      <button onClick={handleExitOrganizer}>⬅ Späť</button>
    </div>
  );
}

export default QuizOrganizer;