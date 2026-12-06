import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const [mode, ...options] = process.argv.slice(2);
const location = mode === "local" || mode === "remote" ? `--${mode}` : undefined;
if (
  !location ||
  (options.length > 0 && (mode !== "local" || options.length !== 2 || options[0] !== "--persist-to"))
) {
  console.error("Usage : node scripts/migrate-d1.mjs local [--persist-to chemin] | remote");
  process.exit(1);
}

const require = createRequire(import.meta.url);
const wranglerCli = join(dirname(require.resolve("wrangler/package.json")), "bin/wrangler.js");

function wrangler(command, args, json = false) {
  const result = spawnSync(process.execPath, [wranglerCli, "d1", ...command, "DB", location, ...options, ...args], {
    encoding: "utf8",
    stdio: ["inherit", json ? "pipe" : "inherit", "inherit"],
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    if (json && result.stdout) console.error(result.stdout.trim());
    throw new Error(`Wrangler D1 ${command.join(" ")} a échoué.`);
  }
  if (json) return JSON.parse(result.stdout);
}

function query(sql) {
  return wrangler(["execute"], ["--json", "--command", sql], true);
}

function execute(statements) {
  if (statements.length > 0) {
    wrangler(["execute"], ["--command", statements.join(";\n")]);
  }
}

// Les installations précédentes ont pu créer ces colonnes au premier appel du
// Worker, indépendamment de l'historique des migrations enregistré par D1.
const previousWorkerColumns = {
  users: { auth_user_id: "TEXT" },
  user: { role: "TEXT DEFAULT 'user'", banned: "INTEGER DEFAULT 0", banReason: "TEXT", banExpires: "INTEGER" },
  session: { impersonatedBy: "TEXT" },
  endless_games: { attempts: "TEXT NOT NULL DEFAULT '[]'" },
  mastermind_games: { attempts: "TEXT NOT NULL DEFAULT '[]'" },
  prompt_submissions: { prompt_cost: "INTEGER NOT NULL DEFAULT 0" },
};

function repairPreviousSchema() {
  const tables = Object.entries(previousWorkerColumns);
  const results = query(tables.map(([table]) => `PRAGMA table_info('${table}')`).join(";"));
  const statements = [];
  for (const [index, [table, columns]] of tables.entries()) {
    const existing = results[index].results;
    if (existing.length === 0) continue;
    const names = new Set(existing.map(({ name }) => name));
    for (const [column, definition] of Object.entries(columns)) {
      if (!names.has(column)) statements.push(`ALTER TABLE "${table}" ADD COLUMN "${column}" ${definition}`);
    }
  }
  execute(statements);
}

// Les tableaux déjà écrits par un Worker récent restent la source de vérité pour
// les coups qu'ils contiennent. Le rapprochement par ID rend la copie rejouable.
function mergeAttempts(target, legacy) {
  return `(
    SELECT json_group_array(json(attempt))
    FROM (
      SELECT attempt FROM (
        SELECT value AS attempt FROM json_each(${target})
        UNION ALL
        SELECT old.value AS attempt FROM json_each(${legacy}) AS old
        WHERE NOT EXISTS (
          SELECT 1 FROM json_each(${target}) AS current
          WHERE json_extract(current.value, '$.id') = json_extract(old.value, '$.id')
        )
      ) AS combined
      ORDER BY json_extract(attempt, '$.attemptNumber'), json_extract(attempt, '$.createdAt'),
        json_extract(attempt, '$.id')
    )
  )`;
}

function attemptJson(guess, feedback) {
  return `json_object(
    'id', id, 'guess', ${guess}, ${feedback},
    'attemptNumber', attempt_number, 'solved', json(CASE WHEN solved <> 0 THEN 'true' ELSE 'false' END),
    'score', score, 'createdAt', created_at
  )`;
}

const wordAttemptJson = attemptJson("guess", "'pattern', json(pattern)");
// Les anciens codes Mastermind étaient stockés sous la forme de quatre lettres.
const mastermindAttemptJson = attemptJson(
  "json_array(substr(guess, 1, 1), substr(guess, 2, 1), substr(guess, 3, 1), substr(guess, 4, 1))",
  "'exact', exact_count, 'present', present_count",
);

const dailyBackfill = `
  INSERT INTO daily_games (id, user_id, user_name, date_key, attempts, solved, score, created_at, updated_at)
  SELECT lower(hex(randomblob(16))), legacy.user_id,
    (SELECT user_name FROM attempts AS last
      WHERE last.user_id = legacy.user_id AND last.date_key = legacy.date_key
      ORDER BY last.created_at DESC, last.attempt_number DESC, last.id DESC LIMIT 1),
    legacy.date_key, json_group_array(json(attempt)), max(solved <> 0),
    max(CASE WHEN solved <> 0 THEN score ELSE 0 END), min(created_at), max(updated_at)
  FROM (
    SELECT *, ${wordAttemptJson} AS attempt FROM attempts
    ORDER BY created_at, attempt_number, id
  ) AS legacy
  GROUP BY legacy.user_id, legacy.date_key
  ON CONFLICT (user_id, date_key) DO UPDATE SET
    attempts = ${mergeAttempts("daily_games.attempts", "excluded.attempts")},
    score = CASE WHEN daily_games.solved <> 0 THEN daily_games.score ELSE excluded.score END,
    solved = max(daily_games.solved, excluded.solved),
    created_at = min(daily_games.created_at, excluded.created_at),
    updated_at = max(daily_games.updated_at, excluded.updated_at)
`;

function gameBackfill(source, target, json) {
  return `
    WITH copied AS (
      SELECT game_id, json_group_array(json(attempt)) AS attempts
      FROM (
        SELECT game_id, ${json} AS attempt FROM ${source}
        ORDER BY created_at, attempt_number, id
      ) AS legacy
      GROUP BY game_id
    )
    UPDATE ${target} AS game
    SET attempts = ${mergeAttempts("game.attempts", "copied.attempts")}
    FROM copied
    WHERE game.id = copied.game_id
  `;
}

function repairFinishedGames(table, maxAttempts) {
  // L'ancien Worker enregistrait le coup avant de clore la partie. Certaines
  // bases ont déjà compacté ces coups et supprimé leurs tables sources.
  return `
    WITH active AS MATERIALIZED (
      SELECT id, CASE WHEN json_valid(attempts) THEN attempts ELSE '[]' END AS attempts
      FROM ${table} WHERE status = 'active'
    ), finished AS (
      SELECT game.id,
        (SELECT json_extract(game.attempts, fullkey) FROM json_each(game.attempts)
          WHERE json_extract(game.attempts, fullkey || '.solved') <> 0 ORDER BY key LIMIT 1) AS win,
        json_extract(game.attempts, '$[${maxAttempts - 1}].createdAt') AS loss_time
      FROM active AS game
    )
    UPDATE ${table} AS game
    SET status = CASE WHEN finished.win IS NOT NULL THEN 'solved' ELSE 'failed' END,
      score = CASE
        WHEN finished.win IS NOT NULL THEN COALESCE(json_extract(finished.win, '$.score'), game.score)
        ELSE 0
      END,
      updated_at = max(game.updated_at, COALESCE(
        json_extract(finished.win, '$.createdAt'), finished.loss_time, game.updated_at
      ))
    FROM finished
    WHERE game.id = finished.id AND game.status = 'active'
      AND (finished.win IS NOT NULL OR finished.loss_time IS NOT NULL)
  `;
}

function missingAttempts(source, target, matchGame) {
  return `SELECT count(*) AS missing FROM ${source} AS old
    WHERE NOT EXISTS (
      SELECT 1 FROM ${target} AS game, json_each(game.attempts) AS current
      WHERE ${matchGame} AND json_extract(current.value, '$.id') = old.id
    )`;
}

function archivePreviousAttempts() {
  const [{ results }] = query("SELECT name FROM sqlite_master WHERE type = 'table'");
  const tables = new Set(results.map(({ name }) => name));
  const backups = [
    {
      source: "attempts",
      target: "daily_games",
      copy: dailyBackfill,
      match: "game.user_id = old.user_id AND game.date_key = old.date_key",
    },
    {
      source: "endless_attempts",
      target: "endless_games",
      copy: gameBackfill("endless_attempts", "endless_games", wordAttemptJson),
      match: "game.id = old.game_id",
    },
    {
      source: "mastermind_attempts",
      target: "mastermind_games",
      copy: gameBackfill("mastermind_attempts", "mastermind_games", mastermindAttemptJson),
      match: "game.id = old.game_id",
    },
  ].filter(({ source }) => tables.has(source));
  for (const { source } of backups) {
    if (tables.has(`legacy_${source}`)) throw new Error(`Archive déjà présente pour ${source}.`);
  }
  execute([
    ...backups.map(({ copy }) => copy),
    repairFinishedGames("endless_games", 6),
    repairFinishedGames("mastermind_games", 8),
  ]);
  if (backups.length === 0) return;

  const checks = query(backups.map(({ source, target, match }) => missingAttempts(source, target, match)).join(";"));
  for (const [index, { source }] of backups.entries()) {
    const [{ missing }] = checks[index].results;
    if (missing > 0) throw new Error(`Copie incomplète pour ${source} (${missing} coups). La table source est conservée.`);
  }
  execute(backups.map(({ source }) => `ALTER TABLE ${source} RENAME TO legacy_${source}`));
}

try {
  repairPreviousSchema();
  wrangler(["migrations", "apply"], []);
  archivePreviousAttempts();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
