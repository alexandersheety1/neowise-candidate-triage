import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "./server.mjs";

let server;
let baseUrl;

before(async () => {
  server = createApp();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

async function postTriage(rawBody) {
  const response = await fetch(`${baseUrl}/api/triage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: rawBody,
  });
  return {
    status: response.status,
    body: await response.json(),
  };
}

describe("POST /api/triage", () => {
  it("returns 400 invalid_input on malformed JSON, missing or invalid text", async () => {
    const invalidPayloads = [
      "",
      "{broken-json",
      "null",
      "[]",
      '"just a string"',
      JSON.stringify({}),
      JSON.stringify({ text: "" }),
      JSON.stringify({ text: "   \n\t  " }),
      JSON.stringify({ text: 123 }),
      JSON.stringify({ text: null }),
      JSON.stringify({ text: ["hello"] }),
    ];

    for (const rawBody of invalidPayloads) {
      const result = await postTriage(rawBody);
      assert.equal(result.status, 400);
      assert.deepEqual(result.body, { status: "invalid_input" });
    }
  });

  it("returns 200 ready with allowed topic and non-empty draft for valid requests", async () => {
    const cases = [
      { text: "Когда будет доставка заказа?", expectedTopic: "delivery" },
      { text: "Подскажите стоимость тарифа", expectedTopic: "pricing" },
      { text: "Здравствуйте, нужна консультация", expectedTopic: "other" },
    ];

    for (const { text, expectedTopic } of cases) {
      const result = await postTriage(JSON.stringify({ text }));
      assert.equal(result.status, 200);
      assert.equal(result.body.status, "ready");
      assert.equal(result.body.topic, expectedTopic);
      assert.equal(typeof result.body.draft, "string");
      assert.ok(result.body.draft.trim().length > 0);
    }
  });

  it("returns 200 manual_review on model timeout within 300 ms limit", async () => {
    const startedAt = performance.now();
    const result = await postTriage(JSON.stringify({ text: "Заявка [timeout]" }));
    const elapsedMs = performance.now() - startedAt;

    assert.equal(result.status, 200);
    assert.deepEqual(result.body, {
      status: "manual_review",
      topic: null,
      draft: null,
    });
    assert.ok(elapsedMs >= 280, `Expected timeout around 300ms, got ${elapsedMs.toFixed(1)}ms`);
    assert.ok(elapsedMs < 700, `Expected abort well before 1200ms delay, got ${elapsedMs.toFixed(1)}ms`);
  });

  it("returns 200 manual_review on model error, bad JSON, bad topic, and empty draft", async () => {
    const failureInputs = [
      "Заявка [error]",
      "Заявка [bad-json]",
      "Заявка [bad-topic]",
      "Заявка [empty-draft]",
    ];

    for (const text of failureInputs) {
      const result = await postTriage(JSON.stringify({ text }));
      assert.equal(result.status, 200);
      assert.deepEqual(result.body, {
        status: "manual_review",
        topic: null,
        draft: null,
      });
    }
  });

  it("serves index.html on GET / and 404 on unknown routes", async () => {
    const page = await fetch(`${baseUrl}/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-type") ?? "", /text\/html/);
    const markup = await page.text();
    assert.match(markup, /Входящие заявки/);

    const unknown = await fetch(`${baseUrl}/api/unknown`, { method: "POST" });
    assert.equal(unknown.status, 404);
    assert.deepEqual(await unknown.json(), { status: "not_found" });
  });
});
