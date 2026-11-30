# CodeStudio

**A focused workspace for writing HTML, CSS, and JavaScript, previewing the result, and browsing public PDF journals.**

CodeStudio combines a browser-based Monaco editor with a sandboxed preview, JavaScript console, and public PDF library. Administrators manage journals at `/admin`; there is no public admin button in the editor.

> **Storage and deployment note:** journal metadata and PIN login-attempt counters use Supabase Postgres. PDFs are committed to the public GitHub repository, so anyone can read them and older versions may remain in Git history after replacement or deletion. The admin PIN, GitHub token, and Supabase service-role key are server-only secrets.

## What you can do

- Edit `index.html`, `styles.css`, and `script.js` in Monaco Editor.
- Run code in an iframe sandbox, inspect JavaScript logs and errors, and resize the editor/preview split.
- Keep editor contents in the current browser with automatic local-storage saving.
- Browse the public journal library and view PDFs with page navigation, zoom, and fullscreen controls.
- Add journals and upload, replace, or remove their public PDFs from the administrator area.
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

3. Create a Supabase project and run [`supabase/schema.sql`](./supabase/schema.sql) in its SQL Editor. The schema migration removes the obsolete subject-password columns.
4. Create a GitHub token with **Contents: read and write** permission for the public repository used to host PDFs.
5. Copy `.env.example` to `.env` and set `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `ADMIN_PIN`, and `GITHUB_TOKEN`. Keep all of these server-side. Set `ADMIN_PIN=123456` if you want to use the requested PIN.
6. Start the frontend and API:

   ```sh
   npm run dev
   ```

7. Open the Vite URL shown in the terminal, usually `http://localhost:5173`.

The development server serves the React interface; Express serves the API on port `3000`. Vite forwards `/api` requests to Express. If a legacy `private/data/subjects.json` exists and the Supabase subjects table is empty, the Express API imports journal names only; old credentials and local PDF references are not retained. Upload the PDFs again to publish them.

## Using the editor

1. Select the `index.html`, `styles.css`, or `script.js` tab.
2. Edit the code. Changes are saved in this browser automatically.
3. Select **Run** or press **Ctrl+Enter** ( **⌘+Enter** on macOS) to execute the current HTML, CSS, and JavaScript together.
4. Use **Preview** to see the page, or **Console** to read `console.log`, warnings, and JavaScript errors.
5. Drag the divider to resize the editor and preview on desktop.
6. Select **Reset** to restore the starter files. Reset asks for confirmation.

The preview iframe allows scripts to run but does not grant same-origin access to the application. Do not paste code you do not trust into any online editor.

## Opening a public journal

1. Select **Journals** in the editor header.
2. Select a published journal to open it. Unpublished entries are listed but cannot be opened.
3. Use page navigation, zoom, and fullscreen controls in the PDF viewer.
4. Select **Back to public library** to return. The PDFs are public and do not require a login.

The starter journals are **SDN**, **NoSQL**, and **ASIP**.

## Administrator area

Open the administrator URL directly; there is intentionally no admin button in the editor:

- Local development: `http://localhost:5173/admin`
- Production: `https://your-domain.example/admin`

Sign in using the six-digit `ADMIN_PIN` configured in the server environment. The requested value is `123456`; configure it privately rather than hardcoding it or publishing it in this repository. From the admin area you can:

1. **Upload PDF** — choose a journal and select a PDF, or drag a PDF into the drop area.
2. **Replace a PDF** — use the journal's Replace action. The latest file is updated in the repository.
3. **Delete a PDF** — remove the current file from the repository's latest branch tree.
4. **Add a journal** — enter a journal name and upload its PDF.

Uploads must have a `.pdf` filename and a valid PDF signature. Files are limited to **25 MB**. New journals and uploaded PDFs take effect without rebuilding the app. Replacement and deletion do not erase older PDF versions from the Git commit history.

## Production environment

Create production environment variables on the server. Do not commit `.env` or use the local defaults in production.

| Variable | Required | Purpose |
| --- | --- | --- |
| `NODE_ENV` | Yes | Set to `production` to enable secure cookies and production checks. |
| `SESSION_SECRET` | Yes | Random secret of at least 32 characters for signing sessions. |
| `SUPABASE_URL` | Yes | Supabase project URL. |
| `SUPABASE_SERVICE_ROLE_KEY` | Yes | Server-only key used to access application tables. Never expose it to the browser. |
| `ADMIN_PIN` | Yes | Six-digit admin PIN; set privately (for example `123456`). |
| `GITHUB_TOKEN` | Yes | Server-only token with Contents read/write permission for the repository. |
| `GITHUB_REPOSITORY` | No | Public repository that stores the PDFs; defaults to `yashpawar9274/CodeStudio`. |
| `GITHUB_BRANCH` | No | Branch where PDFs are committed; defaults to `main`. |
| `PORT` | Optional | HTTP port; defaults to `3000`. |
| `TRUST_PROXY` | Optional | Number of trusted reverse-proxy hops when HTTPS terminates upstream. |

