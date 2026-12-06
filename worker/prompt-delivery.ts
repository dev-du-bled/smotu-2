import { and, asc, desc, eq, lt, sql, type SQL } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import type { PromptDeliveryStatus, PromptSubmissionReceipt } from "../shared/prompt-submission";
import { promptSubmissions, type StoredPromptSubmission } from "./db/schema";
import { availableCoinsSql } from "./shop-purchases";

export const PROMPT_SUBMISSION_LIMIT = 3;
export const PROMPT_SUBMISSION_COST = 25;

const WEBHOOK_TIMEOUT_MS = 10_000;
const STALE_DELIVERY_MS = 5 * 60_000;
const RECOVERY_BATCH_SIZE = 10;

function promptCountSql(userId: string, dateKey: string): SQL<number> {
  return sql<number>`(
    SELECT count(*) FROM ${promptSubmissions}
    WHERE ${promptSubmissions.userId} = ${userId} AND ${promptSubmissions.dateKey} = ${dateKey}
      AND ${promptSubmissions.deliveryStatus} <> 'failed'
  )`;
}

export async function promptAllowance(db: DrizzleD1Database, userId: string, dateKey: string) {
  const usage = await db.get<{ balance: number; submissions: number }>(sql`
    SELECT ${availableCoinsSql(userId)} AS balance, ${promptCountSql(userId, dateKey)} AS submissions
  `);

  return {
    balance: usage?.balance ?? 0,
    remainingToday: Math.max(0, PROMPT_SUBMISSION_LIMIT - (usage?.submissions ?? 0)),
  };
}

export async function latestPromptReceipt(db: DrizzleD1Database, userId: string): Promise<PromptSubmissionReceipt | null> {
  const latest = await db.select({ id: promptSubmissions.id, status: promptSubmissions.deliveryStatus })
    .from(promptSubmissions)
    .where(eq(promptSubmissions.userId, userId))
    .orderBy(desc(promptSubmissions.createdAt), desc(promptSubmissions.id))
    .limit(1)
    .get();
  return latest ?? null;
}

export function unresolvedPromptReceipts(db: DrizzleD1Database, userId: string): Promise<PromptSubmissionReceipt[]> {
  return db.select({ id: promptSubmissions.id, status: promptSubmissions.deliveryStatus })
    .from(promptSubmissions)
    .where(and(
      eq(promptSubmissions.userId, userId),
      sql`${promptSubmissions.deliveryStatus} IN ('pending', 'sending', 'review')`,
    ))
    .orderBy(desc(promptSubmissions.createdAt), desc(promptSubmissions.id))
    .all();
}

export function getPromptSubmission(db: DrizzleD1Database, userId: string, id: string) {
  return db.select().from(promptSubmissions)
    .where(and(eq(promptSubmissions.id, id), eq(promptSubmissions.userId, userId)))
    .get();
}

export async function reservePrompt(
  db: DrizzleD1Database,
  id: string,
  userId: string,
  userName: string,
  prompt: string,
): Promise<StoredPromptSubmission | undefined> {
  const timestamp = new Date().toISOString();
  const dateKey = timestamp.slice(0, 10);
  const [reservation] = await db.insert(promptSubmissions).select(sql`
    SELECT ${id}, ${userId}, ${userName}, ${prompt}, ${PROMPT_SUBMISSION_COST}, ${dateKey}, ${timestamp}, 'pending', ${timestamp}
    WHERE ${promptCountSql(userId, dateKey)} < ${PROMPT_SUBMISSION_LIMIT}
      AND ${availableCoinsSql(userId)} >= ${PROMPT_SUBMISSION_COST}
  `).onConflictDoNothing({ target: promptSubmissions.id }).returning();
  return reservation;
}

async function postPrompt(webhook: string, submission: StoredPromptSubmission): Promise<PromptDeliveryStatus> {
  try {
    const url = new URL(webhook);
    url.searchParams.set("wait", "true");
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
      body: JSON.stringify({
        allowed_mentions: { parse: [] },
        embeds: [{
          title: "Nouveau prompt Smotu",
          description: submission.prompt,
          color: 0xf97316,
          fields: [
            { name: "Utilisateur", value: submission.userName, inline: false },
            { name: "Coût", value: `${submission.promptCost} smotucoins`, inline: true },
            { name: "Date", value: submission.createdAt, inline: false },
          ],
          footer: { text: `Référence Smotu : ${submission.id}` },
        }],
      }),
    });
    if (response.ok) {
      return "sent";
    }
    if (response.status >= 400 && response.status < 500 && response.status !== 408) {
      return "failed";
    }
  } catch {
    // Un délai dépassé ou une interruption peut survenir après la livraison.
  }
  return "review";
}

export async function deliverPrompt(
  db: DrizzleD1Database,
  webhook: string,
  submission: StoredPromptSubmission,
): Promise<PromptDeliveryStatus> {
  if (submission.deliveryStatus !== "pending") {
    return submission.deliveryStatus;
  }

  const claimed = await db.update(promptSubmissions)
    .set({ deliveryStatus: "sending", deliveryUpdatedAt: new Date().toISOString() })
    .where(and(eq(promptSubmissions.id, submission.id), eq(promptSubmissions.deliveryStatus, "pending")))
    .run();
  if (claimed.meta.changes === 1) {
    const delivered = await postPrompt(webhook, submission);
    const saved = await db.update(promptSubmissions)
      .set({ deliveryStatus: delivered, deliveryUpdatedAt: new Date().toISOString() })
      .where(and(eq(promptSubmissions.id, submission.id), eq(promptSubmissions.deliveryStatus, "sending")))
      .run();
    if (saved.meta.changes === 1) {
      return delivered;
    }
  }

  return (await getPromptSubmission(db, submission.userId, submission.id))?.deliveryStatus ?? "review";
}

export async function recoverPromptDeliveries(db: DrizzleD1Database, webhook: string | undefined): Promise<void> {
  const now = new Date();
  const staleBefore = new Date(now.getTime() - STALE_DELIVERY_MS).toISOString();
  await db.update(promptSubmissions)
    .set({ deliveryStatus: "review", deliveryUpdatedAt: now.toISOString() })
    .where(and(eq(promptSubmissions.deliveryStatus, "sending"), lt(promptSubmissions.deliveryUpdatedAt, staleBefore)))
    .run();

  if (!webhook) {
    return;
  }

  const queued = await db.select().from(promptSubmissions)
    .where(eq(promptSubmissions.deliveryStatus, "pending"))
    .orderBy(asc(promptSubmissions.deliveryUpdatedAt))
    .limit(RECOVERY_BATCH_SIZE)
    .all();
  const deliveries = await Promise.allSettled(queued.map((submission) => deliverPrompt(db, webhook, submission)));
  if (deliveries.some(({ status }) => status === "rejected")) {
    throw new Error("Prompt delivery recovery incomplete");
  }
}
