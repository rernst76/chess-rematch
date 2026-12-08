# Spike: fetch probe (plan task 0.1)

A throwaway MV3 extension that answers the question every part of capture depends on: **can the extension's background service worker read your own run data with your existing chess.com session, or does Cloudflare block it?** It also collects the answers for plan tasks 0.2, 0.3 and 0.5, plus fixture candidates for 0.6.

No build step. It never reads cookies; requests ride on the browser's existing session at about 1 per second.

## Run it

1. Sign in to chess.com in Brave.
2. Open `brave://extensions`, turn on **Developer mode**, click **Load unpacked** and choose this folder (`spikes/sw-fetch`).
3. Click the extension's toolbar icon. A tab opens with the probe form.
4. Fill in:
   - **Username:** your chess.com username.
   - **playerId:** on chess.com, open DevTools → Network, open your puzzle stats page, find the `GetPuzzlesStats` request, and copy `playerId` from its request body.
   - Leave the other fields at their defaults (a known run, its long UUID, and puzzle 1471858).
5. Click **Run probe** in **Background service worker** mode.
6. Then select **Inside a chess.com tab** and run it again, so we know whether the fallback works too.
7. Run it once more in service-worker mode with **Known long UUID cleared**, to check that the UUID can be found from the run page alone.

For step 6 of the probe (did fetching a puzzle page record an attempt?), the result is only meaningful if the puzzle ID you use isn't already in your recent puzzles. If 1471858 is, pick a puzzle you've never opened.

## Round 2 (after the first results)

Round 1 showed every GET works from the service worker, but `GetPuzzlesStats` (a POST) gets a bare 403 there while working from a tab. Version 0.0.2 tests a fix and needs no manual IDs:

1. On `brave://extensions`, click the reload icon on the spike extension, then open the spike page again.
2. **Clear** Username and playerId: the probe now discovers them. Set **Puzzle ID** to `2551972` (it isn't in your recent puzzles, so the attempt check means something). Leave the long UUID as is.
3. Run **Background service worker** mode with **rewrite Origin/Referer** checked. This is the important one.
4. Run it again with **Run shortUuid cleared**, so it uses your newest run and confirms the `rushId` regex on a second run page.
5. Send back both reports.

## What to send back

For each run, either paste the **Steps** table and the **Findings** box, or click **Download report**. The report contains your username, playerId and page snippets: share it with me in this session, but don't commit it.

**Download fixture candidates** saves the raw stats, `challenge/view` and puzzle JSON. Keep that file; it becomes the basis for task 0.6 once your IDs are replaced with placeholders.

## Reading the results

| Signal | Meaning |
|---|---|
| All steps 200 in service-worker mode, `signedIn: true` | Best case: capture can run fully in the background (spec §6.1 as designed) |
| `Cloudflare challenge` or 403 in service-worker mode, OK in tab mode | Use the content-script fallback |
| Puzzle page OK but `signedIn: false` | Requests aren't carrying the session (cookie/SameSite issue) |
| `GetPuzzlesStats` 4xx only in service-worker mode | Probably an `Origin` check on the Connect RPC endpoint; tab mode avoids it |
| `runPageUuids` | The entry with `isKnownChallengeUuid: true` shows the key name to pin the regex on (task 0.2) |
| `discovery` | Where the page exposes your username and playerId (task 0.3) |
