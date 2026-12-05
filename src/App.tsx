import { useEffect } from "react";
import { BrowserRouter, Route, Routes, useLocation } from "react-router-dom";
import type { EmailAuthInput } from "./components/AuthForm";
import { Footer } from "./components/Footer";
import { Header } from "./components/Header";
import { Shell, Surface } from "./components/ui";
import {
  useDailyGame,
  useGlobalLeaderboard,
  useLeaderboards,
} from "./game/use-daily-game";
import { useEndlessGame } from "./game/use-endless-game";
import { useMastermindGame } from "./game/use-mastermind-game";
import { TIMED_GAME_CONFIGS, useTimedGame, type TimedGameConfig } from "./game/use-timed-game";
import { emptyProfileStats, useProfileStats } from "./game/use-profile";
import { useShop } from "./game/use-shop";
import { AuthCallbackPage } from "./pages/AuthCallbackPage";
import { AuthErrorPage } from "./pages/AuthErrorPage";
import { AdminPage } from "./pages/AdminPage";
import { AuthPage } from "./pages/AuthPage";
import { EndlessPage } from "./pages/EndlessPage";
import { HomePage } from "./pages/HomePage";
import { InventoryPage } from "./pages/InventoryPage";
import { LeaderboardPage } from "./pages/LeaderboardPage";
import { MastermindPage } from "./pages/MastermindPage";
import { NotFoundPage } from "./pages/NotFoundPage";
import { PlayerProfilePage } from "./pages/PlayerProfilePage";
import { PlayersPage } from "./pages/PlayersPage";
import { PlayPage } from "./pages/PlayPage";
import { ProfilePage } from "./pages/ProfilePage";
import { ShopPage } from "./pages/ShopPage";
import { TimedPage } from "./pages/TimedPage";
import { ApiCacheProvider, apiJson } from "./lib/api";
import { authReturnPath } from "./lib/auth-return";
import { authClient, type AuthUser } from "./lib/auth";
import { capturePageview, identifyPostHogUser } from "./lib/posthog";
import type { ShopItemId } from "../shared/game";

const DEFAULT_TITLE = "Smotu — le mot à deviner avec classement global";
const DEFAULT_DESCRIPTION =
  "Smotu, le mot à deviner avec classement global. Quatre modes de jeu : le mot du jour, le mode libre, le chrono et Mastermind.";

const ROUTE_META: Record<string, { title: string; description?: string }> = {
  "/": { title: DEFAULT_TITLE, description: DEFAULT_DESCRIPTION },
  "/play": {
    title: "Mot du jour — Smotu",
    description: "Devine le mot du jour sur Smotu : une grille par jour, points à la clé.",
  },
  "/endless": {
    title: "Mode libre — Smotu",
    description: "Enchaîne les manches en mode libre sur Smotu et grimpe au classement.",
  },
  "/mastermind": {
    title: "Mastermind — Smotu",
    description: "Casse le code couleur du Mastermind de Smotu et marque des points.",
  },
  "/timed": {
    title: "Mode chrono — Smotu",
    description: "Fais un maximum de mots en 120 secondes sur Smotu.",
  },
  "/blitz": { title: "Blitz 60s — Smotu", description: "Quatre essais par mot et seulement 60 secondes." },
  "/marathon": { title: "Marathon 180s — Smotu", description: "Une longue course de mots avec huit essais par grille." },
  "/shop": { title: "Boutique — Smotu", description: "Dépense tes smotucoins contre des cosmétiques et des indices." },
  "/inventory": {
    title: "Inventaire — Smotu",
    description: "Retrouve et équipe les cosmétiques débloqués avec tes smotucoins.",
  },
  "/leaderboard": {
    title: "Classement — Smotu",
    description: "Le classement global de Smotu : les meilleurs scores tous modes confondus.",
  },
  "/players": {
    title: "Joueurs — Smotu",
    description: "Recherche de profils publics et demandes d'amis sur Smotu.",
  },
  "/profile": { title: "Profil — Smotu" },
  "/admin": { title: "Admin — Smotu" },
  "/auth": { title: "Connexion — Smotu" },
};

