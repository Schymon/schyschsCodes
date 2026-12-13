# Code Inbox

Tiny self-hosted web app that shows Disney+ one-time login codes on a secret URL, so a family member can sign in without waiting for you. Password-reset mails are quarantined and never shown.

See `../schyschsCodes/code-inbox-concept.md` for the full design.

## How it works

```
Disney+ → Gmail (filter) → codes@mydomain.com
        → Cloudflare Email Service (Routing) → Email Worker (postal-mime + HMAC)
        → POST /ingest (Fastify, HMAC-verified, safety filter)
        → store { id, code, receivedAt, expiresAt }
        → web UI at /<PUBLIC_TOKEN> (polling, code only)
```

- Only the **extracted 6-digit code** is ever stored or shown — no body, no subject, no sender, no links.
- Default is **deny**: sender allowlist → type allowlist → reset blocklist → code extraction.
- Codes auto-expire after 15 minutes.

## Where each piece runs

| Piece | Where |
|---|---|
| Fastify app (backend + frontend) | Docker container (Coolify docker-compose resource) |
| Email Worker | **Cloudflare edge** — cannot run in Docker; it's the Cloudflare-side receiver for inbound mail |
| Worker deploy + image build/push | **Jenkins** (any machine with internet — NOT the home server) |
| Cloudflare Tunnel (`cloudflared`) | Your existing tunnel (points at the container port) |

## Ports

The app listens on **3050** (container **and** host). If 3050 is taken on your host, pick any port in **3050–3059** and change the left side of the `ports` mapping (and the tunnel target) only — the container always listens on 3050.

## Tech stack

- **Frontend:** Vite + React + Tailwind (shadcn-style theme)
- **Backend:** Node.js + Fastify (`@fastify/static`, `@fastify/rate-limit`, `@fastify/cors`)
- **Mail:** Cloudflare Email Worker + `postal-mime`
- **Storage:** in-memory + `data/codes.json` (short TTL, no database)

## Local development

```bash
npm install
cp .env.example .env        # set INGEST_SECRET + PUBLIC_TOKEN
npm run dev                 # Vite on :5173, API on :3050
```

Open `http://localhost:5173/<PUBLIC_TOKEN>`.

Test the ingest endpoint manually:

```bash
BODY='{"from":"disneyplus@trx.mail2.disneyplus.com","subject":"Dein einmaliger Passcode für Disney+","text":"Hier ist dein einmaliger Passcode für Disney+\n620395\nDer Code läuft in 15 Minuten ab."}'
SIG="sha256=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$INGEST_SECRET" | awk '{print $2}')"
curl -s -X POST http://localhost:3050/ingest \
  -H 'content-type: application/json' \
  -H "X-Ingest-Signature: $SIG" \
  -d "$BODY"
```

## Deployment

### 1. Build & push the image

```bash
docker buildx build --platform linux/amd64 -t schymon/code-inbox:latest --push .
```

### 2. Deploy on Coolify (docker-compose resource)

1. In Coolify, create a new **Docker Compose** resource.
2. Paste the contents of `docker-compose.yml`.
3. Create the host directories and default config:

   ```bash
   mkdir -p /opt/code-inbox/{data,config}
   cp config/rules.json /opt/code-inbox/config/
   ```

