# Ask the League — C Cubed chat Worker

> **⚠️ DEPLOYING REQUIRES DREW'S SEPARATE OK — DO NOT DEPLOY.**
> Nothing in this folder is live. Merging this code changes nothing for members:
> the site's chat endpoint (`CHAT_WORKER_URL` in `index.html`) is empty, so the
> Ask the League tab shows "Ask the League isn't switched on yet" and never makes
> a network call. Every step below is for later, and only once Drew says go.

A small Cloudflare Worker that answers league questions for the C Cubed site.
One POST per question: `{ question, session? }` → `{ ok, answer, sources, asOf, session }`.
The model (Claude Haiku, via the Anthropic API) answers only from tools that read
the public Sleeper API for league `CURRENT_LEAGUE_ID` and this repo's published
JSON (rosters, injuries, odds, projections, recaps, rankings, week files). League
facts — teams, divisions, playoff teams and byes, the regular season's length,
the toilet bowl — are read from Sleeper, never written into the prompt. Standings
are ranked with the repo's shared `tiebreak.js` (`globalThis.LeagueTiebreak`),
which wrangler bundles from `../../tiebreak.js`.

This is its own Worker (`ccubed-ask-the-league`). It shares no config, KV, rate
limiter or secret with any other Worker.

## Files

| File | What it is |
| --- | --- |
| `src/index.js` | Request handling, caps, the model/tool loop, id stripping |
| `src/limits.js` | Pure helpers: spend math, caps, CORS, session ids |
| `src/prompt.js` | System prompt and tool definitions |
| `src/tools.js` | The tools (allowlisted fetches only; the model never supplies a URL) |
| `scripts/build-matchup-history.mjs` | Writes `data/matchup-history.json` (completed seasons' scores) |
| `data/matchup-history.json` | Committed as a placeholder (`seasons: {}`); see step 5 |
| `test-limits.mjs` | Offline tests of the spend math and config |
| `test-worker.mjs` | Smoke test with a fake Anthropic (reads live Sleeper + Pages) |
| `wrangler.toml` | Worker config. **No secrets.** Two placeholders to fill in |

## Limits (all in `wrangler.toml` `[vars]`)

- `MONTHLY_CAP_USD` — hard monthly AI spend cap, counted in KV per UTC month.
- `SESSION_DAILY_LIMIT` — questions per browser session per UTC day.
- Per-IP rate limit `CHAT_RL`: 8 requests / 60 s.
- Per question: `MAX_INPUT_TOKENS`, `MAX_OUTPUT_TOKENS`, `MAX_TOOL_ROUNDS`, `MAX_TOOL_RESULT_TOKENS`, `MAX_QUESTION_CHARS`.
- Prices (`PRICE_*`) are read from vars; update them there if Anthropic's change.
- `ALLOWED_ORIGIN` — the only browser origin answered (`https://drewkim623-hash.github.io`).

## Secret

The Worker expects exactly one secret, and it is never written in any file:

- `ANTHROPIC_API_KEY` — an Anthropic API key. Set it with `wrangler secret put` (step 4).

## Deploy — later, and only with Drew's OK

All commands run from `chat-worker/`.

1. **Install wrangler** (Node 20+):
   ```sh
   cd chat-worker
   npm install --save-dev wrangler
   ```
2. **Log in to Cloudflare:** `npx wrangler login`
3. **Create the KV namespace** for the spend and session counters:
   ```sh
   npx wrangler kv namespace create LIMITS
   ```
   Paste the `id` it prints into `wrangler.toml` in place of
   `REPLACE_WITH_KV_NAMESPACE_ID`. Also replace
   `REPLACE_WITH_UNIQUE_RATELIMIT_NAMESPACE_ID` under `[[ratelimits]]` with a
   positive integer no other Worker on the account uses.
4. **Set the secret:**
   ```sh
   npx wrangler secret put ANTHROPIC_API_KEY
   ```
   Paste the key at the prompt. Never commit it, never put it in `wrangler.toml`.
5. **Generate the matchup history** (optional, but needed for past seasons in
   head-to-head and old standings):
   ```sh
   node scripts/build-matchup-history.mjs
   ```
   It walks `previous_league_id` back from `CURRENT_LEAGUE_ID` and keeps every
   season whose status is `complete`. Re-run it after each season's championship
   week is final. With the placeholder file the chat still works and covers the
   current season only.
6. **Test:**
   ```sh
   node test-limits.mjs
   node test-worker.mjs      # no Anthropic call; reads live Sleeper + GitHub Pages
   npx wrangler deploy --dry-run --outdir /tmp/ccubed-chat-dryrun
   ```
7. **Deploy (with Drew's OK only):** `npx wrangler deploy`. Note the URL it
   prints, e.g. `https://ccubed-ask-the-league.<subdomain>.workers.dev`.
8. **Switch the site on:** in `index.html`, set
   `const CHAT_WORKER_URL = "https://ccubed-ask-the-league.<subdomain>.workers.dev";`
   and update the matching check in `verify.mjs` (it currently expects the
   empty, not-yet-deployed value).

## Each new season

Update `CURRENT_LEAGUE_ID` in `wrangler.toml` (and `index.html`), re-run step 5,
then redeploy — again only with Drew's OK.
