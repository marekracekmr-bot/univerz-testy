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

/**
 * Formát zápisu vo Worde (.docx):
 * 1. Výberová otázka:
 *    Začína číslom a bodkou (napr. "1. Text otázky" alebo "1) Text otázky")
 *    Pod ňou sú uvedené možnosti odpovede (2 a viac riadkov) a prípadne obrázok.
 *    Správne odpovede sú označené hviezdičkou * (napr. "* Krojidlo") alebo hrubým písmom (Bold).
 *
 * 2. Otvorená textová otázka (dopisovanie odpovede žiakom):
 *    - Buď pod otázkou vo Worde nie sú žiadne možnosti odpovede (iba samotná otázka a prípadne obrázok),
 *    - alebo je pred otázkou hviezdička * (napr. "* 2. Popíš funkciu krojidla."), vtedy sa riadok pod ňou uloží ako vzorová odpoveď pre učiteľa.
 */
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

  const blocks = Array.from(doc.body.children);
  const questions = [];
  let currentQuestion = null;

  for (const el of blocks) {
    const img = el.querySelector("img") || (el.tagName === "IMG" ? el : null);
    const rawText = (el.textContent || "").trim();

    if (img && currentQuestion) {
      currentQuestion.image = img.getAttribute("src");
    }

    if (!rawText) {
      continue;
    }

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
        image: img ? img.getAttribute("src") : null,
        options: [],
        correctIndices: [],
        referenceAnswer: ""
      };
      continue;
    }

    if (currentQuestion) {
      if (currentQuestion.explicitText) {
        const cleanHint = rawText.replace(/^\*+\s*/, "").trim();
        if (cleanHint) {
          currentQuestion.referenceAnswer = currentQuestion.referenceAnswer
            ? `${currentQuestion.referenceAnswer} | ${cleanHint}`
            : cleanHint;
        }
        continue;
      }

      let optionText = rawText;
      let isCorrect = false;

      if (optionText.startsWith("*")) {
        isCorrect = true;
        optionText = optionText.replace(/^\*+\s*/, "").trim();
      } else if (optionText.endsWith("*")) {
        isCorrect = true;
        optionText = optionText.replace(/\s*\*+$/, "").trim();
      }

      if (!isCorrect && el.querySelector("strong, b")) {
        const boldText = (
          el.querySelector("strong, b").textContent || ""
        ).trim();
        if (boldText === rawText) {
          isCorrect = true;
        }
      }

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

  // Ak otázka nemá pod sebou žiadne možnosti odpovede, automaticky sa prepne na otvorenú textovú otázku
  const errors = [];
  questions.forEach((q, idx) => {
    const num = q.questionNumber || idx + 1;

    if (!q.explicitText && q.options.length === 0) {
      q.type = "text";
    }

    delete q.explicitText;

    if (q.type !== "text" && q.options.length < 2) {
      errors.push(
        `Otázka č. ${num} ("${q.text}") má len 1 možnosť. Pre výberovú otázku zadaj aspoň 2 možnosti, alebo ich vymaž pre textovú odpoveď.`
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