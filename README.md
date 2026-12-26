# Chess Rematch

**Spaced-repetition review of the tactics you miss in timed puzzle runs.**

Every puzzle that beats you comes back until you beat it. Rematch picks up the puzzles you miss in timed puzzle runs on Chess.com, tags them by theme, and schedules timed reviews on your phone using [FSRS](https://github.com/open-spaced-repetition/free-spaced-repetition-scheduler).

It's self-hosted. You deploy your own copy to your own Cloudflare account, and a small browser extension syncs your runs using the Chess.com session you're already signed in with.

> **Status:** pre-alpha. Nothing works yet. See [`docs/spec.md`](docs/spec.md).

> **Not affiliated with Chess.com.** Rematch reads your own account data through undocumented endpoints that may change or break at any time. Use at your own risk, and review Chess.com's Terms of Service.

## Deploy

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/OWNER/chess-rematch)

### Deploying from GitHub Actions (optional)

If you deploy from your own clone instead of the button, `.github/workflows/deploy.yml` deploys every push to `main` once the checks pass. Add two repository secrets (Settings → Secrets and variables → Actions):

- `CLOUDFLARE_API_TOKEN`: create one at dash.cloudflare.com → My Profile → API Tokens, from the **Edit Cloudflare Workers** template.
- `CLOUDFLARE_ACCOUNT_ID`: shown on your Cloudflare dashboard's Workers overview.

Without them the deploy job skips itself.

## Pairing and the review app

Open your Worker's address right after deploying and choose **Create pairing code**: until you do, anyone who finds the address can claim it. The page shows the code (for the extension) and a QR code: scan it with your phone, then add Rematch to your home screen. Settings in the app can show the QR code again for another device.

## Capture extension

Not in any store. Build it and load it unpacked in Brave or Chrome:

```bash
pnpm install && pnpm build:ext
```

Then open `chrome://extensions`, turn on Developer mode, choose **Load unpacked** and pick `extension/dist`. The options page opens: enter your Worker URL and the pairing code from its setup page. The extension syncs every 4 hours and at browser startup; the toolbar popup has **Sync now**.

## License

[AGPL-3.0](LICENSE)

The review app ships [Stockfish.js](https://github.com/nmrugg/stockfish.js) (the `stockfish` npm package, GPL-3.0) unchanged, as `engine/<version>/` in the built app; its source and license are in that package.

The piece sets come from Lichess, each under its author's license: see [`pwa/src/pieces/README.md`](pwa/src/pieces/README.md).

---

*Chess.com and Puzzle Rush are trademarks of Chess.com, LLC. This project is not affiliated with, endorsed by, or sponsored by Chess.com.*

Puzzle themes come from Chess.com and from `packages/tagger`, a TypeScript port of the [lichess-puzzler](https://github.com/ornicar/lichess-puzzler) tagger (AGPL-3.0, by Thibault Duplessis and contributors), built on [chessops](https://github.com/niklasf/chessops) (GPL-3.0-or-later). See [`packages/tagger/README.md`](packages/tagger/README.md).
