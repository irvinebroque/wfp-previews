# Protected Preview Architectures for Workers for Platforms

A reference implementation showing **multiple approaches** to protecting preview environments on Cloudflare Workers. The demo pairs two authentication mechanisms with two worker execution models, giving you four distinct strategies to evaluate.

## Live Demo

**[app.quadratono.com/editor](https://app.quadratono.com/editor)** -- username and password are both `demo`

---

## The Two Dimensions

|  | **Temporary Expiring URLs** | **Preview Session Cookie** |
|---|---|---|
| **Dynamic Workers** (Worker Loader) | URL is the credential. No login needed to view. Code runs instantly from Durable Object storage. | URL + logged-in session required. Code runs instantly from Durable Object storage. |
| **User Workers** (Workers for Platforms) | URL is the credential. Code deployed to a dispatch namespace. | URL + logged-in session required. Code deployed to a dispatch namespace. |

### Authentication mechanisms (rows)

1. **Temporary Expiring URLs** -- The preview URL itself is the credential. An HMAC token embedded in the subdomain grants access for 1-2 hours. Anyone with the link can view; no login required.
2. **Preview Session Cookie** -- The expiring URL is still required, but the viewer must _also_ hold a valid session cookie scoped to `.quadratono.com`. This means only authenticated platform users can see previews.

### Worker execution models (columns)

- **A) Dynamic Workers** -- User code is loaded at request time via Worker Loader directly from Durable Object storage. No deploy step; changes appear instantly.
- **B) User Workers** -- User code is deployed to a Workers for Platforms dispatch namespace via the Cloudflare API. A full production-grade deployment, with static asset support.

---

## Architecture Overview

```mermaid
graph TD
    Browser["Browser"]

    Browser -->|"app.quadratono.com<br/>*.preview.quadratono.com<br/>*.apps.quadratono.com"| Main

    subgraph Cloudflare
        Main["Main Worker<br/><code>index.ts</code>"]
        DO["EditorSession<br/>Durable Object"]

        Main -->|"API, previews,<br/>deploy bundle"| DO

        subgraph dynamic ["Dynamic Workers"]
            _d[" "]:::hidden
            WL["Worker Loader"]
            AS["AssetServer Entrypoint"]
        end

        subgraph user ["User Workers"]
            _u[" "]:::hidden
            CF_API["Cloudflare REST API"]
            WFP["WfP Dispatch Namespace"]
        end

        classDef hidden fill:none,stroke:none,color:transparent

        DO -->|"loads code"| WL
        WL -->|"env.ASSETS"| AS
        AS -->|"reads assets"| DO

        Main -->|"runtime dispatch"| WFP
        Main -->|"deploy: upload"| CF_API
        CF_API -->|"creates script"| WFP
    end
```

Three hostname patterns route through a single Worker entry point:

| Hostname | Purpose |
|---|---|
| `app.quadratono.com` | Platform UI, auth, and API |
| `*.preview.quadratono.com` | Live previews (Dynamic Workers) |
| `*.apps.quadratono.com` | Deployed apps (User Workers) |

---

## Approach 1: Temporary Expiring URLs

The URL _is_ the credential. An HMAC signature and a time bucket are embedded directly in the subdomain.

### How the token works

```
subdomain = {userId}--{token}
token     = HMAC-SHA256(PREVIEW_SECRET, "{userId}:{hourBucket}")[0:16]
```

Tokens rotate every hour. Validation checks both the current and previous bucket, giving an effective window of **1-2 hours**.

### Sequence

```mermaid
sequenceDiagram
    participant Editor as Editor UI
    participant API as Platform API
    participant Preview as Preview Subdomain

    Editor->>API: GET /api/preview-url
    Note over API: Compute HMAC token<br/>for current hour bucket
    API-->>Editor: https://{user}--{token}.preview.quadratono.com/

    Editor->>Preview: GET / (iframe src)
    Note over Preview: Parse subdomain<br/>Validate HMAC against<br/>current + previous bucket
    alt Token valid
        Preview-->>Editor: 200 (live preview)
    else Token expired or invalid
        Preview-->>Editor: 403 Forbidden
    end

    loop Every 30 minutes
        Editor->>API: GET /api/preview-url
        Note over Editor: Refresh iframe src<br/>with new URL
    end
```

**Key properties:**
- No cookies, no login required to view
- Sharing the URL shares access (intentionally)
- URL auto-expires -- old links stop working
- Client refreshes the URL every 30 minutes in the background

---

## Approach 2: Preview Session Cookie

Adds a second gate: the viewer must also be logged into the platform. Two JWTs are issued at login:

| Cookie | Domain | SameSite | TTL | Purpose |
|---|---|---|---|---|
| `wfp_token` | `app.quadratono.com` | Lax | 8 hours | Platform API auth |
| `preview_session` | `.quadratono.com` | None | 1 hour | Preview auth (shared across subdomains) |

The `preview_session` cookie uses `SameSite=None; Secure` because the preview loads in a cross-origin iframe.

### Sequence

