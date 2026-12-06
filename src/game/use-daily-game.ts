import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  MAX_ATTEMPTS,
  WORD_LENGTH,
  getPattern,
  getScoreForMode,
  isKnownWord,
  normalizeGuess,
  randomWord,
  type Attempt,
  type GameState,
  type GlobalLeaderboardEntry,
  type LeaderboardSet,
} from "../../shared/game";
import { ApiHttpError, apiJson, useApiResource } from "../lib/api";
import { emptyGame, emptyLeaderboard, emptyLeaderboards, letterStates } from "./state";

const DAY_MS = 24 * 60 * 60 * 1000;

function todayKey(timestamp = Date.now()): string {
  return new Date(timestamp).toISOString().slice(0, 10);
}

function newPracticeGame(dateKey: string): GameState {
  return {
    ...emptyGame,
    dateKey,
    answer: randomWord(),
  };
}

function notifyScore(score: number): void {
  window.dispatchEvent(new CustomEvent("smotu:score", { detail: { score } }));
}

export function useGlobalLeaderboard(enabled: boolean) {
  return useApiResource<GlobalLeaderboardEntry[]>(
    "/api/leaderboard/global",
    enabled,
    emptyLeaderboard,
  );
}

export function useLeaderboards(enabled: boolean) {
  return useApiResource<LeaderboardSet>(
    "/api/leaderboards",
    enabled,
    emptyLeaderboards,
  );
}

export function useDailyGame(enabled: boolean) {
  const [day, setDay] = useState(todayKey);
  const activeDay = useRef(day);
  const pendingRequest = useRef<AbortController | null>(null);
  const fallback = useMemo(() => ({ ...emptyGame, dateKey: day }), [day]);
  const gameResource = useApiResource<GameState>(
    // Keep an unfinished read for yesterday out of today's cache entry.
    `/api/game/daily?date=${day}`,
    enabled,
    fallback,
  );
  const refetchGame = gameResource.refetch;
  const [localGame, setLocalGame] = useState(() => newPracticeGame(day));
  const [inputValue, setInputValue] = useState("");
  const [pendingGuess, setPendingGuess] = useState("");
  const [localError, setLocalError] = useState("");
  const [celebrationKey, setCelebrationKey] = useState("");

  useEffect(() => {
    let timer: number;
    setPendingGuess("");

    function syncDay() {
      window.clearTimeout(timer);
      const currentTime = Date.now();
      const nextDay = todayKey(currentTime);
      const changed = nextDay !== activeDay.current;
      if (changed) {
        activeDay.current = nextDay;
        pendingRequest.current?.abort();
        pendingRequest.current = null;
        setDay(nextDay);
        setLocalGame(newPracticeGame(nextDay));
        setInputValue("");
        setPendingGuess("");
        setLocalError("");
        setCelebrationKey("");
      }
      timer = window.setTimeout(syncDay, DAY_MS - currentTime % DAY_MS);
      return changed;
    }

    function onVisibilityChange() {
      if (document.visibilityState === "visible") {
        syncDay();
      }
    }

    function onOnline() {
      if (!syncDay()) {
        void refetchGame();
      }
    }

    syncDay();
    window.addEventListener("focus", syncDay);
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", syncDay);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      pendingRequest.current?.abort();
      pendingRequest.current = null;
    };
  }, [refetchGame]);

  const game = enabled ? gameResource.data : localGame;
  const visibleAttempts = pendingGuess
    ? [
        ...game.attempts,
        {
          id: "pending",
          guess: pendingGuess,
          pattern: [],
          attemptNumber: game.attempts.length + 1,
          solved: false,
          score: 0,
          createdAt: "",
        },
      ]
    : game.attempts;

  const rows = Array.from(
    { length: game.maxAttempts },
    (_, index) => visibleAttempts[index],
  );
  const states = useMemo(() => letterStates(game.attempts), [game.attempts]);
  const solvedAttempt = game.attempts.find((attempt) => attempt.solved);
  const activeRow = Math.min(visibleAttempts.length, game.maxAttempts - 1);
  const progress = Math.round((game.attempts.length / game.maxAttempts) * 100);
  const canSubmit =
    inputValue.length === game.wordLength && !game.over && !pendingGuess && !gameResource.loading;

  async function onSubmit(event?: FormEvent) {
    event?.preventDefault();
    const guess = normalizeGuess(inputValue, game.wordLength);

    if (!canSubmit || pendingRequest.current || guess.length !== WORD_LENGTH || day !== todayKey()) {
      return;
    }
    if (!isKnownWord(guess, game.wordLength)) {
      setLocalError("Ce mot n'est pas dans le dictionnaire.");
      return;
    }

    if (!enabled) {
      const attemptNumber = game.attempts.length + 1;
      const answer = game.answer;
      const solved = guess === answer;
      const failed = !solved && attemptNumber >= MAX_ATTEMPTS;
      const attempt: Attempt = {
        id: `local-daily-${attemptNumber}`,
        guess,
        pattern: getPattern(guess, answer),
        attemptNumber,
        solved,
        score: solved ? getScoreForMode("daily", attemptNumber) : 0,
        createdAt: new Date().toISOString(),
      };

      setLocalError("");
      setInputValue("");
      setLocalGame((current) => ({
        ...current,
        attempts: [...current.attempts, attempt],
        solved,
        over: solved || failed,
        answer,
      }));

      if (solved) {
        setCelebrationKey(`${game.dateKey}-${attempt.id}-${Date.now()}`);
        notifyScore(attempt.score);
      }
      return;
    }

    const request = new AbortController();
    pendingRequest.current = request;
    const isCurrentGuess = () => !request.signal.aborted && day === todayKey();
    setLocalError("");
    setPendingGuess(guess);
    setInputValue("");

    try {
      const nextGame = await apiJson<GameState>("/api/game/daily/guess", {
        method: "POST",
        body: JSON.stringify({ guess, dateKey: game.dateKey }),
        signal: request.signal,
      });
      if (!isCurrentGuess() || nextGame.dateKey !== game.dateKey) {
        return;
      }
      const winningAttempt = nextGame.attempts.find((attempt) => attempt.solved);

      gameResource.setData(nextGame);

      if (!game.solved && winningAttempt) {
        setCelebrationKey(`${nextGame.dateKey}-${winningAttempt.id}-${Date.now()}`);
        notifyScore(winningAttempt.score);
      }
    } catch (reason) {
      if (!isCurrentGuess()) {
        return;
      }
      setInputValue(guess);
      setLocalError(
        reason instanceof Error ? reason.message : "Impossible d'envoyer ce mot.",
      );
      if (reason instanceof ApiHttpError && reason.status === 409) {
        await refetchGame();
      }
    } finally {
      if (pendingRequest.current === request) {
        pendingRequest.current = null;
        setPendingGuess("");
      }
    }
  }

  return {
    error: gameResource.error,
    game,
    loading: gameResource.loading,
    playProps: {
      activeRow,
      canSubmit,
      celebrationKey,
      debugAnswer: game.answer || undefined,
      game,
      inputValue,
      localError,
      pendingGuess,
      progress,
      rows,
      solvedAttempt,
      states,
      onBackspace: () => {
        setLocalError("");
        setInputValue((value) => value.slice(0, -1));
      },
      onInput: (value: string) => {
        setLocalError("");
        setInputValue(normalizeGuess(value, game.wordLength));
      },
      onLetter: (letter: string) => {
        setLocalError("");
        setInputValue((value) => normalizeGuess(`${value}${letter}`, game.wordLength));
      },
      onSubmit,
    },
  };
}
