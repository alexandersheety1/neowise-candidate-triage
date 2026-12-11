import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { classify } from "./mock-ai.mjs";

const html = await readFile(new URL("./index.html", import.meta.url));

const MODEL_TIMEOUT_MS = 300;
const ALLOWED_TOPICS = new Set(["delivery", "pricing", "other"]);
const MANUAL_REVIEW_RESPONSE = { status: "manual_review", topic: null, draft: null };

function json(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

async function readJsonBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function validateInput(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return null;
  }
  if (typeof payload.text !== "string" || payload.text.trim().length === 0) {
    return null;
  }
  return payload.text;
}

function parseModelOutput(raw) {
  if (typeof raw !== "string") return null;

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }
  if (typeof parsed.topic !== "string" || !ALLOWED_TOPICS.has(parsed.topic)) {
    return null;
  }
  if (typeof parsed.draft !== "string" || parsed.draft.trim().length === 0) {
    return null;
  }

  return { topic: parsed.topic, draft: parsed.draft };
}

async function runWithTimeout(classifyFn, text, timeoutMs) {
  const controller = new AbortController();
  let timer;
  try {
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error("Model timeout"));
      }, timeoutMs);
    });
    return await Promise.race([
      classifyFn(text, { signal: controller.signal }),
      timeoutPromise,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function createApp({ classifyFn = classify, timeoutMs = MODEL_TIMEOUT_MS } = {}) {
  async function handleTriage(request, response) {
    let payload;
    try {
      payload = await readJsonBody(request);
    } catch {
      return json(response, 400, { status: "invalid_input" });
    }

    const text = validateInput(payload);
    if (text === null) {
      return json(response, 400, { status: "invalid_input" });
    }

    let rawOutput;
    try {
      rawOutput = await runWithTimeout(classifyFn, text, timeoutMs);
    } catch {
      return json(response, 200, MANUAL_REVIEW_RESPONSE);
    }

    const validated = parseModelOutput(rawOutput);
    if (!validated) {
      return json(response, 200, MANUAL_REVIEW_RESPONSE);
    }

    return json(response, 200, { status: "ready", ...validated });
  }

  return createServer(async (request, response) => {
    const { pathname } = new URL(request.url ?? "/", "http://127.0.0.1");

    if (request.method === "GET" && pathname === "/") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(html);
      return;
    }
    if (request.method !== "POST" || pathname !== "/api/triage") {
      return json(response, 404, { status: "not_found" });
    }
    try {
      await handleTriage(request, response);
    } catch {
      json(response, 500, { status: "server_error" });
    }
  });
}

const isEntrypoint =
  Boolean(process.argv[1]) && pathToFileURL(process.argv[1]).href === import.meta.url;

if (isEntrypoint) {
  createApp().listen(Number(process.env.PORT || 3000), "127.0.0.1");
}
