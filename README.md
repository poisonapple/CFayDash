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

Open the date selector before or after sign-in to load the last 7, 30, or 90 days, or enter a custom start and end date and choose **Apply dates**. The default is the last 30 days. Both dates are included, using the calendar on your device. Fayfolio searches Gmail for the selected window, follows all result pages, and reads each matching conversation automatically. Keep the tab open while a large window loads. Threads appear as they arrive. Use **Pause** and **Resume loading** to continue from where you stopped.

Fayfolio counts each conversation once, on the date of its latest eligible message within the window. A conversation with an October message and a November reply appears in an October report with its October excerpt. Drafts, spam, and trash are excluded. Search and filters cover all loaded threads, including those on other pages of the activity list. Select a thread to read its brief, open it in Gmail, bookmark it, change its opportunity stage, or mark a reply request reviewed.

The browser contacts Google directly. Message content and access tokens stay in memory. If Google sign-in expires during a long sync, the workspace locks. Pop-up sign-in verifies the mailbox again and resumes the scan. Same-tab sign-in retains your dates and starts a fresh scan. Reloading or signing out clears in-tab progress. Bookmarks, review markers, and manual opportunity decisions persist on the browser that created them.


## If Gmail reports a request limit

The old 100-thread ceiling was a Fayfolio setting. Gmail accounts for API calls in quota units and can throttle a mailbox even while the project has ample capacity. Fetching the list of thread IDs and reading the details of each conversation are separate operations. After the first two detail reads, Fayfolio spaces further uncached reads at least two seconds apart. Large windows take time to finish. [Gmail API usage limits](https://developers.google.com/workspace/gmail/api/reference/quota)

The alert identifies the request that failed and includes the quota scope, time window and limit when Google provides them. During a sync, Fayfolio keeps completed work and retries once after a short rate-limit wait of up to two minutes while the session is valid. If Gmail asks for a longer wait or limits the retry, use **Resume loading** after the cooldown. A quota error during account verification requires another sign-in attempt after the wait.

For a daily limit, a zero quota, or a recurring limit, the project owner can check [Gmail API quotas for the Fayfolio Google Cloud project](https://console.cloud.google.com/apis/api/gmail.googleapis.com/quotas?project=944869949060). Compare the affected quota’s current usage and effective limit. A zero limit requires a project configuration change or quota adjustment before that request can succeed. Daily and zero-quota errors require manual action. If a transient rate error includes no retry time, Fayfolio uses a one-minute cooldown.
