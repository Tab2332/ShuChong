import { translateReadingSelection } from "./siliconflow.js";

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.end(JSON.stringify(payload));
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    sendJson(res, 405, { error: "Method not allowed." });
    return;
  }

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
    const selection = String(body.selection || "").trim();
    const context = String(body.context || "").trim();
    const bookTitle = String(body.bookTitle || "").trim();

    if (!selection) {
      sendJson(res, 400, { error: "No selected text." });
      return;
    }

    const result = await translateReadingSelection({ selection, context, bookTitle });
    sendJson(res, 200, result);
  } catch (error) {
    sendJson(res, error.status || 500, {
      error: error.message || "Server error.",
      detail: error.detail,
    });
  }
}
