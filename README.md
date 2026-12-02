# CodeStudio

**A focused workspace for writing HTML, CSS, and JavaScript, previewing the result, and viewing private PDF journals.**

CodeStudio combines a browser-based Monaco editor with a sandboxed preview, JavaScript console, and administrator-only PDF library. Administrators manage journals at `/admin`.

> **Storage and deployment note:** journal metadata, administrator password hashes, and login-attempt counters use Neon Postgres. Vercel stores PDFs in private Blob storage; local development stores them under `private/pdfs`. PDF downloads require an administrator session. PDFs published by an older version to a public GitHub repository may still be accessible from GitHub and its commit history.

## What you can do

- Edit `index.html`, `styles.css`, and `script.js` in Monaco Editor.
- Run code in an iframe sandbox, inspect JavaScript logs and errors, and resize the editor/preview split.
- Keep editor contents in the current browser with automatic local-storage saving.
- Browse the administrator-only journal library and view PDFs with page navigation, zoom, and fullscreen controls.
- Add journals and upload, replace, or remove private PDFs from the administrator area.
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

3. Create a Neon project and run [`neon/schema.sql`](./neon/schema.sql) in its SQL Editor.
4. Copy `.env.example` to `.env` and set `DATABASE_URL`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, and `SESSION_SECRET`. The admin password must contain at least 12 characters. Keep these values server-side.
5. Start the frontend and API:

   ```sh
   npm run dev
   ```

6. Open the Vite URL shown in the terminal, usually `http://localhost:5173`.

The development server serves the React interface; Express serves the API on port `3000`. Vite forwards `/api` requests to Express. The API seeds SDN, NoSQL, and ASIP on first use. If a legacy `private/data/subjects.json` exists and the Neon subjects table is empty, the Express API imports journal names only. Supabase records are not automatically copied; recreate custom journals in the admin area and upload their PDFs again.

## Using the editor

1. Select the `index.html`, `styles.css`, or `script.js` tab.
2. Edit the code. Changes are saved in this browser automatically.
3. Select **Run** or press **Ctrl+Enter** (**⌘+Enter** on macOS) to execute the current HTML, CSS, and JavaScript together.
4. Use **Preview** to see the page, or **Console** to read `console.log`, warnings, and JavaScript errors.
5. Drag the divider to resize the editor and preview on desktop.
6. Select **Reset** to restore the starter files. Reset asks for confirmation.

The preview iframe allows scripts to run but does not grant same-origin access to the application. Do not paste code you do not trust into any online editor.

## Opening a protected journal

1. Sign in at `/admin` using the configured administrator email and password.
2. Select **Journals** in the editor header and open an uploaded PDF.
3. Use page navigation, zoom, and fullscreen controls in the PDF viewer.
4. Select **Back to library** to return. PDF API requests require the administrator session.

The starter journals are **SDN**, **NoSQL**, and **ASIP**.

## Administrator area

Open the administrator URL directly:

- Local development: `http://localhost:5173/admin`
- Production: `https://your-domain.example/admin`

Sign in using the `ADMIN_EMAIL` and `ADMIN_PASSWORD` configured in the server environment. The password must contain at least 12 characters and is stored in Neon as a salted scrypt hash. From the admin area you can:

1. **Upload PDF** — choose a journal and select a PDF, or drag a PDF into the drop area.
2. **Replace a PDF** — use the journal's Replace action.
3. **Delete a PDF** — remove the private stored file.
4. **Add a journal** — enter a journal name and upload its PDF.

Uploads must have a `.pdf` filename and a valid PDF signature. Files are limited to **25 MB**. New journals and uploaded PDFs take effect without rebuilding the app. Existing PDFs that were previously committed to a public GitHub repository cannot be made private by this update; their old URLs and commit history may remain accessible.

## Production environment

Create production environment variables on the server. Do not commit `.env` or use the local defaults in production.