```mermaid
sequenceDiagram
    participant Browser as Browser
    participant App as app.quadratono.com
    participant Preview as *.preview.quadratono.com
    participant DO as EditorSession DO

    Browser->>App: POST /api/auth/login {user, pass}
    Note over App: Validate credentials
    App-->>Browser: Set-Cookie: wfp_token (app domain)<br/>Set-Cookie: preview_session (.quadratono.com)

    Browser->>Preview: GET / (iframe, carries preview_session cookie)
    Note over Preview: 1. Validate HMAC token in subdomain
    Preview->>DO: What is the preview access mode?
    DO-->>Preview: "authenticated"
    Note over Preview: 2. Verify preview_session JWT<br/>3. Check JWT subject matches project owner

    alt HMAC valid + session valid + owner matches
        Preview-->>Browser: 200 (live preview)
    else Session missing or wrong user
        Preview-->>Browser: 401 (login prompt)
    end
```

**Key properties:**
- Defense in depth -- URL expiration _plus_ session validation
- Only the project owner (or same-account users) can view
- Cookie refreshed on each `/api/auth/me` call (editor page load)

### How access mode switches between approaches

Each project stores a `preview-access-mode` in the Durable Object:

```mermaid
flowchart TD
    A[Incoming preview request] --> B{HMAC token valid?}
    B -->|No| C[403 Forbidden]
    B -->|Yes| D{Access mode?}
    D -->|link_sharing| E["Serve preview<br/>(no further checks)"]
    D -->|authenticated| F{preview_session cookie valid?}
    F -->|Yes + owner matches| E
    F -->|No| G[401 Unauthorized<br/>Login required]
```

---

## Worker Type A: Dynamic Workers (Worker Loader)

Used for **live previews** on `*.preview.quadratono.com`. User code runs instantly without any deploy step.

```mermaid
sequenceDiagram
    participant R as Request
    participant DO as EditorSession DO
    participant WL as Worker Loader
    participant AS as AssetServer

    R->>DO: Preview request
    Note over DO: Load source files from storage<br/>Build ES module array
    DO->>WL: loader.put(id, {modules, bindings})
    Note over WL: Isolate created with:<br/>- User's ES modules<br/>- env.ASSETS → AssetServer

    WL->>WL: Execute user's fetch() handler
    WL->>AS: env.ASSETS.fetch() (if user code calls it)
    AS->>DO: Read asset manifest + content
    DO-->>AS: Asset data
    AS-->>WL: Response
    WL-->>R: Final response
```

The Worker Loader ID includes a build version (`{doId}-v{buildVersion}`) that increments on every file change, ensuring stale code is never served.

---

## Worker Type B: User Workers (Workers for Platforms)

Used for **deployed apps** on `*.apps.quadratono.com`. Code is deployed to a WfP dispatch namespace via the Cloudflare API.

```mermaid
sequenceDiagram
    participant Editor as Editor UI
    participant API as Platform API
    participant CF as Cloudflare API
    participant NS as WfP Dispatch Namespace

    Editor->>API: POST /api/deploy {appName}

    alt Has static assets
        API->>CF: POST /workers/assets/upload (manifest)
        CF-->>API: Upload session JWT + missing hashes
        API->>CF: POST /workers/assets/upload/{jwt} (file contents)
        CF-->>API: Upload complete JWT
        API->>CF: PUT /dispatch/namespaces/{ns}/scripts/{name}<br/>(code + completion token)
    else Code only
        API->>CF: PUT /dispatch/namespaces/{ns}/scripts/{name}<br/>(code modules)
    end

    CF-->>API: Deployed

    Note over NS: App now live at<br/>{appName}.apps.quadratono.com

    Editor->>NS: GET {appName}.apps.quadratono.com/
    NS-->>Editor: Response from deployed worker
```

At request time, the main Worker dispatches to the deployed script:

```js
env.DISPATCHER.get(appName).fetch(request)
```

---

## Project Structure

```
src/
  index.ts             # Entrypoint: routes by hostname
  auth.ts              # JWT sign/verify, cookie management
  preview-token.ts     # HMAC capability URL generation/validation
  editor-session.ts    # Durable Object: file storage, Worker Loader preview
  asset-server.ts      # WorkerEntrypoint: serves DO assets as env.ASSETS
  deploy.ts            # Deploys to WfP dispatch namespace via CF API
  assets/              # Full asset-serving pipeline (HTML handling, redirects, headers)
public/
  index.html           # Login page
  editor.html          # IDE UI (Monaco editor, file sidebar, preview iframe)
  editor.js            # Client-side: auth, file CRUD, preview, deploy
```

### Bindings

| Binding | Type | Purpose |
|---|---|---|
| `ASSETS` | Static Assets | Serves `public/` (login, editor UI) |
| `EDITOR_SESSION` | Durable Object | Per-user file and asset storage |
| `LOADER` | Worker Loader | Executes user code at request time |
| `DISPATCHER` | Dispatch Namespace | Routes to deployed user workers |

### Secrets

| Secret | Purpose |
|---|---|
| `JWT_SECRET` | Signs auth and session JWTs |
| `PREVIEW_SECRET` | Signs preview capability URL tokens |
| `CF_API_TOKEN` | Cloudflare API (for WfP deploys) |
| `CF_ACCOUNT_ID` | Cloudflare account ID |

---

## Development

```bash
npm install
npx wrangler dev
```

After changing bindings in `wrangler.jsonc`:

```bash
npx wrangler types
```

Deploy:

```bash
npx wrangler deploy
```
