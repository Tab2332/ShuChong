import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const root = process.cwd();
const manifestPath = path.join(root, "data", "processed", "manifest.json");

const args = parseArgs(process.argv.slice(2));
const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
const selectedBooks = selectBooks(manifest.books || [], args);

if (!selectedBooks.length) {
  console.log("No books matched.");
  process.exit(0);
}

let repairedCount = 0;

for (const [index, meta] of selectedBooks.entries()) {
  const bookPath = path.resolve(root, "data", "processed", `${meta.id}.json`);
  const book = JSON.parse(await readFile(bookPath, "utf8"));
  const existing = book.sections?.aiRepaired;

  if (existing && !args.force) {
    console.log(`[${index + 1}/${selectedBooks.length}] Skip repaired: ${book.title}`);
    continue;
  }

  const repaired = repairBook(book);
  console.log(
    `[${index + 1}/${selectedBooks.length}] Repair ${book.title}: ${repaired.storyPages} story pages, ${repaired.exercisePages} exercise pages`,
  );

  if (args.dryRun) continue;

  book.sections = {
    ...(book.sections || {}),
    aiRepaired: {
      storyText: repaired.storyText,
      exerciseText: repaired.exerciseText,
      generatedAt: new Date().toISOString(),
      method: "local-rules",
      storyPages: repaired.storyPages,
      exercisePages: repaired.exercisePages,
    },
  };

  await writeJson(bookPath, book);
  repairedCount += 1;
}

if (!args.dryRun) {
  console.log(`Done. Repaired ${repairedCount} book${repairedCount === 1 ? "" : "s"}.`);
}

function parseArgs(rawArgs) {
  const result = {
    all: false,
    book: "",
    offset: 0,
    limit: 0,
    force: false,
    dryRun: false,
  };

  for (let index = 0; index < rawArgs.length; index += 1) {
    const arg = rawArgs[index];
    if (arg === "--all") result.all = true;
    if (arg === "--force") result.force = true;
    if (arg === "--dry-run") result.dryRun = true;
    if (arg === "--book") {
      result.book = rawArgs[index + 1] || "";
      index += 1;
    }
    if (arg === "--offset") {
      result.offset = Number(rawArgs[index + 1] || 0);
      index += 1;
    }
    if (arg === "--limit") {
      result.limit = Number(rawArgs[index + 1] || 0);
      index += 1;
    }
  }

  return result;
}

function selectBooks(books, options) {
  let selected = books.filter((book) => existsSync(path.join(root, "data", "processed", `${book.id}.json`)));

  if (options.book) {
    const query = options.book.toLowerCase();
    selected = selected.filter(
      (book) => book.id.toLowerCase() === query || String(book.title || "").toLowerCase().includes(query),
    );
  } else if (!options.all) {
    selected = selected.slice(0, 1);
  }

  if (options.offset > 0) selected = selected.slice(options.offset);
  if (options.limit > 0) selected = selected.slice(0, options.limit);
  return selected;
}

function repairBook(book) {
  const storyPages = [];
  const exercisePages = [];

  for (const page of book.pages || []) {
    const text = getBestPageText(page);
    if (!text || isNonReadingPage(page, text)) continue;

    if (classifyPage(page, text) === "exercise") {
      exercisePages.push(cleanExerciseText(text));
    } else {
      storyPages.push(cleanStoryText(text));
    }
  }

  const split = splitMergedExerciseFromStory(joinBlocks(storyPages));
  const exerciseText = formatExerciseText(joinBlocks([...split.extraExercises, ...exercisePages]));

  return {
    storyText: split.storyText,
    exerciseText,
    storyPages: storyPages.length,
    exercisePages: exercisePages.length + split.extraExercises.length,
  };
}

function getBestPageText(page) {
  const english = normalizeWhitespace(page.englishText || "");
  const primary = normalizeWhitespace(page.text || "");
  const primaryCjk = countMatches(primary, /\p{Script=Han}/gu);
  const englishLetters = countMatches(english, /[A-Za-z]/g);

  if (englishLetters > 25 && primaryCjk > 8) return english;
  return primary || english;
}

function isNonReadingPage(page, text) {
  if (["blank", "front_matter", "back_matter", "chinese_translation"].includes(page.section)) return true;
  if (countMatches(text, /\p{Script=Han}/gu) > countMatches(text, /[A-Za-z]/g) / 4) return true;
  return text.length < 20;
}

function classifyPage(page, text) {
  if (isExerciseText(text)) return "exercise";
  if (page.section === "exercise") return "exercise";
  return "story";
}