| Variable | Required | Purpose |
| --- | --- | --- |
| `NODE_ENV` | Yes | Set to `production` to enable secure cookies and production checks. |
| `SESSION_SECRET` | Yes | Random secret of at least 32 characters for signing sessions. |
| `DATABASE_URL` | Yes | Neon Postgres connection string. Server-only; never expose it to the browser. |
| `ADMIN_EMAIL` | Yes | Email address for the bootstrap administrator account. |
| `ADMIN_PASSWORD` | Yes | Bootstrap password, at least 12 characters; stored in Neon as a salted scrypt hash. |
| `BLOB_READ_WRITE_TOKEN` | Yes in production | Server-only Vercel Blob token used for private PDF storage and upload staging. |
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

The repository includes Vercel configuration for the Vite frontend and serverless API. The API stores journal metadata, administrator password hashes, and failed login attempts in Neon Postgres and keeps admin session claims in a signed, HTTP-only cookie. Vercel Blob stores PDFs privately and stages browser uploads before the API validates them.

### One-time Vercel setup

1. Import the GitHub repository into Vercel. The checked-in `vercel.json` selects Vite, builds with `npm run build`, publishes `dist/`, and routes `/admin` to the app shell.
2. Create a Neon project and run [`neon/schema.sql`](./neon/schema.sql) in its SQL Editor.
3. Connect a Vercel Blob store.
4. Add these production secrets in Vercel Project Settings → Environment Variables:
   - `SESSION_SECRET`: a unique random value of at least 32 characters.
   - `DATABASE_URL`: the Neon connection string. Keep it server-only and do not prefix it with `VITE_`.
   - `ADMIN_EMAIL` and `ADMIN_PASSWORD`: administrator bootstrap credentials; use a unique password of at least 12 characters.
   - `BLOB_READ_WRITE_TOKEN`: the connected Vercel Blob store token.
5. Deploy. The first API request seeds SDN, NoSQL, and ASIP and stores the configured administrator's password hash. Open `https://your-domain.example/admin` and sign in.

The SQL schema must be applied to Neon before the API is used. Vercel uploads use private Blob staging and are copied to private Blob storage after validation. The local Express backend accepts multipart uploads up to 25 MB and stores PDFs in `private/pdfs`.

For local development, `npm run dev` uses Express, Neon for journal data, and the local private `private/pdfs` directory. To test Vercel Blob storage locally, connect the Vercel Blob store, set `BLOB_READ_WRITE_TOKEN`, and use `vercel dev`. Never copy production secrets into a public `.env` file.

## Data and privacy

- Neon stores journal metadata, salted scrypt password hashes, and failed admin-login counters. The database connection string is server-only.
- New PDFs are stored in private Vercel Blob storage in production and in the ignored `private/pdfs` directory locally. Upload, delete, and view endpoints require an admin session.
- PDFs published to the public GitHub repository by an older version may still be accessible from public URLs or prior Git commits.
- `.env` and `dist/` are excluded from Git. Keep the Neon connection string, administrator password, Blob token, and session secret private.
- Failed admin sign-in attempts are rate-limited. Use HTTPS and a strong unique session secret.

## Project structure

```text
src/
  App.jsx          Editor, protected journal library, PDF viewer, and app routing
  AdminPanel.jsx   Password-protected journal and PDF management interface
  styles.css       Responsive dark interface
server.js          Express API, admin sessions, and private PDF storage
neon.js            Server-only Neon database client
admin-auth.js      Password hashing, verification, provisioning, and login limits
pdf-storage.js     Private local and Vercel Blob PDF storage
api/
  [...path].js     Vercel API function route
vercel-api.js      Neon, private Blob storage, and signed admin sessions
neon/
  schema.sql       Neon tables and index
```

## Developer and contact

**Developer:** Yash Pawar

**Phone:** 7385066631

**Email:** theyashpawar92@gmail.com

## Copyright and permissions

Copyright © 2026 Yash Pawar. All rights reserved.

No license to copy, modify, distribute, publish, or use the original CodeStudio project source is granted by this repository. Obtain prior written permission from the developer before reusing the original project code. Unauthorized use may result in legal action where permitted by applicable law.

This notice applies to original project materials only. Third-party packages, fonts, and any supplied documents remain subject to their respective owners' rights and licenses. No claim is made to grant rights to those materials.
