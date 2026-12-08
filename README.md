# Chess Rematch

**Spaced-repetition review of the tactics you miss in timed puzzle runs.**

Every puzzle that beats you comes back until you beat it. Rematch picks up the puzzles you miss in timed puzzle runs on Chess.com, tags them by theme, and schedules timed reviews on your phone using [FSRS](https://github.com/open-spaced-repetition/free-spaced-repetition-scheduler).

It's self-hosted. You deploy your own copy to your own Cloudflare account, and a small browser extension syncs your runs using the Chess.com session you're already signed in with.

> **Status:** pre-alpha. Nothing works yet. See [`docs/spec.md`](docs/spec.md).

> **Not affiliated with Chess.com.** Rematch reads your own account data through undocumented endpoints that may change or break at any time. Use at your own risk, and review Chess.com's Terms of Service.

## Deploy

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/OWNER/chess-rematch)

## License

[AGPL-3.0](LICENSE)

---

*Chess.com and Puzzle Rush are trademarks of Chess.com, LLC. This project is not affiliated with, endorsed by, or sponsored by Chess.com.*
