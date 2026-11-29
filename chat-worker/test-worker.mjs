// End-to-end smoke test of the Worker in node with a FAKE Anthropic.
//   node chat-worker/test-worker.mjs           (tools hit the public Sleeper API and GitHub Pages)
// No Anthropic call is ever made: fetches to api.anthropic.com are answered by
// a scripted fake that calls every tool once, then answers. Manager names come
// from the league's own Sleeper users, so nothing here names a real manager.
import assert from "node:assert/strict";
import { register } from "node:module";
import { readFileSync } from "node:fs";
register("./test-json-hook.mjs", import.meta.url);

const toml = readFileSync(new URL("./wrangler.toml", import.meta.url), "utf8");
const vars = Object.fromEntries([...toml.matchAll(/^([A-Z0-9_]+)\s*=\s*"([^"]*)"/gm)].map(m => [m[1], m[2]]));

// Workers runtime stand-ins.
const store = new Map();
globalThis.caches = { default: {
  async match(u) { const v = store.get(String(u)); return v ? new Response(v.body, { headers: v.headers }) : undefined; },
  async put(u, r) { store.set(String(u), { body: await r.text(), headers: Object.fromEntries(r.headers) }); },
} };
const kv = new Map();
const LIMITS = { async get(k) { return kv.get(k) ?? null; }, async put(k, v) { kv.set(k, v); } };
let rlOk = true;
const CHAT_RL = { async limit() { return { success: rlOk }; } };

const realFetch = globalThis.fetch;
const outbound = [];
let script = null, modelCalls = 0;
globalThis.fetch = async (url, init) => {
  url = String(url);
  outbound.push(url);
  if (url.startsWith("https://api.anthropic.com/")) {
    modelCalls++;
    const body = JSON.parse(init.body);
    assert.equal(body.model, "claude-haiku-5-5");
    assert.equal(body.max_tokens, 1024);
    assert.equal(init.headers["x-api-key"], "test-key");
    return new Response(JSON.stringify(script(body)), { headers: { "content-type": "application/json" } });
  }
  assert.ok(!/players\/nfl/.test(url), "never fetch /players/nfl");
  assert.ok(/^https:\/\/(api\.sleeper\.app|drewkim623-hash\.github\.io\/ccubed|raw\.githubusercontent\.com\/drewkim623-hash\/ccubed)\//.test(url), "allowlisted host: " + url);
  return realFetch(url, init);
};

// Two managers from the league itself (the test needs names, not particular people).
const users = await (await realFetch(`https://api.sleeper.app/v1/league/${vars.CURRENT_LEAGUE_ID}/users`)).json();
assert.ok(Array.isArray(users) && users.length >= 2, "league has users");
const [U1, U2] = users.map(u => u.display_name);

const { default: worker } = await import("./src/index.js");
const { TOOL_NAMES, toolCtx, runTool } = await import("./src/tools.js");
const HISTORY = JSON.parse(readFileSync(new URL("./data/matchup-history.json", import.meta.url), "utf8"));
const env = { ...vars, ANTHROPIC_API_KEY: "test-key", LIMITS, CHAT_RL };
const waits = [];
const ctx = { waitUntil: p => waits.push(p) };
const ORIGIN = vars.ALLOWED_ORIGIN;
const ask = async (q, headers = {}) => {
  const r = await worker.fetch(new Request("https://w.test/", { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json", ...headers }, body: JSON.stringify({ question: q }) }), env, ctx);
  await Promise.all(waits.splice(0));
  return { status: r.status, body: await r.json(), headers: r.headers };
};

// Recaps are league-specific (C Cubed's start at week 5): ask the tool for a week
// that never exists, read the published list it reports, and test the newest one.
// Called directly (no model round), so the spend counter below is unaffected.
const probe = JSON.parse(await runTool(toolCtx(env, ctx, { used: 0, max: 50 }), "get_recap", { week: 0 }));
assert.ok(/^no published recap/.test(probe.error || "") && Array.isArray(probe.published), JSON.stringify(probe).slice(0, 300));
const latest = probe.published.map(s => s.split("-").map(Number)).sort((a, b) => b[0] - a[0] || b[1] - a[1])[0];
const RECAP_ARGS = latest ? { season: latest[0], week: latest[1] } : { week: 1 };

const ARGS = {
  get_standings: {}, get_matchups: { week: 3 }, get_head_to_head: { manager_a: U1, manager_b: U2 },
  get_roster: { manager: U1 }, get_odds_history: { manager: U1 }, get_injuries: { manager: U2 },
  get_projections: { manager: U1 }, get_recap: RECAP_ARGS, get_rankings: {},
  get_week: { week: 1 }, search_player: { name: "Mahomes" },
};
let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log(`  ok   ${name}`); };

await t("no keeper tool: C Cubed is a redraft league", async () => assert.ok(!TOOL_NAMES.some(x => /keeper/.test(x))));
const results = {};
for (const name of TOOL_NAMES) {
  await t(`tool ${name} returns data, no error`, async () => {
    outbound.length = 0; modelCalls = 0;
    script = body => body.messages.length === 1
      ? { stop_reason: "tool_use", content: [{ type: "tool_use", id: "t1", name, input: ARGS[name] || {} }], usage: { input_tokens: 3000, output_tokens: 40 } }
      : (results[name] = body.messages[2].content[0].content, { stop_reason: "end_turn", content: [{ type: "text", text: "ok" }], usage: { input_tokens: 5000, output_tokens: 60, cache_read_input_tokens: 2500 } });
    const r = await ask(`test ${name}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.ok && r.body.asOf && r.body.sources.length, JSON.stringify(r.body));
    const out = JSON.parse(results[name]);
    if (name === "get_recap" && !latest) {
      // Nothing published yet: the clean empty-state error is the expected answer.
      assert.ok(/^no published recap/.test(out.error || "") && out.published.length === 0, results[name].slice(0, 300));
    } else {
      assert.ok(!out.error, results[name].slice(0, 300));
    }
    if (name === "get_recap" && latest) assert.equal(`${out.season}-${out.week}`, `${latest[0]}-${latest[1]}`);
    assert.ok(outbound.length <= 50, `subrequests ${outbound.length}`);
    console.log(`       ${results[name].length} chars, ${outbound.length - modelCalls} data fetches`);
  });
}
await t("league settings come from Sleeper (divisions, playoff teams, regular season)", async () => {
  const s = JSON.parse(results.get_league_settings);
  assert.ok(s.settings.playoff_teams > 0 && s.regular_season_weeks === s.settings.playoff_week_start - 1, JSON.stringify(s.settings));
  if (s.settings.divisions) assert.equal(s.division_names.length, s.settings.divisions);
});
await t("head-to-head works with or without the completed-season snapshot", async () => {
  const h = JSON.parse(results.get_head_to_head);
  const snap = Object.keys(HISTORY.seasons || {});
  if (snap.length) assert.ok(h.games.some(g => snap.includes(g.season)), JSON.stringify(h.all_games));
  else assert.ok(/only the \d{4} season is covered/.test(h.note || ""), JSON.stringify(h));
});
await t("spend counter adds usage × env prices", async () => {
  const k = `spend:${new Date().toISOString().slice(0, 7)}`;
  const per = (3000 * 0.10 + 40 * 0.50 + 5000 * 0.10 + 60 * 0.50 + 2500 * 0.01) / 1e6;
  assert.ok(Math.abs(Number(kv.get(k)) - per * TOOL_NAMES.length) < 1e-5, kv.get(k));
});
await t("CORS: other origins are refused before any work", async () => {
  outbound.length = 0;
  const r = await worker.fetch(new Request("https://w.test/", { method: "POST", headers: { origin: "http://localhost:8000" }, body: "{}" }), env, ctx);
  assert.equal(r.status, 403); assert.equal(r.headers.get("access-control-allow-origin"), null); assert.equal(outbound.length, 0);
  const pre = await worker.fetch(new Request("https://w.test/", { method: "OPTIONS", headers: { origin: ORIGIN } }), env, ctx);
  assert.equal(pre.status, 204); assert.equal(pre.headers.get("access-control-allow-origin"), ORIGIN);
});
await t("RATE_LIMIT: 429 and no model call", async () => {
  rlOk = false; modelCalls = 0;
  const r = await ask("hi");
  rlOk = true;
  assert.equal(r.status, 429); assert.equal(r.body.code, "RATE_LIMIT"); assert.equal(modelCalls, 0);
});
await t("SESSION_CAP after the daily limit in a UTC day, no model call", async () => {
  const limit = Number(vars.SESSION_DAILY_LIMIT);
  script = () => ({ stop_reason: "end_turn", content: [{ type: "text", text: "ok" }], usage: { input_tokens: 10, output_tokens: 1 } });
  const first = await ask("one");
  const s = first.body.session;
  for (let i = 1; i < limit; i++) assert.equal((await ask("q", { "X-League-Session": s })).status, 200);
  modelCalls = 0;
  const r = await ask("one too many", { "X-League-Session": s });
  assert.equal(r.body.code, "SESSION_CAP"); assert.equal(modelCalls, 0);
});
await t("MONTHLY_CAP at the configured cap, no model call", async () => {
  kv.set(`spend:${new Date().toISOString().slice(0, 7)}`, String(Number(vars.MONTHLY_CAP_USD) + 0.0001));
  modelCalls = 0;
  const r = await ask("hi");
  assert.equal(r.status, 402); assert.equal(r.body.code, "MONTHLY_CAP"); assert.equal(modelCalls, 0);
  kv.clear();
});
await t("tool rounds stop at the cap, then the model must answer", async () => {
  modelCalls = 0;
  let sawNone = false;
  script = body => body.tool_choice?.type === "none"
    ? (sawNone = true, { stop_reason: "end_turn", content: [{ type: "text", text: "done" }], usage: { input_tokens: 10, output_tokens: 1 } })
    : { stop_reason: "tool_use", content: [{ type: "tool_use", id: "x" + body.messages.length, name: "get_nfl_state", input: {} }], usage: { input_tokens: 10, output_tokens: 1 } };
  const r = await ask("loop");
  assert.equal(r.body.answer, "done"); assert.equal(modelCalls, Number(vars.MAX_TOOL_ROUNDS) + 1); assert.ok(sawNone);
});
await t("missing API key is a config error, no model call", async () => {
  modelCalls = 0;
  const r = await worker.fetch(new Request("https://w.test/", { method: "POST", headers: { origin: ORIGIN }, body: JSON.stringify({ question: "x" }) }), { ...env, ANTHROPIC_API_KEY: "" }, ctx);
  const b = await r.json();
  assert.equal(b.code, "ERROR"); assert.equal(b.reason, "CONFIG"); assert.equal(modelCalls, 0);
});
await t("missing KV binding is a config error, no model call", async () => {
  modelCalls = 0;
  const r = await worker.fetch(new Request("https://w.test/", { method: "POST", headers: { origin: ORIGIN }, body: JSON.stringify({ question: "x" }) }), { ...env, LIMITS: undefined }, ctx);
  const b = await r.json();
  assert.equal(b.reason, "CONFIG"); assert.equal(modelCalls, 0);
});
await t("answers never show Sleeper ids", async () => {
  script = () => ({ stop_reason: "end_turn", content: [{ type: "text", text: "Team A (owner_id 850931930408001536, team Foo) is in first, ahead of Team B, owner_id 123456789012345678, at 141.96." }], usage: { input_tokens: 10, output_tokens: 1 } });
  const r = await ask("who is first");
  assert.equal(r.body.answer, "Team A is in first, ahead of Team B, at 141.96.");
  const { stripIds } = await import("./src/index.js");
  assert.equal(stripIds("Scored 141.96 in week 9 (as of Nov 10)."), "Scored 141.96 in week 9 (as of Nov 10).");
});
console.log(`\n${n} passed`);
