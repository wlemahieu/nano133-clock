// The clock: one Worker that holds the account's one cron trigger and starts the timed work of every game.
//
// Why: the Workers Free plan gives one Cloudflare account 5 cron triggers. A game that sells for Nano needs a timed
// job (it finds a payment that arrived after the player closed the pay screen). With a trigger in each game, the
// sixth game has none. With this Worker, every game shares one trigger.
//
// How: each game exports a named entry, `Clock`, with one method, `tick()` (see README.md). This Worker has one
// service binding to each game, named `GAME_<NAME>`, with `"entrypoint": "Clock"` (wrangler.jsonc). A run calls every
// `tick()` at the same time. Each call is its own invocation of the game's Worker: the game's code, the game's
// database, the game's own CPU time and subrequest limits. This Worker only starts them and writes one log line for
// each.
//
// The code is the nano133 kit's since kit 0.22.0: this file was that code until 2026-12-13, and the kit's path
// `@nano133/nanoterra/clock` was made from it. The defaults are the ones this Worker always had: the prefix `GAME_`,
// 25 seconds for a game to answer, and "Run now" (`POST /run`) only while the secret `RUN_KEY` is set.

import { createClock } from "@nano133/nanoterra/clock";

export default createClock();
