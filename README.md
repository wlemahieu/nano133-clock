# nano133-clock: one timed job for all your games

A game that sells for Nano needs a timed job. Every 10 minutes it looks for a payment that arrived after the player
closed the pay screen, and it deletes rows that nobody needs any more. On Cloudflare a timed job is a **cron trigger**,
and the Workers Free plan gives one account **5** of them. Your sixth game gets none.

This is one small Worker, the **clock**. It holds one cron trigger and starts the timed job of every game of the
account. Each game keeps its own code, its own database and its own limits. A new game costs one line here.

It runs six games of [nano133](https://nano133.com) on the Free plan since December 2026.

**The clock's code is in the nano133 kit**: the path `@nano133/nanoterra/clock` of the npm package
[@nano133/nanoterra](https://www.npmjs.com/package/@nano133/nanoterra) (since 0.22.0; it was made from this repository).
So this repository is small: `src/index.ts` is 2 lines of code, and `wrangler.jsonc` names our games. Use it as a
template for a clock of your own. The package's README has the same steps in its part "The clock", with every option.

- [Is this for you?](#is-this-for-you)
- [How it works](#how-it-works)
- [What we measured first](#what-we-measured-first)
- [Set it up](#set-it-up): in each game, then the clock
- [Move a game that has its own trigger](#move-a-game-that-has-its-own-trigger)
- [Run it by hand](#run-it-by-hand)
- [Read the log](#read-the-log)
- [What breaks, and what it costs](#what-breaks-and-what-it-costs)
- [Limits](#limits)
- [The other way, and why we did not take it](#the-other-way-and-why-we-did-not-take-it)

## Is this for you?

| You have | Do this |
|---|---|
| 1 to 5 games on one Cloudflare account | Nothing. Give each game its own trigger: `"triggers": { "crons": ["*/10 * * * *"] }`. |
| 6 games or more, on the Free plan | Use the clock. Or pay for Workers Paid (5 USD each month at least, 1,000 triggers). |
| Any number, and you want one log that shows every game's timed job | Use the clock. |

The clock moves no Nano and holds no key. It has no database and no address on the internet.

## How it works

```
 Cloudflare, every 10 minutes
        |
        v
   +---------+     tick()      +--------------------+
   |  clock  | --------------> | game A  (Clock)    |  its own scan, its own database
   | 1 cron  | --------------> | game B  (Clock)    |  its own CPU time, its own limits
   | trigger | --------------> | game C  (Clock)    |
   +---------+   one service   +--------------------+
                 binding each
```

- Each game exports a named entry, a class `Clock` with one method, `tick()`. The method runs the game's timed work
  and answers with a small result.
- The clock has one **service binding** to each game, with `"entrypoint": "Clock"`. A service binding is a call from
  one Worker to another inside your account. It does not go over the internet, and nobody else can make it.
- A run calls every `tick()` at the same time. Cloudflare starts each game's Worker for its call, so the work counts
  against that game, not against the clock.
- A game that fails or is slow does not stop the others. The clock writes one log line for each game.

## What we measured first

Before we moved a real game, two throwaway Workers stood in for the clock and a game (2026-12-13, Workers Free).

| Question | What we saw |
|---|---|
| How heavy is a real timed job? | 8 to 10 ms of CPU time and 0.8 to 0.9 s of wall time, on two live games with no order waiting. |
| Whose CPU time pays for a game's work? | The game's. The clock used 0 to 5 ms while the games it called used about 1 s together. |
| Whose subrequest limit (50 on Free) pays? | The game's. One Worker alone stopped at 50 fetches. Through the clock, 7 games did 40 fetches each, 280 in one run. |
| Does a failing game stop the clock? | No. The call throws in the clock ("Worker exceeded CPU time limit."), the clock catches it and goes on. |
| Is the Free plan's 10 ms a hard cut? | No. A call with about 610 ms of CPU time passed; one with 1,425 ms failed. After heavy use Cloudflare refused that Worker for 20 s and more. Do not plan on the slack. |

With real games (the same day): five games answer one run in 0.2 to 0.4 s each.

## Set it up

### In each game

About 10 lines in the Worker's entry file. The game's own cron handler and the new entry call one function, so the
two can never drift apart:

```ts
import { WorkerEntrypoint } from "cloudflare:workers";

export type TimedJobResult = { scanError: string | null };

/** The game's timed work. Safe to run again at any time: the pay screen's check runs the same scan. */
export async function timedJob(env: Env, now: number): Promise<TimedJobResult> {
  const scan = await shopOf(env, now).scan(now);          // your shop: the payment scan
  if (scan.error) console.warn("payment scan", scan.error);
  await playerSignin(env, now).clean(now);                 // your clean-ups
  await cleanUp(env.DB, now);
  return { scanError: scan.error ?? null };
}

/** The entry for the clock. Only a Worker of the same account with a binding to it can call this. */
export class Clock extends WorkerEntrypoint<Env> {
  tick(): Promise<TimedJobResult> {
    return timedJob(this.env, Date.now());
  }
}

export default {
  async fetch(req, env) { /* your game */ },
  // Keep this. It costs nothing, and the game still works alone on an account with a free trigger.
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(timedJob(env, Date.now()));
  },
} satisfies ExportedHandler<Env>;
```

With the [nano133 kit](https://www.npmjs.com/package/@nano133/nanoterra) the scan is `createShop(env, options).scan(now)`.

Rules for the entry:

- **One method.** Every public method of the class is callable through the binding. Keep `tick()` the only one.
- **No argument that changes what it does.** `tick()` takes none. The clock can start the work; it cannot steer it.
- **The result holds no secret.** It goes into the clock's log.
- **A test in Node needs a stand-in.** `cloudflare:workers` exists only inside Cloudflare. If your tests run in Node,
  point that module at a file with `export class WorkerEntrypoint { constructor(protected ctx, protected env) {} }`
  (in Vitest: `resolve.alias`). Then test that `tick()` and `scheduled` do the same work.

Deploy the game. The entry does nothing until a clock calls it.

### The clock

The whole Worker is `src/index.ts`:

```ts
import { createClock } from "@nano133/nanoterra/clock";

export default createClock();
```

```sh
git clone https://github.com/wlemahieu/nano133-clock.git && cd nano133-clock
npm install
npm run check        # the types, 5 tests of the settings file, and a dry run of the deploy
```

The 5 tests read `wrangler.jsonc`: each game is named `GAME_<NAME>` with the entry `Clock`, the clock finds each one,
there is one trigger and no address, and "Run now" is off. The clock's own rules have 19 tests in the kit.

In `wrangler.jsonc`, write one line for each game. The binding's name starts with `GAME_`; that is how the clock
finds its games. The service is the game's Worker name:

```jsonc
"services": [
  { "binding": "GAME_MY_FIRST_GAME", "service": "my-first-game", "entrypoint": "Clock" },
  { "binding": "GAME_MY_OTHER_GAME", "service": "my-other-game", "entrypoint": "Clock" }
],
"triggers": { "crons": ["*/10 * * * *"] }
```

Then `npm run deploy`. Wrangler prints the bindings. A deploy fails when a named Worker does not exist, so deploy a
game with its entry before you name it here.

To add a game later: deploy the game with its `Clock` entry, add its line, `npm run deploy`.

## Move a game that has its own trigger

The order matters when the game sells. It is never without a timed job in this order:

1. Deploy the game with its `Clock` entry. Its own trigger stays.
2. Add its line to the clock and deploy the clock. [Run the clock by hand](#run-it-by-hand) and read the result.
3. The game now runs from both: its own trigger and the clock. That is safe. The scan claims a payment one time, and
   the pay screen already runs the same scan beside the timed job.
4. After a day of clean log lines, set `"triggers": { "crons": [] }` in the game and deploy it.

If the account has no free trigger for the clock, move one game first that sells nothing yet: take its trigger away
(step 4 for that game), then give the clock its trigger. During the days when games run from both, we put the clock
5 minutes apart from them (`"crons": ["5-59/10 * * * *"]`), so a late payment is found in 5 minutes, not 10.

## Run it by hand

The clock has no address. For a trial, give it one for a few minutes:

1. Set `"workers_dev": true` in `wrangler.jsonc` and deploy.
2. Set a secret, 16 characters or more: `npx wrangler secret put RUN_KEY`. Make it with a random tool; never type a word.
3. `curl -X POST https://nano133-clock.<your-subdomain>.workers.dev/run -H "Authorization: Bearer <the key>"`
4. Delete the secret (`npx wrangler secret delete RUN_KEY`), set `"workers_dev": false`, deploy.

The answer is the run's results:

```json
{"results":[{"game":"my-first-game","ok":true,"ms":213},{"game":"my-other-game","ok":true,"ms":287}]}
```

Without the secret, with a wrong key, with another method or another path, the answer is a plain `404`. A stranger
cannot tell that a clock is there.

## Read the log

Cloudflare dashboard, the Worker `nano133-clock`, Logs. Each run writes one line for each game and one for the run:

```json
{"game":"my-first-game","ok":true,"ms":213}
{"game":"my-other-game","ok":true,"ms":9011,"scanError":"no node answered"}
{"game":"my-third-game","ok":false,"ms":25000,"error":"no answer in 25000 ms"}
{"run":"done","games":3,"failed":["my-third-game"],"ms":25004}
```

| Line | Meaning | What to do |
|---|---|---|
| `"ok":true` | The game's timed work ran. | Nothing. |
| `"ok":true` with `scanError` | The game ran, and its scan could not ask a Nano node. Nothing was credited; the next scan tries again. | Look at the game's nodes if it repeats. |
| `"ok":false` with `error` | The game's Worker threw, Cloudflare refused it (a limit), it has no `Clock` entry, or it gave no answer in 25 s. | Read the game's own log for the same minute. |
| `"failed":[...]` not empty | The same, for the whole run. | Filter the log on `failed` to see how often. |

## What breaks, and what it costs

| Failure | Loss in Nano | What happens, and the check |
|---|---|---|
| The clock is down, or its trigger is gone | None | No game scans on a timer. A player who closed the pay screen early waits for the item. The pay screen's own check and the admin's "Check payments" still work. Check: the log has a `"run":"done"` line every 10 minutes. |
| One game fails every run | None | The other games run. That game's late payments wait. Check: `failed` in the log. |
| A game is deployed without its `Clock` entry | None | The clock logs `"ok":false` for it; a later deploy of the clock fails until the entry is back. |
| A game's `tick()` gets a second method that changes state | Depends on the method | Only your own Workers can call it, but keep the entry to one method: the clock should start work, not steer it. |
| The scan runs two times close together | None | The scan claims each payment once (in the nano133 kit: one upsert, and a unique payment hash). Test this in your own game if you wrote the scan. |

## Limits

- **31 games for one clock.** Cloudflare allows 32 Worker invocations for one request: the clock and 31 games. For
  more, make a second clock.
- **Each game's work has the game's own limits** (on Free: about 10 ms of CPU time and 50 subrequests for a call).
  A real timed job with no order waiting sits near that CPU line already, with or without a clock.
- **The clock uses 144 runs a day**, and each game gets 144 calls a day from it. The Free plan gives 100,000 requests a day.
- **25 seconds for a game to answer.** After that the clock counts the game as failed for this run. The game's Worker
  may still finish.

Not tested by us: more than 7 games, a Durable Object alarm in place of the trigger, a schedule on a Workflow.

## The other way, and why we did not take it

A plain service binding, with no `entrypoint`, can call `env.GAME.scheduled({ ... })`, and today that runs the game's
own `scheduled` handler with no change to the game. We saw it work. It is a remote call to the method named
`scheduled` on the game's default export. Cloudflare's documentation says that RPC needs a class that extends
`WorkerEntrypoint`, and the type file has `scheduled()` on a binding only in its experimental part. So nothing
promises that it stays. A payment scan should stand on documented behaviour, and the named entry is 10 lines.

## Sources

- [Workers limits](https://developers.cloudflare.com/workers/platform/limits/): 5 cron triggers on Free and 1,000 on Paid; CPU time; subrequests; 15 minutes for a timed run.
- [Service bindings](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/): 32 Worker invocations for one request.
- [Service bindings: RPC](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/rpc/): `WorkerEntrypoint`, the `entrypoint` field.
- [Cron triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/)

MIT licence.
