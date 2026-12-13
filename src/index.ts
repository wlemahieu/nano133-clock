// The clock: one Worker that holds the account's one cron trigger and starts the timed work of every game.
//
// Why: the Workers Free plan gives one Cloudflare account 5 cron triggers. A game that sells for Nano needs a timed
// job (it finds a payment that arrived after the player closed the pay screen). With a trigger in each game, the
// sixth game has none. With this Worker, every game shares one trigger.
//
// How: each game exports a named entry, `Clock`, with one method, `tick()` (see README.md). This Worker has one
// service binding to each game, named `GAME_<NAME>`, with `"entrypoint": "Clock"`. A run calls every `tick()` at the
// same time. Each call is its own invocation of the game's Worker: the game's code, the game's database, the game's
// own CPU time and subrequest limits. This Worker only starts them and writes one log line for each.

/** What a game's `tick()` answers. A game may answer more; the clock reads only this. */
export type Tick = { scanError?: string | null };

/** One game's result of one run: what the log line holds. */
export type GameResult = { game: string; ok: boolean; ms: number; scanError?: string; error?: string };

type Game = { tick(): Promise<Tick | undefined> };

/** A game that does not answer in this time counts as failed. Its own Worker may still finish the work. */
export const GAME_TIMEOUT_MS = 25_000;

const PREFIX = "GAME_";
const short = (text: unknown) => String(text).slice(0, 300);

/** The games of this account: every binding whose name starts with `GAME_`, by name. */
export function gamesOf(env: Record<string, unknown>): [string, Game][] {
  return Object.keys(env)
    .filter((key) => key.startsWith(PREFIX) && key.length > PREFIX.length)
    .sort()
    .map((key) => [key.slice(PREFIX.length).toLowerCase().replaceAll("_", "-"), env[key] as Game]);
}

async function runOne(name: string, game: Game, timeoutMs: number): Promise<GameResult> {
  const started = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`no answer in ${timeoutMs} ms`)), timeoutMs);
    });
    const tick = await Promise.race([game.tick(), late]);
    const scanError = tick?.scanError ? short(tick.scanError) : undefined;
    // A scan error is the game's own report (a node refused or was slow): the game ran, and its next scan tries again.
    return { game: name, ok: true, ms: Date.now() - started, ...(scanError ? { scanError } : {}) };
  } catch (e) {
    // The game's Worker threw, Cloudflare refused it (a limit), or it has no `Clock` entry. The other games go on.
    return { game: name, ok: false, ms: Date.now() - started, error: short(e instanceof Error ? e.message : e) };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * One run: every game at the same time, one result for each, never a throw. A game that fails does not stop another.
 * `log` gets one line for each game and one for the run, as JSON (Workers Logs can filter on a field).
 */
export async function runAll(
  env: Record<string, unknown>,
  options: { timeoutMs?: number; log?: (line: string) => void } = {},
): Promise<GameResult[]> {
  const log = options.log ?? ((line: string) => console.log(line));
  const started = Date.now();
  const results = await Promise.all(gamesOf(env).map(([name, game]) => runOne(name, game, options.timeoutMs ?? GAME_TIMEOUT_MS)));
  for (const result of results) log(JSON.stringify(result));
  log(JSON.stringify({ run: "done", games: results.length, failed: results.filter((r) => !r.ok).map((r) => r.game), ms: Date.now() - started }));
  return results;
}

/** Two texts are the same, in a time that does not depend on where they differ. */
async function sameText(a: string, b: string): Promise<boolean> {
  const digest = async (text: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  const [x, y] = await Promise.all([digest(a), digest(b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i]! ^ y[i]!;
  return diff === 0;
}

export default {
  /** The cron trigger. The run goes on after this returns; Cloudflare gives a timed run up to 15 minutes. */
  async scheduled(_controller: ScheduledController, env: Record<string, unknown>, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runAll(env));
  },

  /**
   * "Run now", for the owner: `POST /run` with `Authorization: Bearer <RUN_KEY>`. It is off unless the secret `RUN_KEY`
   * is set (16 characters or more), and the Worker has no address at all unless wrangler.jsonc gives it one. Everything
   * else, and every wrong key, is a plain 404: this Worker tells a stranger nothing.
   */
  async fetch(request: Request, env: Record<string, unknown>): Promise<Response> {
    const key = typeof env.RUN_KEY === "string" ? env.RUN_KEY : "";
    const given = request.headers.get("Authorization") ?? "";
    const url = new URL(request.url);
    const allowed = key.length >= 16 && request.method === "POST" && url.pathname === "/run" && (await sameText(given, `Bearer ${key}`));
    if (!allowed) return new Response("Not found", { status: 404 });
    return Response.json({ results: await runAll(env) }, { headers: { "Cache-Control": "no-store" } });
  },
} satisfies ExportedHandler<Record<string, unknown>>;