function RouteMeta() {
  const location = useLocation();

  useEffect(() => {
    const meta =
      ROUTE_META[location.pathname] ??
      (location.pathname.startsWith("/players/")
        ? {
            title: "Profil joueur — Smotu",
            description: "Profil public d'un joueur Smotu.",
          }
        : undefined);
    document.title = meta?.title ?? DEFAULT_TITLE;

    const description = meta?.description ?? DEFAULT_DESCRIPTION;
    const tag = document.querySelector('meta[name="description"]');
    if (tag) {
      tag.setAttribute("content", description);
    }
  }, [location.pathname]);

  return null;
}

function PostHogPageviews() {
  const location = useLocation();

  useEffect(() => {
    capturePageview(`${location.pathname}${location.search}${location.hash}`);
  }, [location.hash, location.pathname, location.search]);

  return null;
}

function currentAuthReturnTo(): string {
  const { pathname, search, hash } = window.location;
  if (pathname === "/auth" || pathname === "/auth/error") {
    const searchParams = new URLSearchParams(search);
    return authReturnPath(searchParams.get("returnTo")) ?? "/profile";
  }

  return authReturnPath(`${pathname}${search}${hash}`) ?? "/profile";
}

async function signIn() {
  const returnTo = currentAuthReturnTo();
  await authClient.signIn.social({
    provider: "google",
    callbackURL: returnTo,
    errorCallbackURL: `/auth/error?returnTo=${encodeURIComponent(returnTo)}`,
  });
}

function HomeRoute({ signedIn }: { signedIn: boolean }) {
  const daily = useDailyGame(signedIn);
  const leaderboard = useGlobalLeaderboard(true);

  return (
    <HomePage
      game={daily.game}
      leaderboardCount={leaderboard.data.length}
      leaderboardLoading={leaderboard.loading}
      topPlayer={leaderboard.data[0] ?? null}
    />
  );
}

function PlayRoute({
  confettiSkin,
  onSignIn,
  signedIn,
}: {
  confettiSkin?: ShopItemId;
  onSignIn: () => void | Promise<void>;
  signedIn: boolean;
}) {
  const daily = useDailyGame(signedIn);

  return (
    <PlayPage
      playProps={daily.playProps}
      confettiSkin={confettiSkin}
      signedIn={signedIn}
      onSignIn={onSignIn}
    />
  );
}

function EndlessRoute({
  confettiSkin,
  signedIn,
}: {
  confettiSkin?: ShopItemId;
  signedIn: boolean;
}) {
  const endless = useEndlessGame(signedIn);

  return <EndlessPage {...endless} confettiSkin={confettiSkin} signedIn={signedIn} />;
}

function TimedRoute({
  confettiSkin,
  config = TIMED_GAME_CONFIGS.chrono,
}: {
  confettiSkin?: ShopItemId;
  config?: TimedGameConfig;
}) {
  const timed = useTimedGame(config);

  return <TimedPage {...timed} confettiSkin={confettiSkin} />;
}

function MastermindRoute({
  authLoading,
  confettiSkin,
  onSignIn,
  signedIn,
}: {
  authLoading: boolean;
  confettiSkin?: ShopItemId;
  onSignIn: () => void | Promise<void>;
  signedIn: boolean;
}) {
  const mastermind = useMastermindGame(signedIn);

  return (
    <MastermindPage
      {...mastermind}
      authLoading={authLoading}
      confettiSkin={confettiSkin}
      signedIn={signedIn}
      onSignIn={onSignIn}
    />
  );
}

function ShopRoute({
  authLoading,
  signedIn,
}: {
  authLoading: boolean;
  signedIn: boolean;
}) {
  const shop = useShop(signedIn);

  return (
    <ShopPage
      authLoading={authLoading}
      buy={shop.buy}
      equip={shop.equip}
      loading={shop.loading}
      shop={shop.data}
      signedIn={signedIn}
    />
  );
}

function InventoryRoute({
  authLoading,
  signedIn,
}: {
  authLoading: boolean;
  signedIn: boolean;
}) {
  const shop = useShop(signedIn);

  return (
    <InventoryPage
      authLoading={authLoading}
      equip={shop.equip}
      loading={shop.loading}
      shop={shop.data}
      signedIn={signedIn}
    />
  );
}

