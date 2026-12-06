import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { drizzle } from "drizzle-orm/d1";
import { getPlatformProxy } from "wrangler";
import { SHOP_ITEMS, smotucoinsEarned } from "../shared/game";
import type { Env } from "../worker/auth";
import { rankedDailyAnswer } from "../worker/daily-puzzles";
import worker from "../worker/index";
import { reservePrompt } from "../worker/prompt-delivery";

const origin = "http://smotu.test";
const webhook = "https://discord.test/api/webhooks/smotu";

function client(env: Env, ctx: ExecutionContext) {
  let cookie = "";
  return async (path: string, data?: Record<string, unknown>) => {
    const headers = new Headers({ Origin: origin });
    if (cookie) headers.set("Cookie", cookie);
    if (data) headers.set("Content-Type", "application/json");
    const request = new Request(`${origin}${path}`, {
      method: data ? "POST" : "GET",
      headers,
      body: data ? JSON.stringify(data) : undefined,
    });
    const response = await worker.fetch(request, env, ctx);
    const cookies = response.headers.getSetCookie();
    if (cookies.length > 0) {
      cookie = cookies.map((value) => value.split(";", 1)[0]).join("; ");
    }
    return { status: response.status, headers: response.headers, body: await response.json() };
  };
}

async function signedInPlayer(env: Env, ctx: ExecutionContext) {
  const request = client(env, ctx);
  const response = await request("/api/auth/sign-up/email", {
    name: "Joueuse de test",
    email: `${crypto.randomUUID()}@smotu.test`,
    password: "smotu-test-only-password",
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return { request, userId: `auth:${response.body.user.id}` };
}

async function seedDailyWins(db: D1Database, userId: string, count: number) {
  const win = db.prepare(`
    INSERT INTO daily_games (id, user_id, user_name, date_key, solved, score, created_at, updated_at)
    VALUES (?, ?, 'Joueuse de test', ?, 1, 200, ?, ?)
  `);
  await db.batch(Array.from({ length: count }, (_, index) => {
    const day = new Date(Date.UTC(2025, 0, index + 1)).toISOString();
    return win.bind(crypto.randomUUID(), userId, day.slice(0, 10), day, day);
  }));
}

test("écritures économiques et réponses du Worker sur D1 local", { timeout: 90_000 }, async (t) => {
  const path = mkdtempSync(join(tmpdir(), "smotu-d1-test-"));
  let dispose: (() => Promise<void>) | undefined;
  t.after(async () => {
    try {
      await dispose?.();
    } finally {
      rmSync(path, { force: true, recursive: true });
    }
  });
  execFileSync("npm", ["run", "d1:migrate:local", "--", "--persist-to", path], { stdio: "pipe" });

  const platform = await getPlatformProxy<Env>({
    configPath: "wrangler.jsonc",
    envFiles: [],
    persist: { path: join(path, "v3") },
    remoteBindings: false,
  });
  dispose = platform.dispose;
  const env = {
    ...platform.env,
    BETTER_AUTH_URL: origin,
    BETTER_AUTH_SECRET: "smotu-local-worker-integration-test-secret",
    GOOGLE_CLIENT_ID: "test-client",
    GOOGLE_CLIENT_SECRET: "test-secret",
    DISCORD_PROMPT_WEBHOOK_URL: webhook,
    RECAPTCHA_SECRET_KEY: "test-key",
    RECAPTCHA_SITE_KEY: "test-site-key",
  };
  const ctx = platform.ctx;

  await t.test("les réponses API privées portent les protections de transport et de cache", async () => {
    const response = await client(env, ctx)("/api/session");
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("strict-transport-security"), "max-age=31536000");
  });

  await t.test("le mot classé est stable pour une date et masqué dans une partie active", async () => {
    const { request } = await signedInPlayer(env, ctx);
    const daily = await request("/api/game/daily");
    assert.equal(daily.status, 200);
    assert.equal(daily.body.answer, "");

    const futureDate = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    const db = drizzle(env.DB);
    const draws = await Promise.all([
      rankedDailyAnswer(db, futureDate),
      rankedDailyAnswer(db, futureDate),
    ]);
    assert.match(draws[0], /^[A-Z]{5}$/);
    assert.equal(draws[1], draws[0]);
    const stored = await env.DB.prepare("SELECT answer FROM daily_puzzles WHERE date_key = ?")
      .bind(futureDate).first("answer");
    assert.equal(stored, draws[0]);
  });

  await t.test("un cosmétique acheté simultanément ne compte qu'une fois et est équipé", async () => {
    const { request, userId } = await signedInPlayer(env, ctx);
    const item = SHOP_ITEMS.find(({ id }) => id === "theme-foret")!;
    const wins = Math.ceil(item.price / smotucoinsEarned(1, 0, 0));
    await seedDailyWins(env.DB, userId, wins);
    const purchases = await Promise.all([
      request("/api/shop/buy", { itemId: item.id }),
      request("/api/shop/buy", { itemId: item.id }),
    ]);
    assert.equal(purchases.filter(({ status }) => status === 200).length, 1, JSON.stringify(purchases));
    const shop = await request("/api/shop");
    assert.equal(shop.status, 200);
    assert.equal(shop.body.inventory.purchases.length, 1);
    assert.equal(shop.body.inventory.balance, smotucoinsEarned(wins, 0, 0) - item.price);
    assert.equal(shop.body.inventory.equipped.theme, item.id);
  });

  await t.test("les relances et erreurs Discord conservent une seule réservation", async (testContext) => {
    const { request, userId } = await signedInPlayer(env, ctx);
    await seedDailyWins(env.DB, userId, 10);
    const fetch = globalThis.fetch;
    let deliveries = 0;
    let deliveryStatus = 200;
    testContext.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.origin === "https://www.google.com") {
        return Response.json({ success: true });
      }
      if (url.origin === "https://discord.test") {
        deliveries++;
        return Response.json({ id: "local-discord-message" }, { status: deliveryStatus });
      }
      return fetch(input, init);
    });
    const submission = {
      requestId: crypto.randomUUID(),
      prompt: "Une idée de test locale pour améliorer Smotu.",
      captchaToken: "fixture-token",
    };
    const sent = await request("/api/prompt-submissions", submission);
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.equal(sent.body.submission.status, "sent");
    const repeated = await request("/api/prompt-submissions", submission);
    assert.equal(repeated.status, 200, JSON.stringify(repeated.body));
    assert.equal(repeated.body.submission.id, sent.body.submission.id);
    assert.equal(repeated.body.balance, sent.body.balance);
    assert.equal(deliveries, 1);

    deliveryStatus = 400;
    const rejected = await request("/api/prompt-submissions", {
      ...submission,
      requestId: crypto.randomUUID(),
    });
    assert.equal(rejected.body.submission.status, "failed");
    assert.equal(rejected.body.balance, sent.body.balance);
    assert.equal(rejected.body.remainingToday, sent.body.remainingToday);

    deliveryStatus = 503;
    const uncertain = { ...submission, requestId: crypto.randomUUID() };
    const review = await request("/api/prompt-submissions", uncertain);
    assert.equal(review.body.submission.status, "review");
    assert.equal(review.body.balance, sent.body.balance - sent.body.promptCost);
    const repeatedReview = await request("/api/prompt-submissions", uncertain);
    assert.equal(repeatedReview.body.submission.status, "review");
    assert.equal(repeatedReview.body.balance, review.body.balance);
    assert.equal(deliveries, 3);

    deliveryStatus = 400;
    const legacy = await request("/api/prompt-submissions", {
      prompt: submission.prompt,
      captchaToken: submission.captchaToken,
    });
    assert.equal(legacy.status, 502);
    assert.equal(deliveries, 4);
  });

  await t.test("la reprise envoie une fois une réservation et conserve l’envoi interrompu à vérifier", async (testContext) => {
    const { userId } = await signedInPlayer(env, ctx);
    await seedDailyWins(env.DB, userId, 3);
    const db = drizzle(env.DB);
    const pending = await reservePrompt(db, crypto.randomUUID(), userId, "Joueuse", "Une soumission locale à reprendre.");
    const interrupted = await reservePrompt(db, crypto.randomUUID(), userId, "Joueuse", "Une livraison locale interrompue.");
    assert.ok(pending && interrupted);

    const tenMinutesAgo = new Date(Date.now() - 10 * 60_000).toISOString();
    await env.DB.prepare("UPDATE prompt_submissions SET delivery_status = 'sending', delivery_updated_at = ? WHERE id = ?")
      .bind(tenMinutesAgo, interrupted.id).run();

    const fetch = globalThis.fetch;
    const delivered: string[] = [];
    testContext.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.origin === "https://discord.test") {
        assert.equal(url.searchParams.get("wait"), "true");
        const message = JSON.parse(String(init?.body));
        delivered.push(message.embeds[0].footer.text);
        return Response.json({ id: "local-discord-recovered-message" });
      }
      return fetch(input, init);
    });

    const event = { scheduledTime: Date.now(), cron: "*/5 * * * *", noRetry() {} };
    await Promise.all([worker.scheduled(event, env), worker.scheduled(event, env)]);
    const readStatus = (id: string) => env.DB.prepare("SELECT delivery_status FROM prompt_submissions WHERE id = ?")
      .bind(id).first("delivery_status");
    assert.equal(await readStatus(pending.id), "sent");
    assert.equal(await readStatus(interrupted.id), "review");
    assert.deepEqual(delivered, [`Référence Smotu : ${pending.id}`]);
  });
});
