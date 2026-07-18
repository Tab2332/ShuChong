import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createSiliconFlowChatCompletion } from "../api/siliconflow.js";

const root = process.cwd();
const manifestPath = path.join(root, "data", "processed", "manifest.json");
const defaultChunkChars = 6000;

await loadLocalEnv();

const args = parseArgs(process.argv.slice(2));
const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
const selectedBooks = selectBooks(manifest.books || [], args);

if (!selectedBooks.length) {
  console.log("No books matched.");
  process.exit(0);
}

if (!args.dryRun && !process.env.SILICONFLOW_API_KEY) {
  console.error("SILICONFLOW_API_KEY is not configured. Add it to .env before running AI repair.");
  process.exit(1);
}

const failures = [];
const concurrency = Math.max(1, Math.min(args.concurrency, selectedBooks.length));

if (concurrency > 1) {
  console.log(`Running with concurrency ${concurrency}.`);
}

let nextBookIndex = 0;
const workers = Array.from({ length: concurrency }, async () => {
  while (nextBookIndex < selectedBooks.length) {
    const index = nextBookIndex;
    nextBookIndex += 1;
    await repairBookAtIndex(selectedBooks[index], index);
  }
});

await Promise.all(workers);

async function repairBookAtIndex(meta, index) {
  try {
    const bookPath = path.resolve(root, "data", "processed", `${meta.id}.json`);
    const book = JSON.parse(await readFile(bookPath, "utf8"));
    const existing = book.sections?.aiRepaired;

    if (existing?.method === "siliconflow-ai" && !args.force) {
      console.log(`[${index + 1}/${selectedBooks.length}] Skip AI repaired: ${book.title}`);
      return;
    }

    const chunks = createRepairChunks(book);
    console.log(`[${index + 1}/${selectedBooks.length}] AI repair ${book.title} (${chunks.length} chunk${chunks.length === 1 ? "" : "s"})`);

    if (args.dryRun) return;

    const repairedChunks = [];
    for (const [chunkIndex, chunk] of chunks.entries()) {
      console.log(`  ${book.title} chunk ${chunkIndex + 1}/${chunks.length}`);
      repairedChunks.push(await repairChunkWithRetry(book, chunk, chunkIndex + 1));
      if (args.chunkDelay > 0) await sleep(args.chunkDelay);
    }

    const repaired = mergeRepairedChunks(repairedChunks);
    book.sections = {
      ...(book.sections || {}),
      aiRepaired: {
        storyText: repaired.storyText,
        exerciseText: repaired.exerciseText,
        generatedAt: new Date().toISOString(),
        method: "siliconflow-ai",
        model: process.env.SILICONFLOW_MODEL || "deepseek-ai/DeepSeek-V4-Flash",
        chunkCount: chunks.length,
      },
    };

    await writeJson(bookPath, book);
  } catch (error) {
    failures.push({ title: meta.title, error });
    console.error(`  failed: ${meta.title} - ${formatError(error)}`);
  }
}

if (failures.length) {
  console.error(`AI repair finished with ${failures.length} failed book${failures.length === 1 ? "" : "s"}. Re-run the same command to continue.`);
  process.exitCode = 1;
}

async function loadLocalEnv() {
  const envPath = path.join(root, ".env");
  if (!existsSync(envPath)) return;

  const content = await readFile(envPath, "utf8");
  for (const line of content.split(/\r?\n/)) {
    const match = line.match(/^\s*([\w.-]+)\s*=\s*(.*)\s*$/);
    if (!match || match[1].startsWith("#") || process.env[match[1]] !== undefined) continue;
    process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, "$2");
  }
}

function parseArgs(rawArgs) {
  const result = {
    all: false,
    book: "",
    offset: 0,
    limit: 0,
    chunkChars: defaultChunkChars,
    chunkDelay: 1000,
    force: false,
    dryRun: false,
    retries: 3,
    retryDelay: 5000,
    maxTokens: 3200,
    concurrency: 1,
  };

  for (let index = 0; index < rawArgs.length; index += 1) {
    const arg = rawArgs[index];
    if (arg === "--all") result.all = true;
    if (arg === "--force") result.force = true;
    if (arg === "--dry-run") result.dryRun = true;
    if (arg === "--book") result.book = rawArgs[index + 1] || "";
    if (arg === "--book") index += 1;
    if (arg === "--offset") result.offset = Number(rawArgs[index + 1] || 0);
    if (arg === "--offset") index += 1;
    if (arg === "--limit") result.limit = Number(rawArgs[index + 1] || 0);
    if (arg === "--limit") index += 1;
    if (arg === "--chunk-chars") result.chunkChars = Number(rawArgs[index + 1] || defaultChunkChars);
    if (arg === "--chunk-chars") index += 1;
    if (arg === "--chunk-delay") result.chunkDelay = Number(rawArgs[index + 1] || 0);
    if (arg === "--chunk-delay") index += 1;
    if (arg === "--retries") result.retries = Number(rawArgs[index + 1] || 3);
    if (arg === "--retries") index += 1;
    if (arg === "--retry-delay") result.retryDelay = Number(rawArgs[index + 1] || 5000);
    if (arg === "--retry-delay") index += 1;
    if (arg === "--max-tokens") result.maxTokens = Number(rawArgs[index + 1] || 3200);
    if (arg === "--max-tokens") index += 1;
    if (arg === "--concurrency") result.concurrency = Number(rawArgs[index + 1] || 1);
    if (arg === "--concurrency") index += 1;
  }

  result.concurrency = Math.max(1, Math.floor(result.concurrency || 1));
  return result;
}

function selectBooks(books, options) {
  let selected = books.filter((book) => !book.skipped || existsSync(path.join(root, "data", "processed", `${book.id}.json`)));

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

function createRepairChunks(book) {
  const sourceStory = book.sections?.aiRepaired?.storyText || book.sections?.storyText || "";
  const sourceExercise = book.sections?.aiRepaired?.exerciseText || book.sections?.exerciseText || "";
  const source = [
    sourceStory && `[story]\n${sourceStory}`,
    sourceExercise && `[exercise]\n${sourceExercise}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  if (source.trim()) return splitTextIntoChunks(source, args.chunkChars);

  const usefulPages = (book.pages || [])
    .filter((page) => ["story", "exercise"].includes(page.section))
    .map((page) => {
      const text = String(page.text || page.englishText || "").replace(/\s+/g, " ").trim();
      return text ? `[page ${page.page}; section=${page.section}]\n${text}` : "";
    })
    .filter(Boolean);

  return splitTextIntoChunks(usefulPages.join("\n\n"), args.chunkChars);
}

function splitTextIntoChunks(text, maxLength) {
  const blocks = String(text || "")
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean);
  const chunks = [];
  let current = [];
  let currentLength = 0;

  for (const block of blocks) {
    if (current.length && currentLength + block.length > maxLength) {
      chunks.push(current.join("\n\n"));
      current = [];
      currentLength = 0;
    }
    current.push(block);
    currentLength += block.length;
  }

  if (current.length) chunks.push(current.join("\n\n"));
  return chunks;
}

async function repairChunk(book, chunk) {
  const data = await createSiliconFlowChatCompletion({
    temperature: 0.1,
    maxTokens: args.maxTokens,
    messages: [
      {
        role: "system",
        content: [
          "你是 OCR 文本修复器，处理英语分级读物的扫描识别结果。",
          "请保留英文原文，不要翻译，不要续写，不要总结。",
          "你的任务是：修正常见 OCR 错字、删掉孤立页码/杂点、恢复自然段和对话顺序，并把正文和练习题分开。",
          "storyText 只放故事正文和对话；exerciseText 只放 Activities、Before Reading、While Reading、After Reading、题目和选项。",
          "输入中可能已有 [story] 和 [exercise] 标记，请尽量保持这个分类，只在明显放错时移动内容。",
          "如果某处无法确定，宁可保留原词，不要编造内容。",
          "只返回严格 JSON，不要 Markdown，不要解释。",
        ].join("\n"),
      },
      {
        role: "user",
        content: [
          `书名：${book.title || ""}`,
          `级别：${book.level ?? ""}`,
          "请修复下面 OCR 文本，并返回：",
          '{"storyText":"...","exerciseText":"..."}',
          "",
          chunk,
        ].join("\n"),
      },
    ],
  });

  const content = data.choices?.[0]?.message?.content || "";
  return parseJsonObject(content);
}

async function repairChunkWithRetry(book, chunk, chunkNumber) {
  let lastError;

  for (let attempt = 1; attempt <= args.retries + 1; attempt += 1) {
    try {
      if (attempt > 1) console.log(`    ${book.title} retry ${attempt - 1}/${args.retries} for chunk ${chunkNumber}`);
      return await repairChunk(book, chunk);
    } catch (error) {
      lastError = error;
      if (attempt > args.retries) break;
      console.warn(`    ${book.title} ${formatError(error)}; waiting ${Math.round(args.retryDelay / 1000)}s`);
      await sleep(args.retryDelay);
    }
  }

  throw lastError;
}

function parseJsonObject(content) {
  const trimmed = content.trim().replace(/^```json\s*/i, "").replace(/^```\s*/i, "").replace(/\s*```$/i, "");
  try {
    return JSON.parse(trimmed);
  } catch {
    const match = trimmed.match(/\{[\s\S]*\}/);
    if (match) return JSON.parse(match[0]);
    throw new Error(`AI response was not JSON: ${trimmed.slice(0, 120)}`);
  }
}

function mergeRepairedChunks(chunks) {
  return {
    storyText: chunks.map((chunk) => normalizeText(chunk.storyText)).filter(Boolean).join("\n\n"),
    exerciseText: chunks.map((chunk) => normalizeText(chunk.exerciseText)).filter(Boolean).join("\n\n"),
  };
}

function normalizeText(value) {
  return String(value || "")
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function writeJson(filePath, value) {
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatError(error) {
  return error?.cause?.code || error?.code || error?.message || String(error);
}
