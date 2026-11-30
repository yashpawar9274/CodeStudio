# CodeStudio

**A focused workspace for writing HTML, CSS, and JavaScript, previewing the result, and reading private subject journals.**

CodeStudio combines a browser-based Monaco editor with a sandboxed preview, JavaScript console, and a password-protected PDF library. Administrators can manage subjects and journals at `/admin`; there is no public admin button in the editor.

> **Storage and deployment note:** local development uses the Express server with local private folders. The Vercel deployment uses Neon Postgres, private Vercel Blob storage, and signed stateless sessions. Configure those services and production secrets before deploying; see [Vercel deployment](#vercel-deployment).

## What you can do

- Edit `index.html`, `styles.css`, and `script.js` in Monaco Editor.
- Run code in an iframe sandbox, inspect JavaScript logs and errors, and resize the editor/preview split.
- Keep editor contents in the current browser with automatic local-storage saving.
- Sign in to a subject journal and view its PDF with page navigation, zoom, and fullscreen controls.
- Add subjects, change their passwords, upload or replace PDFs using a file picker or drag-and-drop, and remove PDFs from the administrator area.
- Use the editor on desktop or mobile. On narrow screens, switch between the editor, preview, and console.

## Start locally

### Requirements

- Node.js 20 or newer
- npm

### Setup

1. Open a terminal in this project folder.
2. Install dependencies:

   ```sh
   npm install
   ```

3. Copy `.env.example` to `.env`. The defaults are for local development only; see [Local sign-in defaults](#local-sign-in-defaults).
4. Start the frontend and API:

   ```sh
   npm run dev
   ```

5. Open the Vite URL shown in the terminal, usually `http://localhost:5173`.

The development server serves the React interface; Express serves the API on port `3000`. Vite forwards `/api` requests to Express.

## Using the editor

1. Select the `index.html`, `styles.css`, or `script.js` tab.
2. Edit the code. Changes are saved in this browser automatically.
3. Select **Run** or press **Ctrl+Enter** ( **⌘+Enter** on macOS) to execute the current HTML, CSS, and JavaScript together.
4. Use **Preview** to see the page, or **Console** to read `console.log`, warnings, and JavaScript errors.
5. Drag the divider to resize the editor and preview on desktop.
6. Select **Reset** to restore the starter files. Reset asks for confirmation.

The preview iframe allows scripts to run but does not grant same-origin access to the application. Do not paste code you do not trust into any online editor.

## Opening a subject journal

1. Select **Login** in the editor header.
2. Enter a subject name and its password. Subject names are case-insensitive.
3. The subject's PDF opens in the built-in viewer. Use the page arrows, zoom controls, and fullscreen button as needed.
4. Select **Back to editor** to return without losing the editor contents.

The starter subjects are **SDN**, **NoSQL**, and **ASIP**. Their development-only credentials are listed below. Change them before deployment.

## Administrator area

Open the administrator URL directly; there is intentionally no admin button in the editor:

- Local development: `http://localhost:5173/admin`
- Production: `https://your-domain.example/admin`

Sign in with the administrator account configured on the server. From the admin area you can:

1. **Upload PDF** — enter an existing subject name and choose a PDF, or drag a PDF into the drop area.
2. **Replace a PDF** — use the subject's Replace action, or upload another PDF for that subject.
3. **Delete a PDF** — use the subject's delete action and confirm.
4. **Add a subject** — enter a subject name and a password of at least 8 characters. Its PDF can then be uploaded.
5. **Change a subject password** — select the key icon on that subject.

Uploads must have a `.pdf` filename and a valid PDF signature. Files are limited to **25 MB**. New subjects and uploaded journals take effect without editing or rebuilding the source code.

## Local sign-in defaults

These are convenience credentials for a local development instance, not production credentials:

| Account | Subject / username | Development password |
| --- | --- | --- |
| Subject | SDN | `1234` |
| Subject | NoSQL | `1234` |
| Subject | ASIP | `12345` |
| Administrator | `admin` | `admin1234` |

Set values in `.env` to override these defaults. New subjects use the password entered by an administrator. Subject passwords are stored as salted scrypt hashes in the private subject data file.

## Production environment

Create production environment variables on the server. Do not commit `.env` or use the local defaults in production.

| Variable | Required | Purpose |
| --- | --- | --- |
| `NODE_ENV` | Yes | Set to `production` to enable secure cookies and production checks. |
| `SESSION_SECRET` | Yes | Random secret of at least 32 characters for signing sessions. |
| `ADMIN_USERNAME` | Yes | Administrator login name. |
| `ADMIN_PASSWORD` | Yes | Administrator password. |
| `SDN_PASSWORD` | Yes | Initial SDN subject password. |
| `NOSQL_PASSWORD` | Yes | Initial NoSQL subject password. |
| `ASIP_PASSWORD` | Yes | Initial ASIP subject password. |
| `DATABASE_URL` | Yes (Vercel) | Neon Postgres connection string for the serverless API. |
| `PORT` | Optional | HTTP port; defaults to `3000`. |
| `TRUST_PROXY` | Optional | Number of trusted reverse-proxy hops when HTTPS terminates upstream. |

Build and run the Express-hosted application:

```sh
npm ci
npm run build
npm start
```

Use HTTPS. The local Express backend uses its default in-memory session store and local disk; keep it on a persistent Node service if using that backend in production.

## Vercel deployment

The repository includes Vercel configuration for the Vite frontend and serverless API. The Vercel API stores subject accounts and failed-login counters in Neon Postgres, PDF files in a **private** Vercel Blob store, and session claims in a signed, HTTP-only cookie. Browser uploads go directly to Blob using a short-lived, size-limited presigned upload; the API verifies the PDF signature before making it available to a subject.

### One-time Vercel setup

1. Import the GitHub repository into Vercel. The checked-in `vercel.json` selects Vite, builds with `npm run build`, publishes `dist/`, and routes `/admin` to the app shell.
2. Add a Neon Postgres database through the Vercel Marketplace and connect it to this project. Make sure `DATABASE_URL` is available to the deployment.
3. Create and connect a **private** Vercel Blob store. Do not use a public Blob store for subject journals. The connected store supplies `BLOB_STORE_ID` and Vercel's short-lived OIDC credentials to the serverless API.
4. Add these production secrets in Vercel Project Settings → Environment Variables:
   - `SESSION_SECRET`: a unique random value of at least 32 characters.
   - `ADMIN_USERNAME` and `ADMIN_PASSWORD`: unique administrator credentials; the password must be at least 12 characters.
   - `SDN_PASSWORD`, `NOSQL_PASSWORD`, and `ASIP_PASSWORD`: unique initial passwords of at least 12 characters for the seeded subjects.
   - `DATABASE_URL`: the Neon connection string, if it was not injected by the Marketplace integration.
5. Deploy. The first API request creates the database tables and seeds SDN, NoSQL, and ASIP. Open `https://your-domain.example/admin`, sign in, and upload each journal. The starter PDFs are deliberately not shipped in the public Git repository or Vercel deployment.
6. Change the initial subject passwords from the admin area if needed. Keep production credentials and private Blob URLs out of source control and logs.

The starter database schema is created by the API at runtime; no manual SQL migration is required. Vercel serverless uploads larger than 4.5 MB use the direct-to-Blob flow, while the local Express backend continues to accept multipart uploads up to 25 MB.

For local development, the `npm run dev` workflow continues to use the Express server and local folders. To test Vercel integrations locally, connect Vercel Development environments for Neon and Blob, pull the environment values with `vercel env pull`, then use `vercel dev`. Never copy production secrets into a public `.env` file.

## Data and privacy

- `private/pdfs/` contains the supplied starter journals on a local copy.
- The local Express backend writes uploads to `private/uploads/` and subject records to `private/data/subjects.json`.
- The Vercel backend stores subject credentials and PDF metadata in Neon Postgres and PDF bytes in private Vercel Blob storage.
- Those folders, `.env`, and `dist/` are excluded from Git. The supplied PDFs are intentionally **not included in the public repository**; an administrator uploads them through `/admin` after connecting private storage.
- The PDF API requires an authenticated session for that subject. Upload, replace, password-management, and PDF-delete endpoints require an authenticated administrator session.
- Failed subject and administrator sign-in attempts are rate-limited.
- Use a persistent session store, HTTPS, strong unique passwords, and backups appropriate to your deployment.

## Project structure

```text
src/
  App.jsx          Editor, subject login, PDF viewer, and app routing
  AdminPanel.jsx   Authenticated subject and PDF management interface
  styles.css       Responsive dark interface
server.js          Express API, sessions, authentication, and private PDF storage
api/
  [...path].js     Vercel API function route
vercel-api.js      Neon, private Blob, signed sessions, and Vercel API handlers
private/pdfs/      Supplied local starter PDFs (ignored by Git)
private/uploads/   Administrator PDF uploads (ignored by Git)
private/data/      Subject records and salted password hashes (ignored by Git)
```

## Developer and contact

**Developer:** Yash Pawar

**Phone:** 7385066631

**Email:** theyashpawar92@gmail.com

## Copyright and permissions

Copyright © 2026 Yash Pawar. All rights reserved.

No license to copy, modify, distribute, publish, or use the original CodeStudio project source is granted by this repository. Obtain prior written permission from the developer before reusing the original project code. Unauthorized use may result in legal action where permitted by applicable law.

This notice applies to original project materials only. Third-party packages, fonts, and any supplied documents remain subject to their respective owners' rights and licenses. No claim is made to grant rights to those materials.
