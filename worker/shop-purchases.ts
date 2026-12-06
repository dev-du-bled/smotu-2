import { sql, type SQL } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { SHOP_ITEMS, defaultOwnedItemIds, type ShopEquipSlot, type ShopItem, type ShopItemId } from "../shared/game";
import { promptSubmissions, shopEquipment, shopPurchases } from "./db/schema";
import { coinsEarnedSql } from "./economy-queries";

const defaultItems = defaultOwnedItemIds();
const catalogIds = JSON.stringify(SHOP_ITEMS.map(({ id }) => id));
const paidItems = SHOP_ITEMS.filter(({ price }) => price > 0);
const paidDefaultCount = paidItems.filter(({ id }) => defaultItems.includes(id)).length;
const paidCatalogIds = JSON.stringify(paidItems.filter(({ id }) => !defaultItems.includes(id)).map(({ id }) => id));

const loyaltyTiers = [
  { minimum: 50, loyaltyLevel: "diamant", loyaltyDiscount: 15, nextLoyaltyAt: null },
  { minimum: 25, loyaltyLevel: "or", loyaltyDiscount: 10, nextLoyaltyAt: 50 },
  { minimum: 10, loyaltyLevel: "argent", loyaltyDiscount: 5, nextLoyaltyAt: 25 },
] as const;
const baseLoyalty = { loyaltyLevel: "bronze", loyaltyDiscount: 0, nextLoyaltyAt: 10 } as const;

export function shopLoyalty(purchasedCosmetics: number) {
  const tier = loyaltyTiers.find(({ minimum }) => purchasedCosmetics >= minimum);
  return tier
    ? {
        loyaltyLevel: tier.loyaltyLevel,
        loyaltyDiscount: tier.loyaltyDiscount,
        nextLoyaltyAt: tier.nextLoyaltyAt,
      }
    : baseLoyalty;
}

export function promptSpentSql(userId: string): SQL<number> {
  return sql<number>`(
    SELECT coalesce(sum(${promptSubmissions.promptCost}), 0) FROM ${promptSubmissions}
    WHERE ${promptSubmissions.userId} = ${userId} AND ${promptSubmissions.deliveryStatus} <> 'failed'
  )`;
}

export function availableCoinsSql(userId: string): SQL<number> {
  const shopSpent = sql<number>`(
    SELECT coalesce(sum(${shopPurchases.spent}), 0) FROM ${shopPurchases}
    WHERE ${shopPurchases.userId} = ${userId}
      AND ${shopPurchases.itemId} IN (SELECT value FROM json_each(${catalogIds}))
  )`;

  return sql<number>`max(0, ${coinsEarnedSql(userId)} - ${shopSpent} - ${promptSpentSql(userId)})`;
}

function itemPriceSql(userId: string, item: ShopItem): SQL<number> {
  if (item.repeatable) {
    return sql<number>`${item.price}`;
  }

  const paidOwned = sql<number>`(
    SELECT count(DISTINCT ${shopPurchases.itemId}) + ${paidDefaultCount} FROM ${shopPurchases}
    WHERE ${shopPurchases.userId} = ${userId}
      AND ${shopPurchases.itemId} IN (SELECT value FROM json_each(${paidCatalogIds}))
  )`;
  const discount = sql.join(loyaltyTiers.map(({ minimum, loyaltyDiscount }) => (
    sql`WHEN owned >= ${minimum} THEN ${loyaltyDiscount}`
  )), sql` `);

  // D1 can bind numbers as reals. Truncate after adding 99 to match Math.ceil(price / 100).
  return sql<number>`(
    SELECT cast((${item.price} * (100 - CASE ${discount} ELSE ${baseLoyalty.loyaltyDiscount} END) + 99) / 100 AS integer)
    FROM (SELECT ${paidOwned} AS owned)
  )`;
}

function ownsItemSql(userId: string, itemId: ShopItemId): SQL {
  if (defaultItems.includes(itemId)) {
    return sql`1`;
  }

  return sql`EXISTS (
    SELECT 1 FROM ${shopPurchases}
    WHERE ${shopPurchases.userId} = ${userId} AND ${shopPurchases.itemId} = ${itemId}
  )`;
}

export async function ownsShopItem(db: DrizzleD1Database, userId: string, itemId: ShopItemId): Promise<boolean> {
  const row = await db.get<{ owned: number }>(sql`SELECT ${ownsItemSql(userId, itemId)} AS owned`);
  return row?.owned === 1;
}

function equipmentWrite(
  db: DrizzleD1Database,
  userId: string,
  slot: ShopEquipSlot,
  itemId: ShopItemId,
  timestamp: string,
  guard: SQL,
) {
  return db.insert(shopEquipment)
    .select(sql`SELECT ${userId}, ${slot}, ${itemId}, ${timestamp} WHERE ${guard}`)
    .onConflictDoUpdate({
      target: [shopEquipment.userId, shopEquipment.slot],
      set: { itemId, updatedAt: timestamp },
    });
}

export async function equipOwnedItem(
  db: DrizzleD1Database,
  userId: string,
  slot: ShopEquipSlot,
  itemId: ShopItemId,
): Promise<boolean> {
  const result = await equipmentWrite(db, userId, slot, itemId, new Date().toISOString(), ownsItemSql(userId, itemId)).run();
  return result.meta.changes === 1;
}

export async function recordPurchase(db: DrizzleD1Database, userId: string, item: ShopItem): Promise<boolean> {
  const id = crypto.randomUUID();
  const timestamp = new Date().toISOString();
  const purchasable = item.repeatable ? sql`1` : sql`NOT (${ownsItemSql(userId, item.id)})`;
  const purchase = db.insert(shopPurchases).select(sql`
    SELECT ${id}, ${userId}, ${item.id}, 1, price, ${timestamp}
    FROM (SELECT ${itemPriceSql(userId, item)} AS price)
    WHERE ${purchasable} AND ${availableCoinsSql(userId)} >= price
  `);

  if (!item.slot) {
    return (await purchase.run()).meta.changes === 1;
  }

  const justPurchased = sql`EXISTS (SELECT 1 FROM ${shopPurchases} WHERE ${shopPurchases.id} = ${id})`;
  const equip = equipmentWrite(db, userId, item.slot, item.id, timestamp, justPurchased);
  const [result] = await db.batch([purchase, equip]);
  return result.meta.changes === 1;
}
