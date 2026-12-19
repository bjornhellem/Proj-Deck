# proj-deck company server

One place for the whole company to make presentations: everyone opens the server's address in a browser, signs in with their work email, and works on decks stored in one company GitHub repository. Nobody needs a GitHub account; every change is a commit with the person's name and email as its author, so the repository history shows who changed what.

## What it does

- **Serves the editor** (the built `packages/editor/dist`).
- **Sign-in with a one-time code:** a person enters their work email; if its domain is allowed, the server emails a 6-digit code (valid 10 minutes, 5 tries). The first sign-in creates their profile (name taken from the email, editable). Sessions last `SESSION_DAYS` (default 7), then a new code is needed.
- **Profiles:** name and email, kept in `DATA_DIR/users.json`. **Removing someone from that file signs them out everywhere at once** (for leavers).
- **GitHub on people's behalf:** the editor's Open/Save shared go through the server, which holds the GitHub token and allows only what the editor needs, on the one repository and branch (no force-pushes, no other repos or branches). Commits get the person as author and the server as committer.

## Run it

```sh
pnpm install && pnpm build:wasm && pnpm build        # builds the player and the editor
GITHUB_REPO=acme/presentations \
GITHUB_TOKEN=github_pat_...  \
ALLOWED_DOMAINS=acme.no \
SMTP_URL='smtps://decks%40acme.no:password@smtp.office365.com:465' \
MAIL_FROM='Presentations <decks@acme.no>' \
PUBLIC_URL=https://decks.acme.no \
node packages/server/src/server.mjs
```

Put it behind your usual HTTPS reverse proxy (nginx, Caddy, IIS/ARR, an Azure App Service…). For a quick local try without email: `DEV_PRINT_CODES=1` prints codes to the console.

| Variable | Default | |
|---|---|---|
| `GITHUB_REPO` | required | `owner/repo` for the presentations. |
| `GITHUB_TOKEN` | required | Fine-grained personal access token (or a GitHub App installation token) for that repository with **Contents: read and write**. Use a service account. |
| `GITHUB_BRANCH` | `main` | |
| `DECKS_FOLDER` / `TEMPLATES_FOLDER` | `presentations` / `templates` | Folders in the repository. |
| `GITHUB_API` | `https://api.github.com` | GitHub Enterprise Server: `https://github.example.com/api/v3`. |
| `ALLOWED_DOMAINS` | required | Comma-separated, e.g. `acme.no,acme.se`. |
| `SMTP_URL` | required | `smtps://user:pass@host:465` or `smtp://user:pass@host:587` (STARTTLS). URL-encode `@` in the user name as `%40`. |
| `MAIL_FROM` | `proj-deck <no-reply@localhost>` | |
| `PUBLIC_URL` | | The address people use; `https://…` makes the session cookie Secure. |
| `SESSION_DAYS` | `7` | How long a sign-in lasts. |
| `PORT` | `8080` | |
| `DATA_DIR` | `packages/server/data` | Profiles, sessions and the signing secret. Back it up; keep it private. |
| `PUBLIC_DIR` | `packages/editor/dist` | The built editor. |
| `COMMITTER_NAME` / `COMMITTER_EMAIL` | `proj-deck` | The committer on every commit (the author is the person). |

### Email through Microsoft 365

Many Microsoft 365 tenants turn off SMTP sign-in for mailboxes. Either enable *Authenticated SMTP* for the one sending mailbox, or use your own relay. (Sending through Microsoft Graph, and signing in with Entra ID directly, are natural next steps; the session and GitHub parts stay the same.)

## Security notes

- Codes and session tokens are stored only as HMACs; the secret lives in `DATA_DIR/secret`.
- Code requests are rate-limited per email and per IP; codes allow 5 attempts.
- State-changing API calls need an `X-Requested-With: proj-deck` header, so other sites can't post forms to it; cookies are `HttpOnly` and `SameSite=Lax`.
- Everyone signed in can open and save every deck in the folder (no per-deck permissions yet).
