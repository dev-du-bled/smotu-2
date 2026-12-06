import { eq, inArray, sql } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { WORD_LENGTH, WORDS_BY_LENGTH } from "../shared/game";
import { dailyPuzzles } from "./db/schema";

// Keep the exact pre-migration word order when replaying historic grids.
const LEGACY_WORDS = `
  ABORD ABRIS ACIDE ACIER ACTES ADIEU ADORE AGENT AGILE AIGLE
  AIMER ALBUM ALLEE ALOES AMBRE AMOUR ANGLE ANNEE APPUI ARBRE
  ARCHE ARENE ARGON ARIDE ARMEE ARRET ATLAS ATOUT AVALS AVANT
  AVION AVOIR AZOTE BADGE BAGUE BALAI BANAL BANDE BANJO BARBE
  BARON BASIC BATON BILAN BLANC BLOCS BOITE BONUS BRAVE BRISE
  BRUIT BUCHE CABLE CACHE CADRE CALME CANAL CARTE CHAIR CHANT
  CHIEN CHOIX CHUTE CIBLE CLAIR CLOWN COEUR COMTE CORPS COTON
  CRANE CROIX CYCLE DANSE DEBUT DECOR DELTA DINER DOUTE DRAME
  DROIT DROLE ECLAT ECOLE ECRAN ELEVE ELITE EMAIL ENCRE ENFER
  EPICE ESSAI ETAGE ETUDE FABLE FACON FAIRE FARCE FERME FIBRE
  FLEUR FLOUS FLUTE FORGE FRAIS FRONT FRUIT FUMEE GAMIN GARDE
  GENIE GENRE GESTE GLACE GRAIN GRAND GRAVE HABIT HERBE HEROS
  HIVER HOTEL IMAGE INDEX JANTE JAUNE JETON JOUER LARGE LASER
  LIGNE LIVRE LOCAL LOGER LUTTE MAGIE MAINS MAJOR MARIN MATCH
  MERCI METAL METRO MICRO MONDE MOTIF MOTUS NACRE NEIGE NOBLE
  NUAGE OASIS OCEAN OLIVE OMBRE ONGLE ORBIT ORDRE PANEL PARIS
  PAUSE PECHE PERLE PIXEL PLAGE PLUIE POIRE POMME PORTE PROSE
  RADAR RAYON REACT ROBOT ROUGE ROUTE ROYAL SABLE SALON SCORE
  SERVI SMOTU SOLDE SONAR SOUPE STYLE TABLE TANGO TEMPO TEXTE
  TIGRE TRACE TRAME UNION USAGE VAGUE VALSE VASTE VENIR VERRE
  VIDEO VIRAL VITES VOTRE WAGON ZEBRE
`.trim().split(/\s+/);

export function legacyDailyAnswer(dateKey: string): string {
  let hash = 2166136261;
  for (let index = 0; index < dateKey.length; index += 1) {
    hash ^= dateKey.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return LEGACY_WORDS[(hash >>> 0) % LEGACY_WORDS.length];
}

function drawRankedAnswer(): string {
  const words = WORDS_BY_LENGTH[WORD_LENGTH];
  const entropy = new Uint32Array(1);
  const range = 2 ** 32;
  const ceiling = range - (range % words.length);
  do {
    crypto.getRandomValues(entropy);
  } while (entropy[0] >= ceiling);
  return words[entropy[0] % words.length];
}

export async function rankedDailyAnswer(db: DrizzleD1Database, dateKey: string): Promise<string> {
  const puzzle = await db.select().from(dailyPuzzles).where(eq(dailyPuzzles.dateKey, dateKey)).get();
  if (puzzle) {
    return puzzle.answer ?? legacyDailyAnswer(dateKey);
  }

  // Existing ranked rounds keep their original word if deployment and the
  // migration straddle midnight. Concurrent callers only keep one draw.
  const answer = drawRankedAnswer();
  await db.run(sql`
    INSERT INTO daily_puzzles (date_key, answer)
    SELECT ${dateKey}, CASE WHEN EXISTS (
      SELECT 1 FROM daily_games WHERE date_key = ${dateKey}
    ) THEN NULL ELSE ${answer} END
    ON CONFLICT (date_key) DO NOTHING
  `);

  const selected = await db.select().from(dailyPuzzles).where(eq(dailyPuzzles.dateKey, dateKey)).get();
  if (!selected) {
    throw new Error("Daily puzzle could not be saved");
  }
  return selected.answer ?? legacyDailyAnswer(dateKey);
}

export async function savedDailyAnswers(
  db: DrizzleD1Database,
  dateKeys: string[],
): Promise<Map<string, string | null>> {
  if (dateKeys.length === 0) {
    return new Map();
  }
  const puzzles = await db.select().from(dailyPuzzles).where(inArray(dailyPuzzles.dateKey, dateKeys)).all();
  return new Map(puzzles.map(({ dateKey, answer }) => [dateKey, answer]));
}
