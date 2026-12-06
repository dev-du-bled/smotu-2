import { Link } from "react-router-dom";
import type { ShopItemId } from "../../shared/game";
import { GameBoard, type GameBoardProps } from "../components/GameBoard";
import { ProgressStrip, SectionKicker } from "../components/ui";

export function PlayPage({
  confettiSkin,
  playProps,
  signedIn,
}: {
  confettiSkin?: ShopItemId;
  playProps: GameBoardProps & { progress: number };
  signedIn: boolean;
}) {
  return (
    <div className="mx-auto grid min-h-[inherit] max-w-6xl grid-rows-[auto_1fr] px-4 py-5">
      <div className="mx-auto mb-5 grid w-full max-w-xl gap-3">
        <div>
          <SectionKicker>{signedIn ? "Mot du jour" : "Entraînement invité"}</SectionKicker>
          {signedIn ? (
            <p className="mt-1 inline-flex items-center gap-1.5 text-sm font-semibold text-subtle-foreground">
              Une seule grille quotidienne · jusqu'à
              <span className="font-mono font-black tabular-nums">900 pts</span>
            </p>
          ) : (
            <div className="mt-1 text-sm font-semibold text-subtle-foreground">
              <p>Cette grille d’entraînement se joue aussi hors ligne.</p>
              <Link className="mt-1 inline-block underline" to="/auth?returnTo=%2Fplay">
                Se connecter pour jouer le mot du jour
              </Link>
            </div>
          )}
        </div>
        <div>
          <div className="mb-2 flex items-center justify-between text-sm text-muted-foreground">
            <span>Progression</span>
            <span>
              {playProps.game.attempts.length}/{playProps.game.maxAttempts}
            </span>
          </div>
          <ProgressStrip value={playProps.progress} />
        </div>
      </div>
      <GameBoard {...playProps} confettiSkin={confettiSkin} />
    </div>
  );
}
