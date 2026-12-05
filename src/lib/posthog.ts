const POSTHOG_KEY = import.meta.env.VITE_POSTHOG_KEY;
const POSTHOG_HOST = import.meta.env.VITE_POSTHOG_HOST || "https://us.i.posthog.com";

const analytics = POSTHOG_KEY
  ? import("posthog-js").then(({ default: posthog }) => {
      posthog.init(POSTHOG_KEY, {
        api_host: POSTHOG_HOST,
        capture_pageview: false,
        defaults: "2026-05-30",
        person_profiles: "identified_only",
      });
      return posthog;
    }).catch(() => undefined)
  : undefined;

export function capturePageview(path: string) {
  const currentUrl = window.location.href;
  void analytics?.then((posthog) => {
    posthog?.capture("$pageview", { $current_url: currentUrl, path });
  });
}

export function identifyPostHogUser(
  user: { id: string; name?: string | null; role?: unknown } | undefined,
) {
  void analytics?.then((posthog) => {
    if (!user) {
      posthog?.reset();
      return;
    }

    posthog?.identify(user.id, {
      name: user.name ?? undefined,
      role: typeof user.role === "string" ? user.role : undefined,
    });
  });
}
