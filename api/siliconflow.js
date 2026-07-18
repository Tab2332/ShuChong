const DEFAULT_MODEL = "deepseek-ai/DeepSeek-V4-Flash";
const DEFAULT_API_URL = "https://api.siliconflow.cn/v1/chat/completions";

export function getContextWindow(text, selection, maxLength = 700) {
  if (!text || !selection) return text?.slice(0, maxLength) || "";
  const index = text.toLowerCase().indexOf(selection.toLowerCase());
  if (index < 0) return text.slice(0, maxLength);
  const start = Math.max(0, index - Math.floor(maxLength / 2));
  return text.slice(start, start + maxLength);
}

function getNumberEnv(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) ? value : fallback;
}

function buildMessages({ selection, context, bookTitle }) {
  return [
    {
      role: "system",
      content: [
        "你是英语分级读物阅读助手。请只用简体中文回答。",
        "如果用户选择的是单词或短语，解释它在上下文里的意思。",
        "如果用户选择的是一句话，给出自然、准确的中文翻译。",
        "回答要简洁，不要展开词根、长例句或无关背景。",
      ].join("\n"),
    },
    {
      role: "user",
      content: [
        `书名：${bookTitle || "未知"}`,
        `选中内容：${selection}`,
        `上下文：${getContextWindow(context, selection)}`,
      ].join("\n"),
    },
  ];
}

export async function createSiliconFlowChatCompletion({
  messages,
  model = process.env.SILICONFLOW_MODEL || DEFAULT_MODEL,
  temperature = 0.2,
  maxTokens = 220,
}) {
  const apiKey = process.env.SILICONFLOW_API_KEY;
  if (!apiKey) {
    const error = new Error("SILICONFLOW_API_KEY is not configured.");
    error.status = 400;
    throw error;
  }

  const response = await fetch(process.env.SILICONFLOW_API_URL || DEFAULT_API_URL, {
    method: "POST",
    headers: {
      accept: "application/json",
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model,
      messages,
      temperature,
      max_tokens: maxTokens,
    }),
  });

  if (!response.ok) {
    const text = await response.text();
    const error = new Error("AI request failed.");
    error.status = response.status;
    error.detail = text.slice(0, 500);
    throw error;
  }

  return response.json();
}

function getMockTranslation(selection) {
  return selection.split(/\s+/).length <= 3
    ? `这里会显示“${selection}”在当前上下文里的简洁中文意思。`
    : "这里会显示所选句子或短语的中文翻译。";
}

export async function translateReadingSelection({ selection, context, bookTitle }) {
  const apiKey = process.env.SILICONFLOW_API_KEY;

  if (!apiKey) {
    return {
      source: "mock",
      meaning: getMockTranslation(selection),
      note: "SILICONFLOW_API_KEY is not configured.",
    };
  }

  const data = await createSiliconFlowChatCompletion({
    messages: buildMessages({ selection, context, bookTitle }),
    temperature: getNumberEnv("SILICONFLOW_TEMPERATURE", 0.2),
    maxTokens: getNumberEnv("SILICONFLOW_MAX_TOKENS", 220),
  });
  const output = data.choices?.[0]?.message?.content || "";

  return {
    source: "siliconflow",
    model: data.model || process.env.SILICONFLOW_MODEL || DEFAULT_MODEL,
    meaning: output.trim(),
  };
}
