# Smotu

Smotu est une réadaptation moderne du grand Smotu, le seul et l'unique selon
Codex, mais aussi selon Claude Code.

Un jeu de mot quotidien en cinq lettres, sobre, rapide, connecté et classé. Le
joueur retrouve l'esprit Wordle: six essais, des indices couleur, une grille du
jour et la satisfaction de gratter des points quand le mot tombe enfin.

## Ce que propose Smotu

- Le **mot du jour** est une grille quotidienne classée pour les joueurs connectés.
  Les invités peuvent jouer une grille d’entraînement distincte, hors ligne.
- **Mode libre**: des manches rejouables à volonté, jouables même sans compte
  (en invité, sans sauvegarde), pour continuer après le mot du jour.
- **Pseudo public**: chaque joueur choisit un pseudo affiché à la place de son
  nom de compte, y compris au classement.
- **Classement global**: les points des deux modes sont additionnés.
- **Profil joueur**: score, rang, victoires et avatar 3D interne.
- **Dictionnaire étendu**: les propositions sont validées sur une grande banque
  de mots français, proche de l'expérience Wordle.
- **Interface responsive**: dark theme, header mobile, footer classique et
  modale de règles.
- **Déploiement simple**: une app React servie par Cloudflare Workers avec D1 en
  base de données.

## Règles du jeu

Le principe est direct: trouver un mot de cinq lettres en six essais.

Le Worker tire et conserve le mot classé pour chaque jour UTC. La solution du
jour reste réservée aux joueurs qui la trouvent. Les relectures historiques et
la grille en cours au moment de la migration utilisent leur mot d’origine.

| Couleur | Signification |
| --- | --- |
| Vert | Lettre bien placée |
| Jaune | Lettre présente ailleurs |
| Gris | Lettre absente |

Le mot du jour rapporte jusqu'à **900 points**. Le mode libre rapporte jusqu'à
**360 points** par victoire, mais il peut être rejoué sans limite.

## Pourquoi c'est sympa

Smotu ne cherche pas à être un gros produit. C'est un jeu court, lisible et
rejouable, avec juste assez de persistance pour donner envie de revenir:
continuer sa série, améliorer son rang, comparer les scores, puis relancer une
manche libre quand le mot du jour est plié.

## Stack

- React + React Router
- Tailwind CSS
- Better Auth pour l'auth Google et email/mot de passe
- Cloudflare Workers
- Cloudflare D1
- Drizzle ORM / Drizzle Kit
- TypeScript
- Vite + Cloudflare Vite plugin

## Architecture

```txt
src/
  components/       UI, header, footer, modale, grille de jeu
  game/             hooks React pour les modes de jeu et le profil
  pages/            pages routées côté React
  lib/              client API et utilitaires
worker/
  index.ts          API Cloudflare Worker
  db/schema.ts      schéma Drizzle D1
shared/
  game.ts           règles, types, scoring et logique de lettres
```

Les routes `/api/*` passent par le Worker. Le reste est servi comme une SPA
React. Les commandes de migration préparent le schéma D1 avant le démarrage ou
le déploiement.

## Lancer en local

Les outils de développement nécessitent Node.js 22.12 ou une version ultérieure.
Le fichier `bun.lock` nécessite Bun 1.4 ou une version ultérieure.

```sh
npm ci
npm run dev
```

`npm run dev` applique les migrations à la D1 locale avant de démarrer Vite.
Ouvre ensuite l'URL affichée par Vite, généralement:

```txt
http://localhost:5173
```

## Déployer sur Cloudflare

Créer une base D1 une seule fois:

```sh
wrangler d1 create smotu-db
```

Puis remplacer `database_id` dans `wrangler.jsonc` par l'id retourné par
Cloudflare.

Déployer:

```sh
npm run deploy
```

`npm run deploy` lance le build, applique les migrations D1 distantes puis lance
`wrangler deploy`. Pour une ancienne base, la commande de migration recopie
les coups dans les tables de parties, vérifie la copie et conserve les tables
sources sous leurs noms préfixés par `legacy_`.


## Analytics PostHog

Le suivi PostHog côté navigateur s'active uniquement quand une clé projet est
fournie à Vite. Configure ces variables dans l'environnement de build:

```sh
VITE_POSTHOG_KEY=phc_xxx
VITE_POSTHOG_HOST=https://us.i.posthog.com
```