Build and run the Express-hosted application:

```sh
npm ci
npm run build
npm start
```

Use HTTPS. The local Express backend uses its default in-memory session store; keep it on a persistent Node service if using that backend in production.

## Vercel deployment

The repository includes Vercel configuration for the Vite frontend and serverless API. The API stores journal metadata and failed PIN attempts in Supabase Postgres and keeps admin session claims in a signed, HTTP-only cookie. PDFs are committed to GitHub. Vercel Blob is used only as temporary staging for browser uploads that exceed the serverless request limit; the API validates the PDF and then copies it to GitHub.

### One-time Vercel setup

1. Import the GitHub repository into Vercel. The checked-in `vercel.json` selects Vite, builds with `npm run build`, publishes `dist/`, and routes `/admin` to the app shell.
2. Create a Supabase project and run [`supabase/schema.sql`](./supabase/schema.sql) in its SQL Editor.
3. Create a GitHub token with **Contents: read and write** permission for the public repository used for PDF storage.
4. Connect a Vercel Blob store for temporary upload staging. It is not the permanent PDF store.
5. Add these production secrets in Vercel Project Settings → Environment Variables:
   - `SESSION_SECRET`: a unique random value of at least 32 characters.
   - `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`: Supabase project credentials. Keep the service-role key server-only and do not prefix it with `VITE_`.
   - `ADMIN_PIN`: a six-digit PIN, set privately (for example `123456`).
   - `GITHUB_TOKEN`: token with Contents read/write access to the target repository.
   - Optionally set `GITHUB_REPOSITORY` and `GITHUB_BRANCH` if not using the defaults.
6. Deploy. The first API request seeds SDN, NoSQL, and ASIP if they are not already present. Open `https://your-domain.example/admin`, enter the admin PIN, and upload the PDFs.

The SQL schema must be applied to the Supabase project before the API is used. Vercel uploads use temporary Blob staging to work around serverless request limits; the local Express backend accepts multipart uploads up to 25 MB.

For local development, `npm run dev` uses Express, Supabase for journal metadata, and GitHub for PDF storage. To test Vercel Blob upload staging locally, connect the Vercel development Blob store, pull environment values with `vercel env pull`, and use `vercel dev`. Never copy production secrets into a public `.env` file.

## Data and privacy

- Supabase stores journal names and metadata plus failed admin-PIN attempt counters. Subject accounts and subject authentication are not used.
- PDF files are stored in `public/journals/{id}.pdf` in the configured public GitHub repository. Do not upload documents that should remain private.
- Upload and delete endpoints require an admin session; PDF viewing is public. Replacing or deleting the current file does not erase it from prior Git commits.
- `.env` and `dist/` are excluded from Git. Keep the admin PIN, GitHub token, and Supabase service-role key private.
- Failed admin PIN attempts are rate-limited. Use HTTPS and a strong unique session secret.

## Project structure

```text
src/
  App.jsx          Editor, public journal library, PDF viewer, and app routing
  AdminPanel.jsx   PIN-protected journal and PDF management interface
  styles.css       Responsive dark interface
server.js          Express API, admin sessions, and GitHub PDF storage
supabase.js        Server-only Supabase database client
api/
  [...path].js     Vercel API function route
vercel-api.js      Supabase, temporary Blob staging, and signed admin sessions
public/journals/   Public PDF journals in the configured GitHub repository
supabase/
  schema.sql       Supabase tables, row-level security, and login-rate-limit function
```

## Developer and contact

**Developer:** Yash Pawar

**Phone:** 7385066631

**Email:** theyashpawar92@gmail.com

## Copyright and permissions

Copyright © 2026 Yash Pawar. All rights reserved.

No license to copy, modify, distribute, publish, or use the original CodeStudio project source is granted by this repository. Obtain prior written permission from the developer before reusing the original project code. Unauthorized use may result in legal action where permitted by applicable law.

This notice applies to original project materials only. Third-party packages, fonts, and any supplied documents remain subject to their respective owners' rights and licenses. No claim is made to grant rights to those materials.