4. Set the environment variables in Coolify:
   - `INGEST_SECRET` — `openssl rand -hex 32` (same value you'll give the Worker)
   - `PUBLIC_TOKEN` — `openssl rand -hex 32` (the URL secret)
5. Deploy. The app is now on `http://<host>:3050`.

### 3. Deploy the Cloudflare Email Worker (once)

```bash
cd worker
npm install
npx wrangler login            # first time only
npx wrangler deploy
npx wrangler secret put INGEST_SECRET   # paste the SAME value as the container
npx wrangler secret put INGEST_URL      # e.g. https://inbox.example.com/ingest
```

Inbound Email Routing is available on the **Workers Free plan** (unlimited inbound) — no paid plan required.

### 4. Cloudflare Email Routing + Gmail forwarding (detailed)

These two steps are done **together** because Gmail needs to confirm the forwarding address via a mail that must reach *you*, not the Worker.

**a. Onboard your domain (once):**

1. Cloudflare dashboard → **Compute → Email Service → Email Routing**.
2. **Onboard Domain** → pick your domain → Cloudflare adds the MX / SPF / DKIM records. (Requires Cloudflare DNS.)

**b. Make sure your own inbox is a verified destination:**

1. Same page → **Destination Addresses**.
2. Add your personal address (e.g. `schymon.p@gmail.com`) and click the verification link Cloudflare emails you.

**c. Route `codes@` to your inbox (temporary, for the Gmail confirmation):**

1. **Email Routing → [domain] → Routing Rules → Create routing rule**.
2. **Email pattern:** `codes` + your domain (`codes@mydomain.com`).
3. **Action:** *Send to an email* → your personal address.

**d. Add the forwarding address in Gmail:**

1. Gmail → gear → **See all settings → Forwarding and POP/IMAP**.
2. **Add a forwarding address** → enter `codes@mydomain.com` → Next.
3. Gmail sends a confirmation mail to `codes@mydomain.com`. Because of step (c) it lands in **your** inbox — open it and confirm (link or code).

**e. Switch `codes@` back to the Worker:**

1. Cloudflare → **Email Routing → [domain] → Routing Rules**.
2. Edit the `codes` rule: **Action:** *Send to a Worker* → select `code-inbox`.

**f. Forward only Disney+ mail from Gmail:**

1. Gmail → gear → **See all settings → Filters and Blocked Addresses → Create a new filter**.
2. **From:** `disneyplus@trx.mail2.disneyplus.com`.
3. **Create filter** → check **Forward it to:** `codes@mydomain.com` (the address from step d).
4. Keep **"Skip the Inbox"** unchecked if you want originals to stay in Gmail (recommended — they're your safety copy).

### 5. Point the tunnel at the app

Add a hostname (e.g. `inbox.example.com`) in your Cloudflare Tunnel and point it at `http://<host>:3050` (or `http://localhost:3050` if `cloudflared` runs on the same host).

## Jenkins pipeline

`Jenkinsfile` at the repo root deploys the Worker and builds/pushes the Docker image. It does **not** touch the home server — Coolify pulls the image separately.

**Job setup:**

1. Jenkins → New Item → **Pipeline**.
2. **Definition = Pipeline script from SCM**, SCM = Git → paste your repo URL + credentials.
3. **Script Path** = `Jenkinsfile`.
4. The Jenkins agent needs `docker` (with buildx) and Node (for `npx`).

**Run it** with **Build with Parameters** and fill in:

| Parameter | When | What |
|---|---|---|
| `CLOUDFLARE_API_TOKEN` | worker deploy / secrets | API token with *Workers Scripts: Edit* (My Profile → API Tokens → "Edit Cloudflare Workers") |
| `CLOUDFLARE_ACCOUNT_ID` | optional | only if the token isn't scoped to one account |
| `INGEST_SECRET`, `INGEST_URL` | set-secrets run only | Worker secrets (set **once**) |
| `DOCKERHUB_USERNAME/PASSWORD` | image build | Docker Hub login |
| `DOCKER_TAG`, `PLATFORM` | image build | tag + `linux/amd64` (match home server) |

**Typical runs:**

- **First time:** `DEPLOY_WORKER` + `SET_WORKER_SECRETS` + `BUILD_IMAGE` all on.
- **App change:** only `BUILD_IMAGE` (uncheck the other two), then redeploy in Coolify.
- **Worker change:** only `DEPLOY_WORKER` (secrets persist — don't re-set them).

> If `docker buildx build --push` fails on the agent, run `docker buildx create --use` once, or replace it with `docker build --platform ... -t ... . && docker push ...`.

## Configuration

`config/rules.json` is volume-mounted (`/opt/code-inbox/config`). Restart the container after changes.

| Field | Purpose |
|---|---|
| `senders.allow` | Exact From-header addresses (verified: `disneyplus@trx.mail2.disneyplus.com`) |
| `senders.allowDomains` | Optional `*.domain` suffixes (looser — prefer exact addresses) |
| `typeAllow.subject` / `body` | Must-match phrases (case-insensitive substring) |
| `resetBlocklist.subject` / `body` | Drop-on-match phrases |
| `code.pattern` | Regex for the code (default `\b\d{6}\b`) |
| `code.normalize` | Separators to collapse between digits (e.g. `"123 456"` → `"123456"`) |
| `expireMinutes` | TTL |

## Security notes

- The URL token (`PUBLIC_TOKEN`, ≥ 32 random bytes) is the only access control — keep it long and don't share it publicly.
- The ingest endpoint is public but requires a valid HMAC-SHA256 signature over the raw body.
- No mail HTML is ever rendered; only a plain numeric code is displayed.
- `X-Robots-Tag: noindex`, `Referrer-Policy: no-referrer`, non-root container user.

## Go-live checklist

1. [ ] Generate `INGEST_SECRET` and `PUBLIC_TOKEN` (`openssl rand -hex 32` each).
2. [ ] Build & push the image (`schymon/code-inbox:latest`).
3. [ ] Coolify: paste compose, create `/opt/code-inbox/{data,config}`, copy `rules.json`, set env vars, deploy.
4. [ ] Deploy the Worker (`npx wrangler deploy`) and set `INGEST_SECRET` + `INGEST_URL`.
5. [ ] Route `codes@` → Worker (Email Routing → Routing Rules → *Send to a Worker*).
6. [ ] Gmail: add forwarding address (temporarily route `codes@` to inbox to confirm), then switch back to Worker, then add the Disney+ filter.
7. [ ] Tunnel hostname → `:3050`.
8. [ ] Trigger a real Disney+ login code and confirm it appears.
9. [ ] Trigger a **password reset** and confirm it is quarantined (nothing appears).
10. [ ] Confirm codes disappear after 15 minutes.
