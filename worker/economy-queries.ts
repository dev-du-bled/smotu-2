import { sql, type SQL } from "drizzle-orm";
import {
  WORD_LENGTH,
  WORD_LENGTH_OPTIONS,
  smotucoinsEarned,
  smotucoinsForEndlessWordLength,
} from "../shared/game";
import { dailyGames, endlessGames, mastermindGames } from "./db/schema";

export function coinsEarnedSql(userId: string): SQL<number> {
  const endlessRewards = WORD_LENGTH_OPTIONS.map(
    (length) => sql`WHEN ${length} THEN ${smotucoinsForEndlessWordLength(length)}`,
  );
  return sql<number>`(
    (SELECT count(*) * ${smotucoinsEarned(1, 0, 0)} FROM ${dailyGames}
      WHERE ${dailyGames.userId} = ${userId} AND ${dailyGames.solved} = 1)
    + (SELECT coalesce(sum(CASE length(${endlessGames.answer})
        ${sql.join(endlessRewards, sql` `)}
        ELSE ${smotucoinsForEndlessWordLength(WORD_LENGTH)}
      END), 0) FROM ${endlessGames}
      WHERE ${endlessGames.userId} = ${userId} AND ${endlessGames.status} = 'solved')
    + (SELECT count(*) * ${smotucoinsEarned(0, 0, 1)} FROM ${mastermindGames}
      WHERE ${mastermindGames.userId} = ${userId} AND ${mastermindGames.status} = 'solved')
  )`;
}