function LeaderboardRoute({
  onSignIn,
  signedIn,
}: {
  onSignIn: () => void | Promise<void>;
  signedIn: boolean;
}) {
  const leaderboards = useLeaderboards(true);

  return (
    <LeaderboardPage
      leaderboards={leaderboards.data}
      loading={leaderboards.loading}
      signedIn={signedIn}
      onSignIn={onSignIn}
    />
  );
}

function ProfileRoute({
  authLoading,
  onSignIn,
  onSignOut,
  signedIn,
  user,
}: {
  authLoading: boolean;
  onSignIn: () => void | Promise<void>;
  onSignOut: () => void | Promise<void>;
  signedIn: boolean;
  user?: AuthUser;
}) {
  if (!signedIn) {
    return (
      <ProfilePage
        authLoading={authLoading}
        loading={false}
        stats={emptyProfileStats(user?.id)}
        signedIn={false}
        onSignIn={onSignIn}
        onSignOut={onSignOut}
        user={user}
      />
    );
  }

  return (
    <SignedInProfileRoute
      onSignIn={onSignIn}
      onSignOut={onSignOut}
      user={user}
    />
  );
}

function SignedInProfileRoute({
  onSignIn,
  onSignOut,
  user,
}: {
  onSignIn: () => void | Promise<void>;
  onSignOut: () => void | Promise<void>;
  user?: AuthUser;
}) {
  const profile = useProfileStats(true, user?.id);

  return (
    <ProfilePage
      loading={profile.loading}
      refetch={profile.refetch}
      stats={profile.data}
      signedIn
      onSignIn={onSignIn}
      onSignOut={onSignOut}
      user={user}
    />
  );
}

function authUserRole(user: AuthUser | undefined): string {
  if (user && "role" in user) {
    return String(user.role ?? "");
  }

  return "";
}

export function App() {
  const session = authClient.useSession();

  return (
    <ApiCacheProvider userId={session.data?.user.id}>
      <AppContent session={session} />
    </ApiCacheProvider>
  );
}

