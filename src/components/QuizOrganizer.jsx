import { useEffect, useRef, useState } from "react";
import { supabase } from "../supabase/supabaseClient";
import { parseDocxQuestions } from "../utils/docxParser";

// Pomocná funkcia na spravodlivý výpočet bodov za jednu otázku (0 až 1 bod)
export function calculateQuestionPoints(selectedIndices, correctIndices) {
  const selected = Array.isArray(selectedIndices)
    ? selectedIndices.map(Number)
    : [];
  const correct = Array.isArray(correctIndices)
    ? correctIndices.map(Number)
    : [];

  // Prípad 1: Nie je správna žiadna možnosť
  if (correct.length === 0) {
    return selected.length === 0 ? 1 : 0;
  }

  // Prípad 2: Je správna 1 alebo viac možností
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

function QuizOrganizer({ goBack }) {
  const [organizerPassword, setOrganizerPassword] = useState("");
  const [quizTitle, setQuizTitle] = useState("");

  const [parsedQuestions, setParsedQuestions] = useState([]);
  const [parseErrors, setParseErrors] = useState([]);
  const [fileName, setFileName] = useState("");

  const [roomCode, setRoomCode] = useState(null);
  const [roomId, setRoomId] = useState(null);
  const [room, setRoom] = useState(null);
  const [players, setPlayers] = useState([]);

  const [loading, setLoading] = useState(false);
  const [starting, setStarting] = useState(false);
  const [changingQuestion, setChangingQuestion] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [error, setError] = useState("");

  const processedAnswersRef = useRef(new Set());
  const localQuestionsRef = useRef([]);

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
  // AKTUÁLNA OTÁZKA
  // =========================================

  function getCurrentQuestion() {
    const questionNumber = Number(room?.current_question || 0);
    if (questionNumber < 1) return null;

    const dbQuestions = Array.isArray(room?.question_data)
      ? room.question_data
      : [];

    const questions =
      dbQuestions.length > 0 ? dbQuestions : localQuestionsRef.current;

    return questions[questionNumber - 1] || null;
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
    }, 1000);

    return () => {
      clearInterval(fallbackInterval);
      supabase.removeChannel(playersChannel);
      supabase.removeChannel(roomChannel);
    };
  }, [roomId]);

  // =========================================
  // VYTVORENIE MIESTNOSTI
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

      processedAnswersRef.current = new Set();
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

      processedAnswersRef.current = new Set();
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
  // VYHODNOTENIE AKTUÁLNEJ OTÁZKY DO DB
  // =========================================

  async function evaluateCurrentQuestion() {
    const currentQNum = Number(room?.current_question || 0);
    const currentQ = getCurrentQuestion();

    if (currentQNum < 1 || !currentQ) return;

    for (const player of players) {
      const answerKey = `${player.id}-${currentQNum}`;
      if (processedAnswersRef.current.has(answerKey)) continue;
      processedAnswersRef.current.add(answerKey);

      if (!player.answered) continue;

      const earnedPoints = calculateQuestionPoints(
        player.current_answer,
        currentQ.correctIndices
      );

      if (earnedPoints > 0) {
        const newScore =
          Math.round((Number(player.score || 0) + earnedPoints) * 100) / 100;

        const { data, error } = await supabase
          .from("quiz_players")
          .update({ score: newScore })
          .eq("id", player.id)
          .select()
          .single();

        if (!error && data) {
          setPlayers((prev) =>
            prev.map((p) => (p.id === data.id ? data : p))
          );
        }
      }
    }
  }

  // =========================================
  // ĎALŠIA OTÁZKA
  // =========================================

  async function nextQuestion() {
    if (!roomId || !room) return;

    const currentQNum = Number(room.current_question || 0);
    const totalQ = Number(room.total_questions || 0);

    if (currentQNum < 1 || currentQNum > totalQ) return;

    setError("");
    setChangingQuestion(true);

    try {
      await evaluateCurrentQuestion();

      if (currentQNum >= totalQ) return;

      const { error: resetError } = await supabase
        .from("quiz_players")
        .update({
          current_answer: [],
          answered: false
        })
        .eq("room_id", roomId);

      if (resetError) throw resetError;

      const { data, error: updateError } = await supabase
        .from("quiz_rooms")
        .update({
          current_question: currentQNum + 1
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
      console.error("Chyba pri prechode na ďalšiu otázku:", err);
      setError("Nepodarilo sa prejsť na ďalšiu otázku. " + (err?.message || ""));
    } finally {
      setChangingQuestion(false);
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
      const currentQNum = Number(room.current_question || 0);
      const totalQ = Number(room.total_questions || 0);

      if (room.status === "running" && currentQNum === totalQ) {
        await evaluateCurrentQuestion();
      }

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
  // STAV A OKAMŽITÝ PREPOČET VÝSLEDKOV
  // =========================================

  const currentQuestionNumber = Number(room?.current_question || 0);
  const totalQuestions = Number(room?.total_questions || 0);
  const currentQObj = getCurrentQuestion();

  const answeredPlayers = players.filter((p) => p.answered).length;
  const testRunning = room?.status === "running";
  const testFinished = room?.status === "finished";

  function formatNumber(val) {
    const num = Math.round(Number(val || 0) * 100) / 100;
    return Number.isInteger(num) ? String(num) : num.toFixed(1).replace(".", ",");
  }

  function getPlayerScoreText(player) {
    let points = Number(player.score || 0);
    const answerKey = `${player.id}-${currentQuestionNumber}`;
    const isCurrentEvaluated = processedAnswersRef.current.has(answerKey);

    if (
      testRunning &&
      player.answered &&
      !isCurrentEvaluated &&
      currentQObj
    ) {
      points += calculateQuestionPoints(
        player.current_answer,
        currentQObj.correctIndices
      );
    }

    points = Math.round(points * 100) / 100;

    let evaluatedCount = 0;
    if (testFinished) {
      evaluatedCount = totalQuestions;
    } else if (testRunning && currentQuestionNumber > 0) {
      evaluatedCount =
        player.answered || isCurrentEvaluated
          ? currentQuestionNumber
          : currentQuestionNumber - 1;
    }

    const lostPoints = Math.max(
      0,
      Math.round((evaluatedCount - points) * 100) / 100
    );

    const percentage =
      evaluatedCount > 0 ? Math.round((points / evaluatedCount) * 100) : 0;

    return {
      correctText: formatNumber(points),
      wrongText: formatNumber(lostPoints),
      points,
      total: totalQuestions,
      percentage
    };
  }

  function formatPlayerName(name) {
    return String(name || "").trim().slice(0, 8);
  }

  const sortedPlayers = [...players].sort((a, b) => {
    const scoreA = getPlayerScoreText(a);
    const scoreB = getPlayerScoreText(b);
    if (scoreB.points !== scoreA.points) {
      return scoreB.points - scoreA.points;
    }
    return scoreB.percentage - scoreA.percentage;
  });

  // =========================================
  // OBRAZOVKA 2: ČAKÁREŇ / PRIEBEH / KONIEC
  // =========================================

  if (roomCode) {
    const correctList =
      currentQObj && Array.isArray(currentQObj.correctIndices)
        ? currentQObj.correctIndices.map((idx) => currentQObj.options[idx])
        : [];

    return (
      <div className="app">
        <h1>👑 Organizátor testu</h1>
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
          <p style={{ margin: "4px 0" }}>Kód testu pre žiakov:</p>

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

          <hr />

          <p style={{ margin: "4px 0" }}>
            <strong>Počet otázok:</strong> {totalQuestions}
          </p>

          {/* AKTUÁLNA OTÁZKA */}
          {testRunning && (
            <>
              <hr />
              <h2 style={{ margin: "8px 0" }}>
                📝 Otázka {currentQuestionNumber} / {totalQuestions}
              </h2>

              {currentQObj && (
                <div
                  key={`org-q-${currentQuestionNumber}`}
                  style={{
                    margin: "10px 0",
                    padding: "12px",
                    border: "2px solid #2196f3",
                    borderRadius: "10px",
                    background: "#e3f2fd",
                    textAlign: "left"
                  }}
                >
                  <div style={{ fontSize: "18px", fontWeight: "bold", marginBottom: "8px" }}>
                    {currentQObj.text}
                  </div>

                  {currentQObj.image && (
                    <img
                      src={currentQObj.image}
                      alt="Obrázok k otázke"
                      style={{
                        maxWidth: "100%",
                        maxHeight: "200px",
                        display: "block",
                        margin: "8px auto",
                        borderRadius: "6px"
                      }}
                    />
                  )}

                  <div style={{ fontSize: "14px", color: "#1b5e20", marginTop: "6px" }}>
                    ✅ Správne odpovede:{" "}
                    <strong>
                      {correctList.length > 0
                        ? correctList.join(" | ")
                        : "Žiadna možnosť nie je správna"}
                    </strong>
                  </div>
                </div>
              )}

              <div
                style={{
                  margin: "10px 0",
                  padding: "8px 12px",
                  border: "2px solid #4caf50",
                  borderRadius: "10px",
                  fontSize: "15px"
                }}
              >
                Odpovedalo: <strong>{answeredPlayers}</strong> z{" "}
                <strong>{players.length}</strong>
              </div>

              <button
                onClick={nextQuestion}
                disabled={changingQuestion}
                style={{ fontSize: "16px", padding: "10px 20px" }}
              >
                {changingQuestion
                  ? "⏳ Vyhodnocujem..."
                  : currentQuestionNumber >= totalQuestions
                  ? "✅ Vyhodnotiť poslednú otázku"
                  : "➡ Ďalšia otázka"}
              </button>

              {currentQuestionNumber >= totalQuestions && (
                <>
                  <br />
                  <button
                    onClick={finishTest}
                    disabled={finishing}
                    style={{
                      fontSize: "16px",
                      padding: "10px 20px",
                      marginTop: "6px"
                    }}
                  >
                    {finishing ? "⏳ Ukončujem..." : "🏁 Ukončiť test"}
                  </button>
                </>
              )}
            </>
          )}

          {/* TEST UKONČENÝ */}
          {testFinished && (
            <>
              <hr />
              <h2>🏁 Test je ukončený</h2>
              <h3>👥 Výsledky žiakov</h3>

              <div
                style={{
                  marginTop: "10px",
                  display: "flex",
                  flexDirection: "column",
                  gap: "4px"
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
                        fontSize: "15px"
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

          {/* ČAKÁREŇ */}
          {!testRunning && !testFinished && (
            <>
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

          {/* ZOZNAM HRÁČOV POČAS TESTU */}
          {testRunning && (
            <div style={{ marginTop: "14px", textAlign: "left" }}>
              <hr />
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: "4px"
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
                        padding: "5px 10px",
                        border: player.answered
                          ? "1px solid #66bb6a"
                          : "1px solid #ef5350",
                        borderRadius: "6px",
                        background: player.answered ? "#c8e6c9" : "#ffcdd2",
                        fontSize: "15px",
                        lineHeight: "1.2"
                      }}
                    >
                      <strong>
                        {index + 1}. {formatPlayerName(player.name)}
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
            </div>
          )}

          {error && (testRunning || testFinished) && (
            <p style={{ color: "red", fontWeight: "bold" }}>{error}</p>
          )}
        </div>

        <button onClick={goBack}>⬅ Späť</button>
      </div>
    );
  }

  // =========================================
  // OBRAZOVKA 1: NAHRATIE .DOCX A VYTVORENIE TESTU
  // =========================================

  const imagesCount = parsedQuestions.filter((q) => Boolean(q.image)).length;

  return (
    <div className="app">
      <h1>👑 Organizátor testu</h1>
      <p>Nahraj súbor z Wordu (.docx) s pripravenými otázkami:</p>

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
            toho s obrázkom: <strong>{imagesCount}</strong>)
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

      <button onClick={goBack}>⬅ Späť</button>
    </div>
  );
}

export default QuizOrganizer;