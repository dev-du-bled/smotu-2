CREATE TABLE IF NOT EXISTS daily_puzzles (
  date_key TEXT PRIMARY KEY NOT NULL,
  answer TEXT,
  CONSTRAINT daily_puzzles_answer_length CHECK (LENGTH(answer) = 5)
);

CREATE INDEX IF NOT EXISTS daily_games_date_idx ON daily_games (date_key);

-- Keep the rollout day's answer fixed while old and new Workers can overlap.
-- NULL keeps using the historical answer for this day.
INSERT INTO daily_puzzles (date_key, answer) VALUES (date('now'), NULL)
ON CONFLICT (date_key) DO NOTHING;
