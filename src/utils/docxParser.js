import mammoth from "mammoth";

function resizeBase64Image(base64Src, maxWidth = 800, quality = 0.8) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      let width = img.width;
      let height = img.height;

      if (width > maxWidth) {
        height = Math.round((height * maxWidth) / width);
        width = maxWidth;
      }

      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;

      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);

      resolve(canvas.toDataURL("image/jpeg", quality));
    };
    img.onerror = () => {
      resolve(base64Src);
    };
    img.src = base64Src;
  });
}

export async function parseDocxQuestions(file) {
  const arrayBuffer = await file.arrayBuffer();

  const result = await mammoth.convertToHtml(
    { arrayBuffer },
    {
      convertImage: mammoth.images.imgElement((image) => {
        return image.read("base64").then(async (imageBuffer) => {
          const rawSrc = `data:${image.contentType};base64,${imageBuffer}`;
          const resizedSrc = await resizeBase64Image(rawSrc, 800, 0.8);
          return {
            src: resizedSrc
          };
        });
      })
    }
  );

  const parser = new DOMParser();
  const doc = parser.parseFromString(result.value, "text/html");

  // Rozbalíme aj položky <li> z Word odrážkových/číslovaných zoznamov na samostatné bloky
  const blocks = [];
  for (const child of Array.from(doc.body.children)) {
    if (child.tagName === "UL" || child.tagName === "OL") {
      for (const li of Array.from(child.querySelectorAll(":scope > li"))) {
        blocks.push(li);
      }
    } else {
      blocks.push(child);
    }
  }

  const questions = [];
  let currentQuestion = null;

  for (const el of blocks) {
    const img = el.querySelector("img") || (el.tagName === "IMG" ? el : null);
    const imgSrc = img ? img.getAttribute("src") : null;
    const rawText = (el.textContent || "").trim();

    // 1. NAJPRV skontrolujeme, či tento blok nezačína NOVOU otázkou
    const starBeforeNumberMatch = rawText.match(/^\*+\s*(\d+)[\.\)]\s*(.+)$/);
    const numberBeforeStarMatch = rawText.match(/^(\d+)[\.\)]\s*\*+\s*(.+)$/);
    const normalQuestionMatch = rawText.match(/^(\d+)[\.\)]\s*(.+)$/);

    if (starBeforeNumberMatch || numberBeforeStarMatch || normalQuestionMatch) {
      if (currentQuestion) {
        questions.push(currentQuestion);
      }

      const explicitTextQuestion = Boolean(
        starBeforeNumberMatch || numberBeforeStarMatch
      );
      const match =
        starBeforeNumberMatch || numberBeforeStarMatch || normalQuestionMatch;

      currentQuestion = {
        questionNumber: Number(match[1]),
        explicitText: explicitTextQuestion,
        type: explicitTextQuestion ? "text" : "choice",
        text: match[2].trim(),
        // Ak bol obrázok vložený priamo v odseku s touto novou otázkou, patrí TEJTO novej otázke
        image: imgSrc,
        options: [],
        correctIndices: [],
        referenceAnswer: ""
      };
      continue;
    }

    // 2. Ak to NIE JE nová otázka a blok obsahuje obrázok, priradíme ho aktuálnej otázke
    if (imgSrc && currentQuestion) {
      currentQuestion.image = imgSrc;
    }

    if (!rawText) {
      continue;
    }

    if (currentQuestion) {
      // Vzorová odpoveď pre učiteľa pri textovej otázke
      if (currentQuestion.explicitText) {
        const cleanHint = rawText.replace(/^[\*\-–—]+\s*/, "").trim();
        if (cleanHint) {
          currentQuestion.referenceAnswer = currentQuestion.referenceAnswer
            ? `${currentQuestion.referenceAnswer} | ${cleanHint}`
            : cleanHint;
        }
        continue;
      }

      let optionText = rawText;
      let isCorrect = false;

      // Podpora pre * alebo - na začiatku správnej odpovede
      if (/^[\*\-–—]\s*/.test(optionText)) {
        isCorrect = true;
        optionText = optionText.replace(/^[\*\-–—]+\s*/, "").trim();
      } else if (optionText.endsWith("*")) {
        isCorrect = true;
        optionText = optionText.replace(/\s*\*+$/, "").trim();
      }

      // Podpora pre tučné písmo (Bold) celej odpovede
      if (!isCorrect && el.querySelector("strong, b")) {
        const boldText = (
          el.querySelector("strong, b").textContent || ""
        ).trim();
        if (boldText === rawText) {
          isCorrect = true;
        }
      }

      // Odstránenie prípadného písmena možnosti (a), b., C)...)
      optionText = optionText.replace(/^[a-fA-F][\.\)]\s*/, "").trim();

      if (optionText) {
        const optionIndex = currentQuestion.options.length;
        currentQuestion.options.push(optionText);

        if (isCorrect) {
          currentQuestion.correctIndices.push(optionIndex);
        }
      }
    }
  }

  if (currentQuestion) {
    questions.push(currentQuestion);
  }

  const errors = [];
  questions.forEach((q, idx) => {
    const num = q.questionNumber || idx + 1;

    if (!q.explicitText && q.options.length === 0) {
      q.type = "text";
    }

    delete q.explicitText;

    if (q.type !== "text" && q.options.length < 2) {
      errors.push(
        `Otázka č. ${num} ("${q.text}") má menej ako 2 možnosti.`
      );
    }
    if (q.type === "text" && !q.text) {
      errors.push(`Textová otázka č. ${num} nemá zadaný text.`);
    }
  });

  if (questions.length === 0) {
    errors.push(
      "V súbore sa nenašli žiadne otázky. Každá otázka musí začínať číslom a bodkou (napr. 1. Otázka)."
    );
  }

  return {
    questions,
    errors
  };
}