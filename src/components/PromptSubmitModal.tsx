import { useEffect, useRef, useState } from "react";
import {
  isPromptDeliveryUnresolved,
  type PromptDeliveryStatus,
  type PromptSubmissionReceipt,
  type PromptSubmissionResult,
} from "../../shared/prompt-submission";
import { ApiHttpError, apiJson } from "../lib/api";
import { Button, Modal } from "./ui";

declare global {
  interface Window {
    grecaptcha?: {
      render: (
        element: HTMLElement,
        options: { callback: (token: string) => void; sitekey: string },
      ) => number;
      reset: (widgetId?: number) => void;
    };
  }
}

type PromptConfig = {
  balance: number;
  latestSubmission: PromptSubmissionReceipt | null;
  maxPerDay: number;
  promptCost: number;
  recaptchaSiteKey: string;
  remainingToday: number;
  requestedSubmission: PromptSubmissionReceipt | null;
  unresolvedSubmissions: PromptSubmissionReceipt[];
};

const deliveryMessage: Record<PromptDeliveryStatus, string> = {
  pending: "Prompt enregistré. L’envoi à Discord est en attente.",
  sending: "Prompt enregistré. L’envoi à Discord est en cours.",
  sent: "Prompt envoyé sur Discord. Les smotucoins ont été débités.",
  failed: "Discord a refusé le prompt. Les smotucoins sont de nouveau disponibles.",
  review: "Livraison à vérifier. Les smotucoins restent réservés en attendant la confirmation.",
};

const RECAPTCHA_SCRIPT_ID = "smotu-recaptcha-script";

function storedPromptRequest(userId: string): string | null {
  try {
    return sessionStorage.getItem(`smotu:prompt-request:${userId}`);
  } catch {
    return null;
  }
}

function storePromptRequest(userId: string, id: string | null): void {
  try {
    const key = `smotu:prompt-request:${userId}`;
    if (id) {
      sessionStorage.setItem(key, id);
    } else {
      sessionStorage.removeItem(key);
    }
  } catch {
    // La référence reste disponible en mémoire si le navigateur bloque le stockage.
  }
}

function loadRecaptchaScript(): void {
  if (document.getElementById(RECAPTCHA_SCRIPT_ID)) {
    return;
  }

  const script = document.createElement("script");
  script.id = RECAPTCHA_SCRIPT_ID;
  script.async = true;
  script.defer = true;
  script.src = "https://www.google.com/recaptcha/api.js?render=explicit";
  document.head.appendChild(script);
}