`VITE_POSTHOG_HOST` est optionnel et vaut `https://us.i.posthog.com` par
défaut. Les pages vues sont capturées à chaque navigation React Router et les
utilisateurs connectés sont identifiés avec leur identifiant applicatif.

## Transport post-quantique

Cloudflare termine le TLS de `smotu.fr`. La CI vérifie que le domaine accepte
TLS 1.3 avec le groupe hybride `X25519MLKEM768`. Le contrôle impose ce groupe
et vérifie le certificat et le nom du domaine. Il s'exécute aussi chaque
semaine et peut être relancé à la demande dans GitHub Actions.

```sh
node scripts/check-pq-tls.mjs
```

Utilise Node.js avec OpenSSL 3.5 ou une version ultérieure et une connexion
directe au domaine. Smotu annonce HSTS pour un an. La protection de l'échange
de clés s'applique aux clients compatibles. L'authentification par certificat
et les connexions aux services tiers suivent leurs propres garanties.

[Documentation Cloudflare sur le TLS post-quantique](https://developers.cloudflare.com/ssl/post-quantum-cryptography/)

## Commandes utiles

```sh
npm run typecheck
npm run check:words
npm run build
npm run deploy
npm run db:generate
npm run db:push
npm run d1:migrate:local
npm run d1:migrate:remote
```

`db:generate`, `db:push` et les commandes `d1:migrate:*` restent disponibles
pour faire évoluer ou diagnostiquer le schéma.

Pour appliquer les migrations à une base de test locale isolée, lance
`npm run d1:migrate:local -- --persist-to chemin`.

Pour remettre à zéro la D1 locale:

```sh
rm -rf .wrangler/state
```

## Authentification

Smotu utilise Better Auth pour la connexion Google et email/mot de passe. Les
sessions sont stockées dans D1 et lues côté Worker via les cookies Better Auth.

Les scores sont rattachés à un identifiant Smotu stable dérivé du compte Google
(`google:<sub Google>`), pas à l'identifiant interne Better Auth. Si un compte
Google recrée une session ou un utilisateur Better Auth, les données de jeu
continuent donc de pointer vers le même joueur.
Cet identifiant reste interne au Worker: les classements publics exposent un
identifiant `player:<hash>`, le pseudo Smotu et l'avatar interne.

Les comptes email utilisent l'identifiant Better Auth local (`auth:<id>`).

Les photos fournies par les fournisseurs d'authentification ne sont pas affichées
publiquement. Le site utilise uniquement le pseudo Smotu et l'avatar interne.

En production, configure les secrets suivants dans Cloudflare:

```sh
wrangler secret put BETTER_AUTH_SECRET
wrangler secret put GOOGLE_CLIENT_ID
wrangler secret put GOOGLE_CLIENT_SECRET
```

En local, configure les mêmes variables dans `.dev.vars`.

## Livraison des prompts à Discord

Configure `DISCORD_PROMPT_WEBHOOK_URL` avec l’URL HTTPS du webhook Discord,
ainsi que `RECAPTCHA_SITE_KEY` et `RECAPTCHA_SECRET_KEY` côté Worker. Le déclencheur
Cloudflare configuré dans `wrangler.jsonc` reprend toutes les cinq minutes les
soumissions enregistrées dont l’envoi n’a pas encore commencé.

La soumission réserve les smotucoins et une place dans le quota du jour avant
l’envoi. Un refus définitif libère la réservation. Si la livraison est incertaine,
la ligne passe à l’état `review` et garde la réservation. La référence affichée
au joueur figure aussi dans le message Discord.

Pour rapprocher une soumission `review`, recherche sa référence dans le canal
Discord. Après confirmation du résultat, mets à jour cette ligne uniquement si
elle est toujours à l’état `review`. Utilise `sent` si Discord a reçu le message
ou `failed` si tu confirmes l’échec de la livraison, et renseigne
`delivery_updated_at` avec l’horodatage UTC de la décision.

Dans la console D1, utilise l’identifiant exact du reçu. Ce rapprochement
conditionnel ne modifie que la soumission encore à vérifier.

```sql
UPDATE prompt_submissions
SET delivery_status = 'sent',
    delivery_updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE id = '<référence Smotu>' AND delivery_status = 'review';
```
