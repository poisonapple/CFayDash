# CFayDash · Fayfolio

Fayfolio organizes activity and opportunities for `ccrystalfay@gmail.com`. The overview, opportunity register, and reply queue are modeled on the [cfund dashboard](https://github.com/poisonapple/cfund). Each phone or computer opens a sign-in page. Fayfolio requests read-only access and verifies the mailbox with Google before loading threads. The same URL works for anyone who can sign in to the designated Google account.

## Run

Use Node.js 22.12+ or 24 and npm. From the repository root:

```sh
npm ci
npm run dev
```

The development server uses port 3000. Run `npm test` for the mail connector checks and `npm run build` to produce the static app in `dist/`.

## Host the sign-in page

Serve the contents of `dist/` on a static HTTPS host. This repository also includes the built site in `docs/` on the `fayfolio` branch for GitHub Pages. After changing the app, regenerate that copy with `npm run build -- --outDir docs` before publishing.

For GitHub Pages, select **Settings → Pages → Deploy from a branch → fayfolio → /docs** and save. Use the HTTPS address GitHub reports for the deployed site. Serving the sign-in page requires no GitHub sign-in on a publicly accessible Pages site. Each browser retrieves inbox data from Google only after signing in.

## Configure Google sign-in

The shared public Google web client ID is already configured in `src/config.js`. To use another web client in a separate deployment, set `VITE_GOOGLE_CLIENT_ID` before building.

1. Enable the Gmail API in the Google Cloud project that owns the client. If the OAuth app is in testing, add `ccrystalfay@gmail.com` as a test user and allow the `gmail.readonly` scope.
2. Open the deployed page and expand **Google sign-in setup** to copy its origin. The origin consists of the scheme, hostname, and any port. For the standard project URL `https://poisonapple.github.io/CFayDash/`, the origin is `https://poisonapple.github.io`. If GitHub displays a custom domain, use its origin instead.
3. In [Google Auth Platform → Clients](https://console.cloud.google.com/auth/clients), select the configured **Web application** client, add the origin to **Authorized JavaScript origins**, and save. Leave **Authorized redirect URIs** empty for this popup flow.
4. Open the site on a phone or computer and choose **Continue with Google**. Only the verified `ccrystalfay@gmail.com` mailbox can enter the dashboard. Sign out from **Gmail connected**.

For development, add `http://localhost:3000` as a separate origin and visit that address on the computer running the development server. To use the single-file distribution locally, serve its folder with `python3 -m http.server 3000 --bind 127.0.0.1` and visit `http://localhost:3000/Fayfolio.html`.

## Using the dashboard

Choose 7, 30, or 90 days to scope the overview and lists. Search threads by subject, sender, organization, category, or summary. Select a thread to read its brief, open the original in Gmail, save it, or change its opportunity stage. The reply queue surfaces likely requests. Mark a request reviewed to clear it locally. A newer live message can bring the thread back.

Live sync reads up to 100 Gmail threads active in the last 90 days. It retrieves headers, labels, dates and excerpts and groups conversations by their latest message date. Categories, stages, and reply flags are suggestions based on message text and direction. Use the register to review opportunities or add a missed thread.

The browser contacts Google directly. Message content and access tokens stay in memory. Reloading, signing out, or an expired Gmail session returns to sign-in. Bookmarks, review markers, and manual opportunity decisions persist on the browser that created them. These controls only organize the dashboard.