export function PromptSubmitModal({
  onClose,
  open,
  userId,
  onSignIn,
}: {
  onClose: () => void;
  onSignIn: () => void | Promise<void>;
  open: boolean;
  userId?: string;
}) {
  const [config, setConfig] = useState<PromptConfig | null>(null);
  const [prompt, setPrompt] = useState("");
  const [captchaToken, setCaptchaToken] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const widgetContainerRef = useRef<HTMLDivElement>(null);
  const widgetIdRef = useRef<number | null>(null);
  const requestRef = useRef<string | null>(null);
  const sendingRef = useRef(false);

  useEffect(() => {
    if (!open || !userId) {
      return;
    }

    let active = true;
    setError("");
    setConfig(null);
    requestRef.current ??= storedPromptRequest(userId);
    const configPath = requestRef.current
      ? `/api/prompt-submissions/config?requestId=${encodeURIComponent(requestRef.current)}`
      : "/api/prompt-submissions/config";
    void apiJson<PromptConfig>(configPath)
      .then((response) => {
        if (!active) {
          return;
        }
        const receipt = response.requestedSubmission;
        if (receipt && receipt.id === requestRef.current) {
          requestRef.current = null;
          storePromptRequest(userId, null);
          if (receipt.status !== "failed") {
            setPrompt("");
          }
        }
        setConfig({ ...response, latestSubmission: receipt ?? response.latestSubmission });
      })
      .catch((reason) => {
        if (active) {
          setError(reason instanceof Error ? reason.message : "Configuration du formulaire impossible.");
        }
      });
    return () => { active = false; };
  }, [open, userId]);

  useEffect(() => {
    if (!open || !config?.recaptchaSiteKey) {
      return;
    }

    loadRecaptchaScript();
    let cancelled = false;
    const timer = window.setInterval(() => {
      if (
        cancelled ||
        widgetIdRef.current !== null ||
        !widgetContainerRef.current ||
        !window.grecaptcha
      ) {
        return;
      }

      widgetIdRef.current = window.grecaptcha.render(widgetContainerRef.current, {
        sitekey: config.recaptchaSiteKey,
        callback: setCaptchaToken,
      });
      window.clearInterval(timer);
    }, 100);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      if (widgetIdRef.current !== null && window.grecaptcha) {
        window.grecaptcha.reset(widgetIdRef.current);
        widgetIdRef.current = null;
      }
      setCaptchaToken("");
    };
  }, [config?.recaptchaSiteKey, open]);

  async function submitPrompt() {
    if (!userId || sendingRef.current) {
      return;
    }
    sendingRef.current = true;
    setLoading(true);
    setError("");

    try {
      const requestId = requestRef.current ?? crypto.randomUUID();
      requestRef.current = requestId;
      storePromptRequest(userId, requestId);

      const response = await apiJson<PromptSubmissionResult>("/api/prompt-submissions", {
        method: "POST",
        body: JSON.stringify({ prompt: prompt.trim(), captchaToken, requestId }),
      });
      requestRef.current = null;
      storePromptRequest(userId, null);
      if (response.submission.status !== "failed") {
        setPrompt("");
      }
      setConfig((current) => {
        if (!current) {
          return current;
        }
        const unresolved = current.unresolvedSubmissions.filter(({ id }) => id !== response.submission.id);
        if (isPromptDeliveryUnresolved(response.submission.status)) {
          unresolved.unshift(response.submission);
        }
        return {
          ...current,
          balance: response.balance,
          latestSubmission: response.submission,
          promptCost: response.promptCost,
          remainingToday: response.remainingToday,
          unresolvedSubmissions: unresolved,
        };
      });
      window.dispatchEvent(new CustomEvent("smotu:score", { detail: { score: 0 } }));
    } catch (reason) {
      if (reason instanceof ApiHttpError && reason.status === 409) {
        setError(`${reason.message} Ferme puis rouvre le formulaire pour vérifier l’envoi précédent.`);
      } else {
        setError(reason instanceof Error ? reason.message : "Envoi impossible.");
      }
    } finally {
      sendingRef.current = false;
      setLoading(false);
      setCaptchaToken("");
      if (widgetIdRef.current !== null && window.grecaptcha) {
        window.grecaptcha.reset(widgetIdRef.current);
      }
    }
  }

  const remaining = config?.remainingToday ?? 0;
  const balance = config?.balance ?? 0;
  const promptCost = config?.promptCost ?? 25;
  const canAfford = balance >= promptCost;
  const isRetry = Boolean(requestRef.current);
  const canSubmit = Boolean(
    prompt.trim() && captchaToken && (isRetry || (remaining > 0 && canAfford)) && !loading,
  );
  const latestSubmission = config?.latestSubmission;

  return (
    <Modal
      onClose={onClose}
      open={open}
      title="Proposer un prompt Codex / Claude Code"
    >
      {!userId ? (
        <div className="space-y-4">
          <p className="leading-6 text-muted-foreground">
            Connecte-toi pour proposer un prompt. Ça permet de limiter le spam à 3
            prompts par jour et par utilisateur.
          </p>
          <Button type="button" onClick={onSignIn}>
            Se connecter
          </Button>
        </div>
      ) : (
        <div className="space-y-4">
          <p className="leading-6 text-muted-foreground">
            Décris précisément ce que Codex ou Claude Code devrait changer dans le
            site. Chaque envoi coûte {promptCost} smotucoins et partira dans
            Discord via le webhook configuré côté worker Cloudflare.
          </p>
          <div className="grid gap-2 rounded-lg border border-border bg-background p-3 text-sm text-muted-foreground sm:grid-cols-3">
            <span>
              Prix : <strong className="text-foreground">{promptCost}</strong>
            </span>
            <span>
              Solde : <strong className="text-foreground">{balance}</strong>
            </span>
            <span>
              Restants : <strong className="text-foreground">{remaining}</strong>/
              {config?.maxPerDay ?? 3}
            </span>
          </div>
          <label className="block space-y-2">
            <span className="text-xs font-bold uppercase tracking-[0.18em] text-muted-strong">
              Prompt
            </span>
            <textarea
              className="min-h-40 w-full rounded-md border border-input bg-background px-4 py-3 text-sm leading-6 text-foreground outline-none placeholder:text-muted-strong focus:border-ring"
              maxLength={2000}
              placeholder="Ex: Ajoute un mode sombre plus contrasté et adapte les boutons du header..."
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
            />
          </label>
          <div className="flex flex-col gap-3 rounded-lg border border-border bg-background p-3">
            {config?.recaptchaSiteKey ? (
              <div ref={widgetContainerRef} />
            ) : (
              <p className="text-sm font-bold text-warning">
                Clé site Google reCAPTCHA à configurer dans le worker.
              </p>
            )}
            {!canAfford ? (
              <p className="text-xs font-bold text-destructive">
                Solde insuffisant : il faut {promptCost} smotucoins pour envoyer
                un prompt.
              </p>
            ) : null}
          </div>
          {error ? (
            <p className="text-sm font-bold text-destructive">{error}</p>
          ) : null}
          {isRetry ? (
            <p className="text-sm" role="status">Un nouvel essai réutilisera la référence précédente.</p>
          ) : null}
          {latestSubmission && !isPromptDeliveryUnresolved(latestSubmission.status) ? (
            <p className="text-sm" role="status">{deliveryMessage[latestSubmission.status]}</p>
          ) : null}
          {config?.unresolvedSubmissions.length ? (
            <ul className="space-y-2 text-sm" aria-label="Soumissions en attente">
              {config.unresolvedSubmissions.map(({ id, status }) => (
                <li key={id}>{deliveryMessage[status]} <span className="break-all">Référence {id}.</span></li>
              ))}
            </ul>
          ) : null}
          <div className="flex flex-wrap gap-3">
            <Button disabled={!canSubmit} type="button" onClick={submitPrompt}>
              {loading ? "Envoi..." : `Envoyer (${promptCost} smotucoins)`}
            </Button>
            <Button type="button" variant="ghost" onClick={onClose}>
              Fermer
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