function AppContent({ session }: { session: ReturnType<typeof authClient.useSession> }) {
  const user = session.data?.user;
  const signedIn = Boolean(user);
  const isAdmin = authUserRole(user) === "admin";
  const headerStats = useProfileStats(signedIn, user?.id);
  const publicAvatar = headerStats.data.publicAvatar;
  const refetchHeaderStats = headerStats.refetch;
  const signInWithEmail = async ({ email, password }: EmailAuthInput) => {
    const response = await authClient.signIn.email({ email, password });
    if (response.error) {
      throw new Error(response.error.message || "Connexion impossible.");
    }
    await session.refetch();
  };
  const signUpWithEmail = async ({ email, name, password }: EmailAuthInput) => {
    const response = await authClient.signUp.email({
      email,
      name: name?.trim() || email,
      password,
    });
    if (response.error) {
      throw new Error(response.error.message || "Inscription impossible.");
    }
    await session.refetch();
  };
  const signOut = async () => {
    await authClient.signOut();
  };
  const changeTheme = async (itemId: ShopItemId) => {
    if (!signedIn) {
      return;
    }
    await apiJson("/api/shop/equip", {
      method: "POST",
      body: JSON.stringify({ slot: "theme", itemId }),
    });
    await refetchHeaderStats();
  };

  useEffect(() => {
    identifyPostHogUser(signedIn ? user : undefined);
  }, [signedIn, user]);

  useEffect(() => {
    function onScore() {
      // Le solde ne dérive plus du score (récompenses fixes par victoire) : on
      // laisse le refetch serveur mettre la valeur à jour. Les hooks émettent
      // aussi cet event en partie locale (visiteur déconnecté) : rien à faire.
      if (!signedIn) {
        return;
      }
      void refetchHeaderStats();
    }

    window.addEventListener("smotu:score", onScore);
    return () => window.removeEventListener("smotu:score", onScore);
  }, [refetchHeaderStats, signedIn]);

  return (
    <BrowserRouter>
      <RouteMeta />
      <PostHogPageviews />
      <Shell themeId={signedIn ? publicAvatar.themeId : undefined}>
        <Surface>
          <Header
            isAdmin={isAdmin}
            loading={session.isPending}
            onThemeChange={changeTheme}
            ownedThemeIds={headerStats.data.inventory.ownedThemeIds}
            points={headerStats.data.inventory.balance}
            pointsLoading={signedIn && headerStats.loading}
            signedIn={signedIn}
            themeId={publicAvatar.themeId}
            onSignIn={signIn}
            onSignOut={signOut}
          />
          <div className="site-content min-h-[calc(100dvh-var(--header-height))]">
            <Routes>
              <Route
                path="/"
                element={<HomeRoute signedIn={signedIn} />}
              />
              <Route
                path="/play"
                element={
                  <PlayRoute
                    confettiSkin={signedIn ? publicAvatar.confettiId : undefined}
                    signedIn={signedIn}
                    onSignIn={signIn}
                  />
                }
              />
              <Route
                path="/endless"
                element={
                  <EndlessRoute
                    confettiSkin={signedIn ? publicAvatar.confettiId : undefined}
                    signedIn={signedIn}
                  />
                }
              />
              <Route
                path="/timed"
                element={
                  <TimedRoute
                    confettiSkin={signedIn ? publicAvatar.confettiId : undefined}
                  />
                }
              />
              <Route path="/blitz" element={<TimedRoute config={TIMED_GAME_CONFIGS.blitz} confettiSkin={signedIn ? publicAvatar.confettiId : undefined} />} />
              <Route path="/marathon" element={<TimedRoute config={TIMED_GAME_CONFIGS.marathon} confettiSkin={signedIn ? publicAvatar.confettiId : undefined} />} />
              <Route
                path="/mastermind"
                element={
                  <MastermindRoute
                    authLoading={session.isPending}
                    confettiSkin={signedIn ? publicAvatar.confettiId : undefined}
                    signedIn={signedIn}
                    onSignIn={signIn}
                  />
                }
              />
              <Route
                path="/shop"
                element={
                  <ShopRoute
                    authLoading={session.isPending}
                    signedIn={signedIn}
                  />
                }
              />
              <Route
                path="/inventory"
                element={
                  <InventoryRoute
                    authLoading={session.isPending}
                    signedIn={signedIn}
                  />
                }
              />
              <Route
                path="/leaderboard"
                element={
                  <LeaderboardRoute
                    signedIn={signedIn}
                    onSignIn={signIn}
                  />
                }
              />
              <Route
                path="/players"
                element={
                  <PlayersPage
                    authLoading={session.isPending}
                    signedIn={signedIn}
                  />
                }
              />
              <Route
                path="/players/:playerId"
                element={
                  <PlayerProfilePage
                    authLoading={session.isPending}
                    signedIn={signedIn}
                  />
                }
              />
              <Route
                path="/profile"
                element={
                  <ProfileRoute
                    key={user?.id}
                    authLoading={session.isPending}
                    signedIn={signedIn}
                    onSignIn={signIn}
                    onSignOut={signOut}
                    user={user}
                  />
                }
              />
              <Route
                path="/admin"
                element={
                  <AdminPage
                    key={user?.id}
                    authLoading={session.isPending}
                    signedIn={signedIn}
                  />
                }
              />
              <Route
                path="/auth"
                element={
                  <AuthPage
                    loading={session.isPending}
                    signedIn={signedIn}
                    onEmailSignIn={signInWithEmail}
                    onEmailSignUp={signUpWithEmail}
                    onGoogleSignIn={signIn}
                  />
                }
              />
              <Route path="/auth/callback" element={<AuthCallbackPage />} />
              <Route path="/auth/error" element={<AuthErrorPage />} />
              <Route path="*" element={<NotFoundPage />} />
            </Routes>
          </div>
          <Footer key={user?.id} signedIn={signedIn} onSignIn={signIn} />
        </Surface>
      </Shell>
    </BrowserRouter>
  );
}