function isExerciseText(text) {
  const markers = [
    /\bactivities\b/i,
    /\bbefore reading\b/i,
    /\bwhile reading\b/i,
    /\bafter reading\b/i,
    /\bare these sentences true\b/i,
    /\btrue \(t\) or false \(f\)/i,
    /\bcan you guess what happens\b/i,
    /\blook at (the|each) picture\b/i,
    /\banswer these questions\b/i,
    /\bnow answer these questions\b/i,
    /\bwho says these words\b/i,
    /\bwho says this\b/i,
    /\bput these .*right order\b/i,
    /\bread the back cover\b/i,
    /\bwhich of these words\b/i,
    /\bquestions after it\b/i,
  ];

  if (markers.some((pattern) => pattern.test(text))) return true;
  if (/^\s*\d+\.\s+(look|read|answer|are|can|who|put|match|complete|choose|write)\b/i.test(text)) return true;

  const numberedQuestions = countMatches(
    text.toLowerCase(),
    /\b\d+[\).]\s+(what|who|where|when|why|how|which|does|do|is|are|can|did)\b/g,
  );
  return numberedQuestions >= 4;
}

function cleanStoryText(text) {
  return splitIntoParagraphs(cleanCommonOcr(text), 360).join("\n\n");
}

function cleanExerciseText(text) {
  return cleanCommonOcr(text)
    .replace(/\s+(ACTIVITIES|Before Reading|While Reading|After Reading)\b/g, "\n\n$1")
    .replace(/\s+(\d+[\).]\s+)/g, "\n$1")
    .replace(/\s+([a-i])\s+(?=[A-Z][a-z])/g, "\n$1 ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function cleanCommonOcr(text) {
  return normalizeWhitespace(text)
    .replace(/\bN0\b/g, "No")
    .replace(/\b0K\b/g, "OK")
    .replace(/\b0h\b/g, "Oh")
    .replace(/\s+([,.!?;:])/g, "$1")
    .replace(/([.!?])(?=[A-Z][a-z])/g, "$1 ")
    .replace(/\s*\.(\d+)\s+/g, " ")
    .replace(/\b0f\b/g, "of")
    .replace(/\bt0\b/g, "to")
    .replace(/\bca n\b/g, "can")
    .replace(/\ba re\b/g, "are")
    .replace(/\bth e\b/g, "the")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function splitMergedExerciseFromStory(text) {
  const markers = [
    /\n?\s*\d+\.\s+Are these sentences true \(T\) or false \(F\)\?/i,
    /\n?\s*ACTIVITIES\b/i,
    /\n?\s*Before Reading\b/i,
    /\n?\s*While Reading\b/i,
    /\n?\s*After Reading\b/i,
  ];

  let splitAt = -1;
  for (const marker of markers) {
    const match = text.match(marker);
    if (match && (splitAt < 0 || match.index < splitAt)) splitAt = match.index;
  }

  if (splitAt < 0) {
    return { storyText: text.trim(), extraExercises: [] };
  }

  const storyText = text.slice(0, splitAt).trim();
  const exerciseText = text.slice(splitAt).trim();
  return {
    storyText,
    extraExercises: exerciseText ? [exerciseText] : [],
  };
}

function formatExerciseText(text) {
  return text
    .replace(/\s+(ACTIVITIES|Before Reading|While Reading|After Reading)\b/g, "\n\n$1")
    .replace(/\s+(\d+[\).]\s+)/g, "\n$1")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function splitIntoParagraphs(text, targetLength) {
  const sentences = text.match(/[^.!?]+[.!?]+["']?|[^.!?]+$/g) || [text];
  const paragraphs = [];
  let current = "";

  for (const rawSentence of sentences) {
    const sentence = rawSentence.trim();
    if (!sentence) continue;

    const next = `${current}${current ? " " : ""}${sentence}`.trim();
    if (current && next.length > targetLength) {
      paragraphs.push(current);
      current = sentence;
    } else {
      current = next;
    }
  }

  if (current) paragraphs.push(current);
  return paragraphs;
}

function joinBlocks(blocks) {
  return blocks.map((block) => block.trim()).filter(Boolean).join("\n\n").trim();
}

function normalizeWhitespace(value) {
  return String(value || "")
    .replace(/\r\n/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\s+\n/g, "\n")
    .replace(/\n\s+/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function countMatches(text, pattern) {
  return [...String(text || "").matchAll(pattern)].length;
}

async function writeJson(filePath, value) {
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}
