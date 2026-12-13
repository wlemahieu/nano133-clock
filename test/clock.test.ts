// The clock's rules: every game runs, one game's failure never stops another, and a stranger learns nothing.
// No network: a game here is an object with `tick()`, which is all that a service binding is to the clock.

import { describe, expect, it } from "vitest";
import clock, { gamesOf, runAll } from "../src/index";

const fine = (tick: object = { scanError: null }) => ({ tick: async () => tick });
const lines = () => {
  const out: Record<string, unknown>[] = [];
  return { out, log: (line: string) => void out.push(JSON.parse(line)) };
};
const ctxOf = () => {
  const waited: Promise<unknown>[] = [];
  return { waited, ctx: { waitUntil: (p: Promise<unknown>) => void waited.push(p), passThroughOnException() {} } as unknown as ExecutionContext };
};
const KEY = "k".repeat(32);
const post = (path: string, auth?: string, method = "POST") =>
  new Request(`https://clock.test${path}`, { method, headers: auth ? { Authorization: auth } : {} });

describe("which bindings are games", () => {
  it("every binding named GAME_<NAME>, by name, and nothing else", () => {
    const env = { GAME_SUNK_COST: fine(), RUN_KEY: KEY, GAME_ANANOS: fine(), DB: {}, GAME_: fine(), game_lower: fine() };
    expect(gamesOf(env).map(([name]) => name)).toEqual(["ananos", "sunk-cost"]);
  });

  it("no game is no error", async () => {
    const { out, log } = lines();
    expect(await runAll({}, { log })).toEqual([]);
    expect(out).toEqual([{ run: "done", games: 0, failed: [], ms: expect.any(Number) }]);
  });
});

describe("one run", () => {
  it("calls every game one time, at the same time", async () => {
    let running = 0;
    let most = 0;
    const calls: string[] = [];
    const slow = (name: string) => ({
      tick: async () => {
        calls.push(name);
        most = Math.max(most, ++running);
        await new Promise((r) => setTimeout(r, 20));
        running--;
        return { scanError: null };
      },
    });
    const results = await runAll({ GAME_A: slow("a"), GAME_B: slow("b"), GAME_C: slow("c") }, { log: () => {} });
    expect(calls.sort()).toEqual(["a", "b", "c"]);
    expect(most).toBe(3);
    expect(results.map((r) => [r.game, r.ok])).toEqual([["a", true], ["b", true], ["c", true]]);
  });

  it("a game that throws does not stop the others, and the log names it", async () => {
    const { out, log } = lines();
    const broken = { tick: async () => { throw new Error("Worker exceeded CPU time limit."); } };
    const results = await runAll({ GAME_A: fine(), GAME_B: broken, GAME_C: fine() }, { log });
    expect(results.map((r) => r.ok)).toEqual([true, false, true]);
    expect(results[1]).toMatchObject({ game: "b", ok: false, error: "Worker exceeded CPU time limit." });
    expect(out.at(-1)).toMatchObject({ run: "done", games: 3, failed: ["b"] });
  });

  it("a game with no Clock entry (the call is refused) is a failed game, not a failed run", async () => {
    const none = { tick: () => Promise.reject(new TypeError('The RPC receiver does not implement the method "tick".')) };
    const results = await runAll({ GAME_OLD: none, GAME_NEW: fine() }, { log: () => {} });
    expect(results.map((r) => [r.game, r.ok])).toEqual([["new", true], ["old", false]]);
  });

  it("a game that throws before it gives a promise is caught too", async () => {
    const bad = { tick: () => { throw new Error("sync"); } };
    expect((await runAll({ GAME_BAD: bad as never }, { log: () => {} }))[0]).toMatchObject({ ok: false, error: "sync" });
  });

  it("a game that never answers is failed after the time limit, and the others are done", async () => {
    const never = { tick: () => new Promise<never>(() => {}) };
    const results = await runAll({ GAME_HUNG: never, GAME_OK: fine() }, { timeoutMs: 30, log: () => {} });
    expect(results).toEqual([
      { game: "hung", ok: false, ms: expect.any(Number), error: "no answer in 30 ms" },
      { game: "ok", ok: true, ms: expect.any(Number) },
    ]);
  });

  it("a scan error is the game's report: the game ran, and the log keeps the words", async () => {
    const { out, log } = lines();
    const results = await runAll({ GAME_A: fine({ scanError: "no node answered" }) }, { log });
    expect(results).toEqual([{ game: "a", ok: true, ms: expect.any(Number), scanError: "no node answered" }]);
    expect(out[0]).toMatchObject({ game: "a", scanError: "no node answered" });
  });

  it("a game that answers nothing, or more than the clock reads, is fine; long words are cut", async () => {
    const results = await runAll(
      { GAME_A: { tick: async () => undefined }, GAME_B: fine({ scanError: null, extra: 1 }), GAME_C: fine({ scanError: "x".repeat(900) }) },
      { log: () => {} },
    );
    expect(results.map((r) => r.ok)).toEqual([true, true, true]);
    expect(results[2]!.scanError).toHaveLength(300);
  });

  it("writes one line for each game and one for the run", async () => {
    const { out, log } = lines();
    await runAll({ GAME_A: fine(), GAME_B: fine() }, { log });
    expect(out.map((l) => l.game ?? l.run)).toEqual(["a", "b", "done"]);
  });
});

