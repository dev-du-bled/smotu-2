import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const wranglerCli = join(dirname(require.resolve("wrangler/package.json")), "bin/wrangler.js");
const migration = fileURLToPath(new URL("./migrate-d1.mjs", import.meta.url));
const storage = mkdtempSync(join(tmpdir(), "smotu-legacy-d1-"));

function run(args) {
  const result = spawnSync(process.execPath, args, { encoding: "utf8" });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  return result.stdout;
}

function query(sql) {
  return JSON.parse(run([wranglerCli, "d1", "execute", "DB", "--local", "--persist-to", storage, "--json", "--command", sql]));
}

try {
  // Simule une base initialisée par une ancienne version du Worker, sans
  // historique Wrangler, avec une partie dont un seul coup a déjà été copié.
  const firstMigration = new URL("../migrations/20260701230759_light_mysterio/migration.sql", import.meta.url);
  const gamesMigration = new URL("../migrations/20260708040000_deploy_game_schema/migration.sql", import.meta.url);
  query(`${readFileSync(firstMigration, "utf8")}
    ALTER TABLE endless_games DROP COLUMN attempts;
    ${readFileSync(gamesMigration, "utf8")}
    CREATE TABLE users (user_id TEXT PRIMARY KEY, username TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, google_account_id TEXT);
    INSERT INTO users VALUES ('u', 'Joueuse', '2026-07-01', '2026-07-01', 'g');
    CREATE TABLE mastermind_attempts (
      id TEXT PRIMARY KEY, game_id TEXT NOT NULL, guess TEXT NOT NULL, exact_count INTEGER NOT NULL,
      present_count INTEGER NOT NULL, attempt_number INTEGER NOT NULL, solved INTEGER NOT NULL,
      score INTEGER NOT NULL, created_at TEXT NOT NULL
    );
    INSERT INTO attempts VALUES
      ('day-1', 'u', 'Joueuse', '2026-07-01', 'TABLE', '["absent"]', 1, 0, 0, '2026-07-01T10:00:00Z', '2026-07-01T10:00:00Z'),
      ('day-2', 'u', 'Joueuse', '2026-07-01', 'TARTE', '["correct"]', 2, 1, 600, '2026-07-01T10:01:00Z', '2026-07-01T10:01:00Z'),
      ('day-3', 'u', 'Joueuse', '2026-07-02', 'TARTE', '["correct"]', 1, 1, 900, '2026-07-02T10:00:00Z', '2026-07-02T10:00:00Z');
    INSERT INTO daily_games (id, user_id, user_name, date_key, attempts, created_at, updated_at)
      VALUES ('daily', 'u', 'Joueuse', '2026-07-01', '[{"id":"day-2","attemptNumber":2,"guess":"TARTE"}]',
        '2026-07-01T10:01:00Z', '2026-07-01T10:01:00Z');
    INSERT INTO endless_games (id, user_id, user_name, answer, status, score, created_at, updated_at) VALUES
      ('endless', 'u', 'Joueuse', 'TARTE', 'active', 0, '2026-07-01', '2026-07-01'),
      ('endless-won', 'u', 'Joueuse', 'TARTE', 'active', 0, '2026-07-01', '2026-07-01'),
      ('endless-lost', 'u', 'Joueuse', 'TARTE', 'active', 0, '2026-07-01', '2026-07-01T12:00:00Z'),
      ('endless-closed', 'u', 'Joueuse', 'TARTE', 'failed', -100, '2026-07-01', '2026-07-01T11:00:00Z');
    INSERT INTO endless_attempts VALUES
      ('endless-1', 'u', 'Joueuse', 'endless', 'TABLE', '["present"]', 1, 0, 0, '2026-07-01', '2026-07-01'),
      ('endless-win-1', 'u', 'Joueuse', 'endless-won', 'TARTE', '["correct"]', 1, 1, 360,
        '2026-07-01T10:01:00Z', '2026-07-01T10:01:00Z'),
      ('endless-closed-1', 'u', 'Joueuse', 'endless-closed', 'TABLE', '["present"]', 1, 0, 0,
        '2026-07-01T10:01:00Z', '2026-07-01T10:01:00Z');
    WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM numbers WHERE n < 6)
    INSERT INTO endless_attempts
      SELECT 'endless-loss-' || n, 'u', 'Joueuse', 'endless-lost', 'TABLE', '["present"]', n, 0, 0,
        printf('2026-07-01T10:0%d:00Z', n), printf('2026-07-01T10:0%d:00Z', n) FROM numbers;
    INSERT INTO mastermind_games (id, user_id, user_name, answer, created_at, updated_at) VALUES
      ('mastermind', 'u', 'Joueuse', 'RBGY', '2026-07-01', '2026-07-01'),
      ('mastermind-lost', 'u', 'Joueuse', 'RBGY', '2026-07-01', '2026-07-01');
    INSERT INTO mastermind_attempts VALUES
      ('code-1', 'mastermind', 'RBGY', 2, 1, 1, 0, 0, '2026-07-01');
    WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM numbers WHERE n < 8)
    INSERT INTO mastermind_attempts
      SELECT 'mastermind-loss-' || n, 'mastermind-lost', 'GBRY', 2, 1, n, 0, 0,
        printf('2026-07-01T11:0%d:00Z', n) FROM numbers;
  `);

  const checks = `
    SELECT id, attempts, solved, score FROM daily_games ORDER BY date_key;
    SELECT attempts FROM endless_games WHERE id = 'endless';
    SELECT attempts FROM mastermind_games WHERE id = 'mastermind';
    SELECT username, google_account_id, auth_user_id FROM users WHERE user_id = 'u';
    SELECT name FROM sqlite_master WHERE name LIKE 'legacy_%' ORDER BY name;
    SELECT count(*) AS attempts FROM legacy_attempts;
    SELECT id, status, score, updated_at FROM endless_games WHERE id NOT LIKE 'compacted-%' ORDER BY id;
    SELECT id, status, score, updated_at FROM mastermind_games WHERE id NOT LIKE 'compacted-%' ORDER BY id;
  `;
  run([migration, "local", "--persist-to", storage]);
  const snapshot = query(checks).map(({ results }) => results);
  const [[existing, recovered], [endless], [mastermind], users, archives, [source], endlessGames, mastermindGames] = snapshot;
  assert.equal(existing.id, "daily");
  assert.equal(existing.solved, 1);
  assert.equal(existing.score, 600);
  assert.deepEqual(JSON.parse(existing.attempts).map(({ id }) => id), ["day-1", "day-2"]);
  assert.equal(JSON.parse(existing.attempts)[0].solved, false);
  assert.deepEqual(JSON.parse(recovered.attempts)[0].pattern, ["correct"]);
  assert.equal(recovered.score, 900);
  assert.deepEqual(JSON.parse(endless.attempts)[0].pattern, ["present"]);
  assert.deepEqual(JSON.parse(mastermind.attempts)[0].guess, ["R", "B", "G", "Y"]);
  assert.deepEqual(users, [{ username: "Joueuse", google_account_id: "g", auth_user_id: null }]);
  assert.deepEqual(archives.map(({ name }) => name), ["legacy_attempts", "legacy_endless_attempts", "legacy_mastermind_attempts"]);
  assert.equal(source.attempts, 3);
  assert.deepEqual(endlessGames, [
    { id: "endless", status: "active", score: 0, updated_at: "2026-07-01" },
    { id: "endless-closed", status: "failed", score: -100, updated_at: "2026-07-01T11:00:00Z" },
    { id: "endless-lost", status: "failed", score: 0, updated_at: "2026-07-01T12:00:00Z" },
    { id: "endless-won", status: "solved", score: 360, updated_at: "2026-07-01T10:01:00Z" },
  ]);
  assert.deepEqual(mastermindGames, [
    { id: "mastermind", status: "active", score: 0, updated_at: "2026-07-01" },
    { id: "mastermind-lost", status: "failed", score: 0, updated_at: "2026-07-01T11:08:00Z" },
  ]);

  // Les anciennes versions ont aussi pu terminer la compaction tout en
  // laissant des parents actifs. Ici les tables sources sont déjà archivées.
  query(`
    INSERT INTO endless_games (id, user_id, user_name, answer, attempts, created_at, updated_at)
    VALUES ('compacted-win', 'u', 'Joueuse', 'TARTE',
      '[{"id":"win","solved":true,"score":360,"createdAt":"2026-07-01T10:01:00Z"}]',
      '2026-07-01', '2026-07-01');
    WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM numbers WHERE n < 8)
    INSERT INTO mastermind_games (id, user_id, user_name, answer, attempts, created_at, updated_at)
    SELECT 'compacted-loss', 'u', 'Joueuse', 'RBGY',
      json_group_array(json_object('id', 'loss-' || n, 'solved', json('false'),
        'score', 0, 'createdAt', printf('2026-07-01T10:0%d:00Z', n))),
      '2026-07-01', '2026-07-01' FROM numbers;
  `);
  run([migration, "local", "--persist-to", storage]);
  assert.deepEqual(query(checks).map(({ results }) => results), snapshot);
  const compacted = query(`
    SELECT status, score, updated_at, json_array_length(attempts) AS attempts
      FROM endless_games WHERE id = 'compacted-win';
    SELECT status, score, updated_at, json_array_length(attempts) AS attempts
      FROM mastermind_games WHERE id = 'compacted-loss';
  `).map(({ results: [result] }) => result);
  assert.deepEqual(compacted, [
    { status: "solved", score: 360, updated_at: "2026-07-01T10:01:00Z", attempts: 1 },
    { status: "failed", score: 0, updated_at: "2026-07-01T10:08:00Z", attempts: 8 },
  ]);
  console.log("Migration de l'ancienne D1 et réparation des parties déjà compactées vérifiées.");
} finally {
  rmSync(storage, { force: true, recursive: true });
}
