import mammoth from "mammoth";

/**
 * Zmenší obrázok na max. šírku 800 px a komprimuje ho do JPEG (80 %),
 * aby mal len pár desiatok kB a nezasekával databázu ani mobily žiakov.
 */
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
 * Každá otázka začína číslom a bodkou (napr. "1. Text otázky" alebo "1) Text otázky")
 * Pod ňou môže byť vložený obrázok (cez Ctrl+V alebo Vložiť -> Obrázok)
 * Pod otázkou sú 2 až 6 možností (riadky pod otázkou)
 * Správna odpoveď je označená hviezdičkou * na začiatku (napr. "* Krojidlo")
 * alebo hrubým písmom (Bold) vo Worde.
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

    const questionMatch = rawText.match(/^(\d+)[\.\)]\s*(.+)$/);

    if (questionMatch) {
      if (currentQuestion) {
        questions.push(currentQuestion);
      }

      currentQuestion = {
        questionNumber: Number(questionMatch[1]),
        text: questionMatch[2].trim(),
        image: img ? img.getAttribute("src") : null,
        options: [],
        correctIndex: -1
      };
      continue;
    }

    if (currentQuestion) {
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

        if (isCorrect && currentQuestion.correctIndex === -1) {
          currentQuestion.correctIndex = optionIndex;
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
    if (q.options.length < 2) {
      errors.push(`Otázka č. ${num} ("${q.text}") má menej ako 2 možnosti.`);
    }
    if (q.correctIndex === -1) {
      errors.push(
        `Otázka č. ${num} ("${q.text}") nemá označenú správnu odpoveď (pridaj * pred správnu možnosť).`
      );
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