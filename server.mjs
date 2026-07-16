import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createReadStream, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 3000);

const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
};

function sendJson(res, status, payload) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

function getContextWindow(text, selection, maxLength = 700) {
  if (!text || !selection) return text?.slice(0, maxLength) || "";
  const index = text.toLowerCase().indexOf(selection.toLowerCase());
  if (index < 0) return text.slice(0, maxLength);
  const start = Math.max(0, index - Math.floor(maxLength / 2));
  return text.slice(start, start + maxLength);
}

async function translateSelection(req, res) {
  const body = JSON.parse(await readBody(req));
  const selection = String(body.selection || "").trim();
  const context = String(body.context || "").trim();
  const bookTitle = String(body.bookTitle || "").trim();

  if (!selection) {
    sendJson(res, 400, { error: "No selected text." });
    return;
  }

  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    sendJson(res, 200, {
      source: "mock",
      meaning:
        selection.split(/\s+/).length <= 3
          ? `这里会显示「${selection}」在当前上下文里的简洁中文意思。`
          : `这里会显示所选句子/短语的中文翻译。`,
      note: "本地尚未配置 OPENAI_API_KEY，所以先返回占位结果；前端缓存流程已经可用。",
    });
    return;
  }

  const prompt = [
    "你是英语分级读物阅读助手。请只用简洁中文回答。",
    "如果用户选择的是单词或短语，解释它在上下文里的意思。",
    "如果用户选择的是一句话，给出自然中文翻译。",
    "不要展开词根、长例句或无关背景。",
    "",
    `书名：${bookTitle || "未知"}`,
    `选中内容：${selection}`,
    `上下文：${getContextWindow(context, selection)}`,
  ].join("\n");

  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: process.env.OPENAI_MODEL || "gpt-4.1-mini",
      input: prompt,
      max_output_tokens: 180,
    }),
  });

  if (!response.ok) {
    const text = await response.text();
    sendJson(res, response.status, { error: "AI request failed.", detail: text.slice(0, 500) });
    return;
  }

  const data = await response.json();
  const text =
    data.output_text ||
    data.output?.flatMap((item) => item.content || []).find((item) => item.text)?.text ||
    "";

  sendJson(res, 200, {
    source: "openai",
    meaning: text.trim(),
  });
}

function resolveStaticPath(urlPath) {
  const cleanPath = decodeURIComponent(urlPath.split("?")[0]).replace(/^\/+/, "");
  const relativePath = cleanPath || "index.html";
  const resolved = path.resolve(__dirname, relativePath);
  if (!resolved.startsWith(__dirname)) return null;
  return resolved;
}

const server = createServer(async (req, res) => {
  try {
    if (req.method === "POST" && req.url === "/api/translate") {
      await translateSelection(req, res);
      return;
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405);
      res.end("Method not allowed");
      return;
    }

    const staticPath = resolveStaticPath(req.url || "/");
    if (!staticPath || !existsSync(staticPath)) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("Not found");
      return;
    }

    const statPath = path.extname(staticPath) ? staticPath : path.join(staticPath, "index.html");
    if (!existsSync(statPath)) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("Not found");
      return;
    }

    const type = contentTypes[path.extname(statPath)] || "application/octet-stream";
    res.writeHead(200, { "content-type": type });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    createReadStream(statPath).pipe(res);
  } catch (error) {
    sendJson(res, 500, { error: error.message || "Server error" });
  }
});

server.listen(port, () => {
  console.log(`ShuChong reader running at http://localhost:${port}`);
});
