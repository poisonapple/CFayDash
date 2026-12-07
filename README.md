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
2. Open [Google Auth Platform → Clients](https://console.cloud.google.com/auth/clients?project=944869949060) and select the configured **Web application** client. Set **Authorized JavaScript origins** to include `https://poisonapple.github.io` and **Authorized redirect URIs** to include `https://poisonapple.github.io/CFayDash/`, including the trailing slash. Save both settings. **Google sign-in setup** on the sign-in page also shows the exact values for the current deployment.
3. On a phone, open the site directly in Safari or Chrome, then tap **Continue with Google**. Google opens in that tab and can offer accounts signed in to that browser. Choosing `ccrystalfay@gmail.com` and granting Gmail read access returns to Fayfolio. If you use Back or decline, you can start again.
4. Desktop browsers use Google's pop-up by default. You can switch between pop-up and same-tab sign-in before continuing. If a pop-up loses its connection, **Cancel sign-in** restores the form. Every successful sign-in verifies the Gmail profile before loading threads.

For development, add `http://localhost:3000` as a separate origin, and register the full local return address (e.g. `http://localhost:3000/`) if using same-tab sign-in. Visit the app on the computer running the development server. To use the single-file distribution locally, serve its folder with `python3 -m http.server 3000 --bind 127.0.0.1` and visit `http://localhost:3000/Fayfolio.html`.

## Using the dashboard

Choose 7, 30, or 90 days to scope the overview and lists. Search threads by subject, sender, organization, category, or summary. Select a thread to read its brief, open the original in Gmail, save it, or change its opportunity stage. The reply queue surfaces likely requests. Mark a request reviewed to clear it locally. A newer live message can bring the thread back.

Live sync lists up to 100 Gmail threads active in the last 90 days and opens the latest 20. Use **Load more** to include up to 20 older conversations at a time. Threads appear as they arrive. After two initial detail requests, Fayfolio spaces subsequent uncached conversation reads at least two seconds apart across pages and refreshes. The count can be below the page size if a thread disappears or contains only drafts, trash or spam. Refresh reuses a thread summary when Gmail reports its version is unchanged. It retrieves headers, labels, dates and excerpts and groups conversations by their latest message date. Categories, stages, and reply flags are suggestions based on message text and direction. Use the register to review opportunities or add a missed thread.

The browser contacts Google directly. Message content and access tokens stay in memory. Reloading, signing out, or an expired Gmail session returns to sign-in. Bookmarks, review markers, and manual opportunity decisions persist on the browser that created them. These controls only organize the dashboard.


## If Gmail reports a request limit

The alert identifies the request that failed and includes the quota scope, time window and limit when Google provides them. Per-account burst limits can apply even with low project-wide usage. During **Load more**, the app keeps completed rows and resumes once after a short rate-limit wait of up to two minutes, while the session is valid. Leave the tab open or use **Cancel retry** to pause. If the second attempt is limited, use **Resume loading** after the cooldown. Resumed reads skip previously checked conversations, including deleted ones. **Retry inbox sync** reuses the verified sign-in until the token expires. A quota error during account verification requires another sign-in attempt after the wait.

For a daily limit, a zero quota, or a recurring limit, the project owner can check [Gmail API quotas for the Fayfolio Google Cloud project](https://console.cloud.google.com/apis/api/gmail.googleapis.com/quotas?project=944869949060). Compare the affected quota’s current usage and effective limit. A zero limit requires a project configuration change or quota adjustment before that request can succeed. Daily and zero-quota errors require manual action. If a transient rate error includes no retry time, Fayfolio uses a one-minute cooldown.