describe("the cron trigger", () => {
  it("starts one run in the background and returns at once", async () => {
    let ticks = 0;
    const { waited, ctx } = ctxOf();
    await clock.scheduled({} as ScheduledController, { GAME_A: { tick: async () => void ticks++ } }, ctx);
    expect(waited).toHaveLength(1);
    await waited[0];
    expect(ticks).toBe(1);
  });
});

describe('"Run now"', () => {
  const env = (extra: object = {}) => ({ GAME_A: fine(), ...extra });

  it("is off with no key: every request is a plain 404 and no game runs", async () => {
    let ticks = 0;
    const games = { GAME_A: { tick: async () => void ticks++ } };
    for (const request of [post("/run"), post("/run", `Bearer ${KEY}`), post("/run", "Bearer "), post("/", undefined, "GET")]) {
      const r = await clock.fetch(request, games);
      expect([r.status, await r.text()]).toEqual([404, "Not found"]);
    }
    expect(ticks).toBe(0);
  });

  it("is off with a short key, even when the caller knows it", async () => {
    const r = await clock.fetch(post("/run", "Bearer short"), env({ RUN_KEY: "short" }));
    expect(r.status).toBe(404);
  });

  it("with the key: a wrong key, a wrong method and a wrong path are the same 404", async () => {
    const withKey = env({ RUN_KEY: KEY });
    for (const request of [
      post("/run"),
      post("/run", `Bearer ${KEY}x`),
      post("/run", KEY),
      post("/run", `bearer ${KEY}`),
      post("/run", `Bearer ${KEY}`, "GET"),
      post("/run/", `Bearer ${KEY}`),
      post("/", `Bearer ${KEY}`),
    ]) {
      const r = await clock.fetch(request, withKey);
      expect([r.status, await r.text()]).toEqual([404, "Not found"]);
    }
  });

  it("with the right key it runs every game and answers with the results, never from a cache", async () => {
    const r = await clock.fetch(post("/run", `Bearer ${KEY}`), env({ RUN_KEY: KEY, GAME_B: { tick: async () => { throw new Error("down"); } } }));
    expect(r.status).toBe(200);
    expect(r.headers.get("Cache-Control")).toBe("no-store");
    const body = (await r.json()) as { results: { game: string; ok: boolean }[] };
    expect(body.results.map((x) => [x.game, x.ok])).toEqual([["a", true], ["b", false]]);
    expect(JSON.stringify(body)).not.toContain(KEY);
  });
});
