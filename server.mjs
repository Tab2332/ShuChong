import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createReadStream, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { translateReadingSelection } from "./api/siliconflow.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
await loadLocalEnv();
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

async function loadLocalEnv() {
  const envPath = path.join(__dirname, ".env");
  if (!existsSync(envPath)) return;

  const content = await readFile(envPath, "utf8");
  for (const line of content.split(/\r?\n/)) {
    const match = line.match(/^\s*([\w.-]+)\s*=\s*(.*)\s*$/);
    if (!match || match[1].startsWith("#") || process.env[match[1]] !== undefined) continue;
    process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, "$2");
  }
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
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

  const result = await translateReadingSelection({ selection, context, bookTitle });
  sendJson(res, 200, result);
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
    sendJson(res, error.status || 500, {
      error: error.message || "Server error",
      detail: error.detail,
    });
  }
});

server.listen(port, () => {
  console.log(`ShuChong reader running at http://localhost:${port}`);
});
