// This Worker is the nano133 kit's clock with this account's settings. The clock's own rules have their tests in the
// kit (`@nano133/nanoterra`, test/clock.test.ts). These tests hold what is this repository's own: the settings file
// names games in the form that the clock follows, and the Worker that we deploy is that clock, with "Run now" off.
// No network: a game here is an object with `tick()`, which is all that a service binding is to the clock.

import { describe, expect, it } from "vitest";
import { clockGames } from "@nano133/nanoterra/clock";
import clock from "../src/index";
// The file's text, by Vite (test/raw.d.ts): this project has the Workers types, not Node's.
import settingsText from "../wrangler.jsonc?raw";

type Service = { binding: string; service: string; entrypoint?: string };
type Settings = { name: string; main: string; workers_dev?: boolean; preview_urls?: boolean; services: Service[]; triggers: { crons: string[] } };

/** wrangler.jsonc with its comment lines taken out. Every comment in that file is a line of its own. */
const settings = JSON.parse(
  settingsText
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n"),
) as Settings;

const fine = () => ({ tick: async () => ({ scanError: null }) });
/** The bindings that Cloudflare gives the Worker for this settings file, with a stand-in for each game. */
const envOf = (more: Record<string, unknown> = {}) => ({ ...Object.fromEntries(settings.services.map((s) => [s.binding, fine()])), ...more });
const ctxOf = () => {
  const waited: Promise<unknown>[] = [];
  return { waited, ctx: { waitUntil: (p: Promise<unknown>) => void waited.push(p) } };
};

describe("the settings file", () => {
  it("names each game as GAME_<NAME> with the entry Clock, one time", () => {
    expect(settings.services.length).toBeGreaterThan(0);
    for (const s of settings.services) {
      expect(s.binding, s.service).toMatch(/^GAME_[A-Z][A-Z0-9_]*$/);
      expect(s.entrypoint, s.service).toBe("Clock");
    }
    expect(new Set(settings.services.map((s) => s.binding)).size).toBe(settings.services.length);
    expect(new Set(settings.services.map((s) => s.service)).size).toBe(settings.services.length);
  });

  it("the clock finds every game of the file, and the log's name is the Worker's name", () => {
    const found = clockGames(envOf({ RUN_KEY: "k".repeat(32), DB: {} })).map(([name]) => name);
    expect(found).toEqual(settings.services.map((s) => s.service).sort());
  });

  it("has one trigger and no address on the internet", () => {
    expect(settings.triggers.crons).toHaveLength(1);
    expect(settings.workers_dev).toBe(false);
    expect(settings.preview_urls).toBe(false);
  });
});

describe("the Worker that we deploy", () => {
  it("the trigger starts one run of every game in the background", async () => {
    const calls: string[] = [];
    const env = Object.fromEntries(settings.services.map((s) => [s.binding, { tick: async () => void calls.push(s.service) }]));
    const { waited, ctx } = ctxOf();
    await clock.scheduled({}, env, ctx);
    expect(waited).toHaveLength(1);
    await Promise.all(waited);
    expect(calls.sort()).toEqual(settings.services.map((s) => s.service).sort());
  });

  it('"Run now" is off with no secret: a plain 404, and no game runs', async () => {
    let ran = 0;
    const env = Object.fromEntries(settings.services.map((s) => [s.binding, { tick: async () => void ran++ }]));
    const r = await clock.fetch(new Request("https://clock.test/run", { method: "POST", headers: { Authorization: "Bearer " + "k".repeat(32) } }), env);
    expect(r.status).toBe(404);
    expect(ran).toBe(0);
  });
});
