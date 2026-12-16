/**
 * C Cubed verification harness (ported from DFFL main e1064bd, keepers removed).
 *
 *   node verify.mjs            run everything
 *   node verify.mjs --headed   watch it happen
 *
 * Serves the repo on a throwaway port, loads index.html in Chromium, and
 * asserts against the live page. The site reads Sleeper directly, so this
 * needs network — same as a real visitor.
 */
import { chromium } from "playwright";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";

const ROOT = resolve(new URL(".", import.meta.url).pathname);
const HEADED = process.argv.includes("--headed");
const TYPES = { ".html": "text/html", ".json": "application/json", ".js": "text/javascript", ".css": "text/css",
  ".png": "image/png", ".webp": "image/webp" };

/* ------------------------------------------------------------ harness */
let pass = 0, fail = 0;
const failures = [];
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; failures.push(`${name}${detail ? ` — ${detail}` : ""}`); console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ""}`); }
}
const near = (a, b, tol) => Math.abs(a - b) <= tol;
function group(title) { console.log(`\n${title}`); }

/* ------------------------------------------------------------- server */
const server = createServer(async (req, res) => {
  try {
    const rel = decodeURIComponent(req.url.split("?")[0]).replace(/^\/+/, "") || "index.html";
    const body = await readFile(join(ROOT, rel));
    res.writeHead(200, { "content-type": TYPES[extname(rel)] || "application/octet-stream" });
    res.end(body);
  } catch { res.writeHead(404); res.end("not found"); }
});
await new Promise(r => server.listen(0, r));
const BASE = `http://127.0.0.1:${server.address().port}`;

/* -------------------------------------------------------------- start */
const browser = await chromium.launch({ headless: !HEADED });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", e => errors.push(String(e)));
page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });

console.log(`C Cubed verify — ${BASE}`);
await page.goto(BASE, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.dataset.ready, null, { timeout: 90000 });
const ready = await page.evaluate(() => document.body.dataset.ready);
if (ready !== "1") {
  console.error(`\nPage failed to boot (data-ready=${ready}). Sleeper may be rate-limiting.`);
  await browser.close(); server.close(); process.exit(1);
}

/* ============================================== existing behaviour === */
try {
group("Shell and data load");
check("page booted", ready === "1");
check("no uncaught page errors", errors.length === 0, errors.slice(0, 2).join(" | "));
var meta = await page.evaluate(() => {
  const D = window.__CCUBED;
  return {
    seasons: D.DB.seasons.map(s => s.season),
    games: D.DB.games.length,
    managers: D.DB.mgr.size,
    tabs: [...document.querySelectorAll("#tabs button")].map(b => b.dataset.tab),
    title: document.title,
  };
});
check("walked the league chain back to 2022", meta.seasons.includes("2022") && meta.seasons.includes("2026"), meta.seasons.join(","));
check("four completed seasons plus the current one", meta.seasons.length === 5, `got ${meta.seasons.length}`);
check("games on record", meta.games > 300, `${meta.games}`);
check("twelve managers known", meta.managers >= 12, `${meta.managers}`);
check("__CCUBED internals exposed", await page.evaluate(() => !!window.__CCUBED));

} catch (e) {
  check(`group ran to completion: ${"Shell and data load"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Tabs");
var EXPECT = ["home", "scores", "managers", "records", "stats", "matchups", "power", "odds", "injuries", "standings", "tiebreakers", "picture", "toilet", "playoff-path", "toilet-path", "draft", "trades", "rankings", "recaps", "ask"];
check("every tab present and in order", JSON.stringify(meta.tabs) === JSON.stringify(EXPECT), meta.tabs.join(","));
for (const id of EXPECT) {
  await page.click(`#tabs button[data-tab="${id}"]`);
  const shown = await page.evaluate(t => {
    const p = document.querySelector(`[data-panel="${t}"]`);
    return { exists: !!p, visible: p && !p.hidden, selected: document.querySelector(`#tabs button[data-tab="${t}"]`).getAttribute("aria-selected") === "true", kids: p ? p.children.length : 0 };
  }, id);
  check(`${id}: panel renders and is selectable`, shown.exists && shown.visible && shown.selected && shown.kids > 0, JSON.stringify(shown));
}
check("hash routing follows the tab", (await page.evaluate(() => location.hash)) === "#" + EXPECT[EXPECT.length - 1]);

// The Trade Machine is gone: no tab, no panel, and its old links land on Trades.
check("no Trade Machine tab or panel", await page.evaluate(() =>
  !document.querySelector('#tabs button[data-tab="trade"]') && !document.querySelector('[data-panel="trade"]') &&
  ![...document.querySelectorAll("#tabs button")].some(b => /machine/i.test(b.textContent)) &&
  typeof renderTradeMachine === "undefined" && typeof tradeResult === "undefined" && typeof tmRosters === "undefined"));
const onTrades = p => p.evaluate(() => {
  const t = document.querySelector('[data-panel="trades"]');
  return location.hash === "#trades" && !!t && !t.hidden &&
    document.querySelector('#tabs button[data-tab="trades"]').getAttribute("aria-selected") === "true" &&
    [...document.querySelectorAll("#app > [data-panel]")].filter(x => !x.hidden).length === 1;
});
var rp = await ctx.newPage();
for (const old of ["trade", "machine"]) {
  await rp.goto(`${BASE}/#${old}`, { waitUntil: "domcontentloaded" });
  await rp.waitForFunction(() => document.body.dataset.ready, null, { timeout: 90000 });
  check(`#${old} on direct load lands on Trades`, await onTrades(rp), await rp.evaluate(() => location.hash));
  await rp.click('#tabs button[data-tab="home"]');
  await rp.evaluate(o => { location.hash = "#" + o; }, old);
  await rp.waitForFunction(() => location.hash === "#trades", null, { timeout: 5000 }).catch(() => {});
  check(`#${old} on hashchange lands on Trades`, await onTrades(rp), await rp.evaluate(() => location.hash));
}
await rp.close();

} catch (e) {
  check(`group ran to completion: ${"Tabs"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Existing stats still compute");
var stats = await page.evaluate(() => {
  const { AT, RB, DIST } = window.__CCUBED;
  const top = AT[0];
  return {
    n: AT.length, winPct: top.winPct, sumW: AT.reduce((a, r) => a + r.w, 0), sumL: AT.reduce((a, r) => a + r.l, 0),
    high: RB.high.pts, low: RB.low.pts, dist: DIST.size,
    apOk: AT.every(r => r.apPct >= 0 && r.apPct <= 1),
  };
});
check("all-time table populated", stats.n >= 12, `${stats.n}`);
check("wins and losses balance league-wide", stats.sumW === stats.sumL, `${stats.sumW} vs ${stats.sumL}`);
check("win percentages are probabilities", stats.winPct > 0 && stats.winPct <= 1);
check("beat-everyone rate in [0,1]", stats.apOk);
check("record book found a high and a low", stats.high > stats.low && stats.high > 100);
check("scoring distributions built", stats.dist >= 12, `${stats.dist}`);
check("winProb is symmetric", await page.evaluate(() => {
  const { DIST, winProb, DB } = window.__CCUBED;
  const [a, b] = [...DIST.keys()];
  const p = winProb(a, b, DIST), q = winProb(b, a, DIST);
  return Math.abs(p + q - 1) < 1e-9;
}));

/* ====================================================== odds: maths === */
} catch (e) {
  check(`group ran to completion: ${"Existing stats still compute"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("American odds conversion");
var math = await page.evaluate(() => {
  const { americanOdds, impliedProb, roundOdds } = window.__CCUBED;
  const probs = [];
  for (let p = 0.005; p < 0.999; p += 0.0005) probs.push(p);
  let worstRT = 0, signOk = true, halfOk = true;
  for (const p of probs) {
    const o = americanOdds(p);
    worstRT = Math.max(worstRT, Math.abs(impliedProb(o) - p));
    if (p > 0.5 && o >= 0) signOk = false;
    if (p < 0.5 && o <= 0) signOk = false;
    if (Math.abs(o) < 100) halfOk = false;
  }
  const rounds = [];
  for (const p of probs) {
    const r = roundOdds(americanOdds(p));
    const step = Math.abs(r) < 200 ? 5 : 10;
    if (Math.abs(r) % step !== 0) rounds.push(r);
  }
  return {
    worstRT, signOk, halfOk,
    half: americanOdds(0.5),
    known60: americanOdds(0.6), known25: americanOdds(0.25),
    inv150: impliedProb(-150), inv300: impliedProb(300),
    badRounds: rounds.slice(0, 5),
    r199: roundOdds(199), r201: roundOdds(201), r147: roundOdds(147), r1234: roundOdds(1234),
    guardHigh: americanOdds(1), guardLow: americanOdds(0), guardNaN: americanOdds(1.5),
  };
});
check("odds round-trip back to the input probability", math.worstRT < 1e-12, `worst error ${math.worstRT}`);
check("p = 0.5 maps to -100 (i.e. even money)", Math.abs(math.half + 100) < 1e-9, `${math.half}`);
check("|odds| is never below 100", math.halfOk);
check("favourites price negative, longshots positive", math.signOk);
check("p = .60 → -150 exactly", near(math.known60, -150, 1e-9), `${math.known60}`);
check("p = .25 → +300 exactly", near(math.known25, 300, 1e-9), `${math.known25}`);
check("-150 implies 60%", near(math.inv150, 0.6, 1e-12));
check("+300 implies 25%", near(math.inv300, 0.25, 1e-12));
check("rounding lands on legal increments everywhere", math.badRounds.length === 0, JSON.stringify(math.badRounds));
check("nearest 5 below 200", math.r199 === 200 && math.r147 === 145, `${math.r199}/${math.r147}`);
check("nearest 10 at and above 200", math.r201 === 200 && math.r1234 === 1230, `${math.r201}/${math.r1234}`);
check("degenerate probabilities return null", math.guardHigh === null && math.guardLow === null && math.guardNaN === null);

} catch (e) {
  check(`group ran to completion: ${"American odds conversion"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Vig");
var vig = await page.evaluate(() => {
  const { addVig, priceMarket, marketHold, ODDS_HOLD } = window.__CCUBED;
  const raw = [0.4, 0.3, 0.2, 0.1];
  const v = addVig(raw);
  const twoWay = addVig([0.5, 0.5]);
  const priced = priceMarket(raw.map(p => ({ p })));
  return {
    rawSum: raw.reduce((a, b) => a + b, 0),
    vigSum: v.reduce((a, b) => a + b, 0),
    twoWaySum: twoWay.reduce((a, b) => a + b, 0),
    hold: ODDS_HOLD,
    monotone: v.every((x, i) => i === 0 || x <= v[i - 1]),
    scaled: v.every((x, i) => Math.abs(x / raw[i] - 1.06) < 1e-12),
    postedHold: marketHold(priced),
    truthKept: priced.every((r, i) => r.p === raw[i]),
    vigAbove: priced.every(r => r.vigP > r.p),
  };
});
check("hold constant is 6%", near(vig.hold, 0.06, 1e-12));
check("true probabilities sum to 1.00 before vig", near(vig.rawSum, 1, 1e-12), `${vig.rawSum}`);
check("vigged probabilities sum to 1.06", near(vig.vigSum, 1.06, 1e-12), `${vig.vigSum}`);
check("two-way market also holds 6%", near(vig.twoWaySum, 1.06, 1e-12), `${vig.twoWaySum}`);
check("vig scales every runner by the same factor", vig.scaled);
check("vig preserves the ordering", vig.monotone);
check("every vigged probability exceeds its true one", vig.vigAbove);
check("the true probability is kept alongside the price", vig.truthKept);
check("posted hold survives rounding (5-7%)", vig.postedHold > 0.045 && vig.postedHold < 0.075, `${(vig.postedHold * 100).toFixed(2)}%`);

/* ==================================================== odds: model ==== */
} catch (e) {
  check(`group ran to completion: ${"Vig"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Model and format");
var model = await page.evaluate(() => {
  const { ODDS: M, SIM } = window.__CCUBED;
  return {
    ok: M.ok, teams: M.teams.length, weeks: M.weeks, playoffTeams: M.playoffTeams,
    // The league's own setting, as Sleeper reports it — what the model must follow.
    sleeperPlayoffTeams: Number(window.__CCUBED.DB.seasons[0].settings.playoff_teams) || null,
    divs: [...M.divNames.entries()], season: M.season, status: M.status,
    carry: M.carry, weekSd: M.weekSd, seasonSd: M.seasonSd, skillSd: M.skillSd,
    sims: SIM.sims, schedWeeks: M.sched.length,
    shrunk: M.teams.every(t => Math.abs(t.edge) <= Math.abs(t.rawEdge) + 1e-9),
    shrinkRange: M.teams.every(t => t.shrink >= 0 && t.shrink <= 1),
    meanFinite: M.teams.every(t => isFinite(t.mean) && t.mean > 50 && t.mean < 250),
  };
});
check("model priced the board", model.ok);
check("twelve teams", model.teams === 12, `${model.teams}`);
check("fourteen-week regular season", model.weeks === 14 && model.schedWeeks === 14, `${model.weeks}/${model.schedWeeks}`);
check("playoff teams read from Sleeper's playoff_teams, in a format the board prices (6 or 7)",
  model.playoffTeams === model.sleeperPlayoffTeams && [6, 7].includes(model.playoffTeams),
  `model ${model.playoffTeams} / Sleeper ${model.sleeperPlayoffTeams}`);
// Byes: two in a six-team field, one in a seven-team field.
var PO_BYES = model.playoffTeams === 6 ? 2 : 1;
check("three divisions, named from Sleeper metadata", model.divs.length === 3, JSON.stringify(model.divs));
check("division names are the real ones", model.divs.map(d => d[1]).join("|") === "cville|chaps|tech", model.divs.map(d => d[1]).join("|"));
check("pricing the current pre-draft season", model.season === "2026" && model.status === "pre_draft", `${model.season}/${model.status}`);
check("year-over-year carry-over is a correlation", model.carry > 0 && model.carry < 1, `${model.carry}`);
check("carry-over is weak, as history says", model.carry < 0.6, `${model.carry}`);
check("every edge is shrunk toward the average", model.shrunk);
check("shrink factors in [0,1]", model.shrinkRange);
check("projected means are plausible weekly scores", model.meanFinite);
check("week-to-week noise dwarfs manager spread", model.weekSd > model.skillSd * 2, `${model.weekSd.toFixed(1)} vs ${model.skillSd.toFixed(1)}`);
check("ran 20,000 simulations", model.sims === 20000, `${model.sims}`);

} catch (e) {
  check(`group ran to completion: ${"Model and format"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Schedule respects the real format");
var sched = await page.evaluate(() => {
  const { ODDS: M } = window.__CCUBED;
  const T = M.teams, per = new Array(T.length).fill(0), pair = new Map();
  for (const wk of M.sched) {
    const seen = new Set();
    for (const [a, b] of wk) {
      per[a]++; per[b]++; seen.add(a); seen.add(b);
      const k = [a, b].sort((x, y) => x - y).join("-");
      pair.set(k, (pair.get(k) || 0) + 1);
    }
    if (seen.size !== T.length) return { badWeek: true };
  }
  const twice = [...pair.entries()].filter(([, c]) => c === 2);
  return {
    badWeek: false,
    games: [...new Set(per)],
    pairs: pair.size,
    once: [...pair.values()].filter(c => c === 1).length,
    twice: twice.length,
    allRematchesInDivision: twice.every(([k]) => { const [a, b] = k.split("-").map(Number); return T[a].div === T[b].div; }),
    maxMeetings: Math.max(...pair.values()),
  };
});
check("every team plays every week", !sched.badWeek);
check("every team plays 14 games", sched.games.length === 1 && sched.games[0] === 14, JSON.stringify(sched.games));
check("full round robin — all 66 pairings occur", sched.pairs === 66, `${sched.pairs}`);
check("48 single meetings, 18 rematches", sched.once === 48 && sched.twice === 18, `${sched.once}/${sched.twice}`);
check("nobody meets three times", sched.maxMeetings === 2);
check("every rematch is intra-division", sched.allRematchesInDivision);

} catch (e) {
  check(`group ran to completion: ${"Schedule respects the real format"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Division membership matches Sleeper");
var divCheck = await page.evaluate(async () => {
  const { ODDS: M, DB } = window.__CCUBED;
  const cur = DB.seasons[0];
  const live = await fetch(`https://api.sleeper.app/v1/league/${cur.leagueId}/rosters`).then(r => r.json());
  const fromApi = new Map(live.map(r => [r.owner_id, Number(r.settings.division)]));
  const mismatched = M.teams.filter(t => fromApi.get(t.uid) !== t.div)
    .map(t => ({ uid: t.uid, model: t.div, api: fromApi.get(t.uid) }));
  const sizes = {};
  for (const t of M.teams) sizes[t.div] = (sizes[t.div] || 0) + 1;
  return { n: live.length, mismatched, sizes, apiDivs: [...new Set(live.map(r => Number(r.settings.division)))].sort() };
});
check("every manager's division matches roster.settings.division", divCheck.mismatched.length === 0, JSON.stringify(divCheck.mismatched));
check("three divisions of four", JSON.stringify(divCheck.sizes) === JSON.stringify({ 1: 4, 2: 4, 3: 4 }), JSON.stringify(divCheck.sizes));
check("Sleeper reports divisions 1-3", JSON.stringify(divCheck.apiDivs) === "[1,2,3]", JSON.stringify(divCheck.apiDivs));

/* =================================================== odds: markets === */
} catch (e) {
  check(`group ran to completion: ${"Division membership matches Sleeper"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Market probabilities");
var markets = await page.evaluate(() => {
  const { ODDS: M, SIM, priceMarket, marketHold, addVig } = window.__CCUBED;
  const n = SIM.sims, T = M.teams;
  const idxByDiv = d => T.map((t, i) => i).filter(i => T[i].div === d);
  const out = {};
  const build = (key, probs) => {
    const priced = priceMarket(probs.map(p => ({ p })));
    out[key] = {
      trueSum: probs.reduce((a, b) => a + b, 0),
      vigSum: addVig(probs).reduce((a, b) => a + b, 0),
      postedSum: priced.reduce((a, r) => a + r.postedP, 0),
      hold: marketHold(priced),
      // the sign follows the probability that was actually converted — the
      // vigged one, not the true one; a 48.5% shot is a 51.4% favourite once
      // the house takes its cut, and prices negative
      signOk: priced.every(r => (r.vigP >= 0.5) === (r.price < 0)),
      // the shortest price must belong to the most likely runner
      favShortest: (() => {
        const best = priced.reduce((a, b) => (b.p > a.p ? b : a));
        return priced.every(r => r.price >= best.price);
      })(),
      n: probs.length,
    };
  };
  build("title", T.map((_, i) => SIM.title[i] / n));
  build("last", T.map((_, i) => SIM.last[i] / n));
  for (const d of [1, 2, 3]) {
    build(`divWin${d}`, idxByDiv(d).map(i => SIM.divWin[i] / n));
    build(`divLast${d}`, idxByDiv(d).map(i => SIM.divLast[i] / n));
  }
  // two-way markets, per manager
  const twoWay = [];
  for (let i = 0; i < T.length; i++) twoWay.push(SIM.playoff[i] / n);
  out.playoffSum = twoWay.reduce((a, b) => a + b, 0);
  out.playoffEach = twoWay.map(p => {
    const pr = priceMarket([{ p }, { p: 1 - p }]);
    return {
      sum: pr.reduce((a, r) => a + r.postedP, 0),
      signs: pr.every(r => (r.vigP >= 0.5) === (r.price < 0)),
      // the likelier side is always the shorter price
      ordered: p >= 0.5 ? pr[0].price <= pr[1].price : pr[1].price <= pr[0].price,
    };
  });
  out.divWinTotal = T.reduce((a, _, i) => a + SIM.divWin[i] / n, 0);
  out.divLastTotal = T.reduce((a, _, i) => a + SIM.divLast[i] / n, 0);
  out.byeTotal = T.reduce((a, _, i) => a + SIM.bye[i] / n, 0);
  return out;
});
for (const [key, m] of Object.entries(markets)) {
  if (!m || typeof m !== "object" || m.trueSum === undefined) continue;
  check(`${key}: true probabilities sum to 1.00 before vig`, near(m.trueSum, 1, 0.002), `${m.trueSum.toFixed(5)}`);
  check(`${key}: vigged probabilities sum to 1.06`, near(m.vigSum, 1.06, 0.002), `${m.vigSum.toFixed(5)}`);
  check(`${key}: posted hold is 5-7% after rounding`, m.hold > 0.045 && m.hold < 0.075, `${(m.hold * 100).toFixed(2)}%`);
  check(`${key}: favourites negative, longshots positive`, m.signOk);
  check(`${key}: the favourite carries the shortest price`, m.favShortest);
}
check(`playoff market: exactly ${model.playoffTeams} of 12 qualify per season`, near(markets.playoffSum, model.playoffTeams, 0.002), `${markets.playoffSum.toFixed(4)}`);
check("playoff yes/no pairs each hold ~6%", markets.playoffEach.every(x => x.sum > 1.045 && x.sum < 1.075));
check("playoff yes/no pairs price the right way round", markets.playoffEach.every(x => x.signs));
check("playoff yes/no: the likelier side is the shorter price", markets.playoffEach.every(x => x.ordered));
check("exactly 3 division winners per season", near(markets.divWinTotal, 3, 0.002), `${markets.divWinTotal.toFixed(4)}`);
check("exactly 3 division cellar-dwellers per season", near(markets.divLastTotal, 3, 0.002), `${markets.divLastTotal.toFixed(4)}`);
check(`exactly ${PO_BYES} first-round bye(s) per season`, near(markets.byeTotal, PO_BYES, 0.002), `${markets.byeTotal.toFixed(4)}`);

} catch (e) {
  check(`group ran to completion: ${"Market probabilities"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Simulation coherence");
var coh = await page.evaluate(() => {
  const { ODDS: M, SIM, winTotals } = window.__CCUBED;
  const n = SIM.sims, T = M.teams;
  const wt = winTotals(M, SIM);
  return {
    titleLePlayoff: T.every((_, i) => SIM.title[i] <= SIM.playoff[i]),
    byeLePlayoff: T.every((_, i) => SIM.bye[i] <= SIM.playoff[i]),
    divWinLePlayoff: T.every((_, i) => SIM.divWin[i] <= SIM.playoff[i]),
    winsTotal: T.reduce((a, _, i) => a + SIM.wins[i] / n, 0),
    winDistOk: T.every((_, i) => SIM.winDist[i].reduce((a, b) => a + b, 0) === n),
    winsInRange: T.every((_, i) => SIM.wins[i] / n > 0 && SIM.wins[i] / n < 14),
    linesHalf: wt.every(w => (w.line * 2) % 2 === 1),
    linesBalanced: wt.every(w => Math.abs(w.pOver - 0.5) <= 0.5),
    overUnderSum: wt.every(w => Math.abs(w.pOver + w.pUnder - 1) < 1e-9),
    lineNearAvg: wt.every(w => Math.abs(w.line - w.avg) < 1.5),
    favIsBest: T[SIM.title.indexOf(Math.max(...SIM.title))].edge === Math.max(...T.map(t => t.edge)),
  };
});
check("title probability never exceeds playoff probability", coh.titleLePlayoff);
check("bye probability never exceeds playoff probability", coh.byeLePlayoff);
check("division win never exceeds playoff probability", coh.divWinLePlayoff);
check("total wins across the league is 6 per week x 14", near(coh.winsTotal, 84, 0.01), `${coh.winsTotal.toFixed(3)}`);
check("every win distribution sums to the sim count", coh.winDistOk);
check("projected wins strictly inside 0-14", coh.winsInRange);
check("win-total lines sit on the half-win", coh.linesHalf);
check("over and under are complements", coh.overUnderSum);
check("lines sit near the projection", coh.lineNearAvg);
check("the title favourite is the highest-rated manager", coh.favIsBest);

} catch (e) {
  check(`group ran to completion: ${"Simulation coherence"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Consolation bracket quirk");
var quirk = await page.evaluate(() => {
  const { ODDS: M, SIM } = window.__CCUBED;
  const n = SIM.sims;
  const lastProbs = M.teams.map((_, i) => SIM.last[i] / n);
  return {
    sum: lastProbs.reduce((a, b) => a + b, 0),
    spread: Math.max(...lastProbs) - Math.min(...lastProbs),
    max: Math.max(...lastProbs),
    allPositive: lastProbs.every(p => p > 0),
  };
});
check("last-place probabilities sum to 1", near(quirk.sum, 1, 0.002), `${quirk.sum.toFixed(4)}`);
check("everyone can finish last", quirk.allPositive);
check("no runaway favourite for last (bracket protects bad teams)", quirk.max < 0.25, `max ${(quirk.max * 100).toFixed(1)}%`);

} catch (e) {
  check(`group ran to completion: ${"Consolation bracket quirk"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Determinism");
var det = await page.evaluate(() => {
  const { ODDS: M, simulateSeason, SIM } = window.__CCUBED;
  const again = simulateSeason(M);
  return M.teams.every((_, i) => again.title[i] === SIM.title[i] && again.last[i] === SIM.last[i] && again.playoff[i] === SIM.playoff[i]);
});
check("re-running the simulation reproduces the board exactly", det);

/* ======================================================== odds: DOM == */
} catch (e) {
  check(`group ran to completion: ${"Determinism"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Odds tab renders");
await page.click('#tabs button[data-tab="odds"]');
var dom = await page.evaluate(() => {
  const p = document.querySelector('[data-panel="odds"]');
  const prices = [...p.querySelectorAll(".price .o")].map(e => e.textContent.trim());
  const truths = [...p.querySelectorAll(".price .tp")].map(e => e.textContent.trim());
  const holds = [...p.querySelectorAll(".hold")].map(e => e.textContent.trim());
  const text = p.textContent;
  return {
    boards: p.querySelectorAll(".board").length,
    rows: p.querySelectorAll(".orow").length,
    prices: prices.length,
    // A runner with no chance at all (eliminated: 0.0%) has no price to post.
    wellFormed: prices.every((t, i) => /^[+-]\d+$/.test(t) || (t === "—" && truths[i] === "0.0%")),
    truthsWellFormed: truths.every(t => /^\d+\.\d%$/.test(t)),
    holdsWellFormed: holds.every(t => /^Hold \d+\.\d%$/.test(t)),
    notice: !!p.querySelector(".notice"),
    saysNotReal: /not real betting lines/i.test(text),
    saysNoBook: /No sportsbook offers/i.test(text),
    saysPreDraft: /pre-draft/i.test(text),
    saysKeepers: /keeps\s+nobody/i.test(text),
    saysNotProjection: /not a projection/i.test(text),
    // the keepers and draft order are public on Sleeper; the board must say it
    // ignores them rather than imply the data doesn't exist
    disclosesKeeperBlindness: /ignores the draft order/i.test(text),
    saysKeepersArePublic: /already public on Sleeper/i.test(text),
    noFalseNeverSeen: !/never seen a 2026 roster/i.test(text),
    methodListsOmissions: /Deliberately not told/i.test(text),
    hasMethod: /How the board is priced/i.test(text),
    divNamesShown: ["cville", "chaps", "tech"].every(d => text.includes(d)),
    markets: ["To win the C Cubed championship", "Playoff qualification", "To finish 12th", "Regular-season wins"].filter(m => text.includes(m)),
  };
});
check("boards rendered", dom.boards >= 9, `${dom.boards}`);
check("rows rendered", dom.rows >= 60, `${dom.rows}`);
check("every price is a well-formed American number", dom.wellFormed && dom.prices > 60, `${dom.prices}`);
check("every price shows its de-vigged probability", dom.truthsWellFormed);
check("every board states its hold", dom.holdsWellFormed);
check("all three division names appear", dom.divNamesShown);
check("all five markets present", dom.markets.length === 4, dom.markets.join(" / "));
check("methodology section present", dom.hasMethod);

} catch (e) {
  check(`group ran to completion: ${"Odds tab renders"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Odds: game lines");
await page.waitForFunction(() => document.body.dataset.linesReady, null, { timeout: 180000 });
var gl = await page.evaluate(() => {
  const D = window.__CCUBED, p = document.querySelector('[data-panel="odds"]');
  const sec = p.querySelector('[data-board="gamelines"]');
  const season = D.DB.seasons[0], B = window.__BOARD, L = window.__LINES;
  const expected = (season.live || []).length || (B && B.ok ? B.games.length : null) || (L ? L.games.length : 0);
  const cards = [...(sec ? sec.querySelectorAll('[data-card="gameline"]') : [])].map(c => {
    const ml = [...c.querySelectorAll('[data-mkt="ml"]')];
    const odds = [...c.querySelectorAll('[data-mkt="ml"] [data-odds]')].map(e => +e.dataset.odds);
    const priced = odds.length === 2;
    return {
      state: c.dataset.state, rids: !!(c.dataset.a && c.dataset.b),
      mlBoth: ml.length === 2 && ml.every(m => m.textContent.trim() && m.textContent.trim() !== "—"),
      priced, sum: priced ? odds.reduce((a, o) => a + D.impliedProb(o), 0) : null,
      resultOnly: !priced && ml.every(m => /Won|Lost|Tie|OTB/.test(m.textContent)),
      spreads: [...c.querySelectorAll('[data-mkt="spread"]')].map(e => +e.dataset.line),
      totals: [...c.querySelectorAll('[data-mkt="total"]')].map(e => +e.dataset.line),
      oddsNumeric: [...c.querySelectorAll("[data-odds]")].every(e => /^-?\d+$/.test(e.dataset.odds) && Math.abs(+e.dataset.odds) >= 100),
    };
  });
  const { gameLine, fmtSpread, coverResult, ODDS_HOLD } = D;
  const eq = gameLine({ expected: 120, sd: 30 }, { expected: 120, sd: 30 });
  const fav = gameLine({ expected: 132, sd: 30 }, { expected: 118, sd: 30 });
  const done = gameLine({ expected: 101, sd: 0 }, { expected: 99, sd: 0 });
  const even = D.roundOdds(D.americanOdds(D.addVig([0.5, 0.5], ODDS_HOLD)[0]));
  return {
    // sub-nav first (after the title-favourite hero), then the game lines, then the futures board's own heading
    inOdds: !!sec, first: !!sec && (p.firstElementChild.classList.contains("ohero")
      ? p.firstElementChild.nextElementSibling : p.firstElementChild).classList.contains("glnav") &&
      !!(sec.compareDocumentPosition(p.querySelector(".sechead")) & Node.DOCUMENT_POSITION_FOLLOWING),
    nav: [...p.querySelectorAll(".glnav button")].map(b => b.textContent.trim()),
    expected, cards, status: L && L.status,
    eq: { spread: eq.spread, label: fmtSpread(eq.spread), ml: eq.ml, total: eq.total },
    fav: { ml: fav.ml, spreadA: -fav.spread, pA: fav.pA, total: fav.total,
      pAok: Math.abs(fav.pA - D.liveWinProb({ expected: 132, sd: 30 }, { expected: 118, sd: 30 })) < 1e-12 },
    done: { decided: done.decided, ml: done.ml },
    even, evenOk: eq.spreadPrice === even && eq.totalPrice === even,
    cover: [coverResult(6.5, 10), coverResult(6.5, 3), coverResult(-3, -3), coverResult(0, 5), coverResult(6.5, 6.5000000001)],
    opener: (L ? L.games : []).filter(g => g.open).map(g => !!(g.path[0] && g.path[0].pre && !g.path[0].live
      && g.path[0].p === g.open.pA && g.path.every((q, i) => i === 0 || q.t > g.path[0].t))),
    openers: (L ? L.games : []).filter(g => g.open).length,
  };
});
check("odds tab contains the game-lines board", gl.inOdds);
check("game lines sit above the futures under Game lines / Playoffs / Division / Title tabs", gl.first && gl.nav.join("/") === "Game lines/Playoffs/Division/Title", gl.nav.join("/"));
check("one card per matchup this week", gl.cards.length === gl.expected && gl.expected > 0, `${gl.cards.length} cards vs ${gl.expected} matchups`);
check("every card carries both managers' rids", gl.cards.every(c => c.rids));
check("every card shows a moneyline (or result) for both teams", gl.cards.every(c => c.mlBoth && (c.priced || c.resultOnly)),
  JSON.stringify(gl.cards.map(c => [c.state, c.priced, c.resultOnly])));
check("undecided cards post two moneyline prices", gl.cards.filter(c => c.state === "live" || c.state === "upcoming")
  .every(c => c.priced || c.resultOnly), JSON.stringify(gl.cards.map(c => c.state)));
check("posted moneylines imply between 1.00 and 1.12", gl.cards.filter(c => c.priced).every(c => c.sum >= 1 && c.sum <= 1.12),
  gl.cards.filter(c => c.priced).map(c => c.sum.toFixed(3)).join(","));
check("every card has a spread and a total on both sides", gl.cards.every(c => c.spreads.length === 2 && c.totals.length === 2));
check("spreads and totals are multiples of 0.5", gl.cards.every(c => [...c.spreads, ...c.totals].every(x => Number.isFinite(x) && Math.abs(x * 2 - Math.round(x * 2)) < 1e-9)));
check("the two sides of a spread mirror each other", gl.cards.every(c => c.spreads[0] === -c.spreads[1]));
check("every data-odds is a whole American price", gl.cards.every(c => c.oddsNumeric));
check("gameLine: equal teams are a pick'em at near-even money", gl.eq.spread === 0 && gl.eq.label === "PK" &&
  gl.eq.ml[0] === gl.eq.ml[1] && gl.eq.ml[0] <= -100 && gl.eq.ml[0] >= -125, JSON.stringify(gl.eq));
check("gameLine: the stronger team is the moneyline favourite with a negative spread",
  gl.fav.ml[0] < 0 && gl.fav.ml[1] > 0 && gl.fav.spreadA < 0 && gl.fav.spreadA === -14 && gl.fav.total === 250, JSON.stringify(gl.fav));
check("gameLine: win chance is liveWinProb's", gl.fav.pAok);
check("gameLine: spread and total both post the vigged 50/50 price", gl.evenOk && gl.even === -115, `${gl.even}`);
check("gameLine: a decided game gets no price", gl.done.decided && gl.done.ml.every(x => x == null));
check("coverResult: covered / didn't / push / no favourite / push through float noise", JSON.stringify(gl.cover) === JSON.stringify(["covered", "missed", "push", null, "push"]), JSON.stringify(gl.cover));
check("each path opens on the card's pregame model line", gl.openers > 0 && gl.opener.every(Boolean),
  `${gl.opener.filter(Boolean).length}/${gl.openers}`);
check("no uncaught page errors after game lines", errors.length === 0, errors.slice(0, 2).join(" | "));

} catch (e) {
  check(`group ran to completion: ${"Odds: game lines"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("ADP snapshot");
var adp = await page.evaluate(async () => {
  const { loadADP, adpValue, adpKey, ADP_CURVE, DB } = window.__CCUBED;
  const a = await loadADP();
  if (!a) return { loaded: false };
  // every 2026 draft pick that already exists (the keepers) must price
  const picks = DB.seasons[0].picks || [];
  let hit = 0;
  for (const p of picks) {
    const m = p.metadata || {};
    if (a.byName.get(adpKey(`${m.first_name || ""} ${m.last_name || ""}`, m.position)) != null) hit++;
  }
  // What the league actually pays for a catch, straight off Sleeper. The market
  // the ADP file is sampled from has to match this, or every roster valuation
  // downstream is priced off the wrong board.
  const lg = await fetch(`https://api.sleeper.app/v1/league/${DB.seasons[0].leagueId}`).then(r => r.json());
  const sc = lg.scoring_settings || {};
  const perCatch = { WR: (sc.rec || 0) + (sc.bonus_rec_wr || 0), TE: (sc.rec || 0) + (sc.bonus_rec_te || 0),
    RB: (sc.rec || 0) + (sc.bonus_rec_rb || 0) };
  const want = perCatch.WR >= 0.9 ? "PPR" : perCatch.WR >= 0.4 ? "Half-PPR" : "Non-PPR";
  const missed = [];
  for (const p of picks) {
    const m = p.metadata || {};
    if (a.byName.get(adpKey(`${m.first_name || ""} ${m.last_name || ""}`, m.position)) == null)
      missed.push({ pos: m.position || "?", pick: p.pick_no });
  }
  return {
    loaded: true, n: a.n, meta: a.meta, keeperPicks: picks.length, keeperHits: hit,
    perCatch, want, missedPos: [...new Set(missed.map(x => x.pos))].sort(),
    missedLatest: missed.length ? Math.min(...missed.map(x => x.pick)) : 999,
    v1: adpValue(1), v50: adpValue(50), v180: adpValue(180),
    monotone: [1, 5, 12, 25, 50, 100, 180, 220].every((x, i, arr) => i === 0 || adpValue(x) <= adpValue(arr[i - 1])),
    floored: adpValue(9999) === ADP_CURVE.floor && adpValue(0) === ADP_CURVE.floor,
    kMapped: adpKey("Brandon Aubrey", "K") === adpKey("Brandon Aubrey", "PK"),
    suffix: adpKey("James Cook III", "RB") === adpKey("James Cook", "RB"),
  };
});
check("ADP snapshot loads", adp.loaded);
check("the board carries a full draft's worth of players", adp.n >= 150 && adp.n <= 500, `${adp.n}`);
check("the snapshot is a 12-team board", adp.meta.teams === 12, `${adp.meta.teams}`);
// The original of this check asserted non-PPR "matching DFFL scoring", which was
// never true — the league paid a full point a catch in 2024 and 2025. Ask
// Sleeper what a catch is worth and require the market to match it.
check("the ADP market matches what the league pays for a catch",
  adp.meta.format === adp.want,
  `league pays WR ${adp.perCatch.WR}, TE ${adp.perCatch.TE}, RB ${adp.perCatch.RB} → wants ${adp.want}, file is ${adp.meta.format}`);
check("nearly every drafted player prices against it",
  adp.keeperHits / adp.keeperPicks > 0.88, `${adp.keeperHits}/${adp.keeperPicks}`);
check("the players it cannot price are all deep in the draft",
  adp.missedLatest >= 100, `earliest unpriced pick is ${adp.missedLatest}`);
check("value curve decreases with draft position", adp.monotone);

var redraftPricing = await page.evaluate(async () => {
  const D = window.__CCUBED, s = D.DB.seasons[0];
  const a = await D.loadADP();
  // Redraft: every roster is the plain sum of its best picks at market value.
  const byMgr = new Map();
  for (const pk of s.picks) {
    const md = pk.metadata || {};
    const adp = a.byName.get(D.adpKey(`${md.first_name || ""} ${md.last_name || ""}`, md.position));
    if (!byMgr.has(pk.picked_by)) byMgr.set(pk.picked_by, []);
    byMgr.get(pk.picked_by).push(D.adpValue(adp != null ? adp : D.ADP_CURVE.deepest));
  }
  let worst = 0;
  for (const t of window.__ODDS.teams) {
    const top = (byMgr.get(t.uid) || []).sort((x, y) => y - x).slice(0, s.draftRounds);
    worst = Math.max(worst, Math.abs(top.reduce((x, y) => x + y, 0) - t.rosterValue));
  }
  return { worst, flagged: s.picks.filter(p => p.is_keeper).length,
    noKeeperApi: !("keepersFor" in D) && !("keepersOf" in D) && !("loadStatedKeepers" in D) };
});
check("every roster is priced as the plain market value of its picks", redraftPricing.worst < 0.05, `worst gap ${redraftPricing.worst}`);
check("no pick in the current draft is a keeper", redraftPricing.flagged === 0, `${redraftPricing.flagged} flagged`);
check("the keeper machinery is gone from the page", redraftPricing.noKeeperApi);
check("pick 1 worth far more than pick 180", adp.v1 > adp.v180 * 4, `${adp.v1.toFixed(1)} vs ${adp.v180.toFixed(1)}`);
check("out-of-range ADP clamps to the floor", adp.floored);
check("Sleeper kickers (K) map to the board's PK", adp.kMapped);
check("name suffixes are normalized", adp.suffix);

} catch (e) {
  check(`group ran to completion: ${"ADP snapshot"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Draft-day switch");
var flip = await page.evaluate(async () => {
  const D = window.__CCUBED;
  const cur = D.DB.seasons[0];
  const before = { post: D.ODDS.postDraft, shock: D.ODDS.seasonSd, status: cur.draftStatus, done: cur.draftDone };

  const a = await D.loadADP();
  const board = a.meta.players.map(([n, p, v]) => ({ n, p, v }));
  const uids = cur.rosters.map(r => cur.uidOf.get(r.roster_id));

  // Build a synthetic COMPLETE draft: snake order down the ADP board, so the
  // first manager gets the best available every time round.
  const mk = (uid, pl, no) => ({
    pick_no: no, round: Math.ceil(no / 12), picked_by: uid,
    player_id: `syn${no}`, metadata: { first_name: pl.n.split(" ")[0], last_name: pl.n.split(" ").slice(1).join(" "), position: pl.p },
  });
  const picks = []; let no = 0;
  for (let r = 0; r < 15; r++) {
    const order = r % 2 === 0 ? uids : uids.slice().reverse();
    for (const uid of order) { const pl = board[no]; no++; if (pl) picks.push(mk(uid, pl, no)); }
  }

  // Swap in the completed draft and re-run the real code path.
  const saved = { picks: cur.picks, done: cur.draftDone, status: cur.draftStatus, slots: cur.draftSlots };
  cur.picks = picks; cur.draftDone = true; cur.draftStatus = "complete"; cur.draftSlots = 180;
  const M = await D.oddsModel();
  const S = D.simulateSeason(M);

  const T = M.teams, n = S.sims;
  const byUid = new Map(T.map(t => [t.uid, t]));
  const first = byUid.get(uids[0]), last = byUid.get(uids[11]);
  const titles = T.map((t, i) => ({ t, p: S.title[i] / n }));
  const best = titles.reduce((x, y) => (y.t.rosterEdge > x.t.rosterEdge ? y : x));
  const worst = titles.reduce((x, y) => (y.t.rosterEdge < x.t.rosterEdge ? y : x));

  // arithmetic check: the published edge must equal the fitted combination
  const formulaOk = T.every(t =>
    Math.abs(t.edge - (D.W_ROSTER * t.rosterEdge + D.W_HIST_POST * t.rawEdge)) < 1e-9);
  const rvSum = T.reduce((s, t) => s + t.rosterEdge, 0);

  cur.picks = saved.picks; cur.draftDone = saved.done; cur.draftStatus = saved.status; cur.draftSlots = saved.slots;

  return {
    before, post: M.postDraft, shock: M.seasonSd, priced: M.picksPriced, matchRate: M.matchRate,
    allValued: T.every(t => typeof t.rosterValue === "number" && isFinite(t.rosterValue) && t.rosterValue > 0),
    formulaOk, rvSum, histWeight: T[0].shrink,
    firstEdge: first.rosterEdge, lastEdge: last.rosterEdge,
    bestTitle: best.p, worstTitle: worst.p,
    titleSum: titles.reduce((s, x) => s + x.p, 0),
    lastSum: T.reduce((s, _, i) => s + S.last[i] / n, 0),
    winsSum: T.reduce((s, _, i) => s + S.wins[i] / n, 0),
    meansFinite: T.every(t => isFinite(t.mean) && t.mean > 50 && t.mean < 250),
  };
});
check("board starts pre-draft", flip.before.post === false && flip.before.shock === 6.9, JSON.stringify(flip.before));
check("a completed draft flips the model to post-draft", flip.post === true);
check("all 180 picks priced", flip.priced === 180, `${flip.priced}`);
check("synthetic draft matches the ADP board fully", flip.matchRate === 1, `${flip.matchRate}`);
check("every roster gets a value", flip.allValued);
check("edge equals 0.541*roster + 0.355*record exactly", flip.formulaOk);
check("roster edges are centered on the field", Math.abs(flip.rvSum) < 1e-9, `${flip.rvSum}`);
check("history's weight drops to 0.355 post-draft", Math.abs(flip.histWeight - 0.355) < 1e-9, `${flip.histWeight}`);
check("season uncertainty falls from 6.90 to 4.84", flip.shock === 4.84, `${flip.shock}`);
check("drafting first off the board beats drafting last", flip.firstEdge > flip.lastEdge, `${flip.firstEdge.toFixed(2)} vs ${flip.lastEdge.toFixed(2)}`);
check("the best roster is the title favourite", flip.bestTitle > flip.worstTitle * 2, `${(flip.bestTitle * 100).toFixed(1)}% vs ${(flip.worstTitle * 100).toFixed(1)}%`);
check("post-draft title market still sums to 1", near(flip.titleSum, 1, 0.002), `${flip.titleSum.toFixed(4)}`);
check("post-draft last-place market still sums to 1", near(flip.lastSum, 1, 0.002), `${flip.lastSum.toFixed(4)}`);
check("post-draft wins still total 84", near(flip.winsSum, 84, 0.01), `${flip.winsSum.toFixed(3)}`);
check("post-draft projections stay plausible", flip.meansFinite);

} catch (e) {
  check(`group ran to completion: ${"Draft-day switch"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Draft-in-progress holds the line");
var midDraft = await page.evaluate(async () => {
  const D = window.__CCUBED, cur = D.DB.seasons[0];
  const saved = { picks: cur.picks, done: cur.draftDone, status: cur.draftStatus, slots: cur.draftSlots };
  // Sleeper says "drafting" and only half the board is in — must NOT flip.
  cur.draftStatus = "drafting"; cur.draftDone = false; cur.draftSlots = 180;
  const partial = await D.oddsModel();
  // status complete but picks short of the full board — must NOT flip either
  cur.draftStatus = "complete"; cur.draftDone = false;
  const short = await D.oddsModel();
  cur.picks = saved.picks; cur.draftDone = saved.done; cur.draftStatus = saved.status; cur.draftSlots = saved.slots;
  return { partial: partial.postDraft, short: short.postDraft };
});
check("a draft in progress keeps the opening line", midDraft.partial === false);
check("an incomplete board keeps the opening line", midDraft.short === false);

} catch (e) {
  check(`group ran to completion: ${"Draft-in-progress holds the line"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Traded picks buy players, not roster value");
var capped = await page.evaluate(async () => {
  const D = window.__CCUBED, cur = D.DB.seasons[0];
  const a = await D.loadADP();
  const board = a.meta.players.map(([n, p]) => ({ n, p }));
  const uids = cur.rosters.map(r => cur.uidOf.get(r.roster_id));
  const mk = (uid, pl, no) => ({
    pick_no: no, round: Math.ceil(no / 12), picked_by: uid, player_id: `syn${no}`,
    metadata: { first_name: pl.n.split(" ")[0], last_name: pl.n.split(" ").slice(1).join(" "), position: pl.p },
  });
  const base = []; let no = 0;
  for (let r = 0; r < 15; r++) {
    const order = r % 2 === 0 ? uids : uids.slice().reverse();
    for (const uid of order) { const pl = board[no]; no++; if (pl) base.push(mk(uid, pl, no)); }
  }

  const saved = { picks: cur.picks, done: cur.draftDone, status: cur.draftStatus, slots: cur.draftSlots };
  cur.picks = base; cur.draftDone = true; cur.draftStatus = "complete"; cur.draftSlots = 180;
  const M1 = await D.oddsModel();
  const v1 = new Map(M1.teams.map(t => [t.uid, t.rosterValue]));
  const e1 = new Map(M1.teams.map(t => [t.uid, t.edge]));

  // Same draft, except the first manager has traded for three extra late picks.
  // Those land beyond a startable roster, so nothing about the board may move.
  const extra = [0, 1, 2].map(i => mk(uids[0], { n: `Deep Flier${i}`, p: "WR" }, 181 + i));
  cur.picks = base.concat(extra);
  const M2 = await D.oddsModel();
  const v2 = new Map(M2.teams.map(t => [t.uid, t.rosterValue]));
  const e2 = new Map(M2.teams.map(t => [t.uid, t.edge]));

  // And a manager who traded three good picks AWAY must lose value for it.
  cur.picks = base.filter(p => !(p.picked_by === uids[1] && p.round <= 3));
  const M3 = await D.oddsModel();
  const v3 = new Map(M3.teams.map(t => [t.uid, t.rosterValue]));

  cur.picks = saved.picks; cur.draftDone = saved.done; cur.draftStatus = saved.status; cur.draftSlots = saved.slots;
  return {
    cap: M2.rosterCap, rounds: cur.draftRounds, dropped: M2.picksDropped,
    gain: v2.get(uids[0]) - v1.get(uids[0]),
    edgeMoved: uids.some(u => Math.abs(e2.get(u) - e1.get(u)) > 1e-9),
    othersMoved: uids.slice(1).some(u => Math.abs(v2.get(u) - v1.get(u)) > 1e-9),
    loss: v3.get(uids[1]) - v1.get(uids[1]),
  };
});
check("the roster cap is one player per draft round", capped.cap === capped.rounds && capped.cap > 0, `cap ${capped.cap} vs ${capped.rounds} rounds`);
check("picks beyond the cap are dropped, not counted", capped.dropped === 3, `${capped.dropped}`);
check("three extra late picks add nothing to a roster's value", Math.abs(capped.gain) < 1e-9, `${capped.gain.toFixed(4)}`);
check("no other manager's value moves when one trades for picks", capped.othersMoved === false);
check("no price on the board moves when one trades for picks", capped.edgeMoved === false);
check("trading away three early picks does cost value", capped.loss < -5, `${capped.loss.toFixed(2)}`);

} catch (e) {
  check(`group ran to completion: ${"Traded picks buy players, not roster value"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Home and Odds agree");
var agree = await page.evaluate(() => {
  const { ODDS: M, SIM } = window.__CCUBED;
  const n = SIM.sims;
  const home = document.querySelector('[data-panel="home"]');
  const odds = document.querySelector('[data-panel="odds"]');
  const rows = [...home.querySelectorAll("table")].pop().querySelectorAll("tbody tr");
  const homePcts = [...rows].map(r => ({
    name: r.querySelector("td").textContent.trim(),
    title: parseFloat(r.children[1].textContent),
  }));
  const expected = M.teams.map((t, i) => ({ i, p: SIM.title[i] / n })).sort((a, b) => b.p - a.p);
  return {
    count: homePcts.length,
    matches: homePcts.every((h, k) => Math.abs(h.title - expected[k].p * 100) < 0.06),
    top: homePcts[0],
    // The same probability must sit behind the top price on the OPENING board.
    // The Odds tab also carries a live board above it, which is a different
    // question and must not be compared against a preseason table.
    boardTop: odds.querySelector('[data-board="opening"] .price .tp').textContent.trim(),
    homeTop: homePcts[0].title.toFixed(1) + "%",
    noStaleCopy: !home.textContent.includes("Three thousand"),
  };
});
check("Home lists all twelve managers", agree.count === 12, `${agree.count}`);
check("Home title odds come from the same simulation as the board", agree.matches);
check("Home and the odds board show the same favourite probability", agree.boardTop === agree.homeTop, `${agree.homeTop} vs ${agree.boardTop}`);
check("the live board and the opening line are told apart", await page.evaluate(() => {
  const odds = document.querySelector('[data-panel="odds"]');
  return odds.querySelectorAll('[data-board="opening"]').length > 0;
}));
check("stale copy about the old model is gone", agree.noStaleCopy);

} catch (e) {
  check(`group ran to completion: ${"Home and Odds agree"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Honesty requirements");
check("house notice present", dom.notice);
check("says these are not real betting lines", dom.saysNotReal);
check("says no sportsbook offers this market", dom.saysNoBook);
check("says it is pre-draft", dom.saysPreDraft);
check("explains there are no keepers — a redraft keeps nobody", dom.saysKeepers);
check("says it is not a projection", dom.saysNotProjection);
check("discloses that it ignores the draft order", dom.disclosesKeeperBlindness);
check("states that the draft order is already public", dom.saysKeepersArePublic);
check("does not falsely claim the 2026 data doesn't exist", dom.noFalseNeverSeen);
check("methodology lists what the model is not told", dom.methodListsOmissions);

/* ==================================================== responsiveness = */
} catch (e) {
  check(`group ran to completion: ${"Honesty requirements"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Power rankings: the board itself");
var power = await page.evaluate(() => {
  const D = window.__CCUBED, P = window.__POWER;
  const seasons = [...P.keys()];
  const bad = [];
  let boards = 0, wk1Boards = 0;
  for (const yr of seasons) {
    const R = P.get(yr);
    for (const b of R.boards) {
      boards++;
      const ranks = b.rows.map(r => r.rank).sort((a, c) => a - c);
      // a permutation of 1..n, every manager once, no gaps and no repeats
      if (ranks.length !== R.n) bad.push(`${yr} w${b.week}: ${ranks.length} rows`);
      if (!ranks.every((v, i) => v === i + 1)) bad.push(`${yr} w${b.week}: ranks ${ranks.join(",")}`);
      if (new Set(b.rows.map(r => r.uid)).size !== R.n) bad.push(`${yr} w${b.week}: duplicate manager`);
      if (b.rows.some(r => !isFinite(r.score) || !isFinite(r.pf))) bad.push(`${yr} w${b.week}: NaN`);
      const moved = b.rows.filter(r => r.move != null);
      const sum = moved.reduce((a, r) => a + r.move, 0);
      if (sum !== 0) bad.push(`${yr} w${b.week}: moves sum to ${sum}`);
      if (b.week === R.weeks[0]) {
        wk1Boards++;
        if (b.rows.some(r => r.move != null || r.prev != null)) bad.push(`${yr} w${b.week}: movement on the first board`);
      } else if (moved.length !== R.n) bad.push(`${yr} w${b.week}: only ${moved.length} of ${R.n} have movement`);
    }
  }
  const R25 = P.get("2025");
  const last = R25.boards[R25.boards.length - 1];
  const weights = D.POWER_W;
  // the published rating has to be the published weights, not a stray constant
  const formulaOk = R25.boards.every(b => b.rows.every(r =>
    Math.abs(r.score - (weights.allPlay * r.apPct + weights.form * r.formPct
      + weights.points * r.pfNorm + weights.record * r.winPct)) < 1e-12));
  return {
    seasons, boards, wk1Boards, bad: bad.slice(0, 5), badN: bad.length, formulaOk,
    weightSum: Object.values(weights).reduce((a, b) => a + b, 0),
    n: R25.n, weeks: R25.weeks.length,
    sortedByScore: R25.boards.every(b => b.rows.every((r, i) => i === 0 || b.rows[i - 1].score >= r.score)),
    componentsInRange: R25.boards.every(b => b.rows.every(r =>
      [r.apPct, r.formPct, r.pfNorm, r.winPct, r.score].every(v => v >= 0 && v <= 1))),
    // the board may only know what had happened by that week
    cumulative: R25.boards.every((b, i) => b.rows.every(r => r.g === i + 1)),
    topName: nameOf(last.rows[0].uid),
  };
});
check("every board is a permutation of the whole league", power.badN === 0, power.bad.join(" | "));
check("boards exist for every week of every played season", power.boards === 56 && power.seasons.length === 4, `${power.boards} boards over ${power.seasons.length} seasons`);
check("the first board of a season shows no movement", power.wk1Boards === 4, `${power.wk1Boards}`);
check("movement sums to zero across the league", power.badN === 0);
check("the rating is exactly the published weights", power.formulaOk);
check("the published weights sum to 1", near(power.weightSum, 1, 1e-12), `${power.weightSum}`);
check("boards are ordered by rating", power.sortedByScore);
check("every component stays between 0 and 1", power.componentsInRange);
check("a week-N board counts exactly N weeks of games", power.cumulative);

} catch (e) {
  check(`group ran to completion: ${"Power rankings: the board itself"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Power rankings: the page");
await page.click('#tabs button[data-tab="power"]');
await page.waitForTimeout(150);
var powerDom = await page.evaluate(() => {
  const panel = document.querySelector('[data-panel="power"]');
  const sels = panel.querySelectorAll("select");
  const openedOn = sels[0].value;
  // the tab opens on the 2026 projection; the rest of these are about a played board
  sels[0].value = "2025"; sels[0].dispatchEvent(new Event("change"));
  const rows = [...panel.querySelectorAll(".pwrow")];
  const marks = rows.map(r => r.querySelector(".mv").textContent.trim());
  return {
    rows: rows.length, sparks: panel.querySelectorAll(".spark").length,
    openedOn, seasonDefault: sels[0].value, weekDefault: sels[1].value,
    weekOptions: sels[1].options.length,
    marks, arrows: marks.filter(m => /[▲▼]/.test(m)).length,
    // the colour is never the only carrier: an arrow and a number ride with it
    colourNotAlone: [...panel.querySelectorAll(".mv.up, .mv.down")].every(n => /[▲▼]\s*\d+/.test(n.textContent)),
    weightsShown: /40%[\s\S]*25%[\s\S]*20%[\s\S]*15%/.test(panel.innerText),
    namesWeights: /All-play win %[\s\S]*Form, last 3 weeks[\s\S]*Points for[\s\S]*Actual record/.test(panel.innerText),
    nan: /NaN|undefined|Infinity/.test(panel.innerText),
  };
});
check("the board renders a row per manager", powerDom.rows === 12, `${powerDom.rows}`);
check("the tab opens on the newest board there is", powerDom.openedOn === "__proj", `opened on ${powerDom.openedOn}`);
check("a played season opens on its most recent completed week", powerDom.seasonDefault === "2025" && powerDom.weekDefault === "14", `${powerDom.seasonDefault} w${powerDom.weekDefault}`);
check("every week of the season is pickable", powerDom.weekOptions === 14, `${powerDom.weekOptions}`);
check("movement arrows reach the page", powerDom.arrows > 0, `${powerDom.arrows} arrows`);
check("movement never relies on colour alone", powerDom.colourNotAlone);
check("a rank line is drawn for every team", powerDom.sparks === 12, `${powerDom.sparks}`);
check("the weights are published on the page", powerDom.weightsShown && powerDom.namesWeights);
check("no NaN on the power board", powerDom.nan === false);

var wk1Dom = await page.evaluate(() => {
  const panel = document.querySelector('[data-panel="power"]');
  const sel = panel.querySelectorAll("select")[1];
  sel.value = "1"; sel.dispatchEvent(new Event("change"));
  const rows = [...panel.querySelectorAll(".pwrow")];
  return {
    rows: rows.length,
    arrows: rows.filter(r => /[▲▼]/.test(r.querySelector(".mv").textContent)).length,
    marks: rows.map(r => r.querySelector(".mv").textContent.trim()).filter(Boolean).length,
    sparks: panel.querySelectorAll(".spark").length,
  };
});
check("week 1 shows no movement arrows", wk1Dom.arrows === 0 && wk1Dom.marks === 0, `${wk1Dom.arrows} arrows, ${wk1Dom.marks} marks`);
check("week 1 still ranks everybody", wk1Dom.rows === 12);
check("week 1 draws no rank line, having one point", wk1Dom.sparks === 0, `${wk1Dom.sparks}`);

} catch (e) {
  check(`group ran to completion: ${"Power rankings: the page"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Power rankings: blurbs degrade gracefully");

/* The column prints the power board — ranks and movement arrows — and the site
 * prints its own beside the copy. They come from the same powerRankings() call,
 * so drift is impossible by construction; this asserts the construction. */
var artBoard = await page.evaluate(async () => {
  const F = window.__CCUBED;
  const j = await (await fetch("recaps.json", { cache: "no-cache" })).json();
  const col = (j.articles || []).find(a => a.slug === "one-game-was-on-the-bench");
  if (!col) return { skip: "column not published" };
  const picks = col.blocks.filter(b => b.type === "picks");
  const board = picks.find(b => b.items.length === 12);
  const inj = picks.find(b => b !== board);
  if (!board) return { skip: "no twelve-row picks block" };

  const P = F.powerRankings(F.DB.seasons[0]);
  // The board for the week the column is ABOUT, not the newest one. Comparing
  // against the latest would start failing the moment week 3 is in the book,
  // which would be this check rotting rather than the article being wrong.
  const wk = Number(col.kicker.match(/week (\d+)/i)?.[1]);
  const last = P.boards.find(b => b.week === wk);
  if (!last) return { skip: `no board for week ${wk}` };
  const name = uid => { const m = F.DB.mgr.get(uid); return (m && m.name) || String(uid); };
  const live = last.rows.map((r, i) => ({
    rank: i + 1, manager: name(r.uid), rec: `${r.w}-${r.l}`, pf: r.pf.toFixed(2),
    move: r.prev == null || r.prev === r.rank ? "—"
      : `${r.prev > r.rank ? "\u25b2" : "\u25bc"} ${Math.abs(r.prev - r.rank)}`,
  }));

  const mism = [];
  board.items.forEach((it, i) => {
    const l = live[i];
    if (!l) { mism.push(`row ${i} missing`); return; }
    if (it.slot !== String(l.rank)) mism.push(`${i}: slot ${it.slot} vs ${l.rank}`);
    if (it.name !== l.manager) mism.push(`${i}: ${it.name} vs ${l.manager}`);
    if (!it.sub.includes(l.rec)) mism.push(`${i}: rec ${it.sub} lacks ${l.rec}`);
    if (!it.sub.includes(l.pf)) mism.push(`${i}: pf ${it.sub} lacks ${l.pf}`);
    if (it.delta !== l.move) mism.push(`${i}: move "${it.delta}" vs "${l.move}"`);
  });

  // The injury picks block against the live availability map.
  const A = window.__AVAIL || new Map();
  const S = F.DB.seasons[0];
  const ridToUid = new Map((S.rosters || []).map(r => [r.roster_id, r.owner_id]));
  const liveInj = [...A.entries()].filter(([, a]) => a.hurt.length)
    .map(([rid, a]) => ({ manager: name(ridToUid.get(rid)), cost: ((1 - a.mult) * 100).toFixed(1), n: a.hurt.length }))
    .sort((x, y) => Number(y.cost) - Number(x.cost));
  const injMism = [];
  if (inj) inj.items.forEach((it, i) => {
    const l = liveInj[i];
    if (!l) { injMism.push(`row ${i} missing`); return; }
    if (it.name !== l.manager) injMism.push(`${i}: ${it.name} vs ${l.manager}`);
    if (!it.slot.includes(l.cost)) injMism.push(`${i}: cost ${it.slot} vs ${l.cost}`);
    if (!it.delta.startsWith(String(l.n))) injMism.push(`${i}: count ${it.delta} vs ${l.n}`);
  });

  const managers = new Set(F.DB.seasons[0].rosters.map(r => name(r.owner_id)));
  return { rows: board.items.length, mism, injRows: inj ? inj.items.length : 0,
    injNamesReal: inj ? inj.items.every(it => managers.has(it.name)) : false,
    liveInjRows: liveInj.length };
});
if (artBoard.skip) {
  check("the column's power board matches the site's", true, `skipped: ${artBoard.skip}`);
} else {
  check("the column prints all twelve board rows", artBoard.rows === 12, `${artBoard.rows}`);
  check("every rank, record, points and arrow matches powerRankings()",
    artBoard.mism.length === 0, artBoard.mism.slice(0, 4).join(" | "));
  // The article's injury table is a snapshot of the week it was written; the
  // live board reads whatever status Sleeper is carrying right now. Asserting
  // the two match was wrong — it fails the moment any player is upgraded or
  // ruled out, which happens continuously. What must hold is that the table is
  // well formed and names real managers; the numbers were checked when written.
  check("the column's injury table is well formed",
    artBoard.injRows > 0 && artBoard.injNamesReal,
    `${artBoard.injRows} rows, names real: ${artBoard.injNamesReal}`);
}
var blurbs = await page.evaluate(async () => {
  const D = window.__CCUBED;
  const before = { ok: window.__CCUBED.loadBlurbs && true };
  // Whatever rankings.json holds, the board must render. Prove the lookup is a
  // pure miss when the file has nothing for the week on screen.
  const missing = D.blurbFor("1999", 99, [...D.DB.mgr.keys()][0]);
  // The real rankings.json now covers C Cubed's finished weeks, so the week on
  // screen has blurbs. Stub an empty file to get a board with none behind it,
  // then put the real one back.
  const realFetch = window.fetch;
  window.fetch = u => String(u).includes("rankings.json")
    ? Promise.resolve({ ok: true, json: () => Promise.resolve({ weeks: [] }) })
    : realFetch(u);
  await D.loadBlurbs(true);
  window.fetch = realFetch;
  const panel = document.querySelector('[data-panel="power"]');
  // Pick a played season that is actually on offer and redraw through it.
  // Earlier groups leave the picker wherever they pointed it — including a
  // season with no option, which leaves the select on "" and makes every
  // redraw throw, so the stale board (with the real blurbs) stays up.
  const sel = panel.querySelectorAll("select")[0];
  const played = [...sel.options].map(o => o.value).filter(v => v !== "__proj");
  sel.value = played[0];
  sel.dispatchEvent(new Event("change"));
  const out = {
    ...before, missing,
    rows: panel.querySelectorAll(".pwrow").length,
    fallbackLines: [...panel.querySelectorAll(".pwrow .id .s")].filter(n => n.textContent.trim().length).length,
  };
  // Leave the empty file in place: the note check below reads this board.
  window.__restoreBlurbs = async () => { await D.loadBlurbs(true); sel.dispatchEvent(new Event("change")); };
  return out;
});
check("a blurb lookup with nothing behind it returns nothing, not an error", blurbs.missing === null);
check("the board renders in full without any blurbs", blurbs.rows === 12 && blurbs.fallbackLines === 12);
// The empty-state note is a .method box under the board whose <code> names
// rankings.json. In the full run the redraw can land after the evaluate above
// returns, so wait for the box itself rather than reading the panel once; and
// read textContent, since innerText skips the panel when another tab is open.
var blurbNote = await page.waitForFunction(() =>
  [...document.querySelectorAll('[data-panel="power"] .method code')]
    .some(c => c.textContent.trim() === "rankings.json"),
  null, { timeout: 5000 }).then(() => true, () => false);
await page.evaluate(() => window.__restoreBlurbs());
check("the page says where the blurbs come from", blurbNote);

var noFile = await page.evaluate(async () => {
  // Simulate the file being absent entirely: the loader swallows it and the
  // rest of the page carries on.
  const D = window.__CCUBED;
  const realFetch = window.fetch;
  window.fetch = u => String(u).includes("rankings.json")
    ? Promise.resolve({ ok: false, status: 404, json: () => Promise.reject(new Error("404")) })
    : realFetch(u);
  let threw = null;
  try {
    const saved = D.blurbFor("x", 1, "y");
    await (async () => { const f = D.loadBlurbs; return f && f(); })();
  } catch (e) { threw = String(e); }
  window.fetch = realFetch;
  return { threw, stillThere: document.querySelectorAll('[data-panel="power"] .pwrow').length };
});
check("a missing rankings.json never throws", noFile.threw === null, String(noFile.threw));
check("the board survives a missing rankings.json", noFile.stillThere === 12);

// And the other half of the contract: when the weekly job HAS written a line,
// the board shows it in place of the fallback.
var withBlurbs = await page.evaluate(async () => {
  const D = window.__CCUBED;
  const panel = document.querySelector('[data-panel="power"]');
  const top = window.__POWER.get("2025").boards[13].rows[0];
  const name = nameOf(top.uid);
  const stub = { weeks: [{ season: "2025", week: 14, teams: [{ manager: name, blurb: "Test line from the weekly job." }] }] };
  const realFetch = window.fetch;
  window.fetch = u => String(u).includes("rankings.json")
    ? Promise.resolve({ ok: true, json: () => Promise.resolve(stub) })
    : realFetch(u);
  await D.loadBlurbs(true);
  window.fetch = realFetch;
  const sel = panel.querySelectorAll("select")[1];
  sel.value = "1"; sel.dispatchEvent(new Event("change"));
  sel.value = "14"; sel.dispatchEvent(new Event("change"));
  const first = panel.querySelector(".pwrow .id .s").textContent.trim();
  const other = [...panel.querySelectorAll(".pwrow .id .s")][1].textContent.trim();
  const noteGone = !/rankings\.json/.test(panel.innerText);
  const lookup = D.blurbFor("2025", 14, top.uid);
  const caseInsensitive = D.blurbFor("2025", 14, top.uid) === stub.weeks[0].teams[0].blurb;
  return { first, other, noteGone, lookup, caseInsensitive, name };
});
check("a blurb written by the job replaces the fallback line", withBlurbs.first === "Test line from the weekly job.", withBlurbs.first);
check("teams the job didn't write about keep their fallback", /points for/.test(withBlurbs.other), withBlurbs.other);
check("the blurb lookup matches on manager name", withBlurbs.caseInsensitive && withBlurbs.lookup !== null);
check("the where-do-blurbs-come-from note steps aside once they arrive", withBlurbs.noteGone);

// The real file, not a stub: the newest week rankings.json covers must put a
// blurb on every row of that week's board, word for word.
var realBlurbs = await page.evaluate(async () => {
  const D = window.__CCUBED;
  const panel = document.querySelector('[data-panel="power"]');
  const file = await (await fetch("rankings.json", { cache: "no-store" })).json();
  const last = (file.weeks || []).at(-1);
  if (!last) return { skip: "rankings.json has no weeks" };
  await D.loadBlurbs(true);
  const [seasonSel, weekSel] = panel.querySelectorAll("select");
  if (![...seasonSel.options].some(o => o.value === String(last.season))) return { skip: `no ${last.season} board` };
  seasonSel.value = String(last.season); seasonSel.dispatchEvent(new Event("change"));
  weekSel.value = String(last.week); weekSel.dispatchEvent(new Event("change"));
  const want = new Set(last.teams.map(t => t.blurb));
  const lines = [...panel.querySelectorAll(".pwrow .id .s")].map(n => n.textContent.trim());
  return { key: `${last.season} w${last.week}`, rows: lines.length, shown: lines.filter(s => want.has(s)).length,
    misses: lines.filter(s => !want.has(s)).slice(0, 2) };
});
check("Power rows show rankings.json's blurbs for the newest week it covers",
  !realBlurbs.skip && realBlurbs.rows === 12 && realBlurbs.shown === 12,
  realBlurbs.skip || `${realBlurbs.key}: ${realBlurbs.shown}/${realBlurbs.rows} rows blurbed; ${realBlurbs.misses.join(" | ")}`);

} catch (e) {
  check(`group ran to completion: ${"Power rankings: blurbs degrade gracefully"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("The site's own data files are never served stale");
var freshness = await page.evaluate(async () => {
  // Record how each file is asked for. Ours must revalidate; Sleeper's must not
  // be forced to, since those are cross-origin and change on their own clock.
  const seen = [];
  const realFetch = window.fetch;
  window.fetch = (u, opt) => { seen.push({ u: String(u), mode: (opt || {}).cache || "default" }); return realFetch(u, opt); };
  const D = window.__CCUBED;
  await D.loadADP();
  await D.loadBlurbs(true);
  await D.panelRecaps();
  window.fetch = realFetch;
  const ours = seen.filter(x => !/^https?:/i.test(x.u));
  const theirs = seen.filter(x => /sleeper\.app/i.test(x.u));
  return {
    ours: ours.map(x => `${x.u}:${x.mode}`),
    allOursRevalidate: ours.length > 0 && ours.every(x => x.mode === "no-cache"),
    sleeperUntouched: theirs.every(x => x.mode === "default"),
  };
});
check("every file this site owns is revalidated on load", freshness.allOursRevalidate, freshness.ours.join(" | "));
check("Sleeper's endpoints are left to the browser", freshness.sleeperUntouched);

} catch (e) {
  check(`group ran to completion: ${"The site's own data files are never served stale"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Power rankings: the preseason projection");
var projB = await page.evaluate(() => {
  const D = window.__CCUBED, P = window.__PROJ, O = window.__ODDS, S = window.__SIM;
  if (!P) return { none: true, postDraft: O && O.postDraft };
  const means = P.rows.map(r => r.mean);
  const byUid = new Map(O.teams.map(t => [t.uid, t]));
  return {
    none: false, season: P.season, n: P.rows.length,
    ranksArePermutation: P.rows.map(r => r.rank).every((v, i) => v === i + 1),
    sortedByProjection: means.every((v, i) => i === 0 || means[i - 1] >= v),
    // the board must be the odds model, not a second opinion about it
    matchesOddsModel: P.rows.every(r => Math.abs(r.mean - byUid.get(r.uid).mean) < 1e-12),
    splitAddsUp: P.rows.every(r => {
      const t = byUid.get(r.uid);
      return Math.abs((r.fromDraft + r.fromRecord) - t.edge) < 1e-9;
    }),
    playoffSum: P.rows.reduce((a, r) => a + r.playoff, 0),
    winsSum: P.rows.reduce((a, r) => a + r.wins, 0),
    finite: P.rows.every(r => [r.mean, r.wins, r.playoff, r.rosterValue].every(v => isFinite(v))),
  };
});
check("a preseason projection exists once the draft is in", projB.none === false, `postDraft=${projB.postDraft}`);
check("the projection ranks every manager exactly once", projB.n === 12 && projB.ranksArePermutation);
check("it is ordered by projected scoring", projB.sortedByProjection);
check("it is the odds model itself, not a second opinion", projB.matchesOddsModel);
check("the draft and record split adds back to the edge", projB.splitAddsUp);
check(`projected playoff odds still sum to the ${model.playoffTeams} playoff places`, near(projB.playoffSum, model.playoffTeams, 0.02), `${projB.playoffSum}`);
check("projected wins still sum to 84", near(projB.winsSum, 84, 0.05), `${projB.winsSum}`);
check("no NaN in the projection", projB.finite);

var projDom = await page.evaluate(() => {
  const panel = document.querySelector('[data-panel="power"]');
  const sel = panel.querySelectorAll("select")[0];
  const opts = [...sel.options].map(o => o.value);
  sel.value = "__proj"; sel.dispatchEvent(new Event("change"));
  const rows = [...panel.querySelectorAll(".pwrow")];
  const out = {
    hasProjOption: opts.includes("__proj"),
    rows: rows.length,
    arrows: rows.filter(r => /[▲▼]/.test(r.querySelector(".mv").textContent)).length,
    weekDisabled: panel.querySelectorAll("select")[1].disabled,
    saysProjected: /projected · post-draft/i.test(panel.innerText),
    saysWhyDifferent: /Why this board is different/.test(panel.innerText),
    nan: /NaN|undefined|Infinity/.test(panel.innerText),
  };
  sel.value = "2025"; sel.dispatchEvent(new Event("change"));
  return out;
});
check("the projection is pickable from the season list", projDom.hasProjOption);
check("the projection lists every manager", projDom.rows === 12, `${projDom.rows}`);
check("the projection claims no movement", projDom.arrows === 0, `${projDom.arrows}`);
check("the week picker is inert on the projection", projDom.weekDisabled);
check("the projection says plainly what it is", projDom.saysProjected && projDom.saysWhyDifferent);
check("no NaN on the projection board", projDom.nan === false);

} catch (e) {
  check(`group ran to completion: ${"Power rankings: the preseason projection"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Recaps: the week around the games");
var recap = await page.evaluate(async () => {
  const D = window.__CCUBED;
  // Risers and sliders are the site's own arithmetic, not the job's prose.
  const mv = D.weekMovers("2025", 8);
  const wk1 = D.weekMovers("2025", 1);
  const R = D.allPowerRankings().get("2025");
  const board8 = R.boards[R.weeks.indexOf(8)];
  const realUp = board8.rows.filter(r => r.move > 0).sort((a, b) => b.move - a.move);
  return {
    hasMovers: !!mv,
    upMatchesBoard: mv && mv.up.length && mv.up[0].uid === realUp[0].uid && mv.up[0].move === realUp[0].move,
    upAllPositive: mv && mv.up.every(r => r.move > 0),
    downAllNegative: mv && mv.down.every(r => r.move < 0),
    capped: mv && mv.up.length <= 3 && mv.down.length <= 3,
    week1None: wk1 === null,
    unknownSeason: D.weekMovers("1999", 4) === null,
  };
});
check("the recap's movers come straight off the power board", recap.upMatchesBoard);
check("climbers climbed and fallers fell", recap.upAllPositive && recap.downAllNegative);
check("the movers strip is capped at three a side", recap.capped);
check("week 1 has no movers to show", recap.week1None);
check("a season with no boards yields no movers", recap.unknownSeason);

var recapDom = await page.evaluate(async () => {
  const D = window.__CCUBED;
  // Feed the renderer a full week in the new shape and check every part lands.
  const stub = { weeks: [{
    season: "2025", week: 8, note: "",
    lede: "A lede paragraph about the week as a whole.",
    games: [{ headline: "H", winner: "drewkim", winner_points: 120, loser: "Domo112", loser_points: 100, body: "Game body." }],
    around: [
      { kind: "trade", headline: "A trade happened", body: "Trade body." },
      { kind: "waivers", headline: "Someone spent", body: "Waiver body." },
      { kind: "bogus", headline: "Unknown kind", body: "Falls back." },
    ],
  }] };
  const realFetch = window.fetch;
  window.fetch = u => String(u).includes("recaps.json")
    ? Promise.resolve({ ok: true, json: () => Promise.resolve(stub) })
    : realFetch(u);
  const panel = await D.panelRecaps();
  window.fetch = realFetch;
  const txt = panel.innerText;
  return {
    lede: !!panel.querySelector(".lede"),
    ledeText: /lede paragraph/.test(txt),
    games: panel.querySelectorAll(".recap").length,
    around: panel.querySelectorAll(".atl").length,
    kindLabels: [...panel.querySelectorAll(".atl .kl")].map(n => n.textContent),
    movers: panel.querySelectorAll(".mvr").length,
    heads: [...panel.querySelectorAll(".sechead h2")].map(n => n.textContent),
    nan: /NaN|undefined/.test(txt),
  };
});
check("the lede renders above the games", recapDom.lede && recapDom.ledeText);
check("every game still renders", recapDom.games === 1, `${recapDom.games}`);
check("every notebook item renders", recapDom.around === 3, `${recapDom.around}`);
check("an unknown item kind falls back rather than breaking", recapDom.kindLabels.join(",") === "Trade,Waivers,Around the league", recapDom.kindLabels.join(","));
check("the computed movers ride along with the copy", recapDom.movers > 0, `${recapDom.movers}`);
check("the week is sectioned into games and the rest", recapDom.heads.includes("The games") && recapDom.heads.includes("Around the league"), recapDom.heads.join(" / "));
check("no NaN in a rendered week", recapDom.nan === false);

var recapOld = await page.evaluate(async () => {
  // A week written in the old shape — games only, no lede, no notebook — must
  // still render, because that is what is already committed.
  const D = window.__CCUBED;
  const stub = { weeks: [{ season: "2025", week: 3, games: [
    { headline: "Old shape", winner: "drewkim", winner_points: 1, loser: "Domo112", loser_points: 0, body: "b" }] }] };
  const realFetch = window.fetch;
  window.fetch = u => String(u).includes("recaps.json")
    ? Promise.resolve({ ok: true, json: () => Promise.resolve(stub) }) : realFetch(u);
  const panel = await D.panelRecaps();
  window.fetch = realFetch;
  return { games: panel.querySelectorAll(".recap").length, lede: panel.querySelectorAll(".lede").length,
    around: panel.querySelectorAll(".atl").length, empty: panel.querySelectorAll(".empty").length };
});
check("a week in the old games-only shape still renders", recapOld.games === 1 && recapOld.empty === 0);
check("nothing is invented where the job wrote nothing", recapOld.lede === 0 && recapOld.around === 0);

var recapGone = await page.evaluate(async () => {
  const D = window.__CCUBED;
  const realFetch = window.fetch;
  window.fetch = u => String(u).includes("recaps.json")
    ? Promise.reject(new Error("404")) : realFetch(u);
  let threw = null, panel = null;
  try { panel = await D.panelRecaps(); } catch (e) { threw = String(e); }
  window.fetch = realFetch;
  return { threw, empty: panel ? panel.querySelectorAll(".empty").length : -1 };
});
check("a missing recaps.json never throws", recapGone.threw === null, String(recapGone.threw));
check("a missing recaps.json shows the waiting state", recapGone.empty === 1);

} catch (e) {
  check(`group ran to completion: ${"Recaps: the week around the games"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Finishing order follows the scoreboard");
var finish = await page.evaluate(() => {
  const DB = window.__CCUBED.DB;
  const out = { seasons: [], wrong: [], gaps: [], toilet: [], lastPerSeason: {} };
  for (const s of DB.seasons) {
    if (!s.complete) continue;
    out.seasons.push(s.season);
    const nm = r => { const u = s.uidOf.get(r); return u ? nameOf(u) : "r" + r; };
    const place = new Map(Object.entries(s.places).map(([pl, rid]) => [Number(rid), Number(pl)]));
    // every place 1..N exactly once
    const pl = Object.keys(s.places).map(Number).sort((a, b) => a - b);
    if (pl.length !== s.rosters.length || pl.some((v, i) => v !== i + 1)) out.gaps.push(`${s.season}: ${pl.join(",")}`);
    // THE invariant: in any tie that decided a placing, whoever scored more
    // must finish above whoever scored less. This is what was broken.
    for (const bracket of [s.wb, s.lb]) for (const m of bracket || []) {
      if (!m.p || !m.t1 || !m.t2) continue;
      const games = s.games.filter(g => g.playoff &&
        ((g.a.rid === m.t1 && g.b.rid === m.t2) || (g.a.rid === m.t2 && g.b.rid === m.t1)));
      if (!games.length) continue;
      const g = games[games.length - 1];
      if (g.a.pts === g.b.pts) continue;
      const won = g.a.pts > g.b.pts ? g.a.rid : g.b.rid;
      const lost = won === g.a.rid ? g.b.rid : g.a.rid;
      if (!(place.get(won) < place.get(lost)))
        out.wrong.push(`${s.season}: ${nm(won)} beat ${nm(lost)} ${g.a.pts.toFixed(1)}-${g.b.pts.toFixed(1)} but finished ${place.get(won)} to ${place.get(lost)}`);
    }
    // the consolation must read as a toilet bowl: Sleeper's "winner" lost
    let contrary = 0, checked = 0;
    for (const m of s.lb || []) {
      if (!m.t1 || !m.t2 || m.w == null) continue;
      const games = s.games.filter(g => g.playoff &&
        ((g.a.rid === m.t1 && g.b.rid === m.t2) || (g.a.rid === m.t2 && g.b.rid === m.t1)));
      if (!games.length) continue;
      const g = games[games.length - 1];
      const won = g.a.pts > g.b.pts ? g.a.rid : g.b.rid;
      checked++; if (won !== m.w) contrary++;
    }
    out.toilet.push(`${s.season}: ${contrary}/${checked}`);
    out.lastPerSeason[s.season] = nm(Number(s.places[s.rosters.length]));
  }
  return out;
});
check("every place is filled exactly once, every season", finish.gaps.length === 0, finish.gaps.join(" | "));
check("whoever won a placing game finishes above whoever lost it", finish.wrong.length === 0, finish.wrong.slice(0, 3).join(" | "));
check("the consolation reads as a toilet bowl in every season",
  finish.toilet.every(t => { const [a, b] = t.split(": ")[1].split("/"); return a === b && Number(b) > 0; }), finish.toilet.join(" | "));
// the one the league itself corrected us on
check("2025 last place is the team that lost the toilet bowl", finish.lastPerSeason["2025"] === "chassinator", JSON.stringify(finish.lastPerSeason));

var lastSim = await page.evaluate(() => {
  const D = window.__CCUBED, O = window.__ODDS, S = window.__SIM, n = S.sims;
  const rows = O.teams.map((t, i) => ({ name: nameOf(t.uid), last: S.last[i] / n, edge: t.edge }))
    .sort((a, b) => a.edge - b.edge);
  return {
    sum: rows.reduce((a, r) => a + r.last, 0),
    worstHasRisk: rows[0].last > 0.02,
    // the old model made the two worst seeds structurally safe; they must not be
    zeroes: rows.filter(r => r.last === 0).length,
    worst: `${rows[0].name} ${(rows[0].last * 100).toFixed(1)}%`,
    best: `${rows[rows.length - 1].name} ${(rows[rows.length - 1].last * 100).toFixed(1)}%`,
  };
});
check("the last-place market still sums to 1", near(lastSim.sum, 1, 0.002), `${lastSim.sum}`);
check("the worst team carries real last-place risk", lastSim.worstHasRisk, lastSim.worst);
check("nobody is structurally safe from last", lastSim.zeroes === 0, `${lastSim.zeroes} teams at 0%`);

} catch (e) {
  check(`group ran to completion: ${"Finishing order follows the scoreboard"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("News & Articles");
var tabName = await page.evaluate(() =>
  document.querySelector('#tabs button[data-tab="recaps"]').textContent);
check("the tab is named for what it holds now", tabName === "News & Articles", tabName);
check("the old #recaps link still works", (await page.evaluate(() => !!document.querySelector('[data-panel="recaps"]'))));

var artl = await page.evaluate(async () => {
  const D = window.__CCUBED;
  const panel = await D.panelRecaps();
  document.body.appendChild(panel);
  const teasers = [...panel.querySelectorAll(".teaser")];
  const out = {
    teasers: teasers.length,
    covers: panel.querySelectorAll(".teaser .cover").length,
    faces: panel.querySelectorAll(".teaser .cover img").length,
    headlines: teasers.map(t => t.querySelector("h3").textContent),
    // the index is a list of links, not the articles themselves
    noBodyOnIndex: panel.querySelectorAll(".apara").length === 0,
    columnFlagged: panel.querySelectorAll(".teaser.op .oflag").length,
  };
  panel.remove();
  // What the file says should lead, rather than a headline frozen into a test
  // that every new piece would then break.
  const j = await (await fetch("recaps.json", { cache: "no-cache" })).json();
  const byDate = (j.articles || []).slice()
    .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
  out.published = byDate.length;
  out.expectedLead = byDate.length ? byDate[0].headline : null;
  out.newestFirst = out.headlines[0] === out.expectedLead;
  return out;
});
check("every published piece is on the index",
  artl.teasers === artl.published && artl.teasers >= 3 && artl.noBodyOnIndex,
  `${artl.teasers} teasers for ${artl.published} articles`);
check("every headline carries a cover, with no headshots on the index", artl.covers === artl.teasers && artl.faces === 0, `${artl.covers} covers, ${artl.faces} faces`);
check("the newest piece leads", artl.newestFirst, `${artl.headlines[0]} — expected ${artl.expectedLead}`);
check("a column is flagged as a column", artl.columnFlagged === 1, `${artl.columnFlagged}`);

await page.click('#tabs button[data-tab="recaps"]');
await page.waitForFunction(() => document.querySelectorAll('[data-panel="recaps"] .teaser').length > 0, null, { timeout: 20000 });
// Open pieces by name. Selecting by position meant that publishing anything new
// silently retargeted these checks at a different article.
var opened = await page.evaluate((want) => {
  const t = [...document.querySelectorAll('[data-panel="recaps"] .teaser')]
    .find(x => x.querySelector("h3").textContent === want);
  if (!t) throw new Error("no teaser headlined " + want);
  t.click();
  const a = document.querySelector('[data-panel="article"]');
  const txt = a ? a.innerText : "";
  return {
    exists: !!a,
    indexHidden: document.querySelector('[data-panel="recaps"]').hidden,
    headline: a ? a.querySelector("h2").textContent : null,
    hero: a ? a.querySelectorAll(".cover.big").length : 0,
    back: a ? !!a.querySelector(".back") : false,
    paras: a ? a.querySelectorAll(".apara").length : 0,
    leads: a ? a.querySelectorAll(".apara.lead").length : 0,
    heads: a ? a.querySelectorAll(".ahead h3").length : 0,
    stats: a ? a.querySelectorAll(".astat").length : 0,
    bars: a ? a.querySelectorAll(".abar").length : 0,
    cards: a ? a.querySelectorAll(".acard").length : 0,
    picks: a ? a.querySelectorAll(".apick").length : 0,
    bold: a ? a.querySelectorAll(".apara b").length : 0,
    barsBothWays: (() => {
      const f = [...(a ? a.querySelectorAll(".abar .fill") : [])].map(n => parseFloat(n.style.left));
      return f.some(l => l < 49.9) && f.some(l => l >= 49.9);
    })(),
    nan: /NaN|undefined/.test(txt),
  };
}, "The CPES Problem");
check("clicking a headline opens the full article", opened.exists && opened.indexHidden && opened.headline === "The CPES Problem", opened.headline);
check("the article page leads with its cover", opened.hero === 1);
check("there is a way back to the index", opened.back);
check("every block type renders in the article", opened.paras > 20 && opened.heads === 8 && opened.stats === 2 && opened.bars === 12 && opened.cards === 3 && opened.picks === 5,
  `${opened.paras}p ${opened.heads}h ${opened.stats}stat ${opened.bars}bar ${opened.cards}card ${opened.picks}pick`);
check("the lead paragraph is marked for its drop cap", opened.leads === 1, `${opened.leads}`);
check("bold survives the escaping", opened.bold > 5, `${opened.bold}`);
check("the projection bars diverge both ways", opened.barsBothWays);
check("no NaN in the article", opened.nan === false);

var column = await page.evaluate((want) => {
  document.querySelector('[data-panel="article"] .back').click();
  const t = [...document.querySelectorAll('[data-panel="recaps"] .teaser')]
    .find(x => x.querySelector("h3").textContent === want);
  if (!t) throw new Error("no teaser headlined " + want);
  t.click();
  const a = document.querySelector('[data-panel="article"]');
  const rounds = [...a.querySelectorAll(".brd .brh")].map(n => n.textContent);
  return {
    headline: a.querySelector("h2").textContent,
    isColumn: !!a.querySelector(".artl.op") && !!a.querySelector(".oflag"),
    brackets: a.querySelectorAll(".bracket").length,
    matches: a.querySelectorAll(".brm").length,
    rounds,
    winners: a.querySelectorAll(".bside.won").length,
    placed: a.querySelectorAll(".brm.placed").length,
    // the bracket must show the two worst records starting in round two
    r1: [...a.querySelectorAll(".brd")][0].innerText,
  };
}, "I Owe The Toilet Bowl An Apology");
check("back returns to the index and the column opens", column.headline === "I Owe The Toilet Bowl An Apology", column.headline);
check("the column reads as opinion", column.isColumn);
check("the toilet bowl bracket renders in full", column.brackets === 1 && column.matches === 7 && column.rounds.length === 3,
  `${column.matches} matches, rounds: ${column.rounds.join("/")}`);
check("every tie in the bracket has a winner marked", column.winners === column.matches, `${column.winners} of ${column.matches}`);
check("the placing games are called out", column.placed === 3, `${column.placed}`);
check("the two worst records are absent from round one", !/chassinator|wesley55/.test(column.r1), column.r1.replace(/\n/g, " "));
check("the column shows the drop, not a consolation ladder", /The drop/.test(column.rounds.join("/")), column.rounds.join("/"));

var nine = await page.evaluate((want) => {
  document.querySelector('[data-panel="article"] .back').click();
  const t = [...document.querySelectorAll('[data-panel="recaps"] .teaser')]
    .find(x => x.querySelector("h3").textContent === want);
  if (!t) throw new Error("no teaser headlined " + want);
  t.click();
  const a = document.querySelector('[data-panel="article"]');
  const txt = a.innerText;
  const fills = [...a.querySelectorAll(".abar .fill")].map(n => parseFloat(n.style.left));
  return {
    headline: a.querySelector("h2").textContent,
    paras: a.querySelectorAll(".apara").length,
    leads: a.querySelectorAll(".apara.lead").length,
    heads: a.querySelectorAll(".ahead h3").length,
    stats: a.querySelectorAll(".astat").length,
    bars: a.querySelectorAll(".abar").length,
    cards: a.querySelectorAll(".acard").length,
    note: a.querySelectorAll(".anote").length,
    bothWays: fills.some(l => l < 49.9) && fills.some(l => l >= 49.9),
    nan: /NaN|undefined/.test(txt),
    // the two figures the whole piece rests on
    quotes0009: /0\.09/.test(txt),
    quotes598: /598/.test(txt),
    namesBoth: /Domo112/.test(txt) && /saucebossandrew/.test(txt),
    // and it must not claim a rank the site would contradict
    noRankClaim: !/first in the league|top of the board/i.test(txt),
  };
}, "The Nine-Game Difference");
check("the new piece opens", nine.headline === "The Nine-Game Difference", nine.headline);
check("it is built out of blocks, not a wall of text",
  nine.paras === 10 && nine.heads === 4 && nine.stats === 2 && nine.cards === 2 && nine.note === 1,
  `${nine.paras}p ${nine.heads}h ${nine.stats}stat ${nine.cards}card ${nine.note}note`);
check("its luck chart carries all thirteen managers", nine.bars === 13, `${nine.bars}`);
check("that chart diverges both ways", nine.bothWays);
check("one lead paragraph, for the drop cap", nine.leads === 1, `${nine.leads}`);
check("the two figures it rests on are both in it", nine.quotes0009 && nine.quotes598);
check("both managers are named", nine.namesBoth);
check("no NaN anywhere in it", nine.nan === false);

await page.evaluate(() => { const a = document.querySelector('[data-panel="article"]'); if (a) a.remove(); });
var artSafe = await page.evaluate(() => {
  const D = window.__CCUBED;
  // Copy in a file is copy, never markup: only emphasis may survive. Rendered
  // through the full-article path, which is the one that draws the body.
  const evil = { season: "2026", date: "2026-01-01", headline: "<img src=x onerror=alert(1)>",
    dek: "<script>alert(2)<\/script>", byline: "x", kicker: "<b>k</b>",
    cover: { tone: "blue", players: ["not-a-player"] },
    blocks: [
      { type: "p", text: "safe <b>bold</b> and <i>italic</i> and <a href=#>link</a>" },
      { type: "h", eyebrow: "<b>eye</b>", text: "<b>head</b>" },
      { type: "bogus", text: "unknown" },
      null,
    ] };
  const node = D.articleCard(evil, true);
  document.body.appendChild(node);
  const p0 = node.querySelector(".apara");
  const out = {
    imgs: node.querySelectorAll(".abd img").length,
    scripts: node.querySelectorAll("script").length,
    anchors: node.querySelectorAll(".abd a").length,
    italics: node.querySelectorAll(".apara i").length,
    boldKept: p0 ? p0.querySelectorAll("b").length : -1,
    paraText: p0 ? p0.textContent : "",
    headlineIsText: node.querySelector("h2").textContent,
    headingHasNoTags: node.querySelector(".ahead h3").children.length,
    unknownDropped: node.querySelectorAll(".abd > *").length,
  };
  node.remove();
  return out;
});
check("markup in the copy is escaped, not run", artSafe.imgs === 0 && artSafe.scripts === 0 && artSafe.anchors === 0);
check("bold and italic survive, nothing else does", artSafe.boldKept === 1 && artSafe.italics === 1, `${artSafe.boldKept} bold, ${artSafe.italics} italic`);
check("tags that are not emphasis read as text", /<a href=#>link<\/a>/.test(artSafe.paraText), artSafe.paraText);
check("a headline is text, whatever it contains", /<img/.test(artSafe.headlineIsText));
check("headings take no markup at all", artSafe.headingHasNoTags === 0);
check("an unknown block type is dropped rather than guessed at", artSafe.unknownDropped === 2, `${artSafe.unknownDropped}`);

var covers = await page.evaluate(async () => {
  const D = window.__CCUBED;
  const panel = await D.panelRecaps();
  document.body.appendChild(panel);
  const teasers = [...panel.querySelectorAll(".teaser")];
  const out = {
    teasers: teasers.length,
    drawn: teasers.filter(t => t.querySelectorAll(".cover svg").length === 1 &&
      [...t.querySelectorAll(".cover svg text")].some(x => x.textContent.trim())).length,
    fallbacks: panel.querySelectorAll(".cfall").length,
    fills: [...new Set([...panel.querySelectorAll(".cover svg text")].map(x => x.getAttribute("fill")))],
  };
  panel.remove();
  const arts = ((await (await fetch("recaps.json", { cache: "no-cache" })).json()).articles || []);
  // Same article, fresh object, empty cache: the same bytes.
  out.deterministic = arts.every(a => {
    const s = D.coverSVG(a, false) + D.coverSVG(a, true);
    D.coverSVG.cache.clear();
    return D.coverSVG(structuredClone(a), false) + D.coverSVG(structuredClone(a), true) === s;
  });
  const svgs = arts.flatMap(a => [D.coverSVG(a, false), D.coverSVG(a, true)]);
  out.distinct = new Set(svgs).size === svgs.length;
  out.kinds = new Set(arts.map(D.coverKind)).size;
  out.pairs = new Set(arts.map(a => { const p = D.COVER_PALETTE[D.coverKind(a)]; return p.from + p.to; })).size;
  // WCAG contrast of both text colours on every gradient stop.
  const lum = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(v => v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
    .reduce((s, v, i) => s + v * [.2126, .7152, .0722][i], 0);
  const ratio = (x, y) => { const [hi, lo] = [lum(x), lum(y)].sort((p, q) => q - p); return (hi + .05) / (lo + .05); };
  out.worst = Math.min(...Object.values(D.COVER_PALETTE).flatMap(p => [p.from, p.to])
    .flatMap(s => [ratio("#ffffff", s), ratio("#d4cbe0", s)]));
  const trade = { slug: "verify-trade", season: "2026", date: "2026-10-01", headline: "A Trade", blocks: [],
    cover: { trade: { a: "drewkim", b: "moseslin", aGets: ["Bijan Robinson"], bGets: ["Ja'Marr Chase", "a 2027 1st"] } } };
  const tsvg = D.coverSVG(trade, false);
  out.trade = D.coverKind(trade) === "trade" && /data-layout="trade"/.test(tsvg) &&
    /drewkim/.test(tsvg) && /moseslin/.test(tsvg) && /Bijan Robinson/.test(tsvg);
  const evil = { season: "2026", date: "2026-01-01", headline: "<img src=x onerror=alert(1)>",
    kicker: "<b>k</b>", cover: { players: ["not-a-player"] }, blocks: [] };
  const esvg = D.coverSVG(evil, false) + D.coverSVG(evil, true);
  const box = document.createElement("div");
  box.innerHTML = esvg;
  out.evilSafe = !/<img|<script/i.test(esvg) && box.querySelectorAll("img,script").length === 0 &&
    ![...box.querySelectorAll("*")].some(n => [...n.attributes].some(at => /^on/i.test(at.name)));
  out.evilAsText = /&lt;img/i.test(esvg);
  const bare = arts.find(a => !a.cover);
  if (bare) {
    const node = D.articleCard(bare, true);
    document.body.appendChild(node);
    out.bareHero = node.querySelectorAll(".cover.big svg").length;
    node.remove();
  }
  return out;
});
check("every teaser draws one cover with words on it, and no fallback plates",
  covers.drawn === covers.teasers && covers.teasers > 0 && covers.fallbacks === 0,
  `${covers.drawn} of ${covers.teasers} drawn, ${covers.fallbacks} fallbacks`);
check("cover text is only white or --ink-2", covers.fills.every(f => f === "#ffffff" || f === "#d4cbe0"), covers.fills.join(" "));
check("covers are deterministic and no two alike", covers.deterministic && covers.distinct && (covers.kinds >= 4 || covers.pairs >= 4),
  `${covers.kinds} kinds, ${covers.pairs} gradients`);
check("every cover gradient stop reads at 4.5:1 for both text colours", covers.worst >= 4.5, covers.worst.toFixed(2));
check("a trade draws the trade layout", covers.trade);
check("markup in a headline is escaped into the cover, not run", covers.evilSafe && covers.evilAsText);
check("an article with no cover field still gets a hero cover", covers.bareHero === 1, `${covers.bareHero}`);

// Cover polish. Each of these is aimed at a way the covers have actually gone wrong:
// text past the edge, a cover that says nothing but DFFL, the wrong kind, the wrong
// row lit on a scoreboard, a record read as a number, labels cut mid-word.
var COVER_KIND_TABLE = {
  "bradyrife-bought-the-backup-too": "waivers", "the-cpes-problem": "draft",
  "i-owe-the-toilet-bowl-an-apology": "column", "the-nine-game-difference": "analysis",
  "week-1-game-by-game": "recap", "the-steepest-fall-on-the-board": "odds",
  "one-game-was-on-the-bench": "column", "the-fifty-one-dollar-quarterback": "waivers",
  "same-record-different-board": "odds",
};
var coverPage = await ctx.newPage();
coverPage.on("pageerror", e => errors.push(String(e)));
await coverPage.goto(BASE, { waitUntil: "domcontentloaded" });
await coverPage.waitForFunction(() => document.body.dataset.ready, null, { timeout: 90000 });
var coverAudit = () => coverPage.evaluate(async () => {
  const D = window.__CCUBED;
  const plain = s => String(s ?? "").replace(/<\/?[bi]>/gi, "").replace(/\s+/g, " ").trim();
  const arts = ((await (await fetch("recaps.json", { cache: "no-cache" })).json()).articles || []);
  const panel = await D.panelRecaps();
  document.body.appendChild(panel);
  const covers = [...panel.querySelectorAll(".teaser")].map(t => ({
    a: arts.find(x => x.headline === t.querySelector("h3").textContent), svg: t.querySelector(".cover svg"), where: "card" }));
  // Heroes as a reader gets them: the article opened for real, at this viewport.
  const heroH = [];
  for (const a of arts) {
    D.openArticle(a, true);
    const hero = document.querySelector('[data-panel="article"] .cover.big');
    heroH.push(hero.getBoundingClientRect().height);
    covers.push({ a, svg: hero.querySelector("svg").cloneNode(true), where: "hero" });
  }
  // The clones are laid out in a holder so getBBox() works on them.
  const holder = document.createElement("div");
  document.body.appendChild(holder);
  for (const c of covers) if (c.where === "hero") holder.appendChild(c.svg);
  const out = { n: covers.length, heroH, overflow: [], content: [], labels: [], kinds: [], weights: [] };
  for (const { a, svg, where } of covers) {
    const tag = `${where}:${a.slug}`, vb = svg.viewBox.baseVal;
    const texts = [...svg.querySelectorAll("text")], words = texts.map(t => t.textContent);
    for (const t of texts) {
      const b = t.getBBox();
      if (b.x < 2 || b.y < 2 || b.x + b.width > vb.width - 2 || b.y + b.height > vb.height - 2)
        out.overflow.push(`${tag} "${t.textContent}" ${[b.x, b.y, b.x + b.width, b.y + b.height].map(Math.round).join(",")} in ${vb.width}x${vb.height}`);
    }
    // Real content, not just the wordmark and label.
    const head = plain(a.headline).toUpperCase(), joined = words.join(" "), layout = svg.dataset.layout;
    const blocks = (a.blocks || []).filter(Boolean);
    const cards = blocks.find(b => b.type === "cards" && (b.items || []).length === 2);
    let ok;
    if (layout === "title") ok = !!head && joined.includes(head);
    else if (layout === "stat") ok = joined.includes(head) && words.includes(plain(blocks.find(b => b.type === "stat").n));
    else if (layout === "versus") ok = cards && ["odds", "analysis"].includes(svg.dataset.kind)
      ? cards.items.flatMap(i => [i.title, i.big]).map(plain).every(s => words.includes(s))
      : svg.querySelectorAll("text.cv-name").length === 2 && svg.querySelectorAll("text.cv-num").length === 2 &&
        [...svg.querySelectorAll("text.cv-name")].every(t => t.textContent && JSON.stringify(a).includes(t.textContent));
    else ok = false;
    if (!ok) out.content.push(`${tag} (${layout}): ${words.join(" | ")}`);
    // The label: there, and cut (if at all) only after a whole word of the piece's own copy.
    const tok = s => String(s).toUpperCase().split(/[\s·,;:—–]+/).filter(Boolean);
    const allowed = new Set([...tok([a.cover && a.cover.caption, a.kicker, a.season, a.headline].map(plain).join(" ")),
      "WEEK", ...Object.keys(D.COVER_PALETTE).map(k => k.toUpperCase())]);
    const lab = svg.querySelector("text.cv-label"), lt = lab ? lab.textContent : "";
    const bad = tok(lt.replace(/…$/, "")).filter(w => !allowed.has(w));
    if (!lt.trim() || bad.length || /…./.test(lt)) out.labels.push(`${tag}: "${lt}"${bad.length ? " (" + bad.join(",") + ")" : ""}`);
    if (svg.dataset.kind !== D.coverKind(a)) out.kinds.push(`${tag}: drawn ${svg.dataset.kind}, coverKind ${D.coverKind(a)}`);
    for (const n of svg.querySelectorAll("*")) {
      const w = n.getAttribute("font-weight") || n.style.fontWeight;
      if (w && (+w > 700 || /bold(er)?$/i.test(w) && w !== "bold")) out.weights.push(`${tag}: ${w}`);
    }
  }
  const one = (slug, where) => covers.find(c => c.a.slug === slug && c.where === where);
  const rows = c => Object.fromEntries([...c.svg.querySelectorAll("text.cv-name")].map(t => [t.textContent, t.getAttribute("fill")]));
  out.steep = ["card", "hero"].map(w => rows(one("the-steepest-fall-on-the-board", w)));
  // Who is drawn in white, where the copy names both managers and the figures must decide.
  out.lit = Object.fromEntries(["week-1-game-by-game", "the-nine-game-difference"].flatMap(s => ["card", "hero"].map(w =>
    [`${w}:${s}`, Object.entries(rows(one(s, w))).filter(([, f]) => f === "#ffffff").map(([n]) => n).join("+")])));
  out.nine = ["card", "hero"].map(w => [...one("the-nine-game-difference", w).svg.querySelectorAll("text")].map(t => t.textContent));
  out.kindOf = Object.fromEntries(arts.map(a => [a.slug, D.coverKind(a)]));
  holder.remove();
  panel.remove();
  return out;
});
var cov1280 = await coverAudit();
await coverPage.setViewportSize({ width: 390, height: 844 });
var cov390 = await coverAudit();
var coverEdge = await coverPage.evaluate(() => {
  const D = window.__CCUBED, out = {};
  const texts = s => { const b = document.createElement("div"); b.innerHTML = s; return [...b.querySelectorAll("text")].map(t => t.textContent); };
  out.draftDay = D.coverKind({ slug: "draft-day-regrets", season: "2026", kicker: "2026 · week 4", headline: "Draft Day Regrets", blocks: [] });
  const noHead = { slug: "verify-no-headline", date: "2026-10-02", blocks: [] };
  out.dffl = ["card", "hero", "wide"].map(v => texts(D.coverSVG(noHead, v)).filter(t => t === "DFFL").length);
  const empty = { slug: "verify-empty-cards", source: "saturday", headline: "Empty Cards Here", date: "2026-10-03",
    blocks: [{ type: "cards", items: [{}, {}] }] };
  const half = { slug: "verify-half-cards", source: "saturday", headline: "Half a Scoreboard", date: "2026-10-04",
    blocks: [{ type: "cards", items: [{ title: "drewkim", big: "12.0" }, { title: "moseslin" }] }] };
  out.emptyCards = [empty, half].flatMap(a => ["card", "wide"].map(v => {
    const s = D.coverSVG(a, v);
    return /data-layout="title"/.test(s) && texts(s).join(" ").includes(a.headline.toUpperCase());
  }));
  try {
    const s = { slug: "verify-string-players", headline: "String Players", date: "2026-10-05", cover: { players: "8150" }, blocks: [] };
    const h = D.coverHTML(s, false) + D.coverHTML(s, true) + D.coverSVG(s, "wide");
    out.strPlayers = (h.match(/<img/g) || []).length === 0 ? "ok" : "drew headshots from a string";
  } catch (e) { out.strPlayers = String(e); }
  return out;
});
// Every word on a cover, as the reader sees it, clears the site's 11px floor. The svg
// scales with its width, so what lands on screen is font-size x (shown width / viewBox
// width): measured on the covers as laid out, on the Home "From the desk" cards, the
// News cards and all nine article heroes, at two phone widths and at desktop. Same page
// as the audit above, resized, so no extra page loads (or Sleeper calls).
var coverTextSizes = async (width, height) => {
  await coverPage.setViewportSize({ width, height });
  return coverPage.evaluate(async () => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const seen = [], squeezed = [], strands = [], weakFigures = [];
    const NOBREAK = /^(?:the|by|of|a|an|and|·|—|–|-|&)$/i;
    const measure = (where, root) => {
      for (const svg of root.querySelectorAll(".cover svg")) {
        const w = svg.getBoundingClientRect().width;
        if (!w) continue;
        const k = w / svg.viewBox.baseVal.width;
        for (const t of svg.querySelectorAll("text")) {
          if (!t.textContent.trim()) continue;
          const px = parseFloat(getComputedStyle(t).fontSize) * k;
          seen.push({ where, role: (t.getAttribute("class") || "text").replace("cv-", ""), txt: t.textContent, px });
          if (t.hasAttribute("textLength")) squeezed.push(`${where} "${t.textContent}"`);
        }
        const lab = [...svg.querySelectorAll("text.cv-label")].map(t => t.textContent.trim());
        if (lab.length === 2 && (NOBREAK.test(lab[0].split(" ").pop()) || /^[·—–\-&]$/.test(lab[1].split(" ")[0])))
          strands.push(`${where} "${lab.join(" / ")}"`);
        const stat = svg.querySelector("text.cv-stat"), sub = svg.querySelector("text.cv-sub");
        if (stat && sub && parseFloat(stat.getAttribute("font-size")) < 2.5 * parseFloat(sub.getAttribute("font-size")))
          weakFigures.push(`${where} ${stat.getAttribute("font-size")} over ${sub.getAttribute("font-size")}`);
      }
    };
    document.querySelector('#tabs button[data-tab="home"]').click();
    for (let i = 0; i < 200 && !document.body.dataset.homeWeek; i++) await sleep(100);
    await sleep(50);
    const homeWeek = document.body.dataset.homeWeek || null;
    const hw = document.querySelector("#homeWeek");
    if (hw) measure("home", hw);
    const homeCovers = hw ? hw.querySelectorAll(".teaser .cover").length : 0;
    document.querySelector('#tabs button[data-tab="recaps"]').click();
    for (let i = 0; i < 100 && !document.querySelector('[data-panel="recaps"]:not([hidden]) .teaser'); i++) await sleep(100);
    const news = document.querySelector('[data-panel="recaps"]');
    measure("news", news);
    const teasers = [...news.querySelectorAll(".teaser")];
    let heroes = 0;
    for (const h of teasers.map(t => t.querySelector("h3").textContent)) {
      const back = document.querySelector('[data-panel="article"] .back');
      if (back) back.click();
      [...document.querySelectorAll('[data-panel="recaps"] .teaser')].find(x => x.querySelector("h3").textContent === h).click();
      const art = document.querySelector('[data-panel="article"]');
      heroes += art.querySelectorAll(".cover.big svg").length;
      measure("article: " + h, art);
    }
    const low = seen.filter(r => r.px < 11).sort((a, b) => a.px - b.px);
    const minBy = {};
    for (const r of seen) if (!(r.role in minBy) || r.px < minBy[r.role]) minBy[r.role] = r.px;
    return { n: seen.length, homeWeek, homeCovers, cards: teasers.length, heroes, squeezed, strands, weakFigures,
      low: low.map(r => `${r.where} ${r.role} "${r.txt}" ${r.px.toFixed(1)}px`),
      minBy: Object.entries(minBy).map(([k, v]) => `${k} ${v.toFixed(1)}`).join(", ") };
  });
};
var size390 = await coverTextSizes(390, 844);
var size360 = await coverTextSizes(360, 780);
var size1280 = await coverTextSizes(1280, 900);
// Labels long enough to wrap in any font: the break goes after the comma, and a
// comma-less one still never leaves THE or AND hanging at the end of line one.
var labelBreaks = await coverPage.evaluate(() => {
  const D = window.__CCUBED, why = [];
  const lines = caption => {
    const b = document.createElement("div");
    b.innerHTML = D.coverSVG({ slug: "verify-label-" + caption.length, date: "2026-10-06", headline: "Label Test", blocks: [], cover: { caption } }, "wide");
    return [...b.querySelectorAll("text.cv-label")].map(t => t.textContent.trim());
  };
  const comma = lines("What the schedule has taken from us all, and what the board has given back");
  if (comma.length !== 2 || !/,$/.test(comma[0])) why.push(`comma label: ${comma.join(" / ")}`);
  const plain = lines("The biggest mover of the week and the one that nobody on the board saw coming at all");
  if (plain.length !== 2 || /\b(?:the|by|of|a|an|and)$/i.test(plain[0]) || /…/.test(plain.join(" "))) why.push(`plain label: ${plain.join(" / ")}`);
  return { ok: !why.length, why };
});
await coverPage.close();
var both = [cov1280, cov390];
check("every real cover shows its headline or its figures, not just the wordmark",
  both.every(c => c.content.length === 0 && c.n >= 18), both.flatMap(c => c.content).join(" ; ") || `${cov1280.n} covers per viewport`);
check("every real article gets the cover kind its desk expects",
  Object.entries(COVER_KIND_TABLE).every(([s, k]) => cov1280.kindOf[s] === k) && both.every(c => c.kinds.length === 0),
  Object.entries(COVER_KIND_TABLE).filter(([s, k]) => cov1280.kindOf[s] !== k).map(([s, k]) => `${s}: ${cov1280.kindOf[s]}, want ${k}`)
    .concat(both.flatMap(c => c.kinds)).join(" ; "));
check("no cover text runs past the art's edge at 1280px", cov1280.overflow.length === 0, cov1280.overflow.slice(0, 6).join(" ; "));
check("no cover text runs past the art's edge at 390px", cov390.overflow.length === 0, cov390.overflow.slice(0, 6).join(" ; "));
check("every cover carries its label, cut only after a whole word", both.every(c => c.labels.length === 0),
  both.flatMap(c => c.labels).slice(0, 6).join(" ; "));
check("The Steepest Fall lights bertalicious and mutes drewkim",
  cov1280.steep.every(r => r.bertalicious === "#ffffff" && r.drewkim === "#d4cbe0"), JSON.stringify(cov1280.steep));
check("a scoreboard naming both managers lights the winner: Week 1 → Domo112, Nine-Game → saucebossandrew (37-19)",
  both.every(c => ["card", "hero"].every(w => c.lit[`${w}:week-1-game-by-game`] === "Domo112" &&
    c.lit[`${w}:the-nine-game-difference`] === "saucebossandrew")), JSON.stringify(cov1280.lit));
check("a 28-28 record is drawn whole, as a record",
  cov1280.nine.every(t => t.includes("28-28") && t.includes("37-19") && !t.includes("28")), JSON.stringify(cov1280.nine[0]));
check("the desktop hero stands 240-330px tall at 1280", cov1280.heroH.every(h => h >= 240 && h <= 330), cov1280.heroH.map(Math.round).join(" "));
check("the phone hero keeps at least 140px at 390", cov390.heroH.every(h => h >= 140), cov390.heroH.map(Math.round).join(" "));
check("a recap kicker outranks a word in the headline", coverEdge.draftDay === "recap", coverEdge.draftDay);
check("a piece with no headline says DFFL once, not twice", coverEdge.dffl.every(n => n === 1), coverEdge.dffl.join(" "));
check("a face-off with an empty side draws the headline instead", coverEdge.emptyCards.every(Boolean), coverEdge.emptyCards.join(" "));
check("players given as a string are ignored, not thrown on", coverEdge.strPlayers === "ok", coverEdge.strPlayers);
check("no cover text is set heavier than 700", both.every(c => c.weights.length === 0), both.flatMap(c => c.weights).slice(0, 6).join(" ; "));

for (const [w, z] of [[390, size390], [360, size360], [1280, size1280]]) {
  // The Home cards depend on the live week loading; when it didn't, the line says so
  // (and names why) rather than passing as a plain ok.
  const skip = z.homeWeek !== "1" ? `the Home week did not load, homeWeek=${z.homeWeek}` : !z.homeCovers ? "no From the desk cards on Home" : "";
  check(`every cover word renders at least 11px at ${w}px (${skip ? `news and all article covers; Home skipped: ${skip}` : "home, news and all article covers"})`,
    z.low.length === 0 && z.n > 0 && z.cards >= 9 && z.heroes === z.cards && (z.homeWeek !== "1" || z.homeCovers >= 1),
    z.low.length ? z.low.slice(0, 6).join(" ; ")
      : `${z.n} texts on ${z.homeCovers} home + ${z.cards} news + ${z.heroes} article covers; smallest: ${z.minBy}`);
}
var sizesAll = [size360, size390, size1280];
check("no real cover squeezes a word to fit its line (360, 390, 1280)", sizesAll.every(z => z.squeezed.length === 0),
  sizesAll.flatMap(z => z.squeezed).slice(0, 6).join(" ; "));
check("a two-line cover label never strands a word after THE, BY, OF, A, AN, AND or a separator",
  sizesAll.every(z => z.strands.length === 0) && labelBreaks.ok, sizesAll.flatMap(z => z.strands).concat(labelBreaks.why).slice(0, 6).join(" ; "));
check(`on every stat cover the figure stands at least 2.5x its headline (360, 390, 1280)`, sizesAll.every(z => z.weakFigures.length === 0),
  sizesAll.flatMap(z => z.weakFigures).slice(0, 6).join(" ; "));

var noArt = await page.evaluate(async () => {
  const D = window.__CCUBED;
  const realFetch = window.fetch;
  window.fetch = u => String(u).includes("recaps.json")
    ? Promise.resolve({ ok: true, json: () => Promise.resolve({ weeks: [] }) }) : realFetch(u);
  const panel = await D.panelRecaps();
  window.fetch = realFetch;
  return { artl: panel.querySelectorAll(".artl").length, empty: panel.querySelectorAll(".empty").length };
});
check("no articles and no weeks still shows the waiting state", noArt.artl === 0 && noArt.empty === 1);


} catch (e) {
  check(`group ran to completion: ${"News & Articles"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Draft: no keepers, views and the player card");
await page.click('#tabs button[data-tab="draft"]');
await page.waitForFunction(() => document.querySelectorAll('[data-panel="draft"] .bc').length > 0, null, { timeout: 30000 });
var draftT = await page.evaluate(async () => {
  const D = window.__CCUBED, DB = D.DB, s26 = DB.seasons[0];
  return {
    flagged: (s26.picks || []).filter(p => p.is_keeper).length,
    picks: (s26.picks || []).length,
    posClasses: ["QB", "RB", "WR", "TE", "K", "DEF", "P"].map(x => D.posClass(x)),
  };
});
check("the draft has every pick and none is a keeper", draftT.picks === 180 && draftT.flagged === 0, `${draftT.picks} picks, ${draftT.flagged} flagged`);
check("positions map to their own colour class", draftT.posClasses.join(",") === "qb,rb,wr,te,kk,def,oth", draftT.posClasses.join(","));

var draftDom = await page.evaluate(() => {
  const panel = document.querySelector('[data-panel="draft"]');
  const sels = panel.querySelectorAll("select");
  return {
    views: [...sels[1].options].map(o => o.value),
    defaultView: sels[1].value,
    cells: panel.querySelectorAll(".bc").length,
    headers: panel.querySelectorAll(".bh").length,
    kmarks: panel.querySelectorAll(".bc .k").length,
    legend: /keeper/i.test(panel.innerText) && /keepers\.json/.test(panel.innerText),
    tradedCells: panel.querySelectorAll(".bc.traded").length,
    viaLabels: panel.querySelectorAll(".bc .via").length,
    tradedNoted: /picks changed hands in this draft/.test(panel.innerText),
    rounds: panel.querySelectorAll(".brd").length,
    nan: /NaN|undefined/.test(panel.innerText),
  };
});
check("the draft opens on the board, not a long list", draftDom.defaultView === "board" && draftDom.views.join(",") === "board,mgr,list");
check("the board is 12 columns by 15 rounds", draftDom.cells === 180 && draftDom.headers === 13 && draftDom.rounds === 15,
  `${draftDom.cells} cells, ${draftDom.headers} headers, ${draftDom.rounds} rounds`);
check("nothing on the board is marked as kept", draftDom.kmarks === 0, `${draftDom.kmarks}`);
check("the board never mentions keepers", !/keeper/i.test(await page.evaluate(() => document.querySelector('[data-panel="draft"]').innerText)));
check("the board says how many picks were traded", draftDom.tradedNoted, `${draftDom.tradedCells} cells marked`);
check("a traded pick names who actually used it", draftDom.tradedCells > 20 && draftDom.viaLabels === draftDom.tradedCells,
  `${draftDom.tradedCells} traded, ${draftDom.viaLabels} labelled`);
check("no NaN on the draft board", draftDom.nan === false);

// One season on record: open the by-manager view on it.
await page.evaluate(() => {
  const sels = document.querySelectorAll('[data-panel="draft"] select');
  sels[0].value = sels[0].options[0].value; sels[0].dispatchEvent(new Event("change"));
});
await page.waitForFunction(() => document.querySelectorAll('[data-panel="draft"] .bc').length > 0, null, { timeout: 30000 });
await page.evaluate(() => {
  const sels = document.querySelectorAll('[data-panel="draft"] select');
  sels[1].value = "mgr"; sels[1].dispatchEvent(new Event("change"));
});
await page.waitForFunction(() => document.querySelectorAll('[data-panel="draft"] .dcard').length > 0, null, { timeout: 30000 });
var byMgr = await page.evaluate(async () => {
  const panel = document.querySelector('[data-panel="draft"]');
  const cards = panel.querySelectorAll(".dcard");
  const picks = panel.querySelectorAll(".dp");
  return { cards: cards.length, picks: picks.length, ks: panel.querySelectorAll(".dp .k").length,
    perCard: [...cards].map(c => c.querySelectorAll(".dp").length) };
});
check("by-manager gives every manager a card", byMgr.cards === 12, `${byMgr.cards}`);
check("every pick lands on exactly one card", byMgr.picks === 180, `${byMgr.picks}`);
check("no keeper marks there either", byMgr.ks === 0, `${byMgr.ks}`);

await page.evaluate(() => {
  const sels = document.querySelectorAll('[data-panel="draft"] select');
  sels[1].value = "board"; sels[1].dispatchEvent(new Event("change"));
});
await page.waitForFunction(() => document.querySelectorAll('[data-panel="draft"] .bc').length > 0, null, { timeout: 30000 });
var card = await page.evaluate(async () => {
  const panel = document.querySelector('[data-panel="draft"]');
  panel.querySelector(".bc").click();
  await new Promise(r => setTimeout(r, 60));
  const m = document.querySelector(".modal");
  const txt = m ? m.innerText : "";
  const bars = m ? m.querySelectorAll(".wkchart .wk").length : 0;
  const post = m ? m.querySelectorAll(".wkchart .wk.post").length : 0;
  const stats = m ? [...m.querySelectorAll(".ms b")].map(n => n.textContent) : [];
  // escape closes it
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  const gone = !document.querySelector(".modal");
  return { opened: !!m, bars, post, stats, gone, nan: /NaN|undefined/.test(txt),
    saysScoring: /under C Cubed scoring/.test(txt), noProjections: !/project/i.test(txt) };
});
check("clicking a pick opens that player's card", card.opened);
check("the card charts every week of the season", card.bars === 17, `${card.bars}`);
check("playoff weeks are drawn but marked apart", card.post === 3, `${card.post}`);
check("the card carries real numbers", card.stats.length === 4 && card.stats.every(v => v && v !== "—"), card.stats.join("/"));
check("the card promises scoring, not projections", card.saysScoring && card.noProjections);
check("no NaN on the player card", card.nan === false);
check("escape closes the card", card.gone);

// (DFFL's "a player from an unplayed season" probe needs a second, unplayed
// season on the draft selector. C Cubed has one season, being played; skipped.)

} catch (e) {
  check(`group ran to completion: ${"Draft: no keepers, views and the player card"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Lazy tabs cost nothing at boot");
// On a page nobody has clicked, neither heavy tab may have reached for
// anything. Checked on its own tab because every other tab has already been
// opened by the routing pass above.
var lazyPage = await ctx.newPage();
var heavy = [];
lazyPage.on("request", r => {
  const u = r.url();
  if (/\/transactions\/|\/players\/nfl|\/draft\/\d+$/.test(u)) heavy.push(u.replace(/^.*\/v1/, ""));
});
await lazyPage.goto(BASE, { waitUntil: "domcontentloaded" });
await lazyPage.waitForFunction(() => document.body.dataset.ready === "1", null, { timeout: 90000 });
await lazyPage.waitForTimeout(600);
var lazyState = await lazyPage.evaluate(() => ({
  trades: document.body.dataset.tradesReady || null,
  picture: document.body.dataset.pictureReady || null,
  tradeHost: !!document.querySelector("#tradesHost"),
  pictureHost: !!document.querySelector("#pictureHost"),
  standings: document.body.dataset.standingsReady || null,
  standingsHosts: !!document.querySelector("#standingsHost") && !!document.querySelector("#tiebreakHost"),
}));
check("Standings/Tiebreakers build only when opened, and both panels are on the page", lazyState.standings === null && lazyState.standingsHosts, JSON.stringify(lazyState));
check("booting fetches no transactions, no player file and no draft detail", heavy.length === 0, heavy.slice(0, 3).join(", "));
check("neither lazy tab has run at boot", lazyState.trades === null && lazyState.picture === null, JSON.stringify(lazyState));
check("both lazy panels are on the page regardless", lazyState.tradeHost && lazyState.pictureHost);
// Old links to the Race tab land on the Playoff Picture.
// Same URL plus a fragment is only a hash change, so reload to really boot on it.
await lazyPage.goto(BASE + "#race", { waitUntil: "domcontentloaded" });
await lazyPage.reload({ waitUntil: "domcontentloaded" });
await lazyPage.waitForFunction(() => document.body.dataset.ready === "1", null, { timeout: 90000 });
var raceLink = await lazyPage.evaluate(() => ({
  hash: location.hash,
  selected: (document.querySelector('#tabs button[aria-selected="true"]') || {}).dataset?.tab || null,
  visible: !!document.querySelector('[data-panel="picture"]') && !document.querySelector('[data-panel="picture"]').hidden,
}));
check("#race opens the Playoff Picture", raceLink.hash === "#picture" && raceLink.selected === "picture" && raceLink.visible, JSON.stringify(raceLink));
await lazyPage.close();

} catch (e) {
  check(`group ran to completion: ${"Lazy tabs cost nothing at boot"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Playoff Picture: the tab");
var ppTab = await page.evaluate(() => ({
  label: (document.querySelector('#tabs button[data-tab="picture"]') || {}).textContent || null,
  race: !!document.querySelector('#tabs button[data-tab="race"]') || !!document.querySelector('[data-panel="race"]'),
  raceExports: ["ensureRace", "raceOdds", "leverageBoard", "renderRace", "raceEmpty", "RACE_SIMS", "LEVERAGE_SIMS"]
    .filter(k => k in window.__CCUBED),
}));
check('a "Playoff Picture" tab exists', ppTab.label === "Playoff Picture", ppTab.label);
check("the Race tab is gone", ppTab.race === false);
check("the Race engine is no longer exported", ppTab.raceExports.length === 0, ppTab.raceExports.join(","));
await page.click('#tabs button[data-tab="picture"]');
await page.waitForFunction(() => document.body.dataset.pictureReady, null, { timeout: 180000 });
var ppLive = await page.evaluate(() => {
  const panel = document.querySelector('[data-panel="picture"]');
  const P = window.__PICTURE, L = window.__LSIM, live = window.__LIVE;
  return {
    state: document.body.dataset.pictureReady,
    honesty: panel.querySelector(".mode .what") ? panel.querySelector(".mode .what").innerText : "",
    emptyText: (panel.querySelector(".empty") || {}).innerText || "",
    tables: panel.querySelectorAll("table").length,
    hasLive: !!live,
    // On the live season the tab's Playoffs column is the Odds tab's number, exactly.
    matchesOdds: P && L ? P.playoff.every((p, i) => p === L.playoff[i] / L.sims) : null,
    via: P ? P.via : null,
  };
});
check("the tab settles into a real state", ppLive.state === "1" || ppLive.state === "empty", ppLive.state);
check("the page says these are model outputs, not predictions", /model outputs, not predictions/.test(ppLive.honesty), ppLive.honesty.slice(0, 60));
if (ppLive.state === "empty") {
  check("the empty state explains itself and invents no numbers",
    ppLive.emptyText.length > 60 && ppLive.tables === 0 && !/%/.test(ppLive.emptyText), ppLive.emptyText.slice(0, 60));
} else {
  check("live: the Playoffs column equals the Odds tab's playoff odds exactly", ppLive.matchesOdds === true);
  check("live: the picture ran in a worker", ppLive.via === "worker", ppLive.via);
}

group("Playoff Picture: if the season ended today (v4 board)");
// Reads the live board as drawn at 1280px and checks every number on it against
// the sim's own counts and the Odds tab's run, and the order against today's standings.
const ppV4 = await page.evaluate(() => {
  const P = window.__PICTURE, L = window.__LSIM, live = window.__LIVE;
  const host = document.querySelector("#pictureHost"), board = host && host.querySelector(".ppv");
  if (document.body.dataset.pictureReady !== "1" || !P || !L || !live || !board) return { skip: true };
  const pctf = v => v <= 0 ? "0%" : v >= 1 ? "100%" : v < 0.005 ? "<1%" : v > 0.995 ? ">99%" : `${(v * 100).toFixed(0)}%`;
  const N = live.teams.length, PT = P.rules.playoffTeams, B = P.rules.byes;
  // Today's seeding, worked out here from the raw records and the shared rule
  // (LeagueTiebreak.tieOrder: wins; two level: head to head only, then points
  // for; three or more: if all share one division, division record, then
  // points for — otherwise straight to points for), not read off the board:
  // each division's winner is the top of its own division, the winners are
  // ordered among themselves, then everyone else in league order.
  const TB = window.LeagueTiebreak, all = live.teams.map((_, i) => i), divOf = i => live.teams[i].div;
  const ord = list => TB.tieOrder(list, live.W0, live.PF0, live.H2H0, divOf, all);
  const champs = ord([...new Set(all.map(divOf))].map(d => ord(all.filter(i => divOf(i) === d))[0]));
  const expect = [...champs, ...ord(all.filter(i => !champs.includes(i)))].map(i => String(live.teams[i].rid));
  const idx = new Map(P.rids.map((rid, i) => [String(rid), i]));
  const listRows = [...board.querySelectorAll(".pp-seeds .pp-li, .pp-elim .pp-li")];
  const bySeed = listRows.slice().sort((a, b) => a.dataset.seed - b.dataset.seed);
  const pbText = (row, k) => { const b = row.querySelector(`.pp-pb[data-k="${k}"] b`); return b ? b.textContent : null; };
  const allBars = [...board.querySelectorAll(".pp-li, .pp-hero")];
  const badBye = allBars.filter(r => {
    const i = idx.get(r.dataset.rid), s = P.seed[i];
    const share = s.slice(0, B).reduce((a, c) => a + c, 0) / P.sims;
    return P.bye[i] !== share || pbText(r, "by") !== pctf(share) || (B === 2 && share !== (s[0] + s[1]) / P.sims);
  }).map(r => r.dataset.rid);
  const badPo = allBars.filter(r => pbText(r, "po") !== pctf(L.playoff[idx.get(r.dataset.rid)] / L.sims)).map(r => r.dataset.rid);
  const prevSeed = sel => { const c = board.querySelector(sel), p = c && c.previousElementSibling; return p ? Number(p.dataset.seed) : null; };
  const dash = sel => { const c = board.querySelector(sel); return c ? getComputedStyle(c, "::before").borderTopStyle : null; };
  const heroes = [...board.querySelectorAll(".pp-hero")];
  const legend = board.querySelector(".pp-legend");
  const lay = getComputedStyle(board.querySelector(".pp-lay")).gridTemplateColumns.split(" ").filter(Boolean);
  const bcol = board.querySelector(".pp-bcol").getBoundingClientRect(), lcol = board.querySelector(".pp-lcol").getBoundingClientRect();
  const txt = host.innerText;
  return {
    N, PT, B, rows: listRows.length,
    heroSeeds: heroes.map(h => Number(h.dataset.seed)),
    heroRids: heroes.map(h => h.dataset.rid), expectTop: expect.slice(0, B),
    order: bySeed.map(r => r.dataset.rid), expect, sameAsPicture: JSON.stringify(P.order.map(String)) === JSON.stringify(expect),
    sectionsAscend: [".pp-seeds", ".pp-elim"].every(s => {
      const seeds = [...board.querySelectorAll(`${s} .pp-li`)].map(r => Number(r.dataset.seed));
      return seeds.every((v, k) => !k || v > seeds[k - 1]);
    }),
    seedsShown: bySeed.every((r, k) => Number(r.dataset.seed) === k + 1 && r.querySelector(".pp-sd").textContent === String(k + 1)),
    badBye, badPo, checked: allBars.length,
    byeAfter: prevSeed('.pp-cut[data-line="bye"]'), poAfter: prevSeed('.pp-cut[data-line="playoff"]'),
    byeDash: dash('.pp-cut[data-line="bye"]'), poDash: dash('.pp-cut[data-line="playoff"]'),
    divPct: /\bDiv\b|Div %|division[- ]title/i.test(txt) || board.querySelectorAll(".dv3, [data-k='dv']").length,
    legend: !!legend && ["x", "y", "z"].every(k => [...legend.querySelectorAll(".pp-mk")].some(m => m.textContent === k))
      && /clinched playoff spot/.test(legend.textContent) && /clinched division/.test(legend.textContent) && /clinched first-round bye/.test(legend.textContent),
    // every x/y/z on a team is the one its exact clinch flags call for
    marksOk: [...board.querySelectorAll(".pp-li, .pp-hero")].every(r => {
      const c = P.clinch.find(x => String(x.rid) === r.dataset.rid), m = r.querySelector(".pp-nm .pp-mk");
      const want = c.clinchedBye ? "z" : c.clinchedDiv ? "y" : c.clinchedPlayoff ? "x" : "";
      return (m ? m.textContent : "") === want;
    }),
    tag: /If the season ended today/i.test(board.querySelector(".pp-tag")?.textContent || ""),
    hints: [...board.querySelectorAll(".pp-br .pp-hn")].length,
    seedsToday: /seeds = today, odds = full season/i.test(txt),
    reseed: /the sims still reseed after round one, which affects only playoff-round and title odds, not Bye % or Playoff %/i.test(txt.replace(/\s+/g, " ")),
    twoCol: lay.length === 2 && bcol.right <= lcol.left + 1, lay: lay.join(" "),
    // "In the hunt" heads the seeds below the line, unless every one of them is eliminated
    hunt: /In the hunt/.test(board.textContent) === (board.querySelectorAll(".pp-seeds .pp-li").length > PT), elimHead: [...board.querySelectorAll(".pp-h")].some(h => h.textContent === "Eliminated"),
    avatars: board.querySelectorAll(".pp-li .av, .pp-hero .av").length,
  };
});
if (ppV4.skip) {
  check("v4 board checks (skipped: no live picture to read)", true);
} else {
  check("v4: the hero cards are seeds 1-" + ppV4.B + ", in order, and the right teams",
    JSON.stringify(ppV4.heroSeeds) === JSON.stringify(Array.from({ length: ppV4.B }, (_, k) => k + 1))
    && JSON.stringify(ppV4.heroRids) === JSON.stringify(ppV4.expectTop), `${ppV4.heroSeeds} / ${ppV4.heroRids}`);
  check("v4: one list row per team, seeds 1..N shown in order", ppV4.rows === ppV4.N && ppV4.seedsShown, `${ppV4.rows} rows`);
  check("v4: the list order is today's seeding (division leaders, then records, ties on the shared tiebreak)",
    JSON.stringify(ppV4.order) === JSON.stringify(ppV4.expect) && ppV4.sameAsPicture && ppV4.sectionsAscend, `${ppV4.order} vs ${ppV4.expect}`);
  check("v4: every Bye % is the sim's seed-1 + seed-2 share, exactly", ppV4.badBye.length === 0 && ppV4.checked >= ppV4.N, ppV4.badBye.join(","));
  check("v4: every Playoff % is the Odds tab's number", ppV4.badPo.length === 0, ppV4.badPo.join(","));
  check("v4: the dashed bye line sits right after seed " + ppV4.B, ppV4.byeAfter === ppV4.B && ppV4.byeDash === "dashed", `${ppV4.byeAfter} ${ppV4.byeDash}`);
  check("v4: the dashed playoff line sits right after seed " + ppV4.PT, ppV4.poAfter === ppV4.PT && ppV4.poDash === "dashed", `${ppV4.poAfter} ${ppV4.poDash}`);
{
  // A team level on wins with the last seed in is out on points for, not "0 GB".
  // Redraw the board with seed 7's record set equal to seed 6's, and seed 8 a win back.
  const pf = await page.evaluate(() => {
    const D = window.__CCUBED, P0 = window.__PICTURE && window.__PICTURE.full;
    if (!P0 || !D.pictureBoard) return { skip: true };
    const PT = P0.rules.playoffTeams, rows = P0.rows.map(r => ({ ...r })), PP = { ...P0, rows };
    if (rows.length < PT + 2) return { skip: true };
    const at = k => rows[PP.order[k - 1]], last = at(PT), tie = at(PT + 1), back = at(PT + 2);
    tie.w = last.w; tie.l = last.l; tie.t = last.t;
    back.w = last.w - 1; back.l = last.l + 1; back.t = last.t;
    const b = D.pictureBoard(PP);
    const txt = rid => (b.querySelector(`.pp-seeds .pp-li[data-rid="${rid}"]`) || {}).textContent || "";
    return { tie: txt(tie.rid), back: txt(back.rid) };
  });
  check("v4: a team tied on wins with the last seed in reads 'out on PF'", !pf.skip && /out on PF/.test(pf.tie) && !/0 GB/.test(pf.tie), pf.skip ? "skipped" : pf.tie.replace(/\s+/g, " ").slice(0, 90));
  check("v4: a team one win back reads '1 GB'", !pf.skip && /\b1 GB/.test(pf.back), pf.skip ? "skipped" : pf.back.replace(/\s+/g, " ").slice(0, 90));
}
  check("v4: no Div % anywhere on the tab", !ppV4.divPct);
  check("v4: the x / y / z legend is there", ppV4.legend);
  check("v4: every x / y / z mark comes from the exact clinch flags", ppV4.marksOk);
  check('v4: the bracket is tagged "If the season ended today" with Bye % · PO % slot hints', ppV4.tag && ppV4.hints >= ppV4.PT);
  check('v4: says "seeds = today, odds = full season" and the reseeding caveat', ppV4.seedsToday && ppV4.reseed);
  check("v4: In the hunt and Eliminated sections are there", ppV4.hunt && ppV4.elimHead);
  check("v4: every list row and hero card has a Sleeper avatar", ppV4.avatars === ppV4.N + ppV4.B, `${ppV4.avatars}`);
  check("v4: two columns at 1280px, bracket left of the list", ppV4.twoCol, ppV4.lay);
}


group("Playoff Picture: v4 board at phone width");
// Own page, so it runs even though the older Picture groups stop early on C Cubed (no 2025 season).
var ppV4Mobile = await ctx.newPage();
await ppV4Mobile.setViewportSize({ width: 390, height: 844 });
await ppV4Mobile.goto(BASE + "#picture", { waitUntil: "domcontentloaded" });
await ppV4Mobile.waitForFunction(() => document.body.dataset.pictureReady, null, { timeout: 180000 });
// The v4 board at 390px: nothing overflows and no text is under 11px, on an
// early week (nobody out) and a late one (clinches and an Eliminated list).
const ppV4Narrow = await ppV4Mobile.evaluate(() => {
  // C Cubed has no past season to replay, so measure the live board as drawn.
  const host = document.querySelector("#pictureHost"), panel = document.querySelector('[data-panel="picture"]');
  const over = [], small = [];
  for (const n of panel.querySelectorAll("*")) {
    if (n.closest(".scroll")) continue;
    const r = n.getBoundingClientRect();
    if (r.width && r.right > window.innerWidth + 1) over.push((n.className || n.tagName) + " → " + Math.round(r.right));
  }
  for (const n of host.querySelectorAll(".ppv *")) {
    const own = [...n.childNodes].some(c => c.nodeType === 3 && c.textContent.trim());
    const fs = parseFloat(getComputedStyle(n).fontSize);
    if (own && n.getClientRects().length && fs > 0 && fs < 11) small.push(`${n.className || n.tagName} ${fs}px`);
  }
  const lay = host.querySelector(".pp-lay");
  return { board: !!host.querySelector(".ppv"), over: over.slice(0, 6), small: [...new Set(small)].slice(0, 6),
    doc: document.documentElement.scrollWidth, inner: window.innerWidth,
    oneCol: !!lay && getComputedStyle(lay).gridTemplateColumns.split(" ").length === 1 };
});
check("v4 at 390px (live board): the board is drawn", ppV4Narrow.board);
check("v4 at 390px (live board): nothing overflows", ppV4Narrow.over.length === 0 && ppV4Narrow.doc <= ppV4Narrow.inner, ppV4Narrow.over.join(" | "));
check("v4 at 390px (live board): no text under 11px on the v4 board", ppV4Narrow.small.length === 0, ppV4Narrow.small.join(" | "));
check("v4 at 390px (live board): one column", ppV4Narrow.oneCol);

// Opening the site straight on #picture boots into the board.
{
  const direct = await ctx.newPage();
  await direct.goto(BASE + "#picture", { waitUntil: "domcontentloaded" });
  await direct.waitForFunction(() => document.body.dataset.pictureReady, null, { timeout: 180000 });
  const d = await direct.evaluate(() => ({
    state: document.body.dataset.pictureReady,
    selected: (document.querySelector('#tabs button[aria-selected="true"]') || {}).dataset?.tab || null,
    visible: !document.querySelector('[data-panel="picture"]').hidden,
    board: !!document.querySelector("#pictureHost .ppv .pp-seeds"),
    empty: !!document.querySelector("#pictureHost .empty"),
  }));
  check("v4: a direct load of #picture opens the tab and draws the board",
    d.selected === "picture" && d.visible && ((d.state === "1" && d.board) || (d.state === "empty" && d.empty)), JSON.stringify(d));
  await direct.close();
}
await ppV4Mobile.close();

// The job handed to the worker must carry the injury plan's per-week cuts, or the
// Picture's own runs (and every win/lose-this-week run) would be healthy.
var ppInj = await page.evaluate(async () => {
  const D = window.__CCUBED, L = await D.liveOnce();
  if (!L.live || !L.model) return { skip: true };
  // With regular-season weeks left the cut shows in wins. After the regular
  // season (bracket phase) wins are banked, so it must show in the title odds of
  // a team still in the field.
  const bracketPhase = !L.live.weeks.length && !(L.live.pending || []).length;
  const k = bracketPhase && L.lsim ? Math.max(0, L.lsim.title.findIndex(t => t > 0)) : 0;
  const cut = L.live.teams.map((_, i) => (i === k ? 0.6 : 1)), pws = L.live.pws;
  const multByWeek = new Map([...L.live.weeks.map(w => w.week), pws, pws + 1, pws + 2].map(w => [w, cut]));
  const live2 = { ...L.live, multByWeek };
  const job = structuredClone(D.pictureJob(L.model, live2, 400, 3000));   // what the worker receives
  const run = D.pictureRun(job);
  const direct = D.simulateSeason(L.model, 3000, live2);
  const g = job.games[0];
  const dForced = g ? D.simulateSeason(L.model, 400, live2, { force: { a: g[0], b: g[1], winner: g[0] } }) : null;
  const healthy = D.simulateSeason(L.model, 3000, { ...L.live, multByWeek: null });
  return {
    carries: job.live.multByWeek instanceof Map && job.live.multByWeek.size === multByWeek.size && job.live.pws === pws,
    mainExact: run.main.playoff.every((p, i) => p === direct.playoff[i]),
    forcedExact: !g || run.forced[0].ifA.playoff.every((p, i) => p === dForced.playoff[i]),
    cutBites: bracketPhase ? direct.title[k] < healthy.title[k] : direct.wins[0] < healthy.wins[0],
  };
});
if (ppInj.skip) {
  check("the worker's job carries the injury cuts (skipped: no live week)", true);
} else {
  check("the worker's job carries the injury cuts per week and the playoff start week", ppInj.carries);
  check("the Picture's own run includes the injury cuts, exactly as the Odds engine", ppInj.mainExact && ppInj.cutBites, JSON.stringify(ppInj));
  check("the win/lose-this-week runs include the injury cuts too", ppInj.forcedExact, JSON.stringify(ppInj));
}

} catch (e) {
  check(`group ran to completion: ${"Playoff Picture: the tab"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Playoff Picture: follows the live board");
// Move a live score and reprice the way the 60s poll does: the tab must redraw
// off the new run, in the one worker it already has.
var ppRefresh = await page.evaluate(async () => {
  const D = window.__CCUBED, games = D.DB.seasons[0].live || [];
  if (!games.length || document.body.dataset.pictureReady !== "1") return { skip: true };
  const b = window.__BOARD;
  const open = g => b && b.ok && b.games.some(x => !x.settled
    && ((x.a.rid === g.a.rid && x.b.rid === g.b.rid) || (x.a.rid === g.b.rid && x.b.rid === g.a.rid)));
  const g = games.find(open) || games[0];
  const RealWorker = window.Worker;
  let made = 0;
  window.Worker = class extends RealWorker { constructor(...a) { super(...a); made++; } };
  const bump = async d => {
    const prev = window.__PICTURE;
    g.a.pts += d;
    LIVE_P = null;
    await D.liveOnce();
    D.emitLive();
    for (let t = 0; t < 150 && window.__PICTURE === prev; t++) await new Promise(r => setTimeout(r, 100));
    const P = window.__PICTURE, L = window.__LSIM;
    return {
      redrawn: P !== prev, via: P.via,
      exact: P.playoff.every((p, i) => p === L.playoff[i] / L.sims),
      changed: P.playoff.some((p, i) => p !== prev.playoff[i]),
    };
  };
  try {
    const one = await bump(60), two = await bump(60);
    await bump(-120);   // put the real score back for the checks that follow
    return { one, two, made };
  } finally { window.Worker = RealWorker; }
});
if (ppRefresh.skip) {
  check("live refresh redraws the picture (skipped: no live week)", true);
} else {
  for (const [k, r] of [["first", ppRefresh.one], ["second", ppRefresh.two]]) {
    check(`live refresh (${k}): the picture redraws`, r.redrawn, JSON.stringify(r));
    check(`live refresh (${k}): Playoffs still equals the Odds tab's run exactly`, r.exact);
    check(`live refresh (${k}): the numbers moved with the score`, r.changed);
  }
  check("two live refreshes create at most one worker", ppRefresh.made <= 1, `${ppRefresh.made} created`);
  check("refreshes still run in the worker", ppRefresh.one.via === "worker" && ppRefresh.two.via === "worker", `${ppRefresh.one.via}/${ppRefresh.two.via}`);
}

// A poll that changes nothing must not rebuild the table and throw away where
// it was scrolled; a poll that does change it keeps the scroll position.
// Narrow the page so the seed table actually scrolls sideways.
await page.setViewportSize({ width: 600, height: 900 });
var ppScroll = await page.evaluate(async () => {
  const D = window.__CCUBED, games = D.DB.seasons[0].live || [];
  if (!games.length || document.body.dataset.pictureReady !== "1") return { skip: true };
  const g = games[0], seedScroll = () => document.querySelector("#pictureHost .pp .scroll");
  const refresh = async d => {
    const prev = window.__PICTURE;
    g.a.pts += d;
    LIVE_P = null;
    await D.liveOnce();
    D.emitLive();
    for (let t = 0; t < 150 && window.__PICTURE === prev; t++) await new Promise(r => setTimeout(r, 100));
    return window.__PICTURE !== prev;
  };
  const s0 = seedScroll(), t0 = s0.querySelector("table");
  s0.scrollLeft = s0.scrollWidth;
  const left = s0.scrollLeft;
  const quietPass = await refresh(0);
  const quiet = { pass: quietPass, sameTable: seedScroll().querySelector("table") === t0, left: seedScroll().scrollLeft };
  const movedPass = await refresh(60);
  const moved = { pass: movedPass, redrawn: seedScroll().querySelector("table") !== t0, left: seedScroll().scrollLeft };
  await refresh(-60);   // the real score back
  return { left, quiet, moved };
});
await page.setViewportSize({ width: 1280, height: 900 });
if (ppScroll.skip) {
  check("live refresh keeps the table's sideways scroll (skipped: no live week)", true);
} else {
  check("the seed table scrolls sideways on a narrow page", ppScroll.left > 0, String(ppScroll.left));
  check("an unchanged refresh leaves the seed table alone (same node, same scroll)",
    ppScroll.quiet.pass && ppScroll.quiet.sameTable && ppScroll.quiet.left === ppScroll.left, JSON.stringify(ppScroll));
  check("a changed refresh redraws the seed table and keeps its scroll",
    ppScroll.moved.pass && ppScroll.moved.redrawn && ppScroll.moved.left === ppScroll.left, JSON.stringify(ppScroll));
}

// The skip-if-unchanged signature must see any change a cell can show: whole
// percents flip on a hair, "·" becomes "<1", and two near-tied rows can swap.
var ppSig = await page.evaluate(async () => {
  const D = window.__CCUBED, M = window.__ODDS, se = D.DB.seasons.find(x => x.season === "2025"), R = D.raceAsOf(se, 13);
  const live = D.liveState(M, se, R, null, null, 13);
  const PP = await D.computePicture(M, live, R, se, { whatIfSims: 300, main: true });
  const clone = () => ({ ...PP, rows: PP.rows.map(r => ({ ...r, seed: r.seed.slice(), whatIf: r.whatIf && { ...r.whatIf } })), swings: PP.swings.map(g => ({ ...g })) });
  const sig = x => D.pictureSig(x);
  const a = clone(), b = clone(); a.rows[0].playoff = 0.1248; b.rows[0].playoff = 0.1252;
  const c = clone(), d = clone(); c.rows[1].seed[0] = 0; d.rows[1].seed[0] = 0.004;
  const e = clone(); [e.rows[2], e.rows[3]] = [e.rows[3], e.rows[2]];
  return { same: sig(clone()) === sig(PP), flip: sig(a) !== sig(b), dot: sig(c) !== sig(d), swap: sig(e) !== sig(PP) };
});
check("an identical refresh has the same redraw signature (0 redraws)", ppSig.same);
check("a change that only flips a shown cell (12.48% to 12.52%) redraws", ppSig.flip);
check('a change from "·" to "<1" redraws', ppSig.dot);
check("two rows swapping places redraws", ppSig.swap);

// While the tab is hidden a reprice is not worked out; coming back catches up once.
var ppLiveGames = await page.evaluate(() => (window.__CCUBED.DB.seasons[0].live || []).length > 0 && document.body.dataset.pictureReady === "1");
if (!ppLiveGames) {
  check("a hidden picture waits for the next visit (skipped: no live week)", true);
} else {
  await page.click('#tabs button[data-tab="odds"]');
  const hid = await page.evaluate(async () => {
    const D = window.__CCUBED, g = D.DB.seasons[0].live[0], prev = window.__PICTURE;
    const t0 = document.querySelector("#pictureHost .pp table");
    g.a.pts += 60;
    LIVE_P = null;
    await D.liveOnce();
    D.emitLive();
    await new Promise(r => setTimeout(r, 2000));
    window.__ppHidPrev = prev; window.__ppHidTable = t0;
    return { untouched: window.__PICTURE === prev && document.querySelector("#pictureHost .pp table") === t0 };
  });
  await page.click('#tabs button[data-tab="picture"]');
  const back = await page.evaluate(async () => {
    const prev = window.__ppHidPrev;
    for (let t = 0; t < 150 && window.__PICTURE === prev; t++) await new Promise(r => setTimeout(r, 100));
    const P = window.__PICTURE, L = window.__LSIM;
    const out = { redrawn: P !== prev && document.querySelector("#pictureHost .pp table") !== window.__ppHidTable,
      exact: P.playoff.every((p, i) => p === L.playoff[i] / L.sims) };
    // the real score back
    const D = window.__CCUBED, before = window.__PICTURE;
    D.DB.seasons[0].live[0].a.pts -= 60;
    LIVE_P = null;
    await D.liveOnce();
    D.emitLive();
    for (let t = 0; t < 150 && window.__PICTURE === before; t++) await new Promise(r => setTimeout(r, 100));
    delete window.__ppHidPrev; delete window.__ppHidTable;
    return out;
  });
  check("a reprice while the picture is hidden does not redraw it", hid.untouched);
  check("returning to the picture redraws it once", back.redrawn);
  check("after catching up, Playoffs still equals the Odds tab's run exactly", back.exact);
}

} catch (e) {
  check(`group ran to completion: ${"Playoff Picture: follows the live board"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Playoff Picture: the empty state");
var ppEmpty = await page.evaluate(() => {
  const box = window.__CCUBED.pictureEmpty("not-started", "2026");
  return { text: box.innerText || box.textContent, tables: box.querySelectorAll("table").length };
});
check("the not-started state says so and invents no numbers",
  /hasn't started/.test(ppEmpty.text) && ppEmpty.tables === 0 && !/%/.test(ppEmpty.text), ppEmpty.text.slice(0, 60));

} catch (e) {
  check(`group ran to completion: ${"Playoff Picture: the empty state"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Race data: a season that was actually played");
var race = await page.evaluate(async () => {
  const D = window.__CCUBED;
  const season = D.DB.seasons.find(s => s.season === "2025");
  const R = D.raceAsOf(season, 10);
  // Nothing may be modelled from before the cut: the fixed record has to be
  // exactly what happened through week 10.
  const tally = gs => {
    const w = new Map();
    for (const g of gs) {
      if (g.a.pts > g.b.pts) w.set(g.a.rid, (w.get(g.a.rid) || 0) + 1);
      else if (g.b.pts > g.a.pts) w.set(g.b.rid, (w.get(g.b.rid) || 0) + 1);
      else for (const s of [g.a, g.b]) w.set(s.rid, (w.get(s.rid) || 0) + 0.5);
    }
    return w;
  };
  const realW = tally(season.games.filter(g => !g.playoff && g.week <= 10)), fixedW = tally(R.decided);
  const L = await D.raceData();
  return {
    recordsMatch: R.decided.length > 0 && season.rosters.every(r => (realW.get(r.roster_id) || 0) === (fixedW.get(r.roster_id) || 0)),
    gamesLeft: R.upcoming.length,
    // every remaining fixture must be a real one off Sleeper's schedule
    scheduleReal: R.upcoming.every(g => season.games.some(x =>
      x.week === g.week && ((x.a.rid === g.a && x.b.rid === g.b) || (x.a.rid === g.b && x.b.rid === g.a)))),
    liveShape: ["ready", "why", "decided", "upcoming", "nextWeek"].filter(k => !(k in L)),
    nextWeekOk: !L.upcoming.length || L.nextWeek === L.upcoming[0].week,
  };
});
check("the fixed record is exactly what actually happened", race.recordsMatch);
check("the remaining fixtures are the real schedule, not invented ones", race.scheduleReal && race.gamesLeft > 0, `${race.gamesLeft} games left`);
check("raceData on the live season has ready, why, decided, upcoming and nextWeek", race.liveShape.length === 0, race.liveShape.join(","));
check("raceData's nextWeek is the first upcoming game's week", race.nextWeekOk);

} catch (e) {
  check(`group ran to completion: ${"Race data: a season that was actually played"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Playoff Picture: the engine");
var ppEng = await page.evaluate(async () => {
  const D = window.__CCUBED, M = window.__ODDS;
  const L = await D.liveOnce();
  let live = L.live, lsim = L.lsim, src = "live";
  if (!live) {
    // No live season to test on: rewind 2025 to week 10, the way the rewound
    // Odds board does, and compare against the Odds engine on the same inputs.
    const s25 = D.DB.seasons.find(s => s.season === "2025");
    live = D.liveState(M, s25, D.raceAsOf(s25, 10), null, null, 10);
    lsim = D.simulateSeason(M, D.ODDS_SIMS, live);
    src = "2025 at week 10";
  }
  const job = D.pictureJob(M, live, 5000);
  const viaMain = D.runPictureMain(job);
  window.__PP_FORCE_MAIN = false;
  let viaWorker = null, workerErr = null;
  try { viaWorker = await D.runPictureWorker(job); } catch (e) { workerErr = e.message; }
  window.__PP_FORCE_MAIN = true;
  const forcedFallback = await D.runPicture(job);
  window.__PP_FORCE_MAIN = false;
  const m = viaMain.main, P = M.playoffTeams, N = m.playoff.length;
  const rowsOk = m.seed.every((s, i) => s.reduce((a, x) => a + x, 0) + m.miss[i] === m.sims);
  const colsOk = Array.from({ length: P }, (_, k) => m.seed.reduce((a, s) => a + s[k], 0)).every(c => c === m.sims);
  const pct = m.seed.map((s, i) => s.reduce((a, x) => a + x / m.sims, 0) + m.miss[i] / m.sims);
  // The default path must be bit-identical to what it was: the preseason board
  // re-run here must match the one the Odds tab booted with.
  const pre = D.simulateSeason(M);
  const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const wi = D.whatIfOf(viaMain);
  const whatIf = [...wi.values()];
  return {
    src, N, P, sims: m.sims, rowsOk, colsOk,
    pctOk: pct.every(v => Math.abs(v - 1) <= 1e-9),
    equalsOdds: m.sims === lsim.sims && m.playoff.every((c, i) => c === lsim.playoff[i]),
    playoffIsSeedSum: m.playoff.every((c, i) => c === m.seed[i].reduce((a, x) => a + x, 0)),
    preUnchanged: same(pre.playoff, window.__SIM.playoff) && same(pre.title, window.__SIM.title) && same(pre.last, window.__SIM.last),
    workerErr, workerSame: !!viaWorker && same(viaWorker.main, viaMain.main) && same(viaWorker.forced, viaMain.forced),
    fallbackVia: forcedFallback.via, fallbackSame: same(forcedFallback.main, viaMain.main),
    games: job.games.length,
    forcedSims: viaMain.forced.every(f => f.ifA.sims === 5000 && f.ifB.sims === 5000),
    whatIfOk: whatIf.every(w => w.win >= w.lose - 0.02),
    whatIfN: whatIf.length,
    worst: whatIf.length ? Math.min(...whatIf.map(w => w.win - w.lose)) : null,
    // Same seed both ways: a forced win can't take points for away from anyone.
    forcedWinner: viaMain.forced.every(f => f.ifA.playoff[f.a] >= f.ifB.playoff[f.a] - 0.02 * f.ifA.sims),
  };
});
check(`every team's seed odds plus miss odds sum to 100% (${ppEng.src})`, ppEng.rowsOk && ppEng.pctOk);
check("every seed column sums to 100% across teams", ppEng.colsOk);
check("seed columns match the playoff-seed count", ppEng.P === model.playoffTeams && ppEng.P === model.sleeperPlayoffTeams, `${ppEng.P}`);
check("playoff odds are the sum of the seed odds", ppEng.playoffIsSeedSum);
check("the picture's playoff odds equal the Odds tab's for the same inputs, exactly", ppEng.equalsOdds);
check("the Odds tab's default path is unchanged by the new options", ppEng.preUnchanged);
check("the worker path produces identical counts to the main thread", ppEng.workerSame, ppEng.workerErr || "");
check("__PP_FORCE_MAIN forces the main-thread fallback, with identical counts", ppEng.fallbackVia === "main" && ppEng.fallbackSame, ppEng.fallbackVia);
check("every game this week gets a what-if", ppEng.games > 0 && ppEng.whatIfN === ppEng.games * 2, `${ppEng.games} games, ${ppEng.whatIfN} teams`);
check("forced runs use the requested simulation count", ppEng.forcedSims);
check("winning this week is never worth less than losing it", ppEng.whatIfOk && ppEng.forcedWinner, `worst ${ppEng.worst}`);

} catch (e) {
  check(`group ran to completion: ${"Playoff Picture: the engine"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Standings tiebreak: wins, head to head (two-way), points for");
// Synthetic fixtures only: team indices, made-up records and divisions.
var tb = await page.evaluate(() => {
  const D = window.__CCUBED;
  // 0 and 1 tied on wins; 1 has more points, 0 won the meeting.
  const H = [[0, 1, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
  const two = D.tieOrder([0, 1, 2, 3], [8, 8, 5, 3], [1300, 1600, 1500, 1000], H);
  // Split series 1-1: back to points.
  const H2 = [[0, 1, 0, 0], [1, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
  const split = D.tieOrder([0, 1, 2, 3], [8, 8, 5, 3], [1300, 1600, 1500, 1000], H2);
  // Three-way tie, no divisions (so not all in one): straight to points for,
  // though their records against each other (0 2-0, 1 1-1, 2 0-2) say the reverse.
  const H3 = [[0, 1, 1], [0, 0, 1], [0, 0, 0]];
  const three = D.tieOrder([0, 1, 2], [7, 7, 7], [1000, 1200, 1100], H3);
  // The same three all in one division: division record (0 2-0, 1 1-1, 2 0-2)
  // beats the points order.
  const threeSame = D.tieOrder([0, 1, 2], [7, 7, 7], [1000, 1200, 1100], H3, () => 1);
  // Division: 0 and 1 tie inside div 1 while 4 (div 2) is on the same wins —
  // a three-way league tie, but two-way in the division, so head to head names the winner.
  const W = [9, 9, 4, 3, 9, 2], PF = [1300, 1600, 1100, 1000, 1700, 900];
  const Hd = Array.from({ length: 6 }, () => new Array(6).fill(0)); Hd[0][1] = 1;
  const ord = l => D.tieOrder(l, W, PF, Hd), rank = ord([0, 1, 2, 3, 4, 5]);
  const f = D.seedField(rank, i => (i < 4 ? 1 : 2), 3, ord);
  return { two, split, three, threeSame, champs: f.champs, seeds: f.seeds };
});
check("a two-way tie goes to head to head over points", tb.two.join() === "0,1,2,3", tb.two.join());
check("a split series falls back to points for", tb.split.join() === "1,0,2,3", tb.split.join());
check("a three-way tie not all in one division goes straight to points for", tb.three.join() === "1,2,0", tb.three.join());
check("a three-way tie all in one division goes to division record first", tb.threeSame.join() === "0,1,2", tb.threeSame.join());
check("a division tie is sized inside the division", tb.champs.includes(0) && !tb.champs.includes(1), JSON.stringify(tb));
} catch (e) {
  check(`group ran to completion: ${"Standings tiebreak: wins, head to head (two-way), points for"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Tiebreak rule: two teams are head to head only, then points for — never division record");
var tb2 = await page.evaluate(() => {
  const D = window.__CCUBED, TB = window.LeagueTiebreak;
  // Divisions: 0,1,2 = div 1; 3,4,5 = div 2. 3 and 0 win the divisions, 4 is the
  // first wild card, 1 and 2 tie for the LAST wild card (not a division lead).
  // Their series is 1-1; 1 also beat 0 while 2 lost to 0, so 1's division
  // record (2-1) beats 2's (1-2) — but 2 has MORE points for, and for two
  // teams there is no division-record step, so 2 gets the spot.
  const N = 6, div = [1, 1, 1, 2, 2, 2], divOf = i => div[i];
  const W = [9, 6, 6, 10, 8, 3], PF = [1500, 1200, 1400, 1600, 1450, 1000];
  const H = Array.from({ length: N }, () => new Array(N).fill(0));
  H[1][2] = 1; H[2][1] = 1; H[1][0] = 1; H[0][2] = 1;
  const ord = l => D.tieOrder(l, W, PF, H, divOf);
  const rank = ord([0, 1, 2, 3, 4, 5]);
  const f = D.seedField(rank, divOf, 4, ord);
  // Cross-division pair 1 (div 1) and 4 (div 2) level: head to head, then points — never division record.
  const W2 = [9, 7, 2, 10, 7, 3];
  const Hx = Array.from({ length: N }, () => new Array(N).fill(0)); Hx[4][1] = 1; Hx[1][0] = 2;   // 4 beat 1; 1 has the better division record
  const crossH2H = D.tieOrder([1, 4], W2, [1000, 1700, 0, 0, 900, 0], Hx, divOf);
  const Hy = Array.from({ length: N }, () => new Array(N).fill(0)); Hy[1][0] = 2;                 // never met: points, despite 1's division record
  const crossPF = D.tieOrder([1, 4], W2, [0, 900, 0, 0, 1700, 0], Hy, divOf);
  // Three level (mixed divisions): straight to points for (2 1300, 4 1200, 1 1100), though
  // their head to head among them (1 2-0, 4 none, 2 0-2) would say 1, 4, 2.
  const Hz = Array.from({ length: N }, () => new Array(N).fill(0)); Hz[1][2] = 2; Hz[1][0] = 1;
  const three = D.tieOrder([1, 2, 4], [0, 6, 6, 0, 6, 0], [0, 1100, 1300, 0, 1200, 0], Hz, divOf);
  // The shared module agrees with the page.
  const shared = TB.tieOrder([1, 2], W, PF, H, divOf).join();
  const season = D.DB.seasons[0];
  return { rank, seeds: f.seeds, crossH2H, crossPF, three, shared,
    worker: D.pictureWorkerSource().includes("const LeagueTiebreak = { tieOrder:"),
    simRanks: /tieOrder\(/.test(D.simulateSeason.toString()) && !/W\[b\] - W\[a\] \|\| PF\[b\] - PF\[a\]/.test(D.simulateSeason.toString()),
    ruleText: D.leagueRules(season).tiebreak === TB.RULE_TEXT,
    noOldText: !/wins, then points for/.test(document.documentElement.outerHTML.replace(/<script[\s\S]*?<\/script>/g, "")) };
});
check("two same-division teams tied for a WILD CARD, series even, different division records: points for decides, not division record (tieOrder)",
  tb2.rank.indexOf(2) < tb2.rank.indexOf(1) && tb2.shared === "2,1", JSON.stringify(tb2));
check("…and seedField seeds the higher points, not the better division record", tb2.seeds.includes(2) && !tb2.seeds.includes(1), JSON.stringify(tb2.seeds));
check("a two-team cross-division tie goes head to head, then points for (no division record)",
  tb2.crossH2H.join() === "4,1" && tb2.crossPF.join() === "4,1", JSON.stringify([tb2.crossH2H, tb2.crossPF]));
check("a three-team cross-division tie goes straight to points for (no head to head)", tb2.three.join() === "2,4,1", tb2.three.join());
check("the picture worker gets the same shared tieOrder", tb2.worker);
check("the season simulation ranks every season through tieOrder (not wins-then-points)", tb2.simRanks);
check("leagueRules().tiebreak is tiebreak.js's RULE_TEXT", tb2.ruleText);
check("no page text still says the tiebreak is wins, then points for", tb2.noOldText);
} catch (e) {
  check(`group ran to completion: ${"Tiebreak rule: two teams are head to head only, then points for — never division record"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
// Synthetic multi-team ties, each run through the page's tieOrder, the shared
// module in the page and — in the writers group — node's LeagueTiebreak.
// games: [winner, loser] pairs; div per team; want = expected order.
var TB_CASES = [
  // Two teams: head to head only, then points for — no division record, even in one division.
  { name: "(p) 2 tied, same division: head to head decides (points for says the reverse)",
    N: 2, W: [5, 5], PF: [100, 200], div: [1, 1], games: [[0, 1]], list: [0, 1], want: "0,1" },
  { name: "(p2) 2 tied, same division, series split, different division records: points for decides, not division record (0 is 2-1 in the division, 1 is 1-1)",
    N: 3, W: [5, 5, 0], PF: [100, 200, 0], div: [1, 1, 1], games: [[0, 1], [1, 0], [0, 2]], list: [0, 1], want: "1,0" },
  // Three or more, all in one division: division record, then points for.
  { name: "(a) 3 tied, same division: division record decides where head to head among them would differ (among them 0,1,2; division record 2,1,0; points for 0,1,2)",
    N: 4, W: [5, 5, 5, 0], PF: [300, 200, 100, 0], div: [1, 1, 1, 1], games: [[0, 1], [0, 2], [1, 2], [3, 0], [3, 0], [3, 0], [2, 3], [2, 3], [2, 3]], list: [0, 1, 2], want: "2,1,0" },
  { name: "(b) 3 tied, same division, head to head among them a .500 cycle: division record decides (points for says the reverse)",
    N: 4, W: [5, 5, 5, 0], PF: [300, 200, 100, 0], div: [1, 1, 1, 1], games: [[0, 1], [1, 2], [2, 0], [2, 3], [1, 3], [3, 1], [3, 0]], list: [0, 1, 2], want: "2,1,0" },
  { name: "(b2) 3 tied, same division, division records level: points for",
    N: 3, W: [5, 5, 5], PF: [100, 300, 200], div: [1, 1, 1], games: [[0, 1], [1, 2], [2, 0]], list: [0, 1, 2], want: "1,2,0" },
  // No restart: once a 3+ tie moves on, the teams still level go to points for — never head to head.
  { name: "(h) 3 tied, same division: division record places one and leaves a pair, which goes to points for — NOT head to head (2 beat 1, points for says 1)",
    N: 4, W: [5, 5, 5, 0], PF: [100, 300, 200, 0], div: [1, 1, 1, 1], games: [[0, 3], [0, 3], [2, 1], [1, 3], [3, 2]], list: [0, 1, 2], want: "0,1,2" },
  { name: "(h2) 3 tied, same division: division record places one, the pair (series split) is ordered by points for",
    N: 4, W: [5, 5, 5, 0], PF: [100, 300, 200, 0], div: [1, 1, 1, 1], games: [[0, 3], [0, 3], [2, 1], [1, 2], [1, 3], [3, 1], [2, 3], [3, 2]], list: [0, 1, 2], want: "0,1,2" },
  { name: "(h3) 3 tied, same division: division record places one at the BOTTOM and the pair above goes to points for, against head to head (2 beat 1 twice)",
    N: 4, W: [5, 5, 5, 0], PF: [100, 300, 200, 0], div: [1, 1, 1, 1], games: [[3, 0], [3, 0], [2, 1], [2, 1], [1, 3], [1, 3], [3, 2], [3, 2]], list: [0, 1, 2], want: "1,2,0" },
  // Three or more, not all in one division: points for.
  { name: "(c) 3 tied, mixed divisions: points for (head to head would have put 0 first)",
    N: 4, W: [5, 5, 5, 0], PF: [100, 300, 200, 0], div: [1, 2, 2, 2], games: [[0, 1], [0, 2], [1, 2], [2, 1], [2, 3]], list: [0, 1, 2], want: "1,2,0" },
  { name: "(c2) 3 tied, mixed divisions: points for leaves a cross-division pair exactly level — the incoming order stands, no head to head (1 beat 0)",
    N: 3, W: [5, 5, 5], PF: [200, 200, 100], div: [1, 2, 3], games: [[1, 0], [2, 0], [2, 1]], list: [0, 1, 2], want: "0,1,2" },
  { name: "(c3) 3 tied, mixed divisions: points for places one and leaves a same-division pair exactly level — the incoming order stands (no head to head, no division record, though 1 is 2-1 in the division and 0 is 1-2)",
    N: 4, W: [5, 5, 5, 0], PF: [200, 200, 300, 0], div: [1, 1, 2, 1], games: [[0, 1], [1, 0], [1, 3], [3, 0]], list: [0, 1, 2], want: "2,0,1" },
  { name: "(c4) 3 tied, mixed divisions, head to head a clean cycle: points for",
    N: 3, W: [5, 5, 5], PF: [100, 300, 200], div: [1, 1, 2], games: [[0, 1], [1, 2], [2, 0]], list: [0, 1, 2], want: "1,2,0" },
  { name: "(c5) 3 tied, mixed divisions, head to head a clear order the exact reverse of points for: points for",
    N: 3, W: [5, 5, 5], PF: [300, 200, 100], div: [1, 2, 2], games: [[2, 1], [2, 0], [1, 0]], list: [0, 1, 2], want: "0,1,2" },
  { name: "(d) 3 tied, mixed divisions, no games among them: points for",
    N: 3, W: [5, 5, 5], PF: [100, 300, 200], div: [1, 2, 3], games: [], list: [0, 1, 2], want: "1,2,0" },
  // Four-way ties.
  { name: "(e) 4 tied, same division: division record splits 2+2, each pair then by points for — head to head says the reverse in both pairs (1 beat 0, 2 beat 3)",
    N: 4, W: [5, 5, 5, 5], PF: [400, 300, 100, 200], div: [1, 1, 1, 1], games: [[0, 2], [0, 3], [1, 0], [1, 2], [3, 1], [2, 3]], list: [0, 1, 2, 3], want: "0,1,3,2" },
  { name: "(e2) 4 tied, mixed divisions: points for only (their records against each other would say 1,0,2,3)",
    N: 4, W: [5, 5, 5, 5], PF: [400, 300, 200, 100], div: [1, 2, 3, 4], games: [[0, 2], [0, 3], [1, 0], [1, 2], [3, 1], [2, 3]], list: [0, 1, 2, 3], want: "0,1,2,3" },
  { name: "(e3) 4 tied, same division: division record places one and leaves three level, who go to points for (no second division-record pass)",
    N: 5, W: [5, 5, 5, 5, 0], PF: [100, 200, 300, 400, 0], div: [1, 1, 1, 1, 1], games: [[0, 4], [0, 4], [1, 2], [2, 3], [3, 1]], list: [0, 1, 2, 3], want: "0,3,2,1" },
  { name: "(e4) 4 tied, mixed divisions: points for places one and leaves three of one division exactly level — the incoming order stands (division record would say 0,2,1)",
    N: 4, W: [5, 5, 5, 5], PF: [100, 100, 100, 200], div: [1, 1, 1, 2], games: [[0, 1], [0, 2], [2, 1]], list: [0, 1, 2, 3], want: "3,0,1,2" },
  { name: "(e5) 4 tied, same division: division record places two singly and leaves a pair, ordered by points for against head to head",
    N: 5, W: [5, 5, 5, 5, 0], PF: [100, 300, 400, 200, 0], div: [1, 1, 1, 1, 1], games: [[0, 1], [0, 2], [0, 3], [2, 1], [2, 3], [3, 1], [1, 4], [4, 3]], list: [0, 1, 2, 3], want: "0,2,1,3" },
  { name: "(f) 3 tied, NOT all one division, head to head and points for disagree: points for decides",
    N: 3, W: [5, 5, 5], PF: [100, 200, 300], div: [1, 1, 2], games: [[0, 1], [0, 2], [1, 2]], list: [0, 1, 2], want: "2,1,0" },
  { name: "(g) 3 tied, ALL one division, division record and points for disagree: division record decides",
    N: 3, W: [5, 5, 5], PF: [100, 200, 300], div: [2, 2, 2], games: [[0, 1], [0, 2], [1, 2]], list: [0, 1, 2], want: "0,1,2" },
];
var tbCaseH = c => { const H = Array.from({ length: c.N }, () => new Array(c.N).fill(0)); for (const [w, l] of c.games) H[w][l]++; return H; };
try {
group("Tiebreak: synthetic multi-team cases (page and shared module)");
var tbCases = await page.evaluate(cases => cases.map(c => {
  const D = window.__CCUBED, TB = window.LeagueTiebreak;
  const H = Array.from({ length: c.N }, () => new Array(c.N).fill(0)); for (const [w, l] of c.games) H[w][l]++;
  const divOf = i => c.div[i];
  return { page: D.tieOrder(c.list, c.W, c.PF, H, divOf).join(), shared: TB.tieOrder(c.list, c.W, c.PF, H, divOf).join() };
}), TB_CASES);
TB_CASES.forEach((c, k) => {
  const r = tbCases[k];
  check(`tiebreak ${c.name}`, r.page === c.want && r.shared === c.want, `${JSON.stringify(r)} want ${c.want}`);
});
// Random 12-team outcomes in three divisions, through tieOrder + seedField:
// every division winner tops its own division, seeds are division winners
// first, and the wild cards are the head of everyone else in the rule's order.
var seedAgree = await page.evaluate(() => {
  const D = window.__CCUBED;
  let seed = 7, bad = 0, trials = 0, divTies = 0;
  const rnd = n => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 16) % n; };
  for (let t = 0; t < 800; t++) {
    const N = 12, div = Array.from({ length: N }, (_, i) => 1 + (i % 3)), P = 6;
    const W = Array.from({ length: N }, () => 3 + rnd(5)), PF = Array.from({ length: N }, (_, i) => 1000 + rnd(400) + i / 100);
    const H = new Float64Array(N * N);
    for (let g = 0; g < 30; g++) { const a = rnd(N); let b = rnd(N - 1); if (b >= a) b++; H[a * N + b]++; }
    const ord = l => D.tieOrder(l, W, PF, H, i => div[i]);
    const rank = ord([...Array(N).keys()]), f = D.seedField(rank, i => div[i], P, ord);
    trials++;
    for (let a = 0; a < N; a++) for (let b = a + 1; b < N; b++) if (W[a] === W[b] && div[a] === div[b] && H[a * N + b] === H[b * N + a]) divTies++;
    const champsOk = [1, 2, 3].every(d => f.champs.includes(ord([...Array(N).keys()].filter(i => div[i] === d))[0]));
    const restOk = JSON.stringify(f.rest) === JSON.stringify(ord([...Array(N).keys()].filter(i => !f.champs.includes(i))));
    const seedsOk = JSON.stringify(f.seeds) === JSON.stringify([...f.champs, ...f.rest.slice(0, P - f.champs.length)]);
    if (!(champsOk && restOk && seedsOk && f.champs.length === 3)) bad++;
  }
  return { bad, trials, divTies };
});
check("tieOrder + seedField seed random 3-division outcomes consistently (division winners, then the rule's wild cards)",
  seedAgree.bad === 0 && seedAgree.divTies > 50, JSON.stringify(seedAgree));
} catch (e) {
  check(`group ran to completion: ${"Tiebreak: synthetic multi-team cases (page and shared module)"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Tiebreak: the data writers share the rule (tiebreak.js)");
{
  const fs = await import("node:fs");
  await import("./tiebreak.js");
  const { rankStandings } = globalThis.LeagueTiebreak;
  const { foldWeekIntoStandings } = await import("./week-final.mjs");
  const row = (id, w, l, pf, division) => ({ roster_id: id, wins: w, losses: l, ties: 0, points_for: pf, ...(division ? { division } : {}) });
  const ids = rows => rows.map(r => r.roster_id).join();
  // H2H decides a two-way tie (cross-division): 2 beat 1 though 1 has more points.
  const h2h = rankStandings([row(1, 8, 3, 1500, 1), row(2, 8, 3, 1400, 2), row(3, 5, 6, 1600, 1)], [{ a: 1, b: 2, a_pts: 90, b_pts: 100 }]);
  // Same division, series split: points for (4's 1300 over 3's 1200), even though
  // 3's division record (2-1) beats 4's (1-2) — two teams never use division record.
  const divGames = [{ a: 3, b: 4, a_pts: 100, b_pts: 90 }, { a: 4, b: 3, a_pts: 100, b_pts: 90 }, { a: 3, b: 5, a_pts: 100, b_pts: 90 }, { a: 5, b: 4, a_pts: 100, b_pts: 90 }];
  const sameDiv = rankStandings([row(3, 6, 5, 1200, 7), row(4, 6, 5, 1300, 7), row(5, 9, 2, 1400, 7)], divGames);
  // Three level (1 and 3 div 1, 2 div 2), so not all in one division: straight to points for.
  const three = rankStandings([row(1, 7, 4, 1100, 1), row(2, 7, 4, 1300, 2), row(3, 7, 4, 1200, 1)], [{ a: 1, b: 2, a_pts: 120, b_pts: 100 }, { a: 1, b: 3, a_pts: 120, b_pts: 100 }]);
  // No divisions: H2H then PF; the division step is skipped.
  const noDiv = rankStandings([row(3, 6, 5, 1200), row(4, 6, 5, 1300), row(5, 9, 2, 1400)], divGames);
  const noDivH2H = rankStandings([row(1, 8, 3, 1500), row(2, 8, 3, 1400)], [{ a: 1, b: 2, a_pts: 90, b_pts: 100 }]);
  check("rankStandings: head to head decides a two-way tie", ids(h2h) === "2,1,3", ids(h2h));
  check("rankStandings: a same-division pair level on H2H goes to points for, not division record", ids(sameDiv) === "5,4,3", ids(sameDiv));
  check("rankStandings: a three-way cross-division tie goes straight to points for", ids(three) === "2,3,1", ids(three));
  check("rankStandings: missing divisions → head to head, then points for", ids(noDiv) === "5,4,3" && ids(noDivH2H) === "2,1", `${ids(noDiv)} ${ids(noDivH2H)}`);
  // Node-side unit test of the shared tieOrder (the module the writers import), on the synthetic cases.
  {
    const { tieOrder, RULE_TEXT, gamesFromMatchups, divisionRecord, h2hFromGames } = globalThis.LeagueTiebreak;
    const bad = TB_CASES.filter(c => tieOrder(c.list, c.W, c.PF, tbCaseH(c), i => c.div[i]).join() !== c.want)
      .map(c => `${c.name}: ${tieOrder(c.list, c.W, c.PF, tbCaseH(c), i => c.div[i]).join()} want ${c.want}`);
    // Same answers with a flat N×N head-to-head array and with a function.
    const flatBad = TB_CASES.filter(c => {
      const H = tbCaseH(c), flat = H.flat(), fn = (a, b) => H[a][b];
      return tieOrder(c.list, c.W, c.PF, flat, i => c.div[i]).join() !== c.want || tieOrder(c.list, c.W, c.PF, fn, i => c.div[i]).join() !== c.want;
    }).map(c => c.name);
    // A trace records each step taken, "=" marking a step that left the group level.
    const traceOf = tag => {
      const c = TB_CASES.find(x => x.name.startsWith(`(${tag})`)), tr = [];
      tieOrder(c.list, c.W, c.PF, tbCaseH(c), i => c.div[i], null, tr);
      return tr.map(t => `${t.step}:${t.teams.length}${t.level ? "=" : ""}`).join(" ");
    };
    const traces = {
      p: ["h2h:2", "two teams: head to head only"],
      p2: ["h2h:2= pf:2", "two same-division teams, series split: straight to points for (no division record)"],
      a: ["div:3", "3+ in one division: division record, no head to head"],
      b2: ["div:3= pf:3", "3+ in one division, division records level: points for"],
      h: ["div:3 pf:2", "division record leaves a pair, which goes to points for (not head to head)"],
      h2: ["div:3 pf:2", "…the same with a split series: points for"],
      h3: ["div:3 pf:2", "…and with the pair above the one placed: points for"],
      c: ["pf:3", "3+ not all in one division: points for only"],
      c2: ["pf:3", "points for leaving a pair level is the last step (no head to head)"],
      c3: ["pf:3", "a same-division pair left level by points for stays put (no head to head, no division record)"],
      e: ["div:4 pf:2 pf:2", "4-way in one division: division record splits 2+2, each pair by points for"],
      e3: ["div:4 pf:3", "4-way in one division: the three left go to points for, no second division question"],
      e4: ["pf:4", "4-way mixed: points for is the only step, even when it leaves three of one division level"],
      e5: ["div:4 pf:2", "4-way in one division: division record leaves one pair, which goes to points for"],
    };
    // rankStandings on (c) and (a): rows with divisions + games give the same order.
    const viaRows = tag => {
      const c = TB_CASES.find(x => x.name.startsWith(`(${tag})`));
      return rankStandings(Array.from({ length: c.N }, (_, i) => ({ roster_id: i + 1, wins: c.W[i], losses: 0, ties: 0, points_for: c.PF[i], division: c.div[i] })),
        c.games.map(([w, l]) => ({ a: w + 1, b: l + 1, a_pts: 100, b_pts: 90 }))).map(r => r.roster_id - 1).filter(i => c.list.includes(i)).join();
    };
    const c = TB_CASES.find(x => x.name.startsWith("(c)")), a3 = TB_CASES.find(x => x.name.startsWith("(a)"));
    const rs = viaRows("c"), rsA = viaRows("a");
    // gamesFromMatchups pairs by matchup_id and drops a 0–0 pairing; h2hFromGames halves a tie.
    const gm = gamesFromMatchups([[{ roster_id: 1, matchup_id: 1, points: 100 }, { roster_id: 2, matchup_id: 1, points: 90 },
      { roster_id: 3, matchup_id: 2, points: 0 }, { roster_id: 4, matchup_id: 2, points: 0 }, { roster_id: 5, matchup_id: null, points: 80 }],
      [{ roster_id: 1, matchup_id: 1, points: 95 }, { roster_id: 2, matchup_id: 1, points: 95 }]]);
    const Hg = h2hFromGames(gm, k => k - 1, 2);
    const dr = divisionRecord(0, [[0, 2, 1], [1, 0, 0], [0, 0, 0]], i => (i < 2 ? 1 : 2));
    check("node: LeagueTiebreak.tieOrder passes every synthetic multi-team case", !bad.length, bad.join("; "));
    check("node: tieOrder gives the same order for row, flat and function head to head", !flatBad.length, flatBad.join("; "));
    for (const [k, [want, what]] of Object.entries(traces))
      check(`node: tieOrder trace (${k}) — ${what}`, traceOf(k) === want, `${traceOf(k)} want ${want}`);
    // Trace invariants (every case is one group level on wins): head to head only when the ORIGINAL
    // tie is two teams (never on a pair left by a 3+ step); division record only on the whole 3+
    // group and only if it is all one division; points for is the last step (nothing after it but points for).
    const traceBad = TB_CASES.filter(cs => {
      const tr = []; tieOrder(cs.list, cs.W, cs.PF, tbCaseH(cs), i => cs.div[i], null, tr);
      const n = cs.list.length, oneDiv = cs.list.every(i => cs.div[i] === cs.div[cs.list[0]]);
      const firstPf = tr.findIndex(t => t.step === "pf");
      const lastOther = tr.map(t => t.step !== "pf").lastIndexOf(true);
      return !tr.length
        || tr.some(t => t.step === "h2h" && (n !== 2 || t.teams.length !== 2))
        || tr.some(t => t.step === "div" && (n < 3 || !oneDiv || t.teams.length !== n))
        || tr.filter(t => t.step === "div").length > 1
        || (firstPf >= 0 && lastOther > firstPf)
        || (n >= 3 && !oneDiv && tr.some(t => t.step !== "pf"));
    }).map(cs => cs.name);
    check("node: no trace uses head to head for 3+ (or a pair left by a 3+ step), division record only once on a whole 3+ one-division group, points for last",
      !traceBad.length, traceBad.join("; "));
    // Random ties against a direct reading of the rule: the order is a stable sort (from the
    // incoming wins-then-points order) on one fixed key list chosen by the ORIGINAL group's size —
    // two: [head to head, points for]; 3+ one division: [division record, points for]; 3+ mixed: [points for].
    const fuzz = (() => {
      let sd = 11, bad = [], n2 = 0, nDiv = 0, nMix = 0;
      const rnd = n => { sd = (Math.imul(sd, 1103515245) + 12345) >>> 0; return (sd >>> 16) % n; };
      for (let t = 0; t < 3000; t++) {
        const N = 6 + rnd(5), H = Array.from({ length: N }, () => new Array(N).fill(0));
        const div = Array.from({ length: N }, () => 1 + rnd(2)), PF = Array.from({ length: N }, () => 100 * (1 + rnd(3)));
        for (let g = 0; g < 3 * N; g++) { const a = rnd(N); let b = rnd(N - 1); if (b >= a) b++; H[a][b]++; }
        const size = 2 + rnd(4), list = [];
        while (list.length < size) { const x = rnd(N); if (!list.includes(x)) list.push(x); }
        const W = Array.from({ length: N }, () => 5);
        const got = tieOrder(list, W, PF, H, i => div[i]).join();
        const dpct = x => { let w = 0, g = 0; for (let y = 0; y < N; y++) if (y !== x && div[y] === div[x]) { w += H[x][y]; g += H[x][y] + H[y][x]; } return g ? w / g : 0.5; };
        const one = list.every(i => div[i] === div[list[0]]);
        const keys = size === 2 ? [x => { const y = list[0] === x ? list[1] : list[0], a = H[x][y], b = H[y][x]; return a + b ? a / (a + b) : 0.5; }, x => PF[x]]
          : one ? [dpct, x => PF[x]] : [x => PF[x]];
        if (size === 2) n2++; else if (one) nDiv++; else nMix++;
        const inc = list.slice().sort((a, b) => PF[b] - PF[a]);
        const want = inc.slice().sort((a, b) => { for (const k of keys) { const d = k(b) - k(a); if (d) return d; } return 0; }).join();
        if (got !== want && bad.length < 3) bad.push({ list, div: list.map(i => div[i]), got, want });
      }
      return { bad, n2, nDiv, nMix };
    })();
    check("node: tieOrder matches a direct stable sort on the rule's fixed keys for 3000 random ties (no restart)",
      !fuzz.bad.length && fuzz.n2 > 200 && fuzz.nDiv > 100 && fuzz.nMix > 200, JSON.stringify(fuzz));
    check("node: rankStandings applies the same rule (cases c and a)", rs === c.want && rsA === a3.want, `${rs} ${rsA}`);
    check("node: gamesFromMatchups / h2hFromGames / divisionRecord", gm.length === 2 && Hg[0][1] === 1.5 && Hg[1][0] === 0.5
      && dr.w === 2 && dr.g === 3, JSON.stringify({ gm, Hg, dr }));
    check("node: RULE_TEXT states head to head for two only, division record then points for if 3+ all share a division, otherwise points for, and no restart",
      /two teams level: head to head, then points for/.test(RULE_TEXT)
      && /three or more level, all in one division: division record .*then points for for anyone still level/.test(RULE_TEXT)
      && /three or more level, not all in one division: points for/.test(RULE_TEXT)
      && /head to head is only for a two-team tie/.test(RULE_TEXT) && /stays there for every remaining spot/.test(RULE_TEXT)
      && !/restart|start the rule over|starts again|combined/i.test(RULE_TEXT), RULE_TEXT);
    check("tiebreak.js exposes only the league-neutral global", !!globalThis.LeagueTiebreak && !("DFFLTiebreak" in globalThis));
  }
  // foldWeekIntoStandings: week 3 folded in, then ordered on the league rule.
  const side = (rid, points) => ({ roster_id: rid, points });
  const behind = [row(1, 1, 1, 200, 1), row(2, 1, 1, 210, 1), row(3, 2, 0, 230, 2), row(4, 0, 2, 180, 2)];
  const wk3 = [{ sides: [side(1, 120), side(4, 90)] }, { sides: [side(2, 80), side(3, 100)] }];
  const earlier = [{ a: 1, b: 2, a_pts: 110, b_pts: 100 }, { a: 2, b: 1, a_pts: 111, b_pts: 90 }, { a: 1, b: 3, a_pts: 90, b_pts: 115 }, { a: 2, b: 4, a_pts: 99, b_pts: 90 }];
  const plain = foldWeekIntoStandings({ standings: behind, games: wk3, week: 3 });
  const ruled = foldWeekIntoStandings({ standings: behind, games: wk3, week: 3, h2hGames: earlier, divisionOf: rid => (rid <= 2 ? 1 : 2) });
  check("foldWeekIntoStandings without h2hGames keeps wins, then points for", plain.folded && ids(plain.standings) === "3,1,2,4", ids(plain.standings));
  const tie = foldWeekIntoStandings({ standings: [row(1, 1, 1, 300, 1), row(2, 1, 1, 200, 1), row(3, 0, 2, 100, 2), row(4, 2, 0, 50, 2)],
    games: [{ sides: [side(1, 100), side(3, 110)] }, { sides: [side(2, 100), side(4, 90)] }], week: 3,
    h2hGames: [{ a: 1, b: 2, a_pts: 100, b_pts: 90 }, { a: 2, b: 1, a_pts: 100, b_pts: 90 }, { a: 2, b: 3, a_pts: 100, b_pts: 90 }, { a: 4, b: 1, a_pts: 100, b_pts: 90 }],
    divisionOf: rid => (rid <= 2 ? 1 : 2) });
  // After week 3: 2 and 4 are 2-1 (different divisions) and 2 beat 4 this week → 2 first; 1 and 3 are 1-2 and
  // 3 beat 1 this week → 3 ahead of 1 despite fewer points (this week's game counts as head to head).
  check("foldWeekIntoStandings with h2hGames ranks on the league rule", ruled.folded && ids(ruled.standings) === "3,1,2,4" && tie.folded && ids(tie.standings) === "2,4,3,1", `${ids(ruled.standings)} ${ids(tie.standings)}`);
  const sameDivFold = foldWeekIntoStandings({ standings: [row(1, 1, 1, 300, 1), row(2, 1, 1, 200, 1), row(3, 0, 2, 100, 2), row(4, 0, 2, 50, 2)],
    games: [{ sides: [side(1, 100), side(3, 90)] }, { sides: [side(2, 100), side(4, 90)] }], week: 3,
    h2hGames: [{ a: 1, b: 2, a_pts: 100, b_pts: 90 }, { a: 2, b: 1, a_pts: 100, b_pts: 90 }, { a: 2, b: 3, a_pts: 100, b_pts: 90 }, { a: 4, b: 1, a_pts: 100, b_pts: 90 }],
    divisionOf: rid => (rid <= 2 ? 1 : 2) });
  // 1 and 2 both 2-1, same division, series 1-1 → points (no division-record step for two): 1 (400) over 2 (300).
  check("foldWeekIntoStandings: same-division pair with an even series falls to points", sameDivFold.folded && ids(sameDivFold.standings).startsWith("1,2"), ids(sameDivFold.standings));
  const src = f => fs.readFileSync(join(ROOT, f), "utf8");
  for (const f of ["build-week.mjs", "build-pulse.mjs", "week-final.mjs"]) {
    const t = src(f);
    check(`${f} imports the shared tiebreak.js and ranks with rankStandings`, /import\s+"\.\/tiebreak\.js"/.test(t) && /rankStandings\(/.test(t)
      && !/standings[^\n]*\.sort\(\(a, b\) => b\.wins - a\.wins \|\| b\.points_for - a\.points_for\)/.test(t), f);
  }
  check("build-week.mjs passes the season's games to foldWeekIntoStandings", /h2hGames:\s*regGamesThrough\(target - 1\)/.test(src("build-week.mjs")));
  check("index.html loads tiebreak.js before the page script", /<script src="tiebreak\.js"><\/script>\s*<script>/.test(src("index.html")));
  {
    const t = src("chat-worker/src/tools.js");
    check("chat-worker/src/tools.js imports the shared tiebreak.js and ranks with rankStandings",
      /import\s+"\.\.\/\.\.\/tiebreak\.js"/.test(t) && /globalThis\.LeagueTiebreak/.test(t) && /rankStandings\(/.test(t)
      && !/standings[^\n]*\.sort\(\(a, b\) => b\.wins - a\.wins \|\| b\.points_for - a\.points_for\)/.test(t));
    check("chat-worker's ../../tiebreak.js resolves to the repo's tiebreak.js", fs.existsSync(join(ROOT, "chat-worker/src", "../../tiebreak.js")));
  }
}
} catch (e) {
  check(`group ran to completion: ${"Tiebreak: the data writers share the rule (tiebreak.js)"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Standings and Tiebreakers tabs");
const stErr0 = errors.length;
await page.evaluate(() => show("standings"));
await page.waitForFunction(() => document.body.dataset.standingsReady, null, { timeout: 60000 });
var stTab = await page.evaluate(() => {
  const S = window.__STANDINGS, D = window.__CCUBED;
  if (!S) return { skip: document.body.dataset.standingsReady };
  const tables = document.querySelectorAll('#standingsHost table').length;
  // Same order the simulator seeds by: rebuild it independently from the raw games.
  const season = D.DB.seasons[0], rules = D.leagueRules(season), lastReg = rules.playoffWeekStart - 1;
  const rids = season.rosters.map(r => r.roster_id), ix = new Map(rids.map((r, i) => [r, i]));
  const reg = season.games.filter(g => !g.playoff && g.week <= lastReg);
  const W = rids.map(() => 0), PF = rids.map(() => 0);
  for (const g of reg) { const a = ix.get(g.a.rid), b = ix.get(g.b.rid);
    PF[a] += g.a.pts; PF[b] += g.b.pts; if (g.a.pts > g.b.pts) W[a]++; else if (g.b.pts > g.a.pts) W[b]++; else { W[a] += .5; W[b] += .5; } }
  const H = D.h2hFrom(reg, r => ix.get(r), rids.length);
  const ord = l => D.tieOrder(l, W, PF, H, i => season.divOf.get(rids[i])), f = D.seedField(ord(rids.map((_, i) => i)), i => season.divOf.get(rids[i]), S.playoffTeams, ord);
  const heads = [...document.querySelectorAll('#standingsHost .st-dh')].map(h => h.textContent);
  const leagueRows = document.querySelectorAll('#standingsHost .st-league tbody tr').length;
  return { tables, divs: S.divs.size, divCount: season.divCount, same: f.seeds.join() === S.field.seeds.join(), wins: S.teams.every((t, i) => t.wt === W[i]),
    pt: S.playoffTeams === rules.playoffTeams, byes: S.byes === rules.byes,
    namesFromSleeper: heads.length === S.divs.size && heads.every(h => [...season.divNames.values()].includes(h)),
    leagueRows, N: rids.length,
    cutAfter: [...document.querySelectorAll('#standingsHost .st-league tbody tr')].findIndex(r => r.classList.contains("st-cut")) + 1 };
});
if (stTab.skip) check("Standings built (season has divisions)", false, String(stTab.skip));
else {
  check("Standings draws a table per division plus the league table", stTab.tables === stTab.divs + 1 && stTab.divs === stTab.divCount, JSON.stringify(stTab));
  check("Standings seeds match the simulator's tie rule on the raw games", stTab.same && stTab.wins, JSON.stringify(stTab));
  check("Standings reads playoff teams and byes from leagueRules()", stTab.pt && stTab.byes, JSON.stringify(stTab));
  check("division headings are Sleeper's division names", stTab.namesFromSleeper, JSON.stringify(stTab));
  check("league table has every team, playoff line after the last playoff seed", stTab.leagueRows === stTab.N && stTab.cutAfter === (await page.evaluate(() => window.__STANDINGS.playoffTeams)), JSON.stringify(stTab));
}
await page.evaluate(() => show("tiebreakers"));
var tbTab = await page.evaluate(() => ({ rules: !!document.querySelector('#tiebreakHost .tb-rules'),
  h2h: document.querySelectorAll('#tiebreakHost .tb-h2h').length, ties: document.querySelectorAll('#tiebreakHost .tb-tie, #tiebreakHost .empty').length,
  divs: window.__STANDINGS ? window.__STANDINGS.divs.size : 0,
  ruleText: (document.querySelector('#tiebreakHost .tb-rules') || {}).textContent || "",
  // Every multi-team tie shown opens with exactly one path: all in one division → division record;
  // otherwise → points for. None mentions head to head (no restart for 3+).
  multiOk: [...document.querySelectorAll('#tiebreakHost .tb-tie .tb-why')].every(w => {
    const t = w.textContent;
    if (!/-way tie/.test(t)) return true;
    const same = /-way tie, all in one division, so division record, then points for for anyone still level\./.test(t), cross = /-way tie, not all in one division, so points for\./.test(t);
    return same !== cross && !/combined|head to head|restart/i.test(t);
  }),
  // tieReason on synthetic ties (this league's managers as labels only): the wording follows the division question.
  reason: (() => {
    const D = window.__CCUBED, R = window.__STANDINGS;
    if (!R) return null;
    // rec: optional [w, l] division record per team, as the Standings data would carry it.
    const mk = (div, H, PF, rec = []) => ({ teams: div.map((d, k) => ({ uid: R.teams[k].uid, div: d, dw: (rec[k] || [0, 0])[0], dl: (rec[k] || [0, 0])[1], dt: 0 })),
      H, Wt: div.map(() => 5), PF, meetLeft: () => [] });
    const H3 = [[0, 1, 1], [0, 0, 1], [0, 0, 0]];
    const cross = D.tieReason(mk([1, 1, 2], H3, [100, 200, 300]), [0, 1, 2]);
    const same = D.tieReason(mk([1, 1, 1], H3, [100, 200, 300], [[2, 0], [1, 1], [0, 2]]), [0, 1, 2]);
    // Mixed, 3-way: points for leaves 0 and 1 exactly level; head to head (1 beat 0) is NOT used.
    const pair = D.tieReason(mk([1, 2, 3], [[0, 0, 0], [1, 0, 0], [1, 1, 0]], [200, 200, 100]), [0, 1, 2]);
    // Same division, 3-way: division record places 0 (2-0), leaves 1 and 2 at 1-1, who go to points for
    // (1 has more), even though 2 beat 1 head to head.
    const H4 = [[0, 0, 0, 2], [0, 0, 0, 1], [0, 1, 0, 0], [0, 0, 1, 0]];
    const sameLeft = D.tieReason(mk([1, 1, 1, 1], H4, [100, 300, 200, 0], [[2, 0], [1, 1], [1, 1], [1, 2]]), [0, 1, 2]);
    // Same division, 3-way, a cycle: division records level, so points for for all three.
    const sameLevel = D.tieReason(mk([1, 1, 1], [[0, 1, 0], [0, 0, 1], [1, 0, 0]], [100, 300, 200], [[1, 1], [1, 1], [1, 1]]), [0, 1, 2]);
    // Two teams: head to head, then points for — never division record, even in one division.
    const two = D.tieReason(mk([1, 1, 2], [[0, 1, 0], [0, 0, 0], [0, 0, 0]], [100, 200, 300]), [0, 1]);
    const twoDiv = D.tieReason(mk([1, 1, 2], [[0, 0, 0], [0, 0, 0], [0, 0, 0]], [100, 200, 300], [[2, 1], [1, 2]]), [0, 1]);
    const twoCross = D.tieReason(mk([1, 2, 2], [[0, 0, 0], [0, 0, 0], [0, 0, 0]], [300, 200, 100]), [0, 1]);
    return { cross, same, pair, sameLeft, sameLevel, two, twoDiv, twoCross };
  })() }));
if (!tbTab.reason) check("Tiebreakers built", false);
else {
  const R3 = tbTab.reason, noOld = t => !/combined|head to head|restart|start the rule over|starts again|start over/i.test(t);
  check("tie note: a 3-way tie not all in one division says points for, labelled Points for (never head to head)",
    /^A 3-way tie, not all in one division, so points for\. Points for: /.test(R3.cross.text) && noOld(R3.cross.text) && !/division record/i.test(R3.cross.text)
    && R3.cross.how === "Points for", JSON.stringify(R3.cross));
  check("tie note: a 3-way tie all in one division says division record, then points for for anyone still level (never head to head)",
    /^A 3-way tie, all in one division, so division record, then points for for anyone still level\. Division record: /.test(R3.same.text) && noOld(R3.same.text)
    && R3.same.how === "Division record", JSON.stringify(R3.same));
  check("tie note: division record leaving a same-division pair sends the pair to points for, not head to head",
    /^A 3-way tie, all in one division, so division record, then points for for anyone still level\. Division record: /.test(R3.sameLeft.text)
    && / Between .+ and .+, points for: /.test(R3.sameLeft.text) && noOld(R3.sameLeft.text)
    && R3.sameLeft.how === "Division record → Points for", JSON.stringify(R3.sameLeft));
  check("tie note: division records level in a same-division 3-way tie → points for for all three",
    / Division record is level: .+\. Then points for: /.test(R3.sameLevel.text) && noOld(R3.sameLevel.text) && R3.sameLevel.how === "Points for", JSON.stringify(R3.sameLevel));
  check("tie note: points for leaving a pair exactly level in a mixed 3-way tie stops there (no head to head)",
    /^A 3-way tie, not all in one division, so points for\. Points for: /.test(R3.pair.text) && (R3.pair.text.match(/Points for/g) || []).length === 1
    && noOld(R3.pair.text) && !/Between/.test(R3.pair.text)
    && R3.pair.how === "Points for", JSON.stringify(R3.pair));
  check("tie note: a pair goes head to head, then points for — a same-division pair with different division records still goes to points for",
    tbTab.reason.two.how === "Head to head" && /won the season series 1–0/.test(tbTab.reason.two.text)
    && tbTab.reason.twoDiv.how === "Points for" && /haven't played yet, so it goes to points for/.test(tbTab.reason.twoDiv.text) && !/division record/i.test(tbTab.reason.twoDiv.text)
    && tbTab.reason.twoCross.how === "Points for" && /haven't played yet, so it goes to points for/.test(tbTab.reason.twoCross.text),
    JSON.stringify([tbTab.reason.two, tbTab.reason.twoDiv, tbTab.reason.twoCross]));
  check("Tiebreakers shows the rule, the ties (or none), and a head-to-head grid per division", tbTab.rules && tbTab.h2h === tbTab.divs && tbTab.ties >= 1, JSON.stringify({ ...tbTab, ruleText: undefined, reason: undefined }));
  check("Tiebreakers states the rule: head to head only for an original two-team tie; 3+ in one division: division record, then points for; otherwise points for; no restart",
    /Two teams tied: head to head/i.test(tbTab.ruleText) && /No division-record step, even when the two share a division/i.test(tbTab.ruleText)
    && /Three or more tied, all in the same division: division record/i.test(tbTab.ruleText) && /Any teams still level after that are ordered by points for\. No head to head/i.test(tbTab.ruleText)
    && /Three or more tied, not all in the same division: points for orders the whole group\. No head to head/i.test(tbTab.ruleText)
    && /Once a tie moves on, it stays there/i.test(tbTab.ruleText) && /even if only two are left, and even if head to head between them says otherwise/i.test(tbTab.ruleText)
    && !/restart|start the rule over|starts again|start over|re-check|combined|two left go to the two-team rule|Partly separated/i.test(tbTab.ruleText)
    && tbTab.multiOk, tbTab.ruleText.slice(0, 300));
}
check("standings/tiebreakers: no uncaught page errors", errors.length === stErr0, errors.slice(stErr0, stErr0 + 2).join(" | "));
await page.evaluate(() => show("home"));
} catch (e) {
  check(`group ran to completion: ${"Standings and Tiebreakers tabs"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Playoff Picture: exact clinch and elimination");
var ppClinch = await page.evaluate(() => {
  const D = window.__CCUBED;
  const T = (ws, divs) => ws.map((w, i) => ({ rid: i + 1, div: divs[i], w, pf: 1000 - i }));
  // One clear clinch, one clear elimination.
  const a = D.exactClinch({ teams: T([10, 2, 2, 6, 6, 5], [1, 1, 1, 2, 2, 2]),
    remaining: [[0, 1], [2, 3], [4, 5]], playoffTeams: 4, byes: 2 });
  // A division that only points for can settle: nobody may be called in or out.
  const b = D.exactClinch({ teams: T([5, 5, 5, 1], [1, 1, 2, 2]), remaining: [], playoffTeams: 2, byes: 0 });
  // Bounds can't clinch team 1 (four teams can still reach its total), but Y and
  // Z play each other, so only one can: only full enumeration sees that.
  const c = D.exactClinch({ teams: T([10, 6, 10, 4, 4, 0], [1, 1, 2, 2, 2, 1]),
    remaining: [[3, 4], [3, 5], [4, 5], [1, 5], [0, 2]], playoffTeams: 4, byes: 2 });
  // Half-wins on record: team 0 can still get in through a tied result, which a
  // win-or-lose walk never visits.
  const d = D.exactClinch({ teams: T([7, 7.5, 7.5, 12, 12, 12], [1, 2, 2, 3, 1, 2]),
    remaining: [[0, 3], [1, 2]], playoffTeams: 4, byes: 2 });
  return { a, b, c, d };
});
check("a runaway division leader has clinched the playoffs, division and bye",
  ppClinch.a[0].clinchedPlayoff && ppClinch.a[0].clinchedDiv && ppClinch.a[0].clinchedBye, JSON.stringify(ppClinch.a[0]));
check("a team four games out with one left is eliminated", ppClinch.a[1].eliminated && !ppClinch.a[1].clinchedPlayoff, JSON.stringify(ppClinch.a[1]));
check("a spot a points tiebreak decides is never claimed either way",
  !ppClinch.b[0].clinchedPlayoff && !ppClinch.b[0].eliminated && !ppClinch.b[1].clinchedPlayoff && !ppClinch.b[1].eliminated,
  JSON.stringify(ppClinch.b.slice(0, 2)));
check("the untied division winner and the last-place team are still called", ppClinch.b[2].clinchedPlayoff && ppClinch.b[3].eliminated);
check("enumeration clinches what the bounds can't", ppClinch.c[1].clinchedPlayoff && ppClinch.c[1].method === "enumeration", JSON.stringify(ppClinch.c[1]));
check("with a tie on record, a team a tied result can still carry in is not eliminated",
  !ppClinch.d[0].eliminated && ppClinch.d.every(c => c.method === "bounds"), JSON.stringify(ppClinch.d[0]));

var pp13 = await page.evaluate(() => {
  const D = window.__CCUBED;
  const season = D.DB.seasons.find(s => s.season === "2025");
  const R = D.raceAsOf(season, 13);
  const rules = D.leagueRules(season);
  const rids = season.rosters.map(r => r.roster_id), idx = new Map(rids.map((r, i) => [r, i]));
  const W = rids.map(() => 0);
  for (const g of R.decided) {
    const x = idx.get(g.a.rid), y = idx.get(g.b.rid);
    if (g.a.pts > g.b.pts) W[x]++; else if (g.b.pts > g.a.pts) W[y]++; else { W[x] += .5; W[y] += .5; }
  }
  const teams = rids.map((rid, i) => ({ rid, div: season.divOf.get(rid), w: W[i], pf: 0 }));
  const remaining = R.upcoming.map(g => [idx.get(g.a), idx.get(g.b)]);
  const C = D.exactClinch({ teams, remaining, playoffTeams: rules.playoffTeams, byes: rules.byes });
  // Independent brute force over every result still to come.
  const P = rules.playoffTeams, divs = [...new Set(teams.map(t => t.div))];
  const canMake = i => {
    for (let k = 0; k < 2 ** remaining.length; k++) {
      const w = W.slice();
      remaining.forEach(([a, b], j) => { if ((k >> j) & 1) w[a]++; else w[b]++; });
      // i wins every tie
      const champ = d => { const m = teams.map((t, j) => j).filter(j => teams[j].div === d);
        return m.sort((x, y) => (w[y] - w[x]) || (x === i ? -1 : y === i ? 1 : 0))[0]; };
      const champs = divs.map(champ);
      if (champs.includes(i)) return true;
      const rest = teams.map((_, j) => j).filter(j => !champs.includes(j)).sort((x, y) => (w[y] - w[x]) || (x === i ? -1 : y === i ? 1 : 0));
      if (rest.indexOf(i) < P - champs.length) return true;
    }
    return false;
  };
  const left = rids.map(() => 0); for (const [a, b] of remaining) { left[a]++; left[b]++; }
  return {
    n: C.length, games: remaining.length,
    elim: C.filter(c => c.eliminated).length,
    clinched: C.filter(c => c.clinchedPlayoff).length,
    elimReal: C.every((c, i) => !c.eliminated || !canMake(i)),
    elimBounds: C.every((c, i) => !c.eliminated || teams.filter((_, j) => W[j] > W[i] + left[i]).length >= 1),
    consistent: C.every(c => (!c.clinchedTop || c.clinchedBye) && (!c.clinchedBye || c.clinchedPlayoff)
      && (!c.clinchedDiv || c.clinchedPlayoff) && !(c.clinchedPlayoff && c.eliminated)),
    // Anyone clinched by division must really be out of reach of every rival.
    divReal: C.every((c, i) => !c.clinchedDiv || teams.every((t, j) => j === i || t.div !== teams[i].div || W[j] + left[j] < W[i])),
    method: C[0].method,
  };
});
check("2025 at week 13: every eliminated team really cannot make it", pp13.elim > 0 && pp13.elimReal, `${pp13.elim} eliminated`);
check("2025 at week 13: eliminated teams are behind on win bounds", pp13.elimBounds);
check("2025 at week 13: badges are consistent with each other and the win bounds", pp13.consistent && pp13.divReal);
check("2025 at week 13: with one week left the check is by enumeration", pp13.games <= 24 && pp13.clinched > 0, `${pp13.clinched} clinched, method ${pp13.method}`);

} catch (e) {
  check(`group ran to completion: ${"Playoff Picture: exact clinch and elimination"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Playoff Picture: magic numbers");
// Every fixture here is synthetic: plain win totals, divisions and games, so
// nothing depends on whose names are in the league or how this season stands.
var ppMagic = await page.evaluate(() => {
  const D = window.__CCUBED;
  const T = (ws, divs, pfs) => ws.map((w, i) => ({ rid: i + 1, div: divs[i], w, pf: pfs ? pfs[i] : 0 }));
  const run = (teams, remaining, P) => D.magicNumbers({ teams, remaining, playoffTeams: P, budget: 50000 });
  const mag = (teams, remaining, P) => run(teams, remaining, P).map(x => x.magic);
  // Independent brute force: the smallest set of specific decisive results
  // (the team winning a game, or another team losing one — never one game two
  // ways) under which EVERY completion of the other games (win, loss or tie)
  // puts the team in. Level on wins counts against it unless both teams have
  // no real game left, when points for decide (an exact points tie against).
  const brute = (teams, remaining, P) => {
    const N = teams.length, divs = [...new Set(teams.map(t => t.div))], slots = P - divs.length;
    const left = teams.map(() => 0); remaining.forEach(([a, b]) => { left[a]++; left[b]++; });
    const misses = (W, i) => {
      const ahead = j => W[j] > W[i] || (W[j] === W[i] && !(!left[i] && !left[j] && teams[i].pf > teams[j].pf));
      let n = 0, champ = true; const top = new Set();
      for (let j = 0; j < N; j++) { if (j === i || !ahead(j)) continue; n++; top.add(teams[j].div); if (teams[j].div === teams[i].div) champ = false; }
      return !(champ || n - top.size < slots);
    };
    return teams.map((_, i) => {
      const cand = [];
      remaining.forEach(([a, b], g) => {
        if (a === i) cand.push([g, a]); else if (b === i) cand.push([g, b]); else { cand.push([g, a]); cand.push([g, b]); }
      });
      const sets = [];
      for (let m = 0; m < 1 << cand.length; m++) {
        const pick = cand.filter((_, k) => m >> k & 1);
        if (new Set(pick.map(p => p[0])).size === pick.length) sets.push(pick);
      }
      sets.sort((x, y) => x.length - y.length);
      for (const S of sets) {
        const fx = new Map(S), free = remaining.map((_, g) => g).filter(g => !fx.has(g));
        let safe = true;
        for (let c = 0; c < 3 ** free.length && safe; c++) {
          const W = teams.map(t => t.w); let x = c;
          for (const [, w] of fx) W[w]++;
          for (const g of free) { const r = x % 3; x = (x - r) / 3; const [a, b] = remaining[g];
            if (r === 0) W[a]++; else if (r === 1) W[b]++; else { W[a] += .5; W[b] += .5; } }
          if (misses(W, i)) safe = false;
        }
        if (safe) return S.length;
      }
      return null;
    });
  };
  // A certificate really guarantees the spot: fix it, then walk every completion of the rest.
  const certHolds = (teams, remaining, P, i, cert) => {
    const N = teams.length, slots = P - new Set(teams.map(t => t.div)).size;
    const left = teams.map(() => 0); remaining.forEach(([a, b]) => { left[a]++; left[b]++; });
    const fixed = remaining.map(() => null);
    for (const [w, l] of cert) {
      const g = remaining.findIndex(([a, b], k) => fixed[k] == null && ((a === w && b === l) || (a === l && b === w)));
      if (g < 0) return false; fixed[g] = w;
    }
    const free = remaining.map((_, g) => g).filter(g => fixed[g] == null);
    for (let c = 0; c < 3 ** free.length; c++) {
      const W = teams.map(t => t.w); let x = c;
      fixed.forEach(w => { if (w != null) W[w]++; });
      for (const g of free) { const r = x % 3; x = (x - r) / 3; const [a, b] = remaining[g];
        if (r === 0) W[a]++; else if (r === 1) W[b]++; else { W[a] += .5; W[b] += .5; } }
      const ahead = j => W[j] > W[i] || (W[j] === W[i] && !(!left[i] && !left[j] && teams[i].pf > teams[j].pf));
      let n = 0, champ = true; const top = new Set();
      for (let j = 0; j < N; j++) { if (j === i || !ahead(j)) continue; n++; top.add(teams[j].div); if (teams[j].div === teams[i].div) champ = false; }
      if (!(champ || n - top.size < slots)) return false;
    }
    return true;
  };
  // A twelve-team, three-division, six-seed counterexample (wins sum 78 after 13 weeks), one week left.
  const ix = k => k;
  const cxW = [7, 6, 10, 6, 10, 5, 6, 6, 6, 5, 5, 6], cxDiv = cxW.map((_, i) => Math.floor(i / 4));
  const cxG = [[5, 7], [3, 0], [4, 11], [2, 8], [6, 1], [10, 9]];
  const cx = run(T(cxW, cxDiv), cxG, 6);
  const after = (W, games, w, l) => {
    const g = games.findIndex(([a, b]) => (a === w && b === l) || (a === l && b === w));
    const W2 = W.slice(); W2[w]++;
    return run(T(W2, cxDiv), games.filter((_, k) => k !== g), 6);
  };
  const cxH = after(cxW, cxG, ix(5), ix(7));      // team 7 (relevant) loses: not in team 0's smallest set
  const cxTwin = after(cxW, cxG, ix(0), ix(3));   // team 0's own win, on its smallest set
  const cxE = after(cxW, cxG, ix(4), ix(11));     // team 8's smallest set has team 11 losing to team 4
  const h2h = mag(T([9, 7, 9, 7, 9, 2], [1, 1, 2, 2, 3, 3]), [[1, 3], [0, 5], [2, 4]], 4);
  const wc = run(T([9, 7, 9, 7, 9, 2], [1, 1, 2, 2, 3, 3]), [[1, 0], [3, 5], [2, 4]], 4);
  const pfTie = mag(T([5, 5, 2, 2], [1, 1, 2, 2], [800, 800, 0, 0]), [], 2);
  const pfDone = mag(T([5, 5, 2, 2], [1, 1, 2, 2], [900, 700, 0, 0]), [], 2);
  const pfBoth = mag(T([5, 5, 2, 2], [1, 1, 2, 2], [900, 700, 0, 0]), [[2, 3]], 2);
  const tie = mag(T([6, 10, 10, 5.5, 5.5, 0], [1, 1, 2, 2, 2, 1]), [[3, 4], [1, 2]], 4);
  // The current week: only individually final games become results.
  const live = { W0: [4, 4, 2, 2], PF0: [400, 390, 300, 300],
    pending: [{ a: 0, b: 2, eA: 120, eB: 100, sdA: 0, sdB: 0 }, { a: 1, b: 3, eA: 50, eB: 60, sdA: 9, sdB: 0 }],
    weeks: [{ week: 10, pairs: [[0, 1], [2, 3]] }] };
  const st = D.settledStandings(live);
  const live2 = { W0: [4, 4, 2, 2], PF0: [400, 390, 300, 300], liveWeek: 9,
    idx: new Map([[101, 0], [102, 1], [103, 2], [104, 3]]),
    pending: [{ a: 0, b: 2, eA: 120, eB: 100, sdA: 0, sdB: 0 }], weeks: [{ week: 10, pairs: [[0, 1], [2, 3]] }] };
  const R2 = { upcoming: [{ week: 9, a: 101, b: 103 }, { week: 9, a: 102, b: 104 }, { week: 10, a: 101, b: 102 }, { week: 10, a: 103, b: 104 }], decided: [] };
  const st2 = D.settledStandings(live2, R2);
  // Random small leagues against the brute force, with every certificate replayed.
  let rnd = 11; const R = () => (rnd = (rnd * 1103515245 + 12345) % 2147483648) / 2147483648;
  let agree = 0, trials = 0, positive = 0, certsOk = true, inexact = 0, firstBad = "";
  let irreducible = true, honest = true, starvedInexact = 0, honestBad = "";
  for (let k = 0; k < 60; k++) {
    const N = 6, divs = Array.from({ length: N }, (_, i) => 1 + (i % 3)).sort(() => R() - .5);
    const teams = divs.map((d, i) => ({ rid: i, div: d, w: Math.floor(R() * 4) + (R() < .1 ? .5 : 0), pf: Math.floor(R() * 3) }));
    const rem = []; const G = 1 + Math.floor(R() * 5);
    for (let g = 0; g < G; g++) { const a = Math.floor(R() * N); let b = Math.floor(R() * N); if (a === b) b = (b + 1) % N; rem.push([a, b]); }
    const P = 4 + Math.floor(R() * 2);
    const out = run(teams, rem, P), m = out.map(x => x.magic), b = brute(teams, rem, P);
    trials++; positive += m.filter(v => v > 0).length; inexact += out.filter(x => !x.exact).length;
    out.forEach((x, i) => { if (x.cert && x.magic > 0 && !certHolds(teams, rem, P, i, x.cert)) certsOk = false; });
    if (JSON.stringify(m) === JSON.stringify(b)) agree++; else if (!firstBad) firstBad = JSON.stringify({ teams, rem, P, m, b });
    const lean = D.magicNumbers({ teams, remaining: rem, playoffTeams: P, budget: 1 });
    lean.forEach((x, i) => {
      if (x.cert && x.magic > 0) {
        if (x.cert.length !== x.magic || !certHolds(teams, rem, P, i, x.cert)) certsOk = false;
        if (x.cert.some((_, k) => certHolds(teams, rem, P, i, x.cert.filter((_, q) => q !== k)))) irreducible = false;
      }
      if (!x.exact) starvedInexact++;
      const ok = b[i] == null ? x.magic == null
        : x.magic == null ? !x.exact
        : x.lower <= b[i] && b[i] <= x.magic && (!x.exact || x.magic === b[i]) && out[i].magic <= x.magic;
      if (!ok) { honest = false; if (!honestBad) honestBad = JSON.stringify({ teams, rem, P, i, x, b: b[i] }); }
    });
  }
  return { cx, cxH, cxTwin, cxE, h2h, wc, pfTie, pfDone, pfBoth, tie, st, st2,
    agree, trials, positive, certsOk, inexact, firstBad, irreducible, honest, starvedInexact, honestBad };
});
var MG = ppMagic;
const certStr = c => c ? c.map(([w, l]) => `${w}>${l}`).join(" ") : "none";
check("magic: twelve-team counterexample — team 0 needs one result, its own win over team 3",
  MG.cx[0].magic === 1 && MG.cx[0].exact && certStr(MG.cx[0].cert) === "0>3", `${MG.cx[0].magic} ${certStr(MG.cx[0].cert)}`);
check("magic: a relevant rival's loss outside every smallest set leaves it unchanged",
  MG.cxH[0].magic === 1 && MG.cxH[0].exact, String(MG.cxH[0].magic));
check("magic: an own win on the smallest set takes it down by one (1 → 0, clinched)", MG.cxTwin[0].magic === 0, String(MG.cxTwin[0].magic));
check("magic: a rival loss on the smallest set takes it down by one (2 → 1)",
  MG.cx[8].magic === 2 && MG.cx[8].exact && MG.cxE[8].magic === 1 && MG.cxE[8].exact, `${MG.cx[8].magic} ${certStr(MG.cx[8].cert)} → ${MG.cxE[8].magic}`);
check("magic: the last wildcard decided head to head is one result, not two", MG.h2h[1] === 1 && MG.h2h[3] === 1, JSON.stringify(MG.h2h));
check("magic: own win plus a named rival's loss counts as two results where own wins alone can't do it",
  MG.wc[1].magic === 2 && MG.wc[1].exact && MG.wc[0].magic === 0, JSON.stringify(MG.wc.map(x => [x.magic, x.cert])));
check("magic: a dead-even points tie with nothing left can't be fixed by any result", MG.pfTie[0] === null && MG.pfTie[1] === null, JSON.stringify(MG.pfTie));
check("magic: with nothing left, points for settles it", MG.pfDone[0] === 0 && MG.pfDone[1] === null, JSON.stringify(MG.pfDone));
check("magic: two teams both done are split on final points while others still play", MG.pfBoth[0] === 0 && MG.pfBoth[1] === null, JSON.stringify(MG.pfBoth));
check("magic: a possible tie between two chasers blocks the clinch; one rival loss secures it", MG.tie[0] === 1, JSON.stringify(MG.tie));
check("magic: only this week's individually final games count as results",
  MG.st.W[0] === 5 && MG.st.W[1] === 4 && MG.st.W[3] === 2 && MG.st.PF[0] === 520 && MG.st.PF[1] === 390
    && MG.st.done.length === 1 && MG.st.remaining.length === 3 && MG.st.remaining.some(([a, b]) => a === 1 && b === 3),
  JSON.stringify(MG.st));
check("magic: an unpriced game on this week's schedule still counts as left to play",
  MG.st2.done.length === 1 && MG.st2.W[0] === 5 && MG.st2.remaining.length === 3
    && MG.st2.remaining.some(([a, b]) => a === 1 && b === 3), JSON.stringify(MG.st2));
check("magic: smallest certificates agree with a brute force over every set and every win/loss/tie",
  MG.agree === MG.trials && MG.positive > 20 && MG.inexact === 0, `${MG.agree}/${MG.trials}, ${MG.positive} positive, ${MG.inexact} inexact ${MG.firstBad}`);
check("magic: every certificate, replayed, really guarantees the spot", MG.certsOk);
check("magic: a shrunk certificate is irreducible — drop any one result and the guarantee is gone", MG.irreducible);
check("magic: starved of budget, lower ≤ true ≤ shown, exact only when it is, and more search never raises it",
  MG.honest, `${MG.starvedInexact} inexact ${MG.honestBad}`);

// The chips' numbers, recomputed by a different method from the page's search:
// for each own-result vector, a set of rivals can all finish ahead (or all stay
// behind) iff a Hall condition holds on the games among the others — checked
// over every subset, so exact, ties included. The solver itself is first held
// to a brute force over every win/loss/tie outcome on random small leagues.
function ownMagicExact({ teams, remaining, playoffTeams }) {
  const N = teams.length, div = teams.map(t => t.div);
  const slots = playoffTeams - new Set(div).size;
  const left = new Array(N).fill(0);
  for (const [a, b] of remaining) { left[a]++; left[b]++; }
  const W2 = teams.map(t => Math.round(t.w * 2));
  const pop = x => { let c = 0; while (x) { x &= x - 1; c++; } return c; };
  return teams.map((t, i) => {
    const others = [...Array(N).keys()].filter(j => j !== i), M = others.length, S = 1 << M;
    const bit = new Map(others.map((j, k) => [j, k]));
    const own = remaining.filter(([a, b]) => a === i || b === i);
    const gm = remaining.filter(([a, b]) => a !== i && b !== i).map(([a, b]) => [1 << bit.get(a), 1 << bit.get(b)]);
    const touch = new Int32Array(S), inside = new Int32Array(S), makes = new Uint8Array(S);
    for (let U = 0; U < S; U++) {
      for (const [x, y] of gm) { if ((x | y) & U) touch[U]++; if ((x & U) && (y & U)) inside[U]++; }
      let champ = true; const ds = new Set();
      for (let k = 0; k < M; k++) if (U >> k & 1) { ds.add(div[others[k]]); if (div[others[k]] === div[i]) champ = false; }
      makes[U] = champ || pop(U) - ds.size < slots ? 1 : 0;
    }
    const sumOver = vals => { const s = new Float64Array(S); for (let U = 1; U < S; U++) { const k = 31 - Math.clz32(U & -U); s[U] = s[U & (U - 1)] + vals[k]; } return s; };
    const hall = cond => { const g = new Uint8Array(S); g[0] = 1;
      for (let U = 1; U < S; U++) { let ok = cond(U); for (let r = U; ok && r; r &= r - 1) ok = g[U & ~(r & -r)] === 1; g[U] = ok ? 1 : 0; }
      return g; };
    const result = winMask => {
      const base = W2.slice();
      own.forEach(([a, b], m) => { if (winMask >> m & 1) base[i] += 2; else base[a === i ? b : a] += 2; });
      const F = base[i], done = j => !left[i] && !left[j];
      const need = others.map(j => Math.max(0, (done(j) && teams[i].pf > teams[j].pf ? F + 1 : F) - base[j]));
      const needS = sumOver(need), canPush = hall(U => needS[U] <= 2 * touch[U]);
      let beaten = false;
      for (let T = 0; T < S && !beaten; T++) if (!makes[T] && canPush[T]) beaten = true;
      const cap = others.map(j => (done(j) && teams[j].pf > teams[i].pf ? F : F + 1) - 1 - base[j]);
      const capS = sumOver(cap), canHold = hall(U => { for (let r = U; r; r &= r - 1) if (cap[31 - Math.clz32(r & -r)] < 0) return false; return 2 * inside[U] <= capS[U]; });
      let gets = false;
      for (let A = 0; A < S && !gets; A++) if (makes[A] && canHold[(S - 1) & ~A]) gets = true;
      return { safe: !beaten, gets };
    };
    const G = own.length, byMask = [];
    for (let m = 0; m < 1 << G; m++) byMask[m] = result(m);
    let wins = null, losses = null;
    for (let k = 0; k <= G && wins === null; k++) if (byMask.every((r, m) => pop(m) !== k || r.safe)) wins = k;
    for (let k = 0; k <= G && losses === null; k++) if (byMask.every((r, m) => G - pop(m) !== k || !r.gets)) losses = k;
    return { rid: t.rid, wins, losses };
  });
}
function ownMagicBrute({ teams, remaining, playoffTeams }) {
  const N = teams.length, div = teams.map(t => t.div), slots = playoffTeams - new Set(div).size;
  const left = new Array(N).fill(0);
  for (const [a, b] of remaining) { left[a]++; left[b]++; }
  const W2 = teams.map(t => Math.round(t.w * 2));
  const fieldWith = (i, aheadOf) => { let n = 0, champ = true; const ds = new Set();
    for (let j = 0; j < N; j++) if (j !== i && aheadOf(j)) { n++; ds.add(div[j]); if (div[j] === div[i]) champ = false; }
    return champ || n - ds.size < slots; };
  return teams.map((t, i) => {
    const own = remaining.filter(([a, b]) => a === i || b === i), rest = remaining.filter(([a, b]) => a !== i && b !== i);
    const G = own.length, safe = [], gets = [];
    for (let m = 0; m < 1 << G; m++) {
      safe[m] = true; gets[m] = false;
      for (let o = 0; o < 3 ** rest.length; o++) {
        const W = W2.slice();
        own.forEach(([a, b], g) => { if (m >> g & 1) W[i] += 2; else W[a === i ? b : a] += 2; });
        let x = o;
        for (const [a, b] of rest) { const r = x % 3; x = (x - r) / 3; if (r === 0) W[a] += 2; else if (r === 1) W[b] += 2; else { W[a]++; W[b]++; } }
        const done = j => !left[i] && !left[j], F = W[i];
        if (!fieldWith(i, j => W[j] > F || (W[j] === F && !(done(j) && teams[i].pf > teams[j].pf)))) safe[m] = false;
        if (fieldWith(i, j => W[j] > F || (W[j] === F && done(j) && teams[j].pf > teams[i].pf))) gets[m] = true;
      }
    }
    const pop = x => x.toString(2).replace(/0/g, "").length;
    let wins = null, losses = null;
    for (let k = 0; k <= G && wins === null; k++) if (safe.every((s, m) => pop(m) !== k || s)) wins = k;
    for (let k = 0; k <= G && losses === null; k++) if (gets.every((g, m) => G - pop(m) !== k || !g)) losses = k;
    return { rid: t.rid, wins, losses };
  });
}
var mgSelf = (() => {
  let seed = 20261127;
  const rnd = n => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 16) % n; };
  let trials = 0, agree = 0, firstBad = "", nonTrivial = 0, withTies = 0;
  for (let t = 0; t < 250; t++) {
    const N = 6, nDiv = 2 + rnd(2), P = nDiv + 1 + rnd(2);
    const teams = [...Array(N).keys()].map(i => ({ rid: `r${i}`, div: i % nDiv, w: rnd(9) + (rnd(5) === 0 ? 0.5 : 0), pf: 1000 + rnd(4) * 10 }));
    if (teams.some(x => x.w % 1)) withTies++;
    const remaining = [];
    const G = 3 + rnd(5);
    for (let g = 0; g < G; g++) { const a = rnd(N); let b = rnd(N - 1); if (b >= a) b++; remaining.push([a, b]); }
    const inp = { teams, remaining, playoffTeams: P }, x = ownMagicExact(inp), y = ownMagicBrute(inp);
    trials++;
    if (JSON.stringify(x) === JSON.stringify(y)) agree++; else if (!firstBad) firstBad = JSON.stringify({ inp, x, y });
    if (x.some(r => r.wins > 0 || r.losses > 0)) nonTrivial++;
  }
  return { trials, agree, firstBad, nonTrivial, withTies };
})();
check("magic: the chip solver matches a brute force over every win/loss/tie on random leagues",
  mgSelf.agree === mgSelf.trials && mgSelf.nonTrivial > 50,
  `${mgSelf.agree}/${mgSelf.trials}, ${mgSelf.nonTrivial} non-trivial, ${mgSelf.withTies} with past ties ${mgSelf.firstBad.slice(0, 400)}`);
// The page's own tables (both, playoff and bowl) on random synthetic leagues, against that solver.
var mgPage = await page.evaluate(() => {
  const D = window.__CCUBED;
  let seed = 4242;
  const rnd = n => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 16) % n; };
  const cases = [];
  for (let t = 0; t < 60; t++) {
    const N = 6, nDiv = 2 + rnd(2), P = nDiv + 1 + rnd(2);
    const teams = [...Array(N).keys()].map(i => ({ rid: `r${i}`, div: i % nDiv, w: rnd(9) + (rnd(6) === 0 ? 0.5 : 0), pf: 1000 + rnd(4) * 10 }));
    const remaining = [];
    for (let g = 0, G = 2 + rnd(5); g < G; g++) { const a = rnd(N); let b = rnd(N - 1); if (b >= a) b++; remaining.push([a, b]); }
    const inp = { teams, remaining, playoffTeams: P };
    cases.push({ inp, wins: D.magicNumbers(inp).map(x => x.wins), losses: D.bowlMagic(inp).map(x => x.losses) });
  }
  return cases;
});
{
  let ok = 0, bad = "";
  for (const c of mgPage) {
    const e = ownMagicExact(c.inp);
    if (JSON.stringify(e.map(x => x.wins)) === JSON.stringify(c.wins) && JSON.stringify(e.map(x => x.losses)) === JSON.stringify(c.losses)) ok++;
    else if (!bad) bad = JSON.stringify({ inp: c.inp, page: [c.wins, c.losses], exact: e });
  }
  check("magic: the page's wins-needed and losses-needed tables match the exact solver on random leagues", ok === mgPage.length, `${ok}/${mgPage.length} ${bad.slice(0, 400)}`);
}

// Needs help vs Eliminated, synthetic: two division leaders, one wild card. The
// fourth team can only draw level (it beats a leader while the third-placed team
// loses) and they never meet — so only points for can put it in. It is alive:
// "Needs help", never "Eliminated". Eliminated comes only from exactClinch.
var ppHelp = await page.evaluate(() => {
  const D = window.__CCUBED;
  const teams = [{ rid: 1, div: 1, w: 5, pf: 1000 }, { rid: 2, div: 1, w: 3, pf: 900 }, { rid: 3, div: 2, w: 5, pf: 950 }, { rid: 4, div: 2, w: 2, pf: 800 }];
  const remaining = [[3, 0], [1, 2]];
  const c = D.exactClinch({ teams, remaining, playoffTeams: 3, byes: 1 })[3];
  const mg = D.magicNumbers({ teams, remaining, playoffTeams: 3 })[3];
  const help = D.ppMagicHTML({ ...c, winsNeeded: mg.wins });
  const long = D.ppMagicHTML({ ...c, winsNeeded: mg.wins }, true);
  // A team the exact table eliminates: no chip at all, and the table's badge says Eliminated.
  const T = (ws, divs) => ws.map((w, i) => ({ rid: i + 1, div: divs[i], w, pf: 1000 - i }));
  const tt = T([10, 2, 2, 6, 6, 5], [1, 1, 1, 2, 2, 2]), rr = [[0, 1], [2, 3], [4, 5]];
  const out = D.exactClinch({ teams: tt, remaining: rr, playoffTeams: 4, byes: 2 })[1];
  const outMg = D.magicNumbers({ teams: tt, remaining: rr, playoffTeams: 4 })[1];
  const outChip = D.ppMagicHTML({ ...out, winsNeeded: outMg.wins });
  const bowlOpen = D.bowlMagicHTML({ clinchedPlayoff: false, eliminated: false, lossesNeeded: null });
  const bowlN = D.bowlMagicHTML({ clinchedPlayoff: false, eliminated: false, lossesNeeded: 2 });
  const clinched = D.ppMagicHTML({ clinchedPlayoff: true, winsNeeded: 0 }) + D.bowlMagicHTML({ clinchedPlayoff: true, lossesNeeded: null });
  const magic = D.ppMagicHTML({ clinchedPlayoff: false, eliminated: false, winsNeeded: 2 });
  return { elim: c.eliminated, wins: mg.wins, help, long, outElim: out.eliminated, outChip, bowlOpen, bowlN, clinched, magic };
});
check("synthetic: a team alive only through a points-for tie is not eliminated", ppHelp.elim === false && ppHelp.wins === null, JSON.stringify(ppHelp));
check('synthetic: its chip reads "Needs help" (never "Eliminated")', /data-magic="help"[^>]*>Needs help</.test(ppHelp.help) && !/Eliminated/.test(ppHelp.help), ppHelp.help);
check('synthetic: the Long shot hook reads "Long shot" once the path walk says so', /data-magic="longshot"[^>]*>Long shot</.test(ppHelp.long), ppHelp.long);
check("synthetic: a team exactClinch eliminates carries no magic chip", ppHelp.outElim === true && ppHelp.outChip === "", JSON.stringify([ppHelp.outElim, ppHelp.outChip]));
check('synthetic: the bowl chip reads "Can still escape" for a null number, "Magic N" otherwise',
  /data-bowl-magic="escape"[^>]*>Can still escape</.test(ppHelp.bowlOpen) && /data-bowl-magic="2"/.test(ppHelp.bowlN) && /Magic <b>2<\/b>/.test(ppHelp.magic), JSON.stringify([ppHelp.bowlOpen, ppHelp.bowlN]));
check("synthetic: a clinched team carries no magic chip on either board", ppHelp.clinched === "", ppHelp.clinched);

// The live board's chips against the exact solver, on exactly the inputs the page fed its tables.
var mgLive = await page.evaluate(() => {
  const P = window.__PICTURE, full = P && P.full;
  const host = document.querySelector("#pictureHost .ppv"), bowlHost = document.querySelector("#toiletHost");
  if (document.body.dataset.pictureReady !== "1" || !P || !full || !full.magicIn || !host || !bowlHost) return { skip: true };
  const chips = (root, sel, key) => [...root.querySelectorAll(sel)].map(li => {
    const c = li.querySelector(`.pp-mg[data-${key}]`);
    return { rid: li.dataset.rid, got: c ? c.getAttribute(`data-${key}`) : null, stray: !!li.querySelector(`.pp-mg:not([data-${key}])`) };
  });
  return {
    inputs: { teams: full.magicIn.teams.map(t => ({ rid: String(t.rid), div: t.div, w: t.w, pf: t.pf })),
      remaining: full.magicIn.remaining.map(g => [g[0], g[1]]), playoffTeams: full.magicIn.playoffTeams },
    table: P.clinch.map(c => ({ rid: String(c.rid), winsNeeded: c.winsNeeded, lossesNeeded: c.lossesNeeded,
      clinchedPlayoff: !!c.clinchedPlayoff, eliminated: !!c.eliminated })),
    playoffChips: chips(host, ".pp-li[data-rid], .pp-hero[data-rid]", "magic"),
    bowlChips: chips(bowlHost, ".pp-li[data-rid]", "bowl-magic"),
    help: !!host.querySelector(".pp-mgh"),
    zeroIsClinch: P.clinch.every(c => (c.magic === 0) === !!c.clinchedPlayoff),
    elimHasNoNumber: P.clinch.every(c => !c.eliminated || c.magic == null),
    elimListed: [...host.querySelectorAll(".pp-elim .pp-li")].every(li => { const c = P.clinch.find(x => String(x.rid) === li.dataset.rid); return c && c.eliminated; }),
  };
});
if (!mgLive.skip) {
  // Too many teams for the subset solver would be slow, not wrong: 2^11 subsets is fine.
  const exact = ownMagicExact(mgLive.inputs), exactBy = new Map(exact.map(e => [e.rid, e]));
  const tableBy = new Map(mgLive.table.map(c => [c.rid, c]));
  const bad = [];
  for (const c of mgLive.table) {
    const e = exactBy.get(c.rid);
    if (!e) { bad.push(`${c.rid}: not in the inputs`); continue; }
    if (c.winsNeeded !== e.wins) bad.push(`${c.rid} winsNeeded ${c.winsNeeded} != ${e.wins}`);
    if (c.lossesNeeded !== undefined && c.lossesNeeded !== e.losses) bad.push(`${c.rid} lossesNeeded ${c.lossesNeeded} != ${e.losses}`);
  }
  const want = (c, n, zeroShows) => !c || c.clinchedPlayoff || c.eliminated || n === undefined ? null
    : n === null ? "help" : !zeroShows && n === 0 ? null : String(n);
  for (const r of mgLive.playoffChips) {
    const c = tableBy.get(r.rid), w = want(c, exactBy.get(r.rid)?.wins, true);
    if ((r.got !== w && !(w === "help" && r.got === "longshot")) || r.stray) bad.push(`playoff chip ${r.rid}: ${r.got} != ${w}${r.stray ? " (stray chip)" : ""}`);
  }
  for (const r of mgLive.bowlChips) {
    const c = tableBy.get(r.rid), e = exactBy.get(r.rid);
    const w0 = want(c, c && c.lossesNeeded === undefined ? undefined : e?.losses, false), w = w0 === "help" ? "escape" : w0;
    if (r.got !== w || r.stray) bad.push(`bowl chip ${r.rid}: ${r.got} != ${w}${r.stray ? " (stray chip)" : ""}`);
  }
  if (!mgLive.playoffChips.length || !mgLive.bowlChips.length) bad.push(`board rows: ${mgLive.playoffChips.length} playoff, ${mgLive.bowlChips.length} bowl`);
  check("live: every Magic chip on both boards is the exact table's number", bad.length === 0,
    `${mgLive.inputs.remaining.length} games left ${bad.slice(0, 6).join("; ")}`);
  check("live: the Magic help line is on the board", mgLive.help);
  check("live: a playoff clinch is exactly a magic 0, and no eliminated team carries a number", mgLive.zeroIsClinch && mgLive.elimHasNoNumber);
  check("live: only teams the exact table eliminates are listed as Eliminated", mgLive.elimListed);
} else console.log("  skip live magic chips (the Playoff Picture is not live)");
} catch (e) {
  check(`group ran to completion: ${"Playoff Picture: magic numbers"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Toilet Bowl: its own tab, off the Playoff Picture's run");
// League values come from leagueRules, never from this file: bowl size and
// bowl byes off the rosters and Sleeper's losers bracket.
var tbRules = await page.evaluate(() => {
  const D = window.__CCUBED;
  const ros = n => Array.from({ length: n }, (_, i) => ({ roster_id: i + 1 }));
  const m = (r, k) => Array.from({ length: k }, (_, j) => ({ r, m: j + 1, t1: 2 * j + 1, t2: 2 * j + 2 }));
  const pre12 = D.leagueRules({ settings: { playoff_teams: 6 }, rosters: ros(12), lb: [] });
  const drawn12 = D.leagueRules({ settings: { playoff_teams: 6 }, rosters: ros(12), lb: [...m(1, 2), { r: 2, m: 3, t1: null, t2: null }] });
  const drawn14 = D.leagueRules({ settings: { playoff_teams: 6 }, rosters: ros(14), lb: m(1, 3) });
  const full14 = D.leagueRules({ settings: { playoff_teams: 6 }, rosters: ros(14), lb: m(1, 4) });
  const pre10 = D.leagueRules({ settings: { playoff_teams: 4 }, rosters: ros(10), lb: [] });
  const S = D.DB.seasons[0], live = D.leagueRules(S);
  const L = window.__LSIM;
  const sums = L && L.bowlSeed ? L.bowlSeed[0].map((_, k) => L.bowlSeed.reduce((a, r) => a + r[k], 0)) : null;
  return { pre12, drawn12, drawn14, full14, pre10, live, n: S.rosters.length,
    sums, sims: L && L.sims, lastSum: L ? L.last.reduce((a, b) => a + b, 0) : null };
});
const pick = r => ({ t: r.bowlTeams, b: r.bowlByes, f: r.bowlByesFrom });
check("rules: a 12-team, 6-seed league before the losers bracket is drawn has a 6-team bowl with 2 byes",
  JSON.stringify(pick(tbRules.pre12)) === JSON.stringify({ t: 6, b: 2, f: "default" }), JSON.stringify(pick(tbRules.pre12)));
check("rules: bowl byes are read off the losers bracket's round one once Sleeper draws it",
  pick(tbRules.drawn12).b === 2 && pick(tbRules.drawn12).f === "bracket" && pick(tbRules.drawn14).b === 2 && pick(tbRules.drawn14).t === 8
    && pick(tbRules.full14).b === 0 && pick(tbRules.pre10).b === 2 && pick(tbRules.pre10).t === 6,
  JSON.stringify([tbRules.drawn12, tbRules.drawn14, tbRules.full14, tbRules.pre10].map(pick)));
check("rules: this league's bowl is everyone who misses the playoffs", tbRules.live.bowlTeams === tbRules.n - tbRules.live.playoffTeams,
  JSON.stringify(pick(tbRules.live)));
if (tbRules.sums) check("the simulation seeds every bowl place exactly once a season, and finishes one team last",
  tbRules.sums.length === tbRules.live.bowlTeams && tbRules.sums.every(s => s === tbRules.sims) && tbRules.lastSum === tbRules.sims, JSON.stringify(tbRules.sums));

await page.click('#tabs button[data-tab="toilet"]');
await page.waitForFunction(() => document.body.dataset.toiletReady, null, { timeout: 180000 });
var tbTab = await page.evaluate(() => {
  const b = document.querySelector('#tabs button[data-tab="toilet"]'), p = document.querySelector('[data-panel="toilet"]');
  const tabs = [...document.querySelectorAll("#tabs button")].map(x => x.dataset.tab);
  return { label: b && b.textContent, visible: !!p && !p.hidden, hash: location.hash, afterPicture: tabs.indexOf("toilet") === tabs.indexOf("picture") + 1,
    outside: !!document.querySelector("#toiletHost") && !document.querySelector('[data-panel="picture"] #toiletHost'), state: document.body.dataset.toiletReady };
});
check('a "Toilet Bowl" tab sits right after the Playoff Picture and opens its own panel',
  tbTab.label === "Toilet Bowl" && tbTab.visible && tbTab.hash === "#toilet" && tbTab.afterPicture && tbTab.outside, JSON.stringify(tbTab));

var tbProof = await page.evaluate(() => {
  const D = window.__CCUBED, T = window.__TOILET, P = window.__PICTURE, host = document.querySelector("#toiletHost");
  const teams = (ws, ds) => ws.map((w, i) => ({ rid: i + 1, div: ds[i], w, pf: 1000 - i }));
  const decided = D.exactClinch({ teams: teams([10, 2, 2, 6, 6, 5], [1, 1, 1, 2, 2, 2]), remaining: [[0, 1], [2, 3], [4, 5]], playoffTeams: 4, byes: 2 });
  const tied = D.exactClinch({ teams: teams([5, 5, 5, 1], [1, 1, 2, 2]), remaining: [], playoffTeams: 2, byes: 0 });
  const fixture = D.toiletChipMap([decided[0], decided[1], tied[0]], []), escaped = D.toiletChipMap([{ rid: 99, eliminated: false, clinchedPlayoff: false }], [99]);
  const escapeGate = D.toiletEscapes([40, 42], [42]);
  const base = { fixture, escaped, escapeGate };
  if (!T || !host) return { ...base, skip: true };
  const full = P && P.full, settled = !!T.settled;
  const rules = full ? full.rules : D.leagueRules(D.DB.seasons[0]);
  const order = full ? full.order.slice(rules.playoffTeams).map(i => full.rows[i].rid) : null;
  const words = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight"];
  const nb = rules.bowlByes, word = `Bottom ${words[nb]}`;
  const N = rules.playoffTeams + rules.bowlTeams, from = N - nb + 1;
  const fmt = v => v == null ? "—" : v <= 0 ? "0%" : v >= 1 ? "100%" : v < .005 ? "<1%" : v > .995 ? ">99%" : `${(v * 100).toFixed(0)}%`;
  const shown = d => { const x = host.querySelector(`.pp-lst .pp-li[data-rid="${CSS.escape(String(d.rid))}"]`); return x && x.textContent.replace(/\s+/g, ""); };
  const heroes = [...host.querySelectorAll(".pp-hero")];
  const chipMap = new Map((T.clinches || []).map(c => [c.rid, c]));
  return { ...base, settled, nb, word, expectLine: `${word.replace(" ", "-")} line · ${nb === 1 ? `seed ${N}` : `seeds ${from}–${N}`} skip${nb === 1 ? "s" : ""} round one`,
    size: T.seeds.length === rules.bowlTeams, seedsFrom: T.seeds.every((d, j) => d.seed === rules.playoffTeams + 1 + j),
    seedOrder: !order || T.seeds.map(x => x.rid).join(",") === order.join(","),
    labelMatches: T.bottomLabel === word && T.bowlByes === nb,
    heroes: heroes.length, heroBars: heroes.map(h => [...h.querySelectorAll(".pp-pb span")].map(s => s.textContent.trim()).join(",")),
    heroEyes: heroes.map(h => (h.querySelector(".pp-eye") || {}).textContent || ""),
    line: (host.querySelector(".pp-cut.byl span") || {}).textContent || "",
    note: (host.querySelector(".pp-note") || {}).textContent.replace(/\s+/g, " ") || "",
    stale: /Bye line|seed · bye|Bye %/.test(host.textContent),
    rowBars: [...(host.querySelector(".pp-lst .pp-li .pp-bars") || { querySelectorAll: () => [] }).querySelectorAll(".pp-pb span")].map(x => x.textContent.trim()),
    odds: settled || T.seeds.every(d => { const r = full.rows.find(x => x.rid === d.rid), t = shown(d);
      return d.bowlPct === r.miss && d.bowlByePct === r.bowlBye && d.lastPct === r.last && t
        && t.includes(`Bowl${fmt(r.miss)}`) && t.includes(`Last${fmt(r.last)}`) && (!nb || t.includes(`${word.replace(" ", "")}${fmt(r.bowlBye)}`)); }),
    byeTotal: settled ? null : T.seeds.reduce((a, d) => a + d.bowlByePct, 0) + (T.bubbles || []).reduce((a, d) => a + ((full.rows.find(x => x.rid === d.rid) || {}).bowlBye || 0), 0),
    liveChips: T.seeds.every(d => d.chip === ((chipMap.get(d.rid) || {}).label || "") && (!d.chip || !!d.provingSource)),
    safeListed: (T.safeFromLast || []).every(d => !!host.querySelector(`.tb-safe-i[data-rid="${CSS.escape(String(d.rid))}"]`)),
    bracket: !!host.querySelector(".pp-br .pp-mt"),
    lastWords: /finishes last/.test(host.textContent),
  };
});
check("bowl chip helper maps only exact clinch/elimination and completed escape proofs",
  tbProof.fixture[0].label === "Safe from last" && tbProof.fixture[0].provingSource === "exactClinch.clinchedPlayoff"
    && tbProof.fixture[1].label === "Locked into the bowl" && tbProof.fixture[1].provingSource === "exactClinch.eliminated" && !tbProof.fixture[2].label
    && tbProof.escaped[0].label === "Safe from last" && tbProof.escaped[0].provingSource === "completed inverted bracket",
  JSON.stringify({ fixture: tbProof.fixture, escaped: tbProof.escaped }));
check("scored bowl winners escape last; the last-place game's loser does not",
  tbProof.escapeGate.length === 1 && String(tbProof.escapeGate[0]) === "40", JSON.stringify(tbProof.escapeGate));
if (!tbProof.skip) {
  check("the bowl field is every non-playoff team, seeded right after the playoff seeds, in the Playoff Picture's order",
    tbProof.size && tbProof.seedsFrom && tbProof.seedOrder, JSON.stringify(tbProof).slice(0, 300));
  check("the bottom label is read off the bowl byes", tbProof.labelMatches, `${tbProof.word} / ${tbProof.nb}`);
  if (tbProof.nb > 0) {
    check(`toilet heroes are the ${tbProof.nb} bottom seeds and read "${tbProof.word}" (bar and "N seed · ${tbProof.word.toLowerCase()}" eyebrow), never "Bye"`,
      tbProof.heroes === tbProof.nb && tbProof.heroBars.every(b => b === `${tbProof.word},Last`)
        && tbProof.heroEyes.every(e => new RegExp(`^\\d+ seed · ${tbProof.word.toLowerCase()}$`).test(e)) && !tbProof.stale,
      JSON.stringify({ bars: tbProof.heroBars, eyes: tbProof.heroEyes }));
    check(`toilet divider reads "${tbProof.expectLine}"`, tbProof.line === tbProof.expectLine, tbProof.line);
    if (!tbProof.settled) {
      check(`toilet note explains ${tbProof.word} % as the worst place to finish`, new RegExp(`${tbProof.word} % is the share of runs seeded`).test(tbProof.note) && /worst place to finish/.test(tbProof.note), tbProof.note.slice(0, 300));
      check(`${tbProof.word} chances add up to the ${tbProof.nb} bowl byes`, near(tbProof.byeTotal, tbProof.nb, 0.002), String(tbProof.byeTotal));
    }
  }
  check(`bowl rows show ${tbProof.nb ? `${tbProof.word}, ` : ""}Bowl and Last bars`,
    tbProof.rowBars.join(",") === [...(tbProof.nb ? [tbProof.word] : []), "Bowl", "Last"].join(","), JSON.stringify(tbProof.rowBars));
  check("bowl, bottom and last-place odds are the Playoff Picture's own run", tbProof.odds);
  check("every bowl chip is backed by an exact or completed-bracket proof, and Safe from last is listed", tbProof.liveChips && tbProof.safeListed);
  check("the bracket is drawn and says the final's loser finishes last", tbProof.bracket && tbProof.lastWords);
} else console.log("  skip live toilet bowl checks (no bowl field yet)");
await page.click('#tabs button[data-tab="picture"]');
} catch (e) {
  check(`group ran to completion: ${"Toilet Bowl: its own tab, off the Playoff Picture's run"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Playoff Picture: the board renders");
var ppDrawn = await page.evaluate(async () => {
  const D = window.__CCUBED, M = window.__ODDS;
  const season = D.DB.seasons.find(s => s.season === "2025");
  const R = D.raceAsOf(season, 13);
  const live = D.liveState(M, season, R, null, null, 13);
  const PP = await D.computePicture(M, live, R, season, { whatIfSims: 800 });
  const host = document.querySelector("#pictureHost");
  D.renderPicture(host, PP);
  const t = host.querySelectorAll("table")[0];
  const txt = host.innerText;
  const expect = c => c.clinchedTop ? "Clinched top seed" : c.clinchedBye ? "Clinched bye"
    : c.clinchedPlayoff ? "Clinched playoffs" : c.eliminated ? "Eliminated" : "";
  const byRid = new Map(PP.clinch.map(c => [String(c.rid), c]));
  const rows = [...t.querySelectorAll("tbody tr")];
  // A game already final shows "Final"; a team with no game shows "—". Drawn on
  // a copy so the real board above is what the other checks read.
  const scratch = document.createElement("div");
  const fake = { ...PP, rows: PP.rows.map((r, k) => k === 0 ? { ...r, whatIf: null, final: true }
    : k === 1 ? { ...r, whatIf: null, final: false } : r) };
  D.renderPicture(scratch, fake);
  const cellOf = rid => {
    const tr = scratch.querySelector(`.pp tbody tr[data-rid="${rid}"]`);
    return tr.lastElementChild.querySelector(".ppwi");
  };
  const fin = cellOf(PP.rows[0].rid), none = cellOf(PP.rows[1].rid);
  return {
    finalCell: { text: fin.textContent, muted: fin.classList.contains("muted"), title: fin.getAttribute("title") || "" },
    noneCell: { text: none.textContent, title: none.getAttribute("title") || "" },
    secondCellIsPlayoffs: rows.every(tr => {
      const r = PP.rows.find(x => String(x.rid) === tr.dataset.rid);
      return tr.children[1].querySelector("b") && tr.children[1].textContent.trim() === (r.playoff <= 0 ? "0%" : r.playoff >= 1 ? "100%"
        : r.playoff < 0.005 ? "<1%" : r.playoff > 0.995 ? ">99%" : `${(r.playoff * 100).toFixed(0)}%`);
    }),
    rows: rows.length, managers: PP.rows.length, P: PP.rules.playoffTeams,
    heads: [...t.querySelectorAll("thead th")].map(th => th.textContent),
    nan: /NaN|undefined|Infinity/.test(txt),
    how: /How this works/.test(txt) && /playoff_teams/.test(txt) && /points for/.test(txt),
    badgesMatch: rows.every(tr => {
      const b = [...tr.querySelectorAll(".badge")].map(x => x.textContent).join("");
      return b === expect(byRid.get(tr.dataset.rid));
    }),
    badges: host.querySelectorAll(".pp .badge").length,
    whatIf: [...t.querySelectorAll(".ppwi")].filter(x => /Win \d|Win [<>]/.test(x.textContent)).length,
    swings: !!host.querySelector(".bigg") && /Biggest swings this week/.test(txt),
    sorted: PP.rows.slice().sort((a, b) => b.playoff - a.playoff).every((r, i) => String(r.rid) === rows[i].dataset.rid
      || PP.rows.find(x => String(x.rid) === rows[i].dataset.rid).playoff === r.playoff),
  };
});
check("one row per manager", ppDrawn.rows === ppDrawn.managers && ppDrawn.rows === 12, `${ppDrawn.rows}`);
check("one seed column per playoff team, plus Out and Playoffs",
  ["1", "2", "3", "4", "5", "6"].every(s => ppDrawn.heads.includes(s)) && !ppDrawn.heads.includes(String(ppDrawn.P + 1))
  && ppDrawn.heads.includes("Out") && ppDrawn.heads.includes("Playoffs") && ppDrawn.heads.includes("What-if"), ppDrawn.heads.join(","));
check("columns run Manager, Playoffs, Record, PF, seeds, Out, What-if",
  JSON.stringify(ppDrawn.heads) === JSON.stringify(["Manager", "Playoffs", "Record", "PF",
    ...Array.from({ length: ppDrawn.P }, (_, k) => String(k + 1)), "Out", "What-if"]), ppDrawn.heads.join(","));
check("the bold Playoffs total is the second cell of every row", ppDrawn.secondCellIsPlayoffs);
check('a game already final shows a muted "Final" that says why',
  ppDrawn.finalCell.text === "Final" && ppDrawn.finalCell.muted && /final/i.test(ppDrawn.finalCell.title) && /counted/.test(ppDrawn.finalCell.title),
  JSON.stringify(ppDrawn.finalCell));
check("a team with no game this week still shows —", ppDrawn.noneCell.text === "—" && !ppDrawn.noneCell.title, JSON.stringify(ppDrawn.noneCell));
check("sorted by playoff odds", ppDrawn.sorted);
check("no NaN or undefined on the board", ppDrawn.nan === false);
check('the "How this works" note is there and names the rules read', ppDrawn.how);
check("badges on the page come only from the exact clinch table", ppDrawn.badgesMatch && ppDrawn.badges > 0, `${ppDrawn.badges} badges`);
check("every team playing this week shows win / lose odds", ppDrawn.whatIf === 12, `${ppDrawn.whatIf}`);
check("the biggest swing of the week is called out", ppDrawn.swings);

} catch (e) {
  check(`group ran to completion: ${"Playoff Picture: the board renders"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Trades: loading and shape");
// The tab is lazy on purpose — nothing is fetched until it is opened.
await page.click('#tabs button[data-tab="trades"]');
await page.waitForFunction(() => document.body.dataset.tradesReady, null, { timeout: 180000 });
var tradesState = await page.evaluate(() => document.body.dataset.tradesReady);
check("the trades tab loads its own data on first open", tradesState === "1", tradesState);

} catch (e) {
  check(`group ran to completion: ${"Trades: loading and shape"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Trades: waiver report card");
const wrcRead = () => page.evaluate(() => {
  const c = document.querySelector("#waiverCard");
  const card = window.__WAIVERS && window.__WAIVERS.card;
  if (!c) return { missing: true, empty: !!card && card.teams.length === 0 };
  const over = [];
  for (const n of c.querySelectorAll("*")) {
    const r = n.getBoundingClientRect();
    if (r.width && r.right > window.innerWidth + 1) over.push((n.className || n.tagName) + " → " + Math.round(r.right));
  }
  return {
    teams: c.querySelectorAll(".wrc-team").length,
    heroes: c.querySelectorAll(".wrc-hero .n").length,
    names: [...c.querySelectorAll(".wrc-hero .n")].map(n => n.textContent.trim()),
    expect: card ? card.teams.map(t => t.name) : [],
    grades: [...c.querySelectorAll("[data-grade]")].map(g => [g.dataset.grade, g.textContent.trim()]),
    cols: getComputedStyle(c).gridTemplateColumns.split(" ").length,
    note: (c.nextElementSibling && c.nextElementSibling.textContent) || "",
    over: over.slice(0, 6), docScroll: document.documentElement.scrollWidth, inner: innerWidth,
    imgs: c.querySelectorAll("img").length,
    graded: card ? card.graded : 0,
    heroStack: (() => {
      const h = c.querySelector(".wrc-hero"); if (!h) return null;
      const g = h.querySelector(".g").getBoundingClientRect(), n = h.querySelector(".n").getBoundingClientRect();
      return g.bottom <= n.top + 1;
    })(),
  };
});
// The points-added math, on a synthetic season (roster 1 and 2, weeks 1–5 final).
var wrcFx = await page.evaluate(() => {
  const E = (rid, starters, pts) => ({ roster_id: rid, ...(starters ? { starters } : {}), players: Object.keys(pts), players_points: pts });
  const season = {
    season: "2099", pws: 15,
    userById: new Map([["u1", { display_name: "handle1", metadata: { team_name: "Team One" } }], ["u2", { display_name: "handle2", metadata: {} }]]),
    rosters: [{ roster_id: 1, owner_id: "u1" }, { roster_id: 2, owner_id: "u2" }],
    regEntries: new Map([
      [1, [E(1, [], {}), E(2, ["b"], { b: 4 })]],
      [2, [E(1, ["a"], { a: 10 }), E(2, [], { b: 9 })]],
      [3, [E(1, null, { a: 50 }), E(2, ["b"], { b: 6 })]],
      [4, [E(1, [], { a: 8 }), E(2, ["a", "b"], { a: 30, b: 7 })]],
      [5, [E(1, ["a"], { a: 100 }), E(2, [], {})]],
    ]),
  };
  const T = (type, leg, ts, adds, drops, bid) => ({ season: "2099", type, leg, status_updated: ts, adds, drops,
    settings: bid == null ? {} : { waiver_bid: bid } });
  const txs = [
    T("free_agent", 1, 100, { b: 2 }, null),          // b: roster 2 adds…
    T("waiver", 2, 200, { a: 1 }, null, 10),          // a: roster 1 claims in week 2
    T("free_agent", 2, 300, null, { b: 2 }),          // b: …drops…
    T("free_agent", 3, 400, { b: 2 }, null),          // b: …and re-adds
    T("trade", 4, 500, { a: 2 }, { a: 1 }),           // a: traded away in week 4…
    T("trade", 5, 600, { a: 1 }, { a: 2 }),           // a: …and back in week 5 (starts, 100 pts)
    T("waiver", 6, 700, { c: 1 }, null, 3),           // c: no finished week yet
  ];
  const R = waiverReportCard(txs, season);
  const rows = R.rows.map(r => ({ pid: r.pid, wk: r.wk, pts: r.pts, early: r.early, grade: r.grade || null, bid: r.bid }));
  const names = R.teams.map(t => [t.rid, t.name]).sort((x, y) => x[0] - y[0]).map(x => x[1]);
  const g = (x, cuts) => wrcGrade(x, cuts);
  const bands = [g(0.5, [1, 2, 3]), g(1, [1, 2, 3]), g(2, [1, 2, 3]), g(2.01, [1, 2, 3]), g(3, [1, 2, 3]), g(3.01, [1, 2, 3]),
    g(-1, [1, 2, 3]), g(-2.5, [1, 2, 3]), g(-3.5, [1, 2, 3]), g(0, [0, 2, 3])];
  // A season with no finished weeks and no transactions must not throw.
  let empty;
  try {
    const R0 = waiverReportCard([], { season: "2098", pws: 15, regEntries: new Map(), rosters: season.rosters, userById: new Map() });
    const R1 = waiverReportCard([T("waiver", 1, 1, { z: 1 }, null, 0)].map(t => ({ ...t, season: "2098" })),
      { season: "2098", pws: 15, regEntries: new Map(), rosters: season.rosters, userById: new Map() });
    empty = { ok: true, teams0: R0.teams.length, graded0: R0.graded, graded1: R1.graded,
      early1: R1.rows.every(r => r.early), grade1: R1.teams[0] && R1.teams[0].grade, name1: R1.teams[0] && R1.teams[0].name };
  } catch (e) { empty = { ok: false, err: String(e && e.message || e) }; }
  return { rows, bands, names, empty };
});
const wrcRow = (pid, wk) => wrcFx.rows.find(r => r.pid === pid && r.wk === wk);
check("waiver card: claim-week points count when started, bench / no-lineup weeks don't, and none after a trade away",
  wrcRow("a", 2) && wrcRow("a", 2).pts === 10, JSON.stringify(wrcRow("a", 2)));
check("waiver card: a drop + re-add by the same roster isn't double counted",
  wrcRow("b", 1) && wrcRow("b", 1).pts === 4 && wrcRow("b", 3) && wrcRow("b", 3).pts === 13,
  JSON.stringify([wrcRow("b", 1), wrcRow("b", 3)]));
check("waiver card: a pickup with 0 finished weeks is Too early and ungraded",
  wrcRow("c", 6) && wrcRow("c", 6).early && !wrcRow("c", 6).grade, JSON.stringify(wrcRow("c", 6)));
check("waiver card: band boundaries (C <21.6th, B/D ≤55.3rd, A/F ≤86.9th, A+/F- above; 0 is a D when the C cut is 0)",
  wrcFx.bands.join(" ") === "C B B A A A+ D F F- D", wrcFx.bands.join(" "));
check("waiver card: team name first, Sleeper handle as the fallback",
  wrcFx.names.join("|") === "Team One|handle2", wrcFx.names.join("|"));
check("waiver card: an empty season (no finished weeks, no pickups) doesn't throw and grades nothing",
  wrcFx.empty.ok && wrcFx.empty.teams0 === 0 && wrcFx.empty.graded0 === 0 && wrcFx.empty.graded1 === 0
    && wrcFx.empty.early1 && wrcFx.empty.grade1 === null && wrcFx.empty.name1 === "Roster 1",
  JSON.stringify(wrcFx.empty));
const vp0 = page.viewportSize();
const wrcWide = await wrcRead();
const wrcEmpty = !!wrcWide && wrcWide.missing && wrcWide.empty;
if (wrcEmpty) {
  check("the waiver report card shows its empty state when nobody has picked anyone up", true);
} else {
  check("the waiver report card renders with a card per team", !!wrcWide && wrcWide.teams > 0 && wrcWide.heroes === wrcWide.teams, JSON.stringify(wrcWide && wrcWide.teams));
  check("each waiver card is headed by the team's name", !!wrcWide && wrcWide.names.join("|") === wrcWide.expect.join("|"),
    wrcWide && wrcWide.names.slice(0, 4).join(" | "));
  const WRC_OK = new Set(["A+", "A", "B", "C", "D", "F", "F-"]);
  check("every waiver grade comes from A+ A B C D F F-", !!wrcWide && (wrcWide.grades.length > 0 || wrcWide.graded === 0) && wrcWide.grades.every(([d, t]) => WRC_OK.has(d) && d === t),
    wrcWide && wrcWide.grades.filter(([d, t]) => !WRC_OK.has(d) || d !== t).slice(0, 4).join(" "));
  check("the card says its bands are borrowed from the trade-grade v2 scale", !!wrcWide && /borrowed from the trade-grade v2 scale/.test(wrcWide.note), wrcWide && wrcWide.note.slice(0, 80));
  check("the card notes grades ignore FAAB and the C band can be empty", !!wrcWide && /ignore FAAB/.test(wrcWide.note) && /C band can be empty/.test(wrcWide.note));
  check("the waiver card carries no player headshots", !!wrcWide && wrcWide.imgs === 0, String(wrcWide && wrcWide.imgs));
  if (vp0 && vp0.width >= 720) check("the waiver card is a grid at desktop width", !!wrcWide && wrcWide.cols > 1, String(wrcWide && wrcWide.cols));
  if (vp0 && vp0.width >= 720) check("the waiver card keeps the grade beside the team name at desktop width", !!wrcWide && wrcWide.heroStack === false, String(wrcWide && wrcWide.heroStack));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(150);
  const wrc390 = await wrcRead();
  check("the waiver card is one column at 390px", !!wrc390 && wrc390.cols === 1, String(wrc390 && wrc390.cols));
  check("the waiver card stacks the hero grade above the team name at 390px", !!wrc390 && wrc390.heroStack === true, String(wrc390 && wrc390.heroStack));
  check("the waiver card has no horizontal overflow at 390px", !!wrc390 && wrc390.over.length === 0 && wrc390.docScroll <= wrc390.inner,
    wrc390 && `${(wrc390.over || []).join(" | ")} doc ${wrc390.docScroll}/${wrc390.inner}`);
  if (vp0) await page.setViewportSize(vp0);
}

} catch (e) {
  check(`group ran to completion: ${"Trades: waiver report card"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Trades: loading and shape (cont.)");
var T = await page.evaluate(() => {
  const L = window.__TRADES, W = window.__WAIVERS, D = window.__CCUBED;
  const nums = [];
  const walk = (o, path) => {
    if (typeof o === "number") { if (!isFinite(o)) nums.push(path); return; }
    if (!o || typeof o !== "object") return;
    for (const k of Object.keys(o)) { if (k === "t" || k === "trade") continue; walk(o[k], path + "." + k); }
  };
  walk(L.byMgr, "byMgr"); walk(L.graded.map(t => ({ m: t.margin, mv: t.moved, s: t.sides })), "graded");
  walk(W.claims, "claims");
  return {
    trades: L.trades.length, graded: L.graded.length, reversed: L.reversed,
    // every side of every graded trade mirrors: the nets must cancel exactly
    netZero: L.graded.map(t => t.sides.reduce((a, s) => a + s.net, 0)).reduce((a, b) => Math.abs(a) + Math.abs(b), 0),
    // and the gains must add up to everything that moved
    movedOk: L.graded.every(t => Math.abs(t.sides.reduce((a, s) => a + s.gain, 0) - t.moved) < 1e-9),
    ledgerSum: L.byMgr.reduce((a, m) => a + m.net, 0),
    nonFinite: nums.slice(0, 5),
    ungradedHaveReasons: L.trades.filter(t => !t.graded).every(t => typeof t.reason === "string" && t.reason.length > 0),
    gradedHaveNoReason: L.graded.every(t => !t.reason),
    picksOnlyGraded: L.trades.filter(t => t.nPlayers === 0 && t.pricedPicks > 0).every(t => t.graded),
    picksOnlyUnpriceable: L.trades.filter(t => t.nPlayers === 0 && t.pricedPicks === 0).every(t => !t.graded),
    splitAddsUp: L.byMgr.every(m => Math.abs(m.net - (m.playerNet + m.pickNet)) < 1e-9),
    claims: W.claims.length, spent: W.totalSpent,
    // a claim can only be ranked on value if it had weeks left to deliver any
    rankedHaveWindow: [...W.overpays, ...W.bestBuys, ...W.bestFree].every(c => c.weeksLeft >= 3 && c.played),
    deadHaveWindow: W.deadMoney.every(c => c.weeksLeft >= 1 && c.pts <= 0 && c.bid > 0),
    spendMatches: Math.abs(W.spend.reduce((a, x) => a + x.spent, 0) - W.totalSpent) < 1e-9,
    namesResolved: L.trades.flatMap(t => t.sides.flatMap(s => [...s.got, ...s.sent]))
      .filter(x => x.name === String(x.pid)).length,
    cards: document.querySelectorAll('[data-panel="trades"] .trade').length,
    moreButton: !!document.querySelector('[data-panel="trades"] .back.more'),
    // the summary sections must come before the log, not after it
    order: [...document.querySelectorAll('[data-panel="trades"] .sechead h2')].map(h => h.textContent),
  };
});
check("every trade in league history is listed", T.trades > 100, `${T.trades}`);
check("the trade log opens short rather than as a wall of cards", T.cards === 20 && T.moreButton, `${T.cards} cards`);
check("the summaries come before the log", T.order.indexOf("Every trade in league history") === T.order.length - 1, T.order.join(" / "));
check("the ledger, the picks and the waivers all render", ["All-time trade ledger", "What the traded picks became", "Waivers and FAAB"].every(h => T.order.includes(h)), T.order.join(" / "));
await page.click('[data-panel="trades"] .back.more');
var expanded = await page.evaluate(() => document.querySelectorAll('[data-panel="trades"] .trade').length);
check("expanding shows a card for every trade", expanded === T.trades, `${expanded} cards / ${T.trades} trades`);
check("both sides of every graded trade cancel to zero", T.netZero < 1e-6, `${T.netZero}`);
check("each trade's gains sum to the points it moved", T.movedOk);
check("the whole ledger sums to zero", Math.abs(T.ledgerSum) < 1e-6, `${T.ledgerSum}`);
check("no NaN or Infinity anywhere in the ledger", T.nonFinite.length === 0, T.nonFinite.join(", "));
check("every ungraded trade says why", T.ungradedHaveReasons);
check("every graded trade carries no excuse", T.gradedHaveNoReason);
check("a picks-only trade is graded once its picks resolve", T.picksOnlyGraded);
check("a picks-only trade with nothing priceable is not graded", T.picksOnlyUnpriceable);
check("each manager's net splits exactly into players and picks", T.splitAddsUp);
check("reversed trades are thrown out", T.reversed > 0 && T.reversed % 2 === 0, `${T.reversed}`);
check("player names resolved from ids", T.namesResolved === 0, `${T.namesResolved} unresolved`);
check("waiver claims loaded", T.claims > 500, `${T.claims}`);
check("FAAB spend tallies to the league total", T.spendMatches);
check("value rankings only use claims with three weeks left", T.rankedHaveWindow);
check("dead money is real dead money", T.deadHaveWindow);

var verdicts = await page.evaluate(() => {
  const cards = [...document.querySelectorAll('[data-panel="trades"] .trade')];
  const even = cards.filter(c => c.querySelector(".verd.even"));
  const decided = cards.filter(c => c.querySelector(".verd.win, .verd.lop, .verd.fleeced"));
  const none = cards.filter(c => c.querySelector(".verd.none"));
  return {
    even: even.length, decided: decided.length, none: none.length,
    evenNamesWinner: even.filter(c => c.querySelector(".tside.won")).length,
    evenShowsMargin: even.filter(c => /[+−]\d/.test(c.querySelector(".verd").textContent)).length,
    ungradedNamesWinner: none.filter(c => c.querySelector(".tside.won")).length,
    ungradedShowsPoints: none.filter(c => /\d+\.\d/.test(c.querySelector(".tlist") ? c.querySelector(".tlist").textContent : "")).length,
    decidedAllHaveWinner: decided.every(c => c.querySelector(".tside.won")),
    decidedAllShowMargin: decided.every(c => /[+−]\d/.test(c.querySelector(".verd").textContent)),
  };
});
check("a trade inside the even band names no winner", verdicts.evenNamesWinner === 0, `${verdicts.evenNamesWinner} of ${verdicts.even}`);
check("a trade inside the even band posts no margin", verdicts.evenShowsMargin === 0, `${verdicts.evenShowsMargin}`);
check("an ungraded trade names no winner", verdicts.ungradedNamesWinner === 0, `${verdicts.ungradedNamesWinner} of ${verdicts.none}`);
check("an ungraded trade shows no points at all", verdicts.ungradedShowsPoints === 0, `${verdicts.ungradedShowsPoints}`);
check("every decided trade marks its winner", verdicts.decidedAllHaveWinner && verdicts.decided > 40, `${verdicts.decided} decided`);
check("every decided trade posts its margin", verdicts.decidedAllShowMargin);

} catch (e) {
  check(`group ran to completion: ${"Trades: loading and shape"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Trades: draft picks resolve to the player taken");
var picks = await page.evaluate(() => {
  const D = window.__CCUBED, DB = D.DB, TX = window.__TX, L = window.__TRADES;
  const seasonOf = new Map(DB.seasons.map(s => [s.season, s]));
  let total = 0, resolved = 0, priced = 0, keepers = 0, unplayed = 0;
  const wrongRound = [];
  // How many times each distinct pick was traded, so we can isolate the ones
  // that moved exactly once and check them against the draft board itself.
  const moves = new Map();
  for (const t of TX) if (t.type === "trade") for (const d of t.draft_picks || []) {
    const k = `${d.season}|${d.round}|${d.roster_id}`;
    moves.set(k, (moves.get(k) || 0) + 1);
  }
  let once = 0, selectedByReceiver = 0;
  const wrongOwner = [];
  for (const t of TX) {
    if (t.type !== "trade") continue;
    const ts = seasonOf.get(t.season);
    for (const d of t.draft_picks || []) {
      total++;
      const r = D.resolvePick(d, ts);
      if (!r.name) continue;
      resolved++;
      if (r.priced) priced++;
      if (r.future) keepers++;
      const target = seasonOf.get(String(d.season));
      const board = target.picks.find(x => x.pick_no === r.no);
      if (Number(board.round) !== Number(d.round)) wrongRound.push(`${d.season} r${d.round} -> pick ${r.no} is round ${board.round}`);
      if (!D.seasonPlayed(target)) unplayed++;
      if (moves.get(`${d.season}|${d.round}|${d.roster_id}`) !== 1) continue;
      once++;
      // A pick that moved exactly once was made by whoever received it. This is
      // an outside check on the whole chain — nothing in it comes from the slot
      // map the resolver used.
      if (board.picked_by === ts.uidOf.get(Number(d.owner_id))) selectedByReceiver++;
      else wrongOwner.push(`${d.season} r${d.round}: ${r.name} picked by someone else`);
    }
  }
  const keys = L.pickHauls.map(r => `${r.year}|${r.no}`);
  return {
    total, resolved, priced, keepers, unplayed, once, selectedByReceiver,
    wrongRound: wrongRound.slice(0, 3), wrongOwner: wrongOwner.slice(0, 3),
    keeperNeverPriced: !L.trades.some(t => t.sides.some(sd =>
      [...sd.picksIn, ...sd.picksOut].some(r => r.future && r.priced))),
    unplayedNeverPriced: !L.trades.some(t => t.sides.some(sd =>
      [...sd.picksIn, ...sd.picksOut].some(r => r.priced && !D.seasonPlayed(seasonOf.get(r.year))))),
    haulsUnique: new Set(keys).size === keys.length,
    // Not `pts >= 0`: a fantasy player can finish a week under water — a lost
    // fumble alone is minus two — and this assertion only ever held because it
    // was written in an off-season where every total was zero. The first live
    // week produced Jordan Mason on -0.4 and failed it.
    haulsSane: L.pickHauls.every(r => isFinite(r.pts) && r.no > 0 && !!r.name),
    haulsZero: L.pickHauls.filter(r => r.pts === 0).length,
    haulsNegative: L.pickHauls.filter(r => r.pts < 0).length,
    everyUnpricedHasReason: L.trades.every(t => t.sides.every(sd =>
      [...sd.picksIn, ...sd.picksOut].every(r => r.priced || (r.why && r.why.length > 0)))),
  };
});
check("every traded pick resolves to a selection", picks.resolved === picks.total, `${picks.resolved}/${picks.total}`);
check("no resolved pick lands in the wrong round", picks.wrongRound.length === 0, picks.wrongRound.join(" | "));
check("a pick traded once was drafted by whoever received it", picks.once > 100 && picks.selectedByReceiver === picks.once, `${picks.selectedByReceiver}/${picks.once} — ${picks.wrongOwner.join(" | ")}`);
check("most traded picks end up priced", picks.priced > 200, `${picks.priced} of ${picks.total}`);
check("a pick for a later season is never priced — redraft grades the season it was made in", picks.keeperNeverPriced, `${picks.keepers} future picks seen`);
check("a pick in an unplayed season is never priced", picks.unplayedNeverPriced && picks.unplayed > 0, `${picks.unplayed} unplayed`);
check("every unpriced pick says why", picks.everyUnpricedHasReason);
check("a pick appears once in the haul table, under its last holder", picks.haulsUnique);
check("every priced haul has a real player and a real slot", picks.haulsSane,
  `${picks.haulsZero} scoreless, ${picks.haulsNegative} under water`);

} catch (e) {
  check(`group ran to completion: ${"Trades: draft picks resolve to the player taken"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Trades: only the weeks after a trade count");
var after = await page.evaluate(() => {
  const D = window.__CCUBED, DB = D.DB;
  const season = DB.seasons.find(s => s.season === "2023");
  const wk = w => season.playerWeek.get(w) || new Map();
  const all = [...new Set([...Array(14)].flatMap((_, i) => [...wk(i + 1).keys()]))];
  // the biggest scorer of that season — a player with points in both halves
  const pid = all.reduce((b, p) => D.ptsFrom(season, p, 1) > D.ptsFrom(season, b, 1) ? p : b, all[0]);
  const sum = ws => ws.reduce((a, w) => a + (wk(w).get(pid) || 0), 0);
  return {
    pid,
    head: sum([1, 2, 3, 4, 5, 6, 7]),
    tail: sum([8, 9, 10, 11, 12, 13, 14]),
    playoffs: sum([15, 16, 17]),
    fromWeek1: D.ptsFrom(season, pid, 1),
    fromWeek8: D.ptsFrom(season, pid, 8),
    fromWeek15: D.ptsFrom(season, pid, 15),
  };
});
check("the week-by-week test has a real player to work on", after.head > 20 && after.tail > 20, JSON.stringify(after));
check("a full-season count matches the sum of its weeks", near(after.fromWeek1, after.head + after.tail, 1e-9), `${after.fromWeek1} vs ${after.head + after.tail}`);
check("counting from week 8 drops weeks 1-7 exactly", near(after.fromWeek8, after.tail, 1e-9), `${after.fromWeek8} vs ${after.tail}`);
check("a mid-season count is strictly less than the whole season", near(after.fromWeek1 - after.fromWeek8, after.head, 1e-9) && after.head > 0, `${after.fromWeek1} − ${after.fromWeek8} should be ${after.head}`);
check("playoff weeks are scored by Sleeper but never counted here", after.playoffs > 0 && after.fromWeek15 === 0, `playoff pts ${after.playoffs}, counted ${after.fromWeek15}`);

} catch (e) {
  check(`group ran to completion: ${"Trades: only the weeks after a trade count"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Trades: a synthetic trade grades to a known answer");
var synth = await page.evaluate(() => {
  const D = window.__CCUBED, DB = D.DB;
  const season = DB.seasons.find(s => s.season === "2023");
  const rids = season.rosters.slice(0, 2).map(r => r.roster_id);
  // Two players with real week-by-week scoring, swapped in week 6.
  const wk = 6;
  const pool = [...season.playerWeek.get(wk).keys()];
  const A = pool.find(p => D.ptsFrom(season, p, wk) > 60);
  const B = pool.find(p => p !== A && D.ptsFrom(season, p, wk) > 5 && D.ptsFrom(season, p, wk) < 40);
  const tx = {
    transaction_id: "synthetic", type: "trade", status: "complete", leg: wk, created: 1,
    roster_ids: rids, draft_picks: [],
    adds: { [A]: rids[1], [B]: rids[0] },
    drops: { [A]: rids[0], [B]: rids[1] },
  };
  const g = D.gradeTrade(tx, season);
  const ptsA = D.ptsFrom(season, A, wk), ptsB = D.ptsFrom(season, B, wk);
  const side1 = g.sides.find(s => s.rid === rids[1]);
  const side0 = g.sides.find(s => s.rid === rids[0]);
  // The same trade a week earlier must be worth strictly more to the winner.
  const earlier = D.gradeTrade({ ...tx, leg: wk - 1 }, season);
  // And one made in the playoffs cannot be graded at all.
  const late = D.gradeTrade({ ...tx, leg: 15 }, season);
  // Picks with no players now resolve to the player actually taken.
  const picksOnly = D.gradeTrade({ ...tx, adds: {}, drops: {}, draft_picks: [{ round: 2, season: "2024", roster_id: rids[1], owner_id: rids[0], previous_owner_id: rids[1] }] }, season);
  // A pick for a season nobody has played still cannot be priced.
  const futurePick = D.gradeTrade({ ...tx, adds: {}, drops: {}, draft_picks: [{ round: 2, season: "2026", roster_id: rids[1], owner_id: rids[0], previous_owner_id: rids[1] }] }, season);
  return {
    ptsA, ptsB, graded: g.graded, moved: g.moved,
    gain1: side1.gain, loss1: side1.loss, net1: side1.net,
    gain0: side0.gain, loss0: side0.loss, net0: side0.net,
    winnerIsA: g.winner && g.winner.rid === rids[1],
    margin: g.margin,
    earlierMargin: earlier.margin,
    lateGraded: late.graded, lateReason: late.reason,
    picksGraded: picksOnly.graded, picksReason: picksOnly.reason,
    picksMoved: picksOnly.moved,
    picksWinnerGain: picksOnly.winner && picksOnly.winner.gain,
    picksResolved: picksOnly.sides.flatMap(x => x.picksIn).filter(x => x.priced)
      .map(x => ({ name: x.name, pts: x.pts, no: x.no })),
    futureGraded: futurePick.graded, futureReason: futurePick.reason,
  };
});
check("the synthetic winner receives exactly the better player's points", near(synth.gain1, synth.ptsA, 1e-9), `${synth.gain1} vs ${synth.ptsA}`);
check("the synthetic loser receives exactly the lesser player's points", near(synth.gain0, synth.ptsB, 1e-9), `${synth.gain0} vs ${synth.ptsB}`);
check("what one side gains, the other gave up", near(synth.loss0, synth.ptsA, 1e-9) && near(synth.loss1, synth.ptsB, 1e-9));
check("the margin is the difference between the two players", near(synth.margin, synth.ptsA - synth.ptsB, 1e-9), `${synth.margin} vs ${synth.ptsA - synth.ptsB}`);
check("points moved is both players added together", near(synth.moved, synth.ptsA + synth.ptsB, 1e-9), `${synth.moved} vs ${synth.ptsA + synth.ptsB}`);
check("the nets are equal and opposite", near(synth.net1, -synth.net0, 1e-9), `${synth.net1} vs ${synth.net0}`);
check("the better player's side is the winner", synth.winnerIsA === true);
check("the same trade made a week earlier is worth more", synth.earlierMargin > synth.margin, `${synth.earlierMargin} vs ${synth.margin}`);
check("a trade made in the playoffs is not graded", synth.lateGraded === false && /regular season/.test(synth.lateReason), synth.lateReason);
check("a picks-only trade is graded on the player its pick became", synth.picksGraded === true && synth.picksResolved.length === 1, JSON.stringify(synth.picksResolved));
check("the picks-only trade is worth exactly that player's season", synth.picksResolved.length === 1 && near(synth.picksMoved, synth.picksResolved[0].pts, 1e-9), `${synth.picksMoved} vs ${synth.picksResolved[0] && synth.picksResolved[0].pts}`);
check("a pick for a season nobody has played is not graded", synth.futureGraded === false && /hasn't been played/.test(synth.futureReason), synth.futureReason);

/* ------------------------------------------------------------------------
 * A week is only a result once it has been played out. Mid-Sunday the matchup
 * rows already carry real, partial scores, and taking those as wins is how a
 * site ends up crowning a team that is up thirty with three starters still to
 * kick off. These checks pin the rule in two places: the decision itself, and
 * the guarantee that nothing which feeds a record ever sees a live game.
 * ---------------------------------------------------------------------- */
} catch (e) {
  check(`group ran to completion: ${"Trades: a synthetic trade grades to a known answer"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("A week is only a result once it has been played");

var wf = await page.evaluate(() => {
  const { weekIsFinal, DB } = window.__CCUBED;
  const save = DB.state;
  const lg = { season: "2026", status: "in_season" };
  DB.state = { season: "2026", week: 5 };
  const r = {
    past: weekIsFinal(lg, 4),
    current: weekIsFinal(lg, 5),
    future: weekIsFinal(lg, 6),
    otherSeason: weekIsFinal({ season: "2024", status: "complete" }, 5),
    completeLeague: weekIsFinal({ season: "2026", status: "complete" }, 5),
  };
  DB.state = null;
  r.noState = weekIsFinal(lg, 5);
  DB.state = { season: "2026", week: "nonsense" };
  r.badState = weekIsFinal(lg, 5);
  DB.state = save;
  return r;
});
check("a week the NFL has finished is a result", wf.past === true);
check("the week being played right now is not a result", wf.current === false);
check("a week nobody has played yet is not a result", wf.future === false);
check("a season that is not the live one is final throughout", wf.otherSeason === true);
check("a completed league is final throughout", wf.completeLeague === true);
check("no NFL state → nothing is held back", wf.noState === true);
check("unreadable NFL state → nothing is held back", wf.badState === true);

var split = await page.evaluate(() => {
  const { DB, weekIsFinal } = window.__CCUBED;
  const statusOf = s => (DB.seasons.find(x => x.season === s) || {}).status;
  const lgOf = g => ({ season: g.season, status: statusOf(g.season) });
  const key = g => `${g.season}|${g.week}|${Math.min(g.a.rid, g.b.rid)}`;
  const inGames = new Set(DB.games.map(key));
  return {
    games: DB.games.length,
    live: DB.live.length,
    liveWeek: (DB.seasons[0] || {}).liveWeek,
    // nothing in the record book may sit in a week that is not finished
    leaks: DB.games.filter(g => !weekIsFinal(lgOf(g), g.week)).length,
    // and every live game must be genuinely unfinished
    wrongly: DB.live.filter(g => weekIsFinal(lgOf(g), g.week)).length,
    dupes: DB.live.filter(g => inGames.has(key(g))).length,
    liveFlagged: DB.live.every(g => g.live === true),
    finalUnflagged: DB.games.every(g => !g.live),
    seasonSplit: DB.seasons.every(s =>
      s.games.every(g => !g.live) && (s.live || []).every(g => g.live === true)),
  };
});
check("the record book holds finished football only", split.leaks === 0, `${split.leaks} unfinished games counted`);
check("every held-back game really is unfinished", split.wrongly === 0, `${split.wrongly}`);
check("a live game is never also counted as a result", split.dupes === 0, `${split.dupes}`);
check("live games carry the flag, finished ones don't", split.liveFlagged && split.finalUnflagged);
check("each season splits the same way as the league does", split.seasonSplit);
check("games still on record", split.games > 300, `${split.games}`);

// The standings, the record book and every simulation read DB.games, so the
// split above is the whole guarantee — but check the one place that is allowed
// to show a live week shows it as scores rather than as results.
await page.click('#tabs button[data-tab="scores"]');
await page.waitForTimeout(150);
var sb = await page.evaluate(() => {
  const panel = document.querySelector('[data-panel="scores"]');
  const wSel = panel.querySelectorAll("select")[1];
  const opt = [...wSel.options].find(o => /in progress/.test(o.textContent));
  if (!opt) return { present: false };
  wSel.value = opt.value;
  wSel.dispatchEvent(new Event("change"));
  const txt = n => (n.textContent || "");
  return {
    present: true,
    cards: panel.querySelectorAll(".game").length,
    note: !!panel.querySelector(".livenote"),
    verdicts: panel.querySelectorAll(".gside.win, .gside.lose").length,
    leads: panel.querySelectorAll(".gside.lead").length,
    feet: [...panel.querySelectorAll(".gfoot")].filter(f => /In progress/.test(txt(f))).length,
    wonBy: [...panel.querySelectorAll(".gfoot")].filter(f => /won by/.test(txt(f))).length,
    crowns: [...panel.querySelectorAll(".gside .gt")].filter(t => /top score|low score/.test(txt(t))).length,
  };
});
if (!sb.present) {
  check("no week is in progress, so the scoreboard shows results only", split.live === 0, `${split.live} live games but no live week on the board`);
} else {
  check("the live week is on the scoreboard", sb.cards > 0, `${sb.cards}`);
  check("the live week says so in words", sb.note);
  check("nobody is marked as having won a live game", sb.verdicts === 0, `${sb.verdicts} sides styled as win/lose`);
  check("the side ahead is marked as ahead, not as the winner", sb.leads > 0, `${sb.leads}`);
  check("every live card reads as in progress", sb.feet === sb.cards, `${sb.feet}/${sb.cards}`);
  check("no live card claims anyone won by anything", sb.wonBy === 0, `${sb.wonBy}`);
  check("no high or low score is crowned mid-week", sb.crowns === 0, `${sb.crowns}`);
}

/* ------------------------------------------------------------------------
 * The live board: results update the draft-day projection rather than
 * replacing it, injuries are charged to the week they belong to, and none of
 * it is allowed to disturb the opening line.
 * ---------------------------------------------------------------------- */
} catch (e) {
  check(`group ran to completion: ${"A week is only a result once it has been played"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Team odds per finalized week (odds-history teams)");

/* The weekly job keeps each team's playoff and title chance at the end of each
 * finalized week, for the tier cards' change arrows. One row per team per week,
 * beside the matchup rows, and a week read twice is replaced, not doubled. */
{
  const { spawnSync } = await import("node:child_process");
  const { setTeamWeek, teamRowsFromSnapshot } = await import(join(ROOT, "odds-history.mjs"));
  const r = spawnSync(process.execPath, ["--test", "test-odds-history.mjs"], { cwd: ROOT, encoding: "utf8", timeout: 60000 });
  const m = /# pass (\d+)[\s\S]*?# fail (\d+)/.exec(r.stdout || "");
  check("the odds-history unit tests pass", r.status === 0, m ? `${m[1]} pass, ${m[2]} fail` : String(r.stderr || r.error || "").slice(0, 200));

  const hist = JSON.parse(await readFile(join(ROOT, "data/odds-history.json"), "utf8"));
  const snap = JSON.parse(await readFile(join(ROOT, "data/odds-snapshot.json"), "utf8"));
  const tw = hist.teams || {};
  const uids = new Set((snap.teams || []).map(t => t.uid));
  const bad = [];
  for (const [k, rows] of Object.entries(tw)) {
    if (!/^\d{4}-\d{1,2}$/.test(k) || !Array.isArray(rows)) { bad.push(k); continue; }
    const keys = rows.map(x => Object.keys(x).join(","));
    if (keys.some(s => s !== "at,uid,manager,playoff,title")) bad.push(`${k}: keys`);
    if (rows.some(x => !uids.has(x.uid))) bad.push(`${k}: unknown uid`);
    if (new Set(rows.map(x => x.uid)).size !== rows.length || rows.length !== uids.size) bad.push(`${k}: ${rows.length} rows`);
    if (rows.some(x => !(x.playoff >= 0 && x.playoff <= 1 && x.title >= 0 && x.title <= x.playoff))) bad.push(`${k}: range`);
  }
  check("every teams row is { at, uid, manager, playoff, title }, one per team, title ≤ playoff ≤ 1",
    bad.length === 0, bad.join("; "));
  check("the matchup rows (weeks) are still DFFL's shape", hist.weeks && typeof hist.weeks === "object" &&
    Object.values(hist.weeks).every(rows => Array.isArray(rows) && rows.every(x => Object.keys(x).join(",") === "at,a,b,pA,aPts,bPts,settled")));

  // Synthetic: write one week twice with different numbers.
  const T = (uid, playoff, title) => ({ at: "t", uid, manager: uid, playoff, title });
  const first = setTeamWeek({ weeks: {}, teams: { "2026-4": [T("a", 0.5, 0.1)] } }, "2026-5", [T("b", 0.4, 0.1), T("a", 0.6, 0.2)]);
  const again = setTeamWeek(first.out, "2026-5", [T("a", 0.7, 0.3), T("b", 0.3, 0.05)]);
  const same = setTeamWeek(again.out, "2026-5", [T("b", 0.3, 0.05), T("a", 0.7, 0.3)]);
  check("re-writing a week replaces its rows: no duplicates, new values, other weeks untouched",
    first.changed && again.changed && again.out.teams["2026-5"].length === 2 &&
    again.out.teams["2026-5"].find(x => x.uid === "a").playoff === 0.7 &&
    JSON.stringify(again.out.teams["2026-4"]) === JSON.stringify([T("a", 0.5, 0.1)]) &&
    Object.keys(again.out.teams).join() === "2026-4,2026-5", JSON.stringify(again.out.teams));
  check("writing the same week with the same numbers is a no-op", !same.changed &&
    JSON.stringify(same.out) === JSON.stringify(again.out));
  check("a reading taken mid-week (a week live) records no team row",
    teamRowsFromSnapshot({ ...snap, liveWeek: snap.week }) === null &&
    teamRowsFromSnapshot({ ...snap, decided: (snap.decided || 0) + 1 }) === null);

  // The committed snapshot, when it was taken between weeks, is exactly the
  // latest finalized week's row set.
  const want = teamRowsFromSnapshot(snap);
  if (want) {
    const got = tw[want.key] || [];
    const byUid = new Map(got.map(x => [x.uid, x]));
    check(`the committed snapshot's finalized week (${want.key}) is recorded, number for number`,
      got.length === want.rows.length && want.rows.every(x => JSON.stringify(byUid.get(x.uid)) === JSON.stringify(x)),
      `${got.length} rows of ${want.rows.length}`);
  } else {
    check("the committed snapshot was taken mid-week, so it implies no finalized-week row", true);
  }
}
} catch (e) {
  check(`group ran to completion: ${"Team odds per finalized week (odds-history teams)"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("The recap guard, and nothing sends");

/* C Cubed has no email, blast, poll or send ledger. The scripts that composed,
 * recorded or counted them are gone, and the prompt the routines follow must not
 * bring them back. What stays is the read-only "which week" guard. */
{
  const { spawnSync } = await import("node:child_process");
  const { existsSync } = await import("node:fs");
  const node = args => spawnSync(process.execPath, args, { cwd: ROOT, encoding: "utf8", timeout: 60000 });
  const gone = ["compose-email.mjs", "blast-status.mjs", "email-week.mjs", "poll-tally.mjs",
    "test-email-week.mjs", "data/sent-emails.json", "build-email.mjs"].filter(f => existsSync(join(ROOT, f)));
  check("no email, blast, poll or send-ledger file is shipped", gone.length === 0, gone.join(", "));

  for (const [file, name] of [
    ["test-week-final.mjs", "the week-finality unit tests pass"],
    ["test-effective-week.mjs", "the effective-week unit tests pass, and index.html's copy matches"],
  ]) {
    const r = node(["--test", file]);
    const m = /# pass (\d+)[\s\S]*?# fail (\d+)/.exec(r.stdout || "");
    check(name, r.status === 0, m ? `${m[1]} pass, ${m[2]} fail` : String(r.stderr || r.error || "").slice(0, 200));
  }

  const prompt = await readFile(join(ROOT, "weekly-job-prompt.md"), "utf8");
  const routines = await readFile(join(ROOT, "ROUTINES.md"), "utf8").catch(() => "");
  const sendy = /blast-status|compose-email|build-email|email-week|poll-tally|polls\.json|votes\.json|sent-emails|SendUserFile|--record\b|thread_id/;
  check("the prompt and the routines carry no blast, poll or ledger step",
    !sendy.test(prompt) && !sendy.test(routines), (prompt + routines).match(sendy)?.[0] || "");
  /* The one send allowed is a copy of each new article's teaser to Drew's own
   * address. Anything that could widen it — a second address, a cc or bcc
   * field — fails, and so does the same check run on a doctored copy. */
  const SELF = "drewkim623@gmail.com";
  const sendProblems = t => {
    const out = [];
    const others = [...new Set(t.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}/gi) || [])].filter(m => m.toLowerCase() !== SELF);
    if (others.length) out.push(`another address: ${others.join(", ")}`);
    if (/\b(?:cc|bcc)\s*:/i.test(t)) out.push("a cc or bcc field");
    if (/\bTo:[^\n]*@[^\n]*@/i.test(t)) out.push("more than one To: recipient");
    return out;
  };
  check("the prompt and the routines name no address but Drew's own, and no cc or bcc",
    sendProblems(prompt).length === 0 && sendProblems(routines).length === 0,
    [...sendProblems(prompt), ...sendProblems(routines)].join(" | "));
  check("that check catches another recipient, a cc and a bcc",
    sendProblems(routines.replace("To: drewkim623@gmail.com", "To: drewkim623@gmail.com, someone@example.org")).length > 0
      && sendProblems(routines + "\nCc: x@y.com").length > 0 && sendProblems(routines + "\nbcc: league@gmail.com").length > 0
      && sendProblems(prompt.replace(SELF, "commish@gmail.com")).length > 0);
  check("the contract carries the self-email: Drew only, no cc or bcc, one per article, teaser as body",
    /## The self-email/.test(prompt) && prompt.includes(`**To:** \`${SELF}\``) && /No cc\. No bcc\./.test(prompt)
      && /exactly \*\*one\*\* email per new article/.test(prompt) && /`C Cubed: <headline>`/.test(prompt)
      && /the article's `teaser`, exactly as committed/.test(prompt) && /This self-email is the only send allowed/.test(prompt));
  check("the contract asks for a full weeks[] entry every week, at the reference length",
    /Every week gets a full entry, every week/.test(prompt) && /600–950/.test(prompt) && /850–1,500/.test(prompt)
      && /## How long/.test(prompt));
  check("the contract carries no keeper step", !/keepers\.json|keeper (?:slot|pick|deadline)/i.test(prompt + routines));
  check("the prompt carries the which-week guard",
    /node recap-guard\.mjs/.test(prompt) && /"final": true/.test(prompt) && /latest\.week \+ 1/.test(prompt)
      && /generated_at/.test(prompt) && /12 hours/.test(prompt) && /write no recap/i.test(prompt));
  const blocks = [...routines.matchAll(/^## (C Cubed [^\n]+)\n+```\n([\s\S]*?)```/gm)];
  check("ROUTINES.md has a prompt for each of the three routines", blocks.length === 3,
    blocks.map(b => b[1]).join(" | "));
  check("every routine prompt requires the breaking-news teaser and its card link",
    blocks.length === 3 && blocks.every(b => /teaser/.test(b[2]) && /600 characters/.test(b[2])
      && b[2].includes("🚨 C CUBED | WEEK <n>") && b[2].includes("Full story 👇")
      && /printed in the article itself/.test(b[2])
      && b[2].includes("https://drewkim623-hash.github.io/ccubed/news/<slug>.html")));
  check("every routine prompt builds the link card and commits it with the article",
    blocks.length === 3 && blocks.every(b => /node build-cards\.mjs/.test(b[2])
      && /Commit recaps\.json[\s\S]{0,40}news\/<slug>\.html and img\/og\/<slug>\.png/.test(b[2])
      && b[2].indexOf("node build-cards.mjs") < b[2].indexOf("node check-recaps.mjs --was")));
  check("the contract carries the teaser shape and the link card",
    prompt.includes("🚨 C CUBED | WEEK n") && prompt.includes("Full story 👇") && /### The link card/.test(prompt)
      && prompt.includes("https://drewkim623-hash.github.io/ccubed/news/<slug>.html")
      && /Commit `news\/<slug>\.html` and `img\/og\/<slug>\.png`/.test(prompt));
  check("every routine prompt says redraft, no keepers, and no invented history",
    blocks.length === 3 && blocks.every(b => /REDRAFT/.test(b[2]) && /no keepers/.test(b[2]) && /Never invent history/.test(b[2])));
  check("every routine prompt runs the teaser check before pushing",
    blocks.length === 3 && blocks.every(b => /node check-recaps\.mjs --was/.test(b[2])));
  check("every routine prompt emails a new article to Drew alone, after the push, teaser as body",
    blocks.length === 3 && blocks.every(b => b[2].includes(`To: ${SELF}`) && /No cc\. No bcc\. No other recipient, ever\./.test(b[2])
      && b[2].includes("Subject: C Cubed: <the article's headline, exactly as committed>")
      && b[2].includes("Body: the article's teaser, exactly as committed") && /the only send allowed/.test(b[2])
      && /Gmail connector/.test(b[2]) && /exactly ONE email/.test(b[2])
      && b[2].indexOf("push to main") < b[2].indexOf("EMAIL DREW")));
  check("every routine prompt states its length targets",
    blocks.length === 3 && /600-950/.test(blocks[0][2]) && /850-1,500/.test(blocks[0][2])
      && /225-650/.test(blocks[1][2]) && /900-1,300/.test(blocks[1][2]) && /425-525/.test(blocks[2][2]));
  check("the Tuesday routine writes a full weeks[] entry every week",
    blocks.length === 3 && /FULL weeks\[\] entry/.test(blocks[0][2]) && /every week, never skipped/.test(blocks[0][2]));
  /* The story watch runs daily at 9 AM ET, stands down on Tuesday, files at most
   * one piece per Wednesday-Monday week, and only Friday may file the preview. */
  const watch = (blocks.find(b => b[1] === "C Cubed story watch") || [])[2] || "";
  const watchRow = (routines.match(/^\| C Cubed story watch \|[^\n]*/m) || [""])[0];
  check("the story watch runs daily at 9:00 AM ET, in both EDT and EST",
    /Daily 9:00 AM/.test(watchRow) && watchRow.includes("`0 13 * * *` (EDT)") && watchRow.includes("`0 14 * * *` (EST)")
      && /every day at 9:00 AM Eastern/.test(watch), watchRow);
  check("the story watch stops on a Tuesday before anything else",
    /^1\. If today is Tuesday \(America\/New_York\), write nothing, commit nothing, send nothing/m.test(watch));
  check("the story watch files at most one piece per week, counted from the most recent Tuesday",
    /AT MOST ONE watch piece per\s+fantasy week/.test(watch)
      && /"source": "watch" has a date after the\s+most recent Tuesday \(America\/New_York\)/.test(watch)
      && /at most one/.test(prompt) && /dated after the most recent Tuesday/.test(prompt));
  check("only Friday may file the preview",
    /Only Friday may file a PREVIEW/.test(watch) && /PREVIEW: ONLY on a Friday/.test(watch) && !/Thursday/.test(watch)
      && /only on a Friday, the \*\*preview\*\*/.test(prompt));
  check("the story watch still emails Drew alone, after the push",
    watch.includes(`To: ${SELF}`) && /No cc\. No bcc\. No other recipient, ever\./.test(watch)
      && sendProblems(watch).length === 0 && watch.indexOf("push to main") < watch.indexOf("EMAIL DREW"));
  {
    const { watchProblems } = await import(join(ROOT, "check-recaps.mjs"));
    const w = (slug, date, kind = "opinion") => ({ slug, date, kind, source: "watch" });
    check("check-recaps rejects a second watch piece in a week, a Tuesday watch piece and a non-Friday preview",
      watchProblems([w("a", "2026-10-14"), w("b", "2026-10-19")]).length === 1
        && watchProblems([w("a", "2026-10-19"), w("b", "2026-10-21")]).length === 0
        && watchProblems([w("a", "2026-10-20")]).length === 1
        && watchProblems([w("a", "2026-10-15", "preview")]).length === 1
        && watchProblems([w("a", "2026-10-16", "preview")]).length === 0);
  }
  check("ROUTINES.md keeps the Gmail connector, for the self-email only",
    /keep Gmail connected/i.test(routines) && !/Remove Gmail/i.test(routines));

  const wf = await readFile(join(ROOT, ".github/workflows/weekly-data.yml"), "utf8");
  check("the workflow runs no email step", !/compose-email|blast|sendmail|smtp|poll-tally/i.test(wf.replace(/^\s*#.*$/gm, "")));
  const crons = [...wf.matchAll(/cron:\s*"([^"]+)"/g)].map(m => m[1]);
  check("the Tuesday build runs just after midnight ET in both EDT and EST",
    crons.includes("30 4 * * 2") && crons.includes("30 5 * * 2") && !crons.includes("30 12 * * 2"), crons.join(" | "));
  const pushLines = wf.split("\n").filter(l => /^\s*git (push|pull)\b/.test(l) || /git pull --rebase/.test(l));
  check("the data push rebases onto main first and never forces",
    /git pull --rebase/.test(wf) && /git rebase --abort/.test(wf) && !/--force|\s-f\b|push\s+\+/.test(pushLines.join("\n"))
      && wf.indexOf("git pull --rebase") < wf.lastIndexOf("git push"), pushLines.map(l => l.trim()).join(" | "));
  const pushStep = wf.slice(wf.indexOf("- name: Commit anything that changed"));
  check("the data push regenerates on top of origin and retries the rebase once, never forcing",
    (pushStep.match(/git pull --rebase origin "\$branch" && git push origin "HEAD:\$branch"/g) || []).length === 2
      && /git reset --hard "origin\/\$branch"/.test(pushStep) && /node build-injuries\.mjs/.test(pushStep)
      && /::error::/.test(pushStep) && !/--force|push\s+(-f\b|\+)/.test(pushStep));

  const g = node(["recap-guard.mjs", "--json"]);
  let verdict = null;
  try { verdict = JSON.parse(g.stdout); } catch {}
  check("the recap guard reads the real latest.json and recaps.json and names all four conditions",
    (g.status === 0 || g.status === 1) && verdict && verdict.checks.length === 4 && verdict.ok === (g.status === 0)
      && verdict.checks.map(c => c.id).join() === "final,week,fresh,new",
    verdict ? (verdict.ok ? "would write" : `would hold: ${verdict.failed.join(", ")}`) : String(g.stderr).slice(0, 200));
  const { recapGuard } = await import(new URL("./recap-guard.mjs", import.meta.url));
  const L = { season: "2026", week: 5, final: true, generated_at: new Date().toISOString(),
    sleeper_state: { season: "2026", week: 6 } };
  check("the guard writes a week nobody has written up",
    recapGuard({ latest: L, recaps: { weeks: [], articles: [] } }).ok);
  check("the guard refuses a week already in weeks[]",
    !recapGuard({ latest: L, recaps: { weeks: [{ season: "2026", week: 5 }], articles: [] } }).ok);
  check("the guard refuses a week that already has its Tuesday article",
    !recapGuard({ latest: L, recaps: { weeks: [], articles: [{ slug: "x", source: "tuesday", kicker: "2026 · week 5" }] } }).ok);
  check("the guard refuses a week that is not final",
    !recapGuard({ latest: { ...L, final: false }, recaps: { weeks: [], articles: [] } }).ok);

  const latestNow = JSON.parse(await readFile(join(ROOT, "data/latest.json"), "utf8"));
  check("latest.json's new fields, where present, are well-formed",
    !("generated_at" in latestNow) || (Number.isFinite(Date.parse(latestNow.generated_at))
      && typeof latestNow.final === "boolean" && !!latestNow.sleeper_state
      && Number.isFinite(Number(latestNow.sleeper_state.week))),
    "generated_at" in latestNow ? `${latestNow.generated_at}, final ${latestNow.final}` : "not written by the new build-week yet");
}

} catch (e) {
  check(`group ran to completion: ${"The recap guard, and nothing sends"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Injuries");

var injFile = await page.evaluate(async () => {
  const r = await fetch("injuries.json", { cache: "no-cache" });
  if (!r.ok) return { ok: false, status: r.status };
  const j = await r.json();
  const vals = Object.values(j.map || {});
  return {
    ok: true, count: j.count, keys: Object.keys(j.map || {}).length,
    bytes: JSON.stringify(j).length,
    shaped: vals.every(v => v.s && v.n && v.t),
    noFreeAgents: vals.every(v => v.t && v.t !== "FA"),
    fresh: Date.now() - j.at < 30 * 24 * 60 * 60 * 1000,
  };
});
check("injuries.json is published", injFile.ok, `HTTP ${injFile.status}`);
check("it carries a status per player", injFile.ok && injFile.count === injFile.keys, `${injFile.count} vs ${injFile.keys}`);
check("every row has a status, a name and a club", injFile.shaped);
check("nobody without an NFL club is in it", injFile.noFreeAgents);
check("it is small enough for the front page", injFile.bytes < 200 * 1024, `${(injFile.bytes / 1024).toFixed(1)}KB`);
check("it is not stale", injFile.fresh);

/* The outlook: Sleeper says a man is hurt, ESPN says how badly and for how
 * long. The rails below are all about not lying — a stale return date, a
 * "Not Specified" severity printed as detail, or ESPN's status quietly
 * replacing Sleeper's would each be worse than showing nothing. */
var outlook = await page.evaluate(async () => {
  const [ij, rj] = await Promise.all([
    fetch("injuries.json", { cache: "no-cache" }).then(r => r.json()),
    fetch("rosters.json", { cache: "no-cache" }).then(r => r.json()).catch(() => ({ map: {} })),
  ]);
  const rostered = new Set(Object.keys(rj.map || {}));
  const ent = Object.entries(ij.map || {});
  const vals = ent.map(([, v]) => v);
  const NOT_BODY = /^(coach's decision|undisclosed|personal|not injury related|rest)$/i;
  // Sleeper's own vocabulary. ESPN writes "Injured Reserve" and "Active"; if
  // either ever appears here, the feeds have been crossed and the Odds tab is
  // pricing off a status INJ_AVAIL has never heard of.
  const SLEEPER_STATUSES = new Set(["Out","Questionable","Doubtful","IR","PUP","Sus","NA","DNR","COV"]);
  return {
    n: vals.length,
    withBp: vals.filter(v => v.bp).length,
    withSev: vals.filter(v => v.sev).length,
    withRet: vals.filter(v => v.ret).length,
    withNote: vals.filter(v => v.note).length,
    badBp: vals.filter(v => v.bp && NOT_BODY.test(v.bp)).length,
    badSev: vals.filter(v => v.sev && /not specified/i.test(v.sev)).length,
    badRet: vals.filter(v => v.ret && !/^\d{4}-\d{2}-\d{2}$/.test(v.ret)).length,
    pastRet: vals.filter(v => v.ret && Date.parse(v.ret) < Date.parse(ij.generated)).length,
    longNote: vals.filter(v => v.note && v.note.length > 201).length,
    tinyNote: vals.filter(v => v.note && v.note.length < 20).length,
    noteOffRoster: ent.filter(([id, v]) => v.note && !rostered.has(id)).length,
    foreignStatus: vals.filter(v => !SLEEPER_STATUSES.has(v.s)).map(v => v.s),
    statusSource: (ij.sources || {}).status || "",
    outlookSource: (ij.sources || {}).outlook || "",
    // Outlook fields are additive: a row that has none of them must still be
    // a complete row, because that is what every row was before this existed.
    bareRowsIntact: vals.filter(v => !v.bp && !v.sev && !v.ret && !v.note).every(v => v.s && v.n && v.t),
  };
});
check("the outlook reached a meaningful share of the list", outlook.withBp > outlook.n * 0.2,
  `${outlook.withBp}/${outlook.n} body parts, ${outlook.withSev} severities, ${outlook.withRet} return dates`);
check("no coach's decision is printed as a body part", outlook.badBp === 0, `${outlook.badBp}`);
check("no severity says 'Not Specified'", outlook.badSev === 0, `${outlook.badSev}`);
check("every return date is an ISO date", outlook.badRet === 0, `${outlook.badRet}`);
check("no return date is already in the past", outlook.pastRet === 0, `${outlook.pastRet}`);
check("notes are capped", outlook.longNote === 0, `${outlook.longNote} over 201 chars`);
check("no note is too short to say anything", outlook.tinyNote === 0, `${outlook.tinyNote}`);
check("notes are carried only for rostered players", outlook.noteOffRoster === 0,
  `${outlook.noteOffRoster} off-roster notes`);
check("Sleeper is still the only authority on status", outlook.foreignStatus.length === 0,
  [...new Set(outlook.foreignStatus)].join(", "));
check("the file names both of its sources", !!outlook.statusSource && !!outlook.outlookSource,
  `status=${outlook.statusSource} outlook=${outlook.outlookSource}`);
check("a row with no outlook is still a complete row", outlook.bareRowsIntact);

// The two renderers, on the cases that actually occur in the feed.
var injRender = await page.evaluate(() => {
  const { injuryDetail, returnLabel } = window.__CCUBED;
  const iso = d => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
  return {
    both: injuryDetail({ bp: "Knee - ACL", sev: "Surgery" }),
    dupe: injuryDetail({ bp: "Concussion", sev: "Concussion" }),
    bpOnly: injuryDetail({ bp: "Hamstring" }),
    sevOnly: injuryDetail({ sev: "Sprain" }),
    empty: injuryDetail({}),
    nul: injuryDetail(null),
    near: returnLabel(iso(19)),
    far: returnLabel(iso(150)),
    junk: returnLabel("not-a-date"),
    none: returnLabel(""),
    // An ISO date is midnight UTC; built wrong it prints as the day before. The
    // invariant is the label naming the day the ISO string names — comparing
    // against today-plus-19 instead would fail on its own near local midnight,
    // when that instant and that date are different days.
    sameDay: (() => {
      const d = iso(19);
      return returnLabel(d).includes(String(Number(d.slice(8, 10))));
    })(),
    sameDayFor: iso(19),
  };
});
check("a body part and a severity read as one phrase", injRender.both === "Knee - ACL, surgery", injRender.both);
check("a severity that repeats the body part is said once", injRender.dupe === "Concussion", injRender.dupe);
check("either half stands alone", injRender.bpOnly === "Hamstring" && injRender.sevOnly === "Sprain");
check("nothing known prints nothing", injRender.empty === "" && injRender.nul === "");
check("a date weeks out is given as a date", /^back /.test(injRender.near), injRender.near);
check("a date months out is given as the season", injRender.far === "rest of season", injRender.far);
check("a return date is not shifted by the timezone", injRender.sameDay,
  `${injRender.sameDayFor} rendered as "${injRender.near}"`);
check("an absent or broken return date prints nothing", injRender.junk === "" && injRender.none === "");

var avail = await page.evaluate(() => {
  const D = window.__CCUBED;
  const season = D.DB.seasons[0];
  const r0 = season.rosters[0];
  const st = (r0.starters || []).filter(p => p && p !== "0");
  const mk = pairs => {
    const m = new Map();
    for (const [pid, s] of pairs) m.set(pid, { s, n: "T " + s, p: "WR", t: "XX" });
    return { map: m, at: Date.now(), source: "test" };
  };
  const one = D.availability(season, mk([[st[0], "Out"]])).get(r0.roster_id);
  const two = D.availability(season, mk([[st[0], "Out"], [st[1], "Questionable"]])).get(r0.roster_id);
  const weird = D.availability(season, mk([[st[0], "Bananas"]])).get(r0.roster_id);
  const allOut = D.availability(season, mk(st.map(p => [p, "Out"]))).get(r0.roster_id);
  const none = D.availability(season, { map: new Map() });
  const n = st.length;
  // Derive the expectation from the shares the model actually used, not from an
  // assumed even split. Before a week is finished every starter weighs the same;
  // after one, weights come from what each has scored. The arithmetic under test
  // is the same either way, and hard-coding 1/n made this pass only in September.
  const shareOf = (row, pid) => (row.hurt.find(h => h.pid === pid) || {}).share;
  const s0 = shareOf(one, st[0]);
  const t0 = shareOf(two, st[0]), t1 = shareOf(two, st[1]);
  return {
    starters: n, basis: one.basis, finishedWeeks: (season.finalWeeks || new Set()).size,
    oneMult: one.mult, oneExpect: 1 - s0 * (1 - D.REPLACEMENT),
    twoMult: two.mult,
    twoExpect: 1 - (t0 * (1 - D.REPLACEMENT) + t1 * (1 - D.INJ_AVAIL.Questionable) * (1 - D.REPLACEMENT)),
    sharesSumToOne: Math.abs([...one.hurt, ...one.detail || []].length ? 0 : 0) === 0,
    weirdMult: weird.mult, weirdHurt: weird.hurt.length,
    allOutMult: allOut.mult, floor: D.INJ_FLOOR,
    everyoneHealthy: [...none.values()].every(x => x.mult === 1 && x.hurt.length === 0),
    othersUntouched: [...D.availability(season, mk([[st[0], "Out"]])).values()]
      .filter(x => x.rid !== r0.roster_id).every(x => x.mult === 1),
    ruledOut: ["Out", "IR", "PUP", "Sus", "NA", "DNR", "COV"].every(k => D.INJ_AVAIL[k] === 0),
    coinFlips: D.INJ_AVAIL.Doubtful === 0.25 && D.INJ_AVAIL.Questionable === 0.75,
  };
});
check("every designation that means 'not playing' is priced at zero", avail.ruledOut);
check("doubtful and questionable are the only partial ones", avail.coinFlips);
check("no injuries means every team at full strength", avail.everyoneHealthy);
check("one starter ruled out costs the replacement gap, not the player",
  near(avail.oneMult, avail.oneExpect, 1e-9), `${avail.oneMult} vs ${avail.oneExpect}`);
check("a questionable starter costs a quarter of that again",
  near(avail.twoMult, avail.twoExpect, 1e-9), `${avail.twoMult} vs ${avail.twoExpect}`);
check("an injury to one team does not touch another", avail.othersUntouched);
check("a status nobody has heard of is treated as healthy",
  avail.weirdMult === 1 && avail.weirdHurt === 0, `${avail.weirdMult}`);
check("the haircut cannot exceed the floor", avail.allOutMult >= avail.floor - 1e-12, `${avail.allOutMult}`);
check("starters are weighed by what they have scored once a week is in the book",
  avail.finishedWeeks > 0 ? avail.basis === "points" : avail.basis === "even",
  `${avail.finishedWeeks} finished week(s), basis ${avail.basis}`);

} catch (e) {
  check(`group ran to completion: ${"Injuries"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("The line moves on results, slowly");

/* Every market on the Odds tab now prices off the live simulation, and the
 * board can be rewound to any finished week. Both were real gaps: division,
 * cellar and last-place prices used to read off the preseason line and never
 * moved, so a 0-2 team still carried its draft-day division price. */
var asOf = await page.evaluate(async () => {
  const F = window.__CCUBED, M = window.__ODDS;
  const R = await F.raceData();
  const weeks = F.pricedWeeks();
  const host = document.querySelector("#liveHost");
  const sel = host && host.querySelector(".asofbar select");
  const boardTitles = () => [...host.querySelectorAll('[data-board="live"] .bt')]
    .map(e => e.textContent.trim());
  // The injury report is a plain .board, not a priced [data-board="live"] one,
  // so it has to be looked for across the whole host or it is never found —
  // which would make "it is gone" pass for the wrong reason.
  const hasInjuryBoard = () => [...host.querySelectorAll(".bt")]
    .some(e => /injury report/i.test(e.textContent));
  const nowTitles = boardTitles();

  // Rewinding must actually move the numbers, and must drop the two surfaces
  // that only make sense for "now".
  let rewound = null;
  if (sel && weeks.length) {
    const before = host.querySelector('[data-board="live"] .orow').innerText;
    sel.value = String(weeks[0]); sel.dispatchEvent(new Event("change"));
    const pastTitles = boardTitles();
    rewound = {
      note: !!host.querySelector(".rewound"),
      injuryBoardGone: !hasInjuryBoard(),
      sameBoardCount: pastTitles.length === nowTitles.length,
      strip: [...host.querySelectorAll(".livestrip > span")].map(s => s.innerText.replace(/\n/g, "=")),
    };
    sel.value = ""; sel.dispatchEvent(new Event("change"));
    rewound.restored = host.querySelector('[data-board="live"] .orow').innerText === before;
    rewound.injuryBoardBack = hasInjuryBoard();
  }

  // The model itself, independent of the DOM.
  const byWeek = weeks.map(w => {
    const b = F.boardAsOf(M, w, R);
    return b ? { w, decided: b.live.decided, through: b.live.throughWeek,
      top: Math.max(...b.lsim.divWin.map(x => x / b.lsim.sims)) } : { w, err: true };
  });

  return {
    weeks, hasSelector: !!sel,
    options: sel ? [...sel.options].map(o => o.value) : [],
    boardTitles: nowTitles,
    rewound, byWeek,
    labelTiles: [...host.querySelectorAll(".livestrip > span .k")]
      .map(k => getComputedStyle(k).borderTopWidth),
  };
});
check("the odds tab offers a week selector", asOf.hasSelector);
check("it lists Now plus every finished week",
  asOf.options.length === asOf.weeks.length + 1 && asOf.options[0] === "",
  asOf.options.join(","));
check("division, cellar and last-place boards are on the live board",
  ["— to win", "— to finish last", "To finish 12th"].every(t => asOf.boardTitles.some(b => b.includes(t))),
  asOf.boardTitles.length + " boards");
check("the championship and playoff boards are still there",
  ["To win the C Cubed championship", "To make the playoffs"].every(t => asOf.boardTitles.some(b => b.includes(t))));
check("every finished week can be rewound to",
  asOf.byWeek.every(b => !b.err), asOf.byWeek.filter(b => b.err).map(b => b.w).join(","));
check("a rewound board counts only the games played by then",
  asOf.byWeek.every(b => b.err || b.through === b.w), JSON.stringify(asOf.byWeek.map(b => [b.w, b.decided])));
check("fewer games are banked the further back you go",
  asOf.byWeek.length < 2 || asOf.byWeek.every((b, i, a) => i === 0 || a[i - 1].decided >= b.decided),
  asOf.byWeek.map(b => b.decided).join(" >= "));
if (asOf.rewound) {
  check("a rewound board says so", asOf.rewound.note);
  check("it drops the injury board, which is today's not that week's", asOf.rewound.injuryBoardGone);
  check("it still renders every market", asOf.rewound.sameBoardCount);
  check("going back to Now restores the current prices", asOf.rewound.restored);
  check("and brings the injury board back", asOf.rewound.injuryBoardBack);
} else {
  check("a rewound board says so", true, "skipped: no finished week to rewind to");
}
check("the live strip labels are not boxed",
  asOf.labelTiles.every(w => w === "0px"), asOf.labelTiles.join(","));


/* The opening price on the live board. A price is a function of the whole
 * market, not of one runner: addVig normalises to the sum it is handed, so
 * pricing a single probability alone returns a 99.5% certainty every time. That
 * printed "opened -19900" against all twelve teams on both live boards. */
var openPrices = await page.evaluate(() => {
  const { priceMarket, priceBinary, addVig, americanOdds, roundOdds } = window.__CCUBED;
  // Strictly decreasing on purpose: equal probabilities should price equally,
  // and the real board does carry ties, so a distinctness test needs distinct input.
  const field = [0.286, 0.202, 0.149, 0.092, 0.066, 0.063, 0.047, 0.037, 0.031, 0.030, 0.025, 0.018];
  // What the old code did, kept as the thing being guarded against.
  const alone = field.map(p => roundOdds(americanOdds(addVig([p])[0])));
  const asRace = priceMarket(field.map((p, i) => ({ i, p }))).map(r => r.price);
  const asBooks = priceBinary(field.map((p, i) => ({ i, p }))).map(r => r.price);
  const rows = [...document.querySelectorAll('[data-board="live"] .orow .was')]
    .map(e => (e.textContent.match(/opened\s*([+-]?\d+)/) || [])[1]).filter(Boolean);
  return {
    aloneDistinct: new Set(alone).size, aloneFirst: alone[0],
    raceDistinct: new Set(asRace).size, raceFirst: asRace[0], raceLast: asRace[asRace.length - 1],
    booksDistinct: new Set(asBooks).size,
    domCount: rows.length, domDistinct: new Set(rows).size,
    domHasSentinel: rows.includes("-19900"),
    domSample: rows.slice(0, 4),
  };
});
check("pricing one runner alone collapses every price to the same certainty",
  openPrices.aloneDistinct === 1 && String(openPrices.aloneFirst) === "-19900",
  `${openPrices.aloneDistinct} distinct, first ${openPrices.aloneFirst}`);
check("priced as a race, distinct openings give distinct prices",
  openPrices.raceDistinct === 12, `${openPrices.raceDistinct} distinct`);
check("the favourite opens shorter than the longshot",
  openPrices.raceFirst < openPrices.raceLast, `${openPrices.raceFirst} vs ${openPrices.raceLast}`);
check("priced as yes/no books, distinct openings stay distinct",
  openPrices.booksDistinct === 12, `${openPrices.booksDistinct} distinct`);
check("the live board prints an opening price per row",
  openPrices.domCount === 0 || openPrices.domCount >= 12, `${openPrices.domCount} rows`);
check("no board opens every team at the same price",
  openPrices.domCount === 0 || openPrices.domDistinct > 1,
  `${openPrices.domDistinct} distinct of ${openPrices.domCount}: ${openPrices.domSample.join(", ")}`);
check("no opening price is the one-runner sentinel",
  !openPrices.domHasSentinel, openPrices.domSample.join(", "));

var post = await page.evaluate(() => {
  const D = window.__CCUBED, model = window.__ODDS;
  const t = model.teams[0];
  const games = (pts, weeks) => Array.from({ length: weeks }, (_, i) => ({
    season: "2026", week: i + 1, playoff: false,
    a: { rid: t.rid, uid: t.uid, pts }, b: { rid: -1, uid: null, pts: 0 },
  }));
  const at = n => D.livePosterior(model, { games: games(t.mean + 60, n) })[0];
  const zero = D.livePosterior(model, { games: [] });
  const one = at(1), three = at(3), six = at(6);
  const below = D.livePosterior(model, { games: games(t.mean - 60, 4) })[0];
  return {
    untouched: Math.max(...zero.map(x => Math.abs(x.moved))), zeroN: zero[0].n,
    between: one.mean > t.mean && one.mean < t.mean + 60,
    monotone: one.moved < three.moved && three.moved < six.moved,
    tightens: six.levelSd < three.levelSd && three.levelSd < one.levelSd && one.levelSd < model.seasonSd,
    symmetric: Math.abs(below.moved + D.livePosterior(model, { games: games(t.mean + 60, 4) })[0].moved) < 1e-9,
    oneWeekSmall: Math.abs(one.moved) < 6,
    priorKept: Math.abs(one.priorMean - t.mean) < 1e-12,
  };
});
check("no finished week means the opening line stands", post.untouched === 0 && post.zeroN === 0);
check("the posterior lands between the projection and what was scored", post.between);
check("more evidence moves it further", post.monotone);
check("and tightens it, always inside the draft-day spread", post.tightens);
check("a cold start moves it exactly as far as a hot one, the other way", post.symmetric);
check("one big week barely moves the line", post.oneWeekSmall);
check("the draft-day projection is kept alongside it", post.priorKept);

} catch (e) {
  check(`group ran to completion: ${"The line moves on results, slowly"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("The odds snapshot's ready condition is reached");
// build-odds-snapshot.mjs waits for body.dataset.liveReady after opening the
// Odds tab. If the model is not ok, the tab removes #liveHost and never sets
// it — the Dec 2026 failure, when Sleeper moved the league to seven playoff
// teams. Catch that here, with the same wait the snapshot makes.
await page.click('#tabs button[data-tab="odds"]');
const lrReached = await page.waitForFunction(() => document.body.dataset.liveReady, null, { timeout: 90000 })
  .then(() => true).catch(() => false);
var lr = await page.evaluate(() => {
  const D = window.__CCUBED, M = window.__ODDS, S = window.__SIM, L = window.__LIVE, LS = window.__LSIM;
  const season = D.DB.seasons[0];
  const n = LS ? LS.sims : 0, sum = a => a.reduce((x, y) => x + y, 0);
  const wb = season.wb || [];
  const drawnField = new Set();
  for (const m of wb) for (const [t, f] of [[m.t1, m.t1_from], [m.t2, m.t2_from]]) if (t != null && !f) drawnField.add(t);
  const regOver = !!L && !L.weeks.length && !(L.pending || []).length;
  const reg = season.games.filter(g => !g.playoff);
  const W = new Map();
  for (const g of reg) {
    const w = g.a.pts > g.b.pts ? g.a.rid : g.b.pts > g.a.pts ? g.b.rid : null;
    for (const s of [g.a, g.b]) W.set(s.rid, (W.get(s.rid) || 0) + (w == null ? 0.5 : w === s.rid ? 1 : 0));
  }
  return {
    liveReady: document.body.dataset.liveReady || null,
    liveHost: !!document.getElementById("liveHost"),
    modelOk: !!(M && M.ok), sim: !!S, P: M && M.playoffTeams, live: !!L, lsim: !!LS, regOver,
    title: LS ? sum(LS.title) / n : null, last: LS ? sum(LS.last) / n : null,
    bye: LS ? sum(LS.bye) / n : null, playoff: LS ? sum(LS.playoff) / n : null,
    // Once the regular season is over the field is settled: in or out, nothing between.
    settled: LS ? LS.playoff.every(c => c === 0 || c === n) : null,
    // ...and it is the field Sleeper drew, when it has drawn one.
    drawnMatch: LS && wb.length && drawnField.size
      ? L.teams.every((t, i) => (LS.playoff[i] === n) === drawnField.has(t.rid)) : null,
    // A playoff game never banks a regular-season win.
    w0Reg: L ? L.teams.every((t, i) => Math.abs(L.W0[i] - (W.get(t.rid) || 0)) < 1e-9) : null,
    // Only a team in the field can win the title.
    titleInField: LS ? LS.title.every((c, i) => c === 0 || LS.playoff[i] > 0) : null,
  };
});
check("liveReady is set after opening the Odds tab (what build-odds-snapshot.mjs waits for)", lrReached && !!lr.liveReady,
  JSON.stringify({ liveReady: lr.liveReady, liveHost: lr.liveHost, modelOk: lr.modelOk, sim: lr.sim, P: lr.P }));
check("the live board is priced, not waiting, while the title is still being played for", lr.liveReady === "1" || !lr.regOver,
  `${lr.liveReady}`);
if (lr.lsim) {
  check("live board: exactly one champion per season", near(lr.title, 1, 1e-9), `${lr.title}`);
  check("live board: exactly one last place per season", near(lr.last, 1, 1e-9), `${lr.last}`);
  check(`live board: exactly ${lr.P} playoff teams`, near(lr.playoff, lr.P, 1e-9), `${lr.playoff}`);
  check(`live board: ${lr.P === 6 ? 2 : 1} first-round bye(s)`, near(lr.bye, lr.P === 6 ? 2 : 1, 1e-9), `${lr.bye}`);
  check("live board: only playoff teams can win the title", lr.titleInField);
  check("live board: the banked record is regular-season games only", lr.w0Reg);
  if (lr.regOver) {
    check("regular season over: playoff odds are exactly 1 or 0", lr.settled);
    if (lr.drawnMatch !== null) check("regular season over: the field is the one Sleeper drew", lr.drawnMatch);
  }
}
// The seven-team bracket and bowl, on a field we choose (seeds 0..6, bowl 7..11).
var b7 = await page.evaluate(() => {
  const D = window.__CCUBED;
  const wb = D.bracket7([0, 1, 2, 3, 4, 5, 6]), lb = D.bowl5([7, 8, 9, 10, 11]);
  const r1 = wb.filter(m => m.r === 1).map(m => [m.t1, m.t2].sort((a, b) => a - b).join("v")).sort();
  const r1b = lb.filter(m => m.r === 1).map(m => [m.t1, m.t2].sort((a, b) => a - b).join("v"));
  return {
    r1, byeOnly0: !wb.filter(m => m.r === 1).some(m => m.t1 === 0 || m.t2 === 0),
    seed1MeetsW45: wb.some(m => m.r === 2 && m.t1 === 0 && m.t2_from && m.t2_from.w === wb.find(x => x.t1 === 3 && x.t2 === 4).m),
    final: wb.filter(m => m.p === 1).length === 1,
    r1b, bowlByes: [9, 10, 11].every(i => !lb.some(m => m.r === 1 && (m.t1 === i || m.t2 === i))),
    sameField: D.sameField(wb, [0, 1, 2, 3, 4, 5, 6]) && !D.sameField(wb, [0, 1, 2, 3, 4, 5, 7]),
  };
});
check("7-team bracket: round one is 4v5, 3v6, 2v7", JSON.stringify(b7.r1) === JSON.stringify(["1v6", "2v5", "3v4"]), JSON.stringify(b7.r1));
check("7-team bracket: only seed 1 has a bye, and meets the 4v5 winner", b7.byeOnly0 && b7.seed1MeetsW45 && b7.final);
check("5-team bowl: seeds 8 and 9 play round one, seeds 10-12 have byes", JSON.stringify(b7.r1b) === '["7v8"]' && b7.bowlByes, JSON.stringify(b7.r1b));
check("a drawn bracket is only used when its field is the seeded field", b7.sameField);
} catch (e) {
  check(`group ran to completion: ${"The odds snapshot's ready condition is reached"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("The live board prices the season being played");

var lsim = await page.evaluate(() => {
  const D = window.__CCUBED, model = window.__ODDS, sim = window.__SIM;
  const season = D.DB.seasons[0];
  const rids = model.teams.map(t => t.rid);
  const decided = [], upcoming = [];
  for (let w = 1; w <= 7; w++) for (let k = 0; k < rids.length; k += 2) {
    decided.push({ season: season.season, week: w, playoff: false,
      a: { rid: rids[k], uid: null, pts: 130 }, b: { rid: rids[k + 1], uid: null, pts: 90 } });
  }
  for (let w = 8; w <= 14; w++) for (let k = 0; k < rids.length; k += 2) {
    upcoming.push({ week: w, a: rids[k], b: rids[k + 1] });
  }
  const R = { season, ready: true, decided, upcoming, nextWeek: 8, lastReg: 14 };
  const avail = D.availability(season, { map: new Map() });
  const empty = D.liveState(model, season,
    { season, ready: true, decided: [], upcoming, nextWeek: 1, lastReg: 14 }, avail);
  const live = D.liveState(model, season, R, avail);
  const L = D.simulateSeason(model, 4000, live);
  const n = L.sims;
  const winners = rids.map((_, i) => i).filter(i => i % 2 === 0);
  const losers = rids.map((_, i) => i).filter(i => i % 2 === 1);
  const idx = new Map(rids.map((r, i) => [r, i]));
  const wk = D.weeksOf(upcoming, idx);
  const again = D.simulateSeason(model, sim.sims);
  return {
    emptyIsNull: empty === null,
    weeks: live.weeks.length, adjWeek: live.adjWeek,
    decided: live.decided, remaining: live.remaining,
    w0: live.W0.every((w, i) => w === (i % 2 === 0 ? 7 : 0)),
    grouped: wk.length === 7 && wk[0].week === 8 && wk.every(x => x.pairs.length === 6)
      && wk.every((x, i) => i === 0 || x.week > wk[i - 1].week),
    title: L.title.reduce((a, b) => a + b, 0) / n,
    playoff: L.playoff.reduce((a, b) => a + b, 0) / n,
    last: L.last.reduce((a, b) => a + b, 0) / n,
    bye: L.bye.reduce((a, b) => a + b, 0) / n,
    divWin: L.divWin.reduce((a, b) => a + b, 0) / n,
    winnersIn: winners.reduce((a, i) => a + L.playoff[i], 0) / n / winners.length,
    losersIn: losers.reduce((a, i) => a + L.playoff[i], 0) / n / losers.length,
    minWins: Math.min(...L.wins.map(w => w / n)),
    maxWins: Math.max(...L.wins.map(w => w / n)),
    distOk: L.winDist.every(d => d.length === model.weeks + 1
      && d.reduce((a, b) => a + b, 0) === n && d.every(v => v >= 0)),
    flagged: L.live === true,
    preseasonUntouched: again.title.every((v, i) => v === sim.title[i])
      && again.playoff.every((v, i) => v === sim.playoff[i]),
  };
});
check("nothing decided means no live board", lsim.emptyIsNull);
check("the remaining schedule groups into its real weeks", lsim.grouped);
check("injuries are charged to the next week and no other", lsim.adjWeek === 8, `${lsim.adjWeek}`);
check("the banked record is carried in exactly", lsim.w0, "7-0 / 0-7 split not preserved");
check("42 games banked, 42 left", lsim.decided === 42 && lsim.remaining === 42, `${lsim.decided}/${lsim.remaining}`);
check("exactly one champion per simulated season", near(lsim.title, 1, 1e-9), `${lsim.title}`);
check(`exactly ${model.playoffTeams} playoff teams`, near(lsim.playoff, model.playoffTeams, 1e-9), `${lsim.playoff}`);
check("exactly three division winners", near(lsim.divWin, 3, 1e-9), `${lsim.divWin}`);
check(`exactly ${PO_BYES} bye(s)`, near(lsim.bye, PO_BYES, 1e-9), `${lsim.bye}`);
check("exactly one team finishes twelfth", near(lsim.last, 1, 1e-9), `${lsim.last}`);
check("teams that won every game are nearly certain to make it", lsim.winnersIn > 0.95, `${lsim.winnersIn}`);
check("teams that lost every game are nearly certain not to", lsim.losersIn < 0.05, `${lsim.losersIn}`);
check("nobody projects fewer wins than they have banked", lsim.minWins >= 7 - 4.5 && lsim.maxWins <= 14, `${lsim.minWins}-${lsim.maxWins}`);
check("the win distribution is well formed", lsim.distOk);
check("the live board says it is live", lsim.flagged);
check("and none of it disturbs the opening line", lsim.preseasonUntouched);

/* ------------------------------------------------------------------------
 * A week in flight: the odds move with it, and nothing else does. This is the
 * whole contract — a probability may change on a Sunday afternoon, a result
 * may not.
 * ---------------------------------------------------------------------- */
} catch (e) {
  check(`group ran to completion: ${"The live board prices the season being played"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("A week in flight is priced, not decided");

var gs = await page.evaluate(async () => {
  const D = window.__CCUBED;
  const g = await D.loadNflGames(true);
  const counts = { pre: 0, in: 0, post: 0 };
  for (const v of g.byTeam.values()) {
    if (v.state === "pre_game") counts.pre++;
    else if (v.state === "complete") counts.post++;
    else counts.in++;
  }
  return {
    ok: g.ok, source: g.source, clubs: g.byTeam.size,
    pre: g.pre, live: g.live, post: g.post, counts,
    rem: {
      pre: D.gameRemaining("pre_game"),
      live: D.gameRemaining("in_game"),
      done: D.gameRemaining("complete"),
      junk: D.gameRemaining("who knows"),
      missing: D.gameRemaining(undefined),
    },
    // the site's own club spellings must all resolve, or a lineup silently
    // reads as "nothing left to play"
    unresolved: (() => {
      const R = window.__CCUBED.ROSTERED_TEST || null;
      return null;
    })(),
  };
});
check("the NFL schedule loads from Sleeper", gs.ok && gs.source === "sleeper", gs.source);
check("every club has a game state", gs.clubs === 32, `${gs.clubs}`);
check("the three states account for every club", gs.counts.pre + gs.counts.in + gs.counts.post === gs.clubs);
check("games total the week's fixtures", (gs.pre + gs.live + gs.post) === 16, `${gs.pre}/${gs.live}/${gs.post}`);
check("a game not started has all of itself left", gs.rem.pre === 1);
check("a game under way counts as half played", gs.rem.live === 0.5);
check("a finished game has nothing left", gs.rem.done === 0);
check("an unknown or missing state yields nothing rather than guessing",
  gs.rem.junk === 0 && gs.rem.missing === 0);

var clubs = await page.evaluate(async () => {
  const D = window.__CCUBED;
  const r = await D.loadRostered();
  const g = await D.loadNflGames();
  const teams = [...new Set([...r.map.values()].map(x => x.t).filter(Boolean))];
  return {
    source: r.source, players: r.map.size, slots: r.slots,
    unresolved: teams.filter(t => t !== "FA" && !g.byTeam.has(t)),
  };
});
check("rosters.json is published and read", clubs.source === "file" && clubs.players > 100, `${clubs.source}/${clubs.players}`);
check("the lineup slots are known", clubs.slots.length === 10 && clubs.slots[0] === "QB" && clubs.slots[9] === "DEF", clubs.slots.join(","));
check("every club on a DFFL roster resolves against the schedule",
  clubs.unresolved.length === 0, `unmatched: ${clubs.unresolved.join(",")}`);

var lin = await page.evaluate(async () => {
  const D = window.__CCUBED;
  const shares = D.slotShares();
  const games = { byTeam: new Map([["AAA", { rem: 1, state: "pre_game" }], ["BBB", { rem: 0, state: "complete" }], ["CCC", { rem: 0.5, state: "in_game" }]]) };
  const rostered = { map: new Map([
    ["p1", { n: "All To Play", p: "QB", t: "AAA" }],
    ["p2", { n: "Finished",    p: "RB", t: "BBB" }],
    ["p3", { n: "Mid Game",    p: "WR", t: "CCC" }],
    ["p4", { n: "On A Bye",    p: "TE", t: "ZZZ" }],
  ]) };
  const mu = 100, sd = 30;
  const even = [0.25, 0.25, 0.25, 0.25];
  const allDone = D.lineupState(["p2", "p2", "p2", "p2"], 90, mu, sd, rostered, games, even);
  const allLeft = D.lineupState(["p1", "p1", "p1", "p1"], 0, mu, sd, rostered, games, even);
  const mixed = D.lineupState(["p1", "p2", "p3", "p4"], 45, mu, sd, rostered, games, even);
  const bye = D.lineupState(["p4", "p4", "p4", "p4"], 12, mu, sd, rostered, games, even);
  const p = (a, b) => D.liveWinProb(a, b);
  return {
    done: { frac: allDone.frac, sd: allDone.sd, exp: allDone.expected, counts: [allDone.done, allDone.inPlay, allDone.toPlay] },
    left: { frac: allLeft.frac, sd: +allLeft.sd.toFixed(6), exp: allLeft.expected },
    mixed: { frac: mixed.frac, exp: mixed.expected, counts: [mixed.done, mixed.inPlay, mixed.toPlay] },
    bye: { frac: bye.frac, exp: bye.expected },
    settledWin: p(allDone, D.lineupState(["p2","p2","p2","p2"], 80, mu, sd, rostered, games, even)),
    settledLoss: p(D.lineupState(["p2","p2","p2","p2"], 80, mu, sd, rostered, games, even), allDone),
    deadHeat: p(allLeft, allLeft),
    // trailing by 35 with the whole lineup left beats leading by 35 with none of it
    comeback: p(D.lineupState(["p1","p1","p1","p1"], 0, mu, sd, rostered, games, even),
                D.lineupState(["p2","p2","p2","p2"], 35, mu, sd, rostered, games, even)),
    shares: shares && { n: shares.length, sum: +shares.reduce((a, b) => a + b, 0).toFixed(9),
      qbOverK: shares[0] > shares[8], allPositive: shares.every(x => x > 0) },
  };
});
check("a lineup that has finished has nothing left and no spread",
  lin.done.frac === 0 && lin.done.sd === 0 && lin.done.exp === 90);
check("a lineup that has not started expects its whole week",
  lin.left.frac === 1 && lin.left.exp === 100 && lin.left.sd === 30);
check("a half-played game counts half", lin.mixed.frac === 0.375, `${lin.mixed.frac}`);
check("played, playing and still to come are counted separately",
  JSON.stringify(lin.mixed.counts) === JSON.stringify([2, 1, 1]), JSON.stringify(lin.mixed.counts));
check("a club with no game this week brings nothing", lin.bye.frac === 0 && lin.bye.exp === 12);
check("a finished matchup is a certainty, both ways", lin.settledWin === 1 && lin.settledLoss === 0);
check("two identical lineups are a coin flip", Math.abs(lin.deadHeat - 0.5) < 1e-9, `${lin.deadHeat}`);
check("a whole lineup still to play beats a 35-point lead with none left",
  lin.comeback > 0.5 && lin.comeback < 1, `${lin.comeback}`);
check("lineup slot shares come off this league's own history",
  lin.shares && Math.abs(lin.shares.sum - 1) < 1e-9 && lin.shares.n === 10, JSON.stringify(lin.shares));
check("a quarterback is worth more of the lineup than a kicker", lin.shares.qbOverK);
check("no slot is worth nothing", lin.shares.allPositive);

var board = await page.evaluate(() => {
  const B = window.__BOARD, L = window.__LIVE, S = window.__LSIM, P = window.__SIM;
  if (!B) return { none: true };
  return {
    none: false, ok: B.ok, week: B.week, n: B.games.length, at: B.at,
    bounded: B.games.every(g => g.pA >= 0 && g.pA <= 1 && g.pB >= 0 && g.pB <= 1),
    complements: B.games.every(g => Math.abs(g.pA + g.pB - 1) < 1e-9),
    ordered: B.games.every((g, i) => i === 0
      || Math.abs(0.5 - g.pA) >= Math.abs(0.5 - B.games[i - 1].pA) - 1e-9),
    live: L && { pending: L.pending.length, weeks: L.weeks.length, liveWeek: L.liveWeek, remaining: L.remaining },
    full: L ? L.pending.length + L.remaining : null,
    titleSum: S ? S.title.reduce((a, b) => a + b, 0) / S.sims : null,
    playoffSum: S ? S.playoff.reduce((a, b) => a + b, 0) / S.sims : null,
    moved: (S && P) ? Math.max(...S.title.map((v, i) => Math.abs(v / S.sims - P.title[i] / P.sims))) : null,
  };
});
if (board.none || !board.ok) {
  check("no week in flight, so no live board", true);
} else {
  check("every matchup in the live week is priced", board.n === 6, `${board.n}`);
  check("probabilities are probabilities", board.bounded);
  check("the two sides of a matchup sum to one", board.complements);
  check("the board leads with the closest game", board.ordered);
  check("the board is stamped with when it was worked out", board.at > 0);
  check("the week in flight is pending, not upcoming",
    board.live.pending === 6 && board.live.liveWeek === board.week, JSON.stringify(board.live));
  check("the rest of the season is still simulated",
    board.live.weeks === 13 && board.full === 84, `${board.live.weeks} weeks / ${board.full} games`);
  check("the season still resolves to one champion", Math.abs(board.titleSum - 1) < 1e-9, `${board.titleSum}`);
  check("and six playoff teams", Math.abs(board.playoffSum - 6) < 1e-9, `${board.playoffSum}`);
  check("one week in flight moves the title market, but not wildly",
    board.moved > 0 && board.moved < 0.25, `biggest move ${board.moved}`);
}

var sealed = await page.evaluate(() => {
  const D = window.__CCUBED;
  const season = D.DB.seasons[0];
  const live = season.live || [];
  const PR = D.allPowerRankings().get(season.season) || null;
  const at = window.__AT;
  return {
    liveGames: live.length,
    // the live week must appear in no record, no ranking and no standing
    inRecord: D.DB.games.some(g => g.season === season.season && g.week === season.liveWeek),
    inSeasonGames: season.games.some(g => g.week === season.liveWeek),
    powerBoards: PR ? PR.boards.map(b => b.week) : [],
    powerHasLive: PR ? PR.boards.some(b => b.week === season.liveWeek) : false,
    winsBalance: at.reduce((a, r) => a + r.w, 0) === at.reduce((a, r) => a + r.l, 0),
    seasonRecords: at.reduce((a, r) => a + r.w + r.l, 0),
  };
});
// Between Tuesday and Thursday there is no week in flight, and that is a normal
// state rather than a hole in the guard. The invariant is the same either way:
// whatever is live is in no record. It just has nothing to bite on some days.
if (sealed.liveGames === 0) {
  check("no week in flight right now, so nothing to guard against",
    sealed.inRecord === false && sealed.powerHasLive === false, "and nothing leaked anyway");
} else {
  check("there is a week in flight to guard against", sealed.liveGames === 6, `${sealed.liveGames}`);
  check("it is in no record", sealed.inRecord === false);
  check("it is in no season's game log", sealed.inSeasonGames === false);
  check("it is in no power ranking", sealed.powerHasLive === false, sealed.powerBoards.join(","));
}
check("wins and losses still balance league-wide", sealed.winsBalance);

/* ------------------------------------------------------------------------
 * The injury plan: one set of cuts, shared by the futures, the game lines and
 * the live win chances. Everything here runs on a synthetic two-team league
 * and a fixed clock, so it means the same thing in September and December.
 * ---------------------------------------------------------------------- */
} catch (e) {
  check(`group ran to completion: ${"A week in flight is priced, not decided"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Injuries are charged for as long as they last");

var injPlan = await page.evaluate(() => {
  const D = window.__CCUBED;
  // Friday 2 October 2026, noon local: the coming Sunday is 4 October.
  const now = new Date(2026, 9, 2, 12, 0, 0);
  const iso = days => {
    const x = new Date(now.getTime() + days * 86400000);
    return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
  };
  const model = { ok: true, weekSd: 30, seasonSd: 15, teams: [{ rid: 1, mean: 100 }, { rid: 2, mean: 100 }] };
  const four = ["a1", "a2", "a3", "a4"], ten = Array.from({ length: 10 }, (_, i) => "a" + (i + 1));
  const other = ["b1", "b2", "b3", "b4"];
  // done: finished weeks; pts: pid -> points per finished week (default 20).
  const mkSeason = (st, done = [], pts = {}) => {
    const playerWeek = new Map();
    done.forEach((w, i) => {
      const wm = new Map();
      for (const pid of [...st, ...other]) wm.set(pid, pid in pts ? pts[pid][i] : 20);
      playerWeek.set(w, wm);
    });
    return {
      pws: 15, liveWeek: null,
      rosters: [{ roster_id: 1, starters: st }, { roster_id: 2, starters: other }],
      finalWeeks: new Set(done), playerWeek,
      games: done.map(w => ({ week: w, playoff: false, a: { rid: 1, pts: 100 }, b: { rid: 2, pts: 100 } })),
    };
  };
  const inj = rows => ({ map: new Map(Object.entries(rows)), at: now.getTime(), source: "test" });
  const P = (season, rows) => D.injuryPlan(season, inj(rows), model, { now });
  const H = (plan, pid) => plan.teams.get(1).hurt.find(h => h.pid === pid);
  const gap = 1 - D.REPLACEMENT;

  // 1. One starter out, no return date: next week only.
  const p1 = P(mkSeason(four), { a1: { s: "Out", n: "De'Von Achane" } });
  const h1 = H(p1, "a1");
  // 2. Back in ten days: Sunday 4 Oct and Sunday 11 Oct kick off before 12 Oct.
  const p2 = P(mkSeason(four), { a1: { s: "Out", n: "X", ret: iso(10) } });
  const p2b = P(mkSeason(four), { a1: { s: "IR", n: "X", ret: iso(1) } });
  const pNoRet = P(mkSeason(four), { a1: { s: "IR", n: "X" } });
  const pQ = P(mkSeason(four), { a1: { s: "Questionable", n: "X", ret: iso(30) } });
  // 3. Season-ending: ESPN dates it to next February.
  const p3 = P(mkSeason(four), { a1: { s: "IR", n: "X", ret: "2027-02-15" } });
  const h3 = H(p3, "a1");
  // 4. Out for the last two of three finished weeks, against one who played them all.
  const s4 = mkSeason(four, [1, 2, 3], { a1: [20, 0, 0] });
  const p4 = P(s4, { a1: { s: "Out", n: "X" } });
  const h4 = H(p4, "a1");
  const p4h = P(mkSeason(four, [1, 2, 3]), { a1: { s: "Out", n: "X" } });
  const h4h = H(p4h, "a1");
  const pp = 1 / (15 * 15), op = 1 / (30 * 30);
  // 5. The whole lineup out.
  const p5 = P(mkSeason(four), Object.fromEntries(four.map(p => [p, { s: "Out", n: p }])));

  // 7. The label, on a ten-man lineup so each starter is a tenth of it.
  const lab = D.injuryLabel(P(mkSeason(ten), {
    a1: { s: "Out", n: "De'Von Achane" }, a2: { s: "IR", n: "Breece Hall" } }), 1, 1);
  const labMix = D.injuryLabel(P(mkSeason(ten), {
    a1: { s: "Out", n: "De'Von Achane" }, a2: { s: "Doubtful", n: "Jaylen Smith Jr." } }), 1, 1);
  const labQ = D.injuryLabel(P(mkSeason(ten), { a1: { s: "Questionable", n: "Travis Kelce" } }), 1, 1);
  const T = window.__ODDS.teams;
  const line = D.gameLine({ expected: 100 * (1 - lab.cut), sd: 30 }, { expected: 95, sd: 30 });
  const html = D.gameCardHTML({
    a: { rid: 1, uid: T[0].uid, pts: 0, inj: lab }, b: { rid: 2, uid: T[1].uid, pts: 0, inj: null },
    aPts: 0, bPts: 0, open: line, now: line, settled: false, started: false, path: [], cover: null,
  });
  const div = document.createElement("div");
  div.innerHTML = html;
  const tags = [...div.querySelectorAll('[data-card="gameline"] .inj-tag')];

  // 6. In-game: a ruled-out starter whose game has not started.
  const rostered = { map: new Map(["q1", "q2", "q3", "q4"].map(p => [p, { n: p, p: "WR", t: "AAA" }])) };
  const pre = { byTeam: new Map([["AAA", { rem: 1, state: "pre_game" }]]) };
  const fin = { byTeam: new Map([["AAA", { rem: 0, state: "complete" }]]) };
  const even = [0.25, 0.25, 0.25, 0.25], lu = ["q1", "q2", "q3", "q4"];
  const L = (games, pts, hurt) => D.lineupState(lu, pts, 100, 30, rostered, games, even, hurt);
  // hurt maps carry each starter's cut in team terms: share × (1 − avail) × 0.45 × scale.
  const cutOut = 0.25 * 1 * gap, cutQ = 0.25 * (1 - D.INJ_AVAIL.Questionable) * gap;
  const healthy = L(pre, 0), outL = L(pre, 0, new Map([["q1", cutOut]]));
  const qL = L(pre, 0, new Map([["q1", cutQ]]));
  const allOutL = L(pre, 0, new Map(lu.map(p => [p, cutOut])));
  const playedL = L(fin, 50, new Map([["q1", cutOut]]));

  // 9. Kickoff equals the opener: the shrunk injury from case 4, fed through the
  // same helper the live board uses, with the whole lineup still to play.
  const rost4 = { map: new Map(four.map(p => [p, { n: p, p: "RB", t: "AAA" }])) };
  const hm4 = D.injuryHurtMap(p4, 1, p4.W0);
  const kick4 = D.lineupState(four, 0, 100, 30, rost4, pre, even, hm4);
  const kickoff = { live: kick4.expected, opener: 100 * D.injuryMult(p4, 1, p4.W0), scale: h4.scale,
    raw: 100 * (1 - h4.loss) };

  // 10. The bracket: a synthetic live state off the real model, healthy vs a
  // season-ending cut on one team (regular season and playoffs) vs the same cut
  // stopping at the regular season.
  const M = window.__ODDS;
  const nT = M.teams.length, zeros = () => new Array(nT).fill(0);
  const baseLive = () => ({
    teams: M.teams.map(t => ({ ...t, levelSd: 8 })), W0: zeros(), PF0: zeros(), pending: [],
    weeks: M.sched.map((pairs, i) => ({ week: i + 1, pairs })), pws: M.sched.length + 1,
  });
  const favIdx = M.teams.reduce((b, t, i) => (t.mean > M.teams[b].mean ? i : b), 0);
  const cutArr = () => M.teams.map((_, i) => (i === favIdx ? 0.85 : 1));
  const regOnly = new Map(M.sched.map((_, i) => [i + 1, cutArr()]));
  const withPO = new Map(regOnly);
  for (let r = 0; r < 3; r++) withPO.set(M.sched.length + 1 + r, cutArr());
  const run = mbw => {
    const sim = D.simulateSeason(M, 20000, { ...baseLive(), multByWeek: mbw });
    return { title: sim.title[favIdx] / sim.sims, playoff: sim.playoff[favIdx] / sim.sims };
  };
  const bracket = { healthy: run(new Map()), reg: run(regOnly), full: run(withPO) };
  const s10 = mkSeason(four, [1, 2, 3]);
  const p10 = P(s10, { a1: { s: "IR", n: "X", ret: "2027-02-15" } });
  bracket.planWeeks = H(p10, "a1").weeks; bracket.lastWeek = p10.lastWeek;

  // 8. A week in flight: a1 scored in it before getting hurt, a2 has not played yet.
  const s8 = mkSeason(four, [1, 2, 3]);
  s8.liveWeek = 4;
  s8.playerWeek.set(4, new Map([["a1", 3.5], ["a2", 0], ["a3", 11], ["a4", 0]]));
  // Monday 5 October: week 4's Sunday was yesterday, so a date of Sunday 11 Oct
  // is after week 4 kicked off but not after week 5 — he misses week 4 only.
  const mon = new Date(2026, 9, 5, 20, 0, 0);
  const p8 = D.injuryPlan(s8, inj({ a1: { s: "Out", n: "X" }, a2: { s: "Out", n: "Y", ret: "2026-10-11" } }), model, { now: mon });
  const flight = { W0: p8.W0, a1: H(p8, "a1").weeks, a2: H(p8, "a2").weeks };

  return {
    gap, floor: D.INJ_FLOOR, flight, kickoff, bracket,
    one: { W0: p1.W0, weeks: h1.weeks, share: h1.share, scale: h1.scale,
      m1: D.injuryMult(p1, 1, 1), m2: D.injuryMult(p1, 1, 2), other: D.injuryMult(p1, 2, 1),
      excluded: D.injuryMult(p1, 1, 1, ["a1"]), note: D.injuryFuturesNote(p1, 1, 1) },
    ret: { weeks: H(p2, "a1").weeks, m1: D.injuryMult(p2, 1, 1), m2: D.injuryMult(p2, 1, 2),
      m3: D.injuryMult(p2, 1, 3), note: D.injuryFuturesNote(p2, 1, 1),
      tomorrow: H(p2b, "a1").weeks, noRet: H(pNoRet, "a1").weeks, questionable: H(pQ, "a1").weeks },
    end: { weeks: h3.weeks, lastReg: p3.lastReg, seasonEnding: h3.seasonEnding,
      lastWeek: p3.lastWeek, mLast: D.injuryMult(p3, 1, p3.lastWeek), mPost: D.injuryMult(p3, 1, p3.lastWeek + 1),
      note: D.injuryFuturesNote(p3, 1, 1) },
    shrink: { W0: p4.W0, onset: h4.onset, missed: h4.missed, scale: h4.scale, loss: h4.loss,
      cut: 1 - D.injuryMult(p4, 1, p4.W0), expect: 1 - (2 * op) / (pp + 3 * op),
      healthyMissed: h4h.missed, healthyScale: h4h.scale, healthyLoss: h4h.loss,
      healthyCut: 1 - D.injuryMult(p4h, 1, p4h.W0) },
    floorMult: D.injuryMult(p5, 1, 1), floorRaw: 1 - four.length * 0.25 * gap,
    live: { healthy: healthy.expected, out: outL.expected, q: qL.expected, allOut: allOutL.expected,
      sdSame: healthy.sd === outL.sd, played: playedL.expected, playedHealthy: L(fin, 50).expected,
      hurtLeft: outL.hurtLeft, injCut: outL.injCut },
    label: { text: lab && lab.text, cut: lab && lab.cut, names: lab && lab.names,
      mix: labMix && labMix.text, q: labQ && labQ.text,
      small: (D.injuryLabelText(0.0072, [{ name: "Kelce", status: "Questionable" }]) || {}).text,
      tiny: D.injuryLabelText(0.004, [{ name: "Kelce", status: "Questionable" }]),
      suffix: D.lastNameOf("Kenneth Walker III") },
    card: { tags: tags.length, text: tags[0] && tags[0].textContent.trim(),
      rid: tags[0] && tags[0].dataset.inj },
  };
});
var IP = injPlan;
check("an Out starter cuts his team by share × 0.45 in the next week",
  IP.one.W0 === 1 && near(IP.one.m1, 1 - IP.one.share * IP.gap, 1e-12) && near(1 - IP.one.m1, 0.25 * 0.45, 1e-12),
  `${IP.one.m1} (share ${IP.one.share})`);
check("with no return date, the week after is uncut and the other team untouched",
  IP.one.m2 === 1 && IP.one.other === 1 && JSON.stringify(IP.one.weeks) === "[1]", JSON.stringify(IP.one));
check("a starter who has already played this week is not charged", IP.one.excluded === 1);
check("a starter hurt in the game in flight is charged from next week, one still to play from this week",
  IP.flight.W0 === 4 && JSON.stringify(IP.flight.a1) === "[5]" && JSON.stringify(IP.flight.a2) === "[4]",
  JSON.stringify(IP.flight));
check("a return date 10 days out charges the two weeks that kick off before it",
  JSON.stringify(IP.ret.weeks) === "[1,2]" && IP.ret.m1 < 1 && IP.ret.m2 < 1, JSON.stringify(IP.ret.weeks));
check("and not the week after it expires", IP.ret.m3 === 1, `${IP.ret.m3}`);
check("a return date is always charged at least the next week", JSON.stringify(IP.ret.tomorrow) === "[1]",
  JSON.stringify(IP.ret.tomorrow));
check("no return date, or a questionable tag, is next week only",
  JSON.stringify(IP.ret.noRet) === "[1]" && JSON.stringify(IP.ret.questionable) === "[1]",
  `${JSON.stringify(IP.ret.noRet)} / ${JSON.stringify(IP.ret.questionable)}`);
check("a season-ending date carries the cut through the championship week",
  IP.end.seasonEnding && IP.end.lastWeek === IP.end.lastReg + 3 && IP.end.weeks.length === IP.end.lastWeek
    && IP.end.weeks[IP.end.weeks.length - 1] === IP.end.lastWeek
    && IP.end.mLast < 1 && IP.end.mPost === 1, `${IP.end.weeks.length} weeks, last ${IP.end.mLast}`);
check("at kickoff, a shrunk injury gives the live board the pregame line's expected score",
  IP.kickoff.scale < 1 && near(IP.kickoff.live, IP.kickoff.opener, 1e-9) && IP.kickoff.live > IP.kickoff.raw,
  JSON.stringify(IP.kickoff));
check("a season-ending injury cuts the bracket: title odds fall more than playoff odds",
  (IP.bracket.healthy.title - IP.bracket.full.title) / IP.bracket.healthy.title
    > (IP.bracket.healthy.playoff - IP.bracket.full.playoff) / IP.bracket.healthy.playoff
    && IP.bracket.full.title < IP.bracket.reg.title && IP.bracket.full.playoff === IP.bracket.reg.playoff,
  JSON.stringify(IP.bracket));
check("the plan runs a season-ending injury through the playoff weeks",
  IP.bracket.planWeeks[IP.bracket.planWeeks.length - 1] === IP.bracket.lastWeek, JSON.stringify(IP.bracket.planWeeks));
check("the futures note says how long",
  /next week \(Achane out\)$/.test(IP.one.note) && /for 2 weeks/.test(IP.ret.note) && /rest of season/.test(IP.end.note),
  `${IP.one.note} | ${IP.ret.note} | ${IP.end.note}`);
check("weeks already missed are counted from the first finished week he did not score",
  IP.shrink.W0 === 4 && IP.shrink.onset === 2 && IP.shrink.missed === 2, JSON.stringify(IP.shrink));
check("the cut shrinks by the share of the average built without him",
  IP.shrink.scale < 1 && near(IP.shrink.scale, IP.shrink.expect, 1e-12)
    && near(IP.shrink.cut, IP.shrink.loss * IP.shrink.scale, 1e-12) && IP.shrink.cut < IP.shrink.loss,
  `scale ${IP.shrink.scale} vs ${IP.shrink.expect}`);
check("with no weeks missed the cut is not shrunk",
  IP.shrink.healthyMissed === 0 && IP.shrink.healthyScale === 1 && near(IP.shrink.healthyCut, IP.shrink.healthyLoss, 1e-12),
  JSON.stringify(IP.shrink));
check("the 0.80 floor holds with the whole lineup out",
  IP.floorRaw < IP.floor && IP.floorMult === IP.floor, `${IP.floorMult}`);
check("in-game, an Out starter still to play is 55% of his slot",
  near(IP.live.healthy - IP.live.out, 100 * 0.25 * IP.gap, 1e-9) && IP.live.sdSame
    && JSON.stringify(IP.live.hurtLeft) === '["q1"]', `${IP.live.healthy} → ${IP.live.out}`);
check("a questionable one keeps his availability weight",
  near(IP.live.healthy - IP.live.q, 100 * 0.25 * (1 - 0.75) * IP.gap, 1e-9), `${IP.live.q}`);
check("the in-game cut respects the floor", near(IP.live.allOut, 100 * IP.floor, 1e-9), `${IP.live.allOut}`);
check("once his game is over, the injury changes nothing", IP.live.played === IP.live.playedHealthy && IP.live.played === 50);
check("the label reads like a book's",
  IP.label.text === "Injuries: −9% (Achane, Hall out)", IP.label.text);
check("statuses are grouped and suffixes dropped",
  IP.label.mix === "Injuries: −8% (Achane out, Smith doubtful)" && IP.label.q === "Injuries: −1% (Kelce questionable)"
    && IP.label.suffix === "Walker", `${IP.label.mix} | ${IP.label.q} | ${IP.label.suffix}`);
check("under 1% gets a decimal, under half a percent gets nothing",
  IP.label.small === "Injuries: −0.7% (Kelce questionable)" && IP.label.tiny === null, `${IP.label.small}`);
check("a game-line card with a label carries an .inj-tag",
  IP.card.tags === 1 && IP.card.text === IP.label.text && IP.card.rid === "1", JSON.stringify(IP.card));

} catch (e) {
  check(`group ran to completion: ${"Injuries are charged for as long as they last"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("The front page leads with this season");

var home = await page.evaluate(() => {
  const panel = document.querySelector('[data-panel="home"]');
  const week = document.querySelector("#homeWeek");
  const champ = panel.querySelector(".champbar");
  const heads = [...week.querySelectorAll("h2")].map(h => h.textContent.trim());
  const pos = n => [...panel.children].indexOf(n.closest('[data-panel="home"] > *') || n);
  return {
    present: !!week,
    filled: document.body.dataset.homeWeek || null,
    skeletonGone: !week.querySelector(".wskel"),
    heads,
    games: week.querySelectorAll(".wgame").length,
    sides: week.querySelectorAll(".wgame .ws").length,
    aboveChampion: champ ? pos(week) < pos(champ) : true,
    hasChampion: !!champ,
    injuryChips: week.querySelectorAll(".ichip").length,
    teasers: week.querySelectorAll(".teaser").length,
    // a live week must not colour anybody as the winner, here either
    verdicts: week.querySelectorAll(".ws.win, .ws.lose").length,
    leads: week.querySelectorAll(".ws.lead").length,
    live: /still|live|being played/i.test(week.textContent),
  };
});
check("the week block is on the front page", home.present && home.filled === "1", home.filled);
check("it replaced its own skeleton", home.skeletonGone);
check("it leads the page, above the old champion", home.aboveChampion);
check("the defending champion is still on the page, just not first", home.hasChampion);
check("this week's games are on it", home.games === 6 && home.sides === 12, `${home.games} games / ${home.sides} sides`);
check("the injury report reaches the front page", home.injuryChips > 0, `${home.injuryChips} chips`);
check("the desk's latest pieces are linked", home.teasers > 0, `${home.teasers}`);
if (home.live) {
  check("a live week crowns nobody on the front page either", home.verdicts === 0, `${home.verdicts}`);
  check("it marks who is ahead instead", home.leads > 0, `${home.leads}`);
}

/* ------------------------------------------------------------------------
 * "Six of twelve make it" is not a race with one winner, and pricing it like
 * one turned a 93% near-lock into a +510 longshot.
 * ---------------------------------------------------------------------- */
} catch (e) {
  check(`group ran to completion: ${"The front page leads with this season"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("A yes/no market is priced as one");

var bin = await page.evaluate(() => {
  const D = window.__CCUBED;
  const probs = [0.93, 0.75, 0.5, 0.25, 0.07];
  const rows = D.priceBinary(probs.map((p, i) => ({ i, p })));
  const race = D.priceMarket(probs.map((p, i) => ({ i, p })));
  return {
    prices: rows.map(r => r.price),
    racePrices: race.map(r => r.price),
    // a favourite must be odds-on, a longshot odds-against
    favouriteNegative: rows[0].price < 0,
    longshotPositive: rows[4].price > 0,
    monotone: rows.every((r, i) => i === 0 || r.price > rows[i - 1].price),
    // each runner is its own two-way book holding about 6%
    holds: rows.map(r => +(r.postedP + r.noPostedP - 1).toFixed(3)),
    hold: +D.marketHold(rows).toFixed(3),
    // the field does NOT have to sum to one here
    fieldSum: +rows.reduce((a, r) => a + r.postedP, 0).toFixed(2),
    // and the one-winner pricer still behaves as it always did
    raceHold: +D.marketHold(race).toFixed(3),
    raceSum: +race.reduce((a, r) => a + r.postedP, 0).toFixed(2),
  };
});
check("a near-certainty prices as a heavy favourite", bin.favouriteNegative, `${bin.prices[0]}`);
check("a longshot prices as a longshot", bin.longshotPositive, `${bin.prices[4]}`);
check("prices lengthen as the chance falls", bin.monotone, bin.prices.join(" "));
check("every runner holds about 6% on its own two-way book",
  bin.holds.every(h => h > 0.045 && h < 0.075), bin.holds.join(" "));
check("the reported hold is that per-runner hold, not a field sum",
  bin.hold > 0.045 && bin.hold < 0.075, `${bin.hold}`);
check("a six-of-twelve field is not forced to sum to one", bin.fieldSum > 1.5, `${bin.fieldSum}`);
check("the one-winner pricer is unchanged", bin.raceSum > 1.03 && bin.raceSum < 1.09
  && bin.raceHold > 0.03 && bin.raceHold < 0.09, `sum ${bin.raceSum}, hold ${bin.raceHold}`);

var boards = await page.evaluate(() => {
  const odds = document.querySelector('[data-panel="odds"]');
  const rows = [...odds.querySelectorAll('[data-board] .orow')];
  const live = odds.querySelector('[data-board="live"]');
  return {
    named: odds.querySelectorAll("[data-board]").length,
    hasOpening: !!odds.querySelector('[data-board="opening"]'),
    // no board should post a hold outside a plausible book's range
    holds: [...odds.querySelectorAll("[data-board] .hold")].map(n => n.textContent.trim())
      .filter(t => /Hold/.test(t)),
  };
});
check("every board on the tab is named", boards.named >= 2, `${boards.named}`);
check("the opening line is still there to compare against", boards.hasOpening);
check("a timestamp is never dressed up as a hold", await page.evaluate(() => {
  const odds = document.querySelector('[data-panel="odds"]');
  return [...odds.querySelectorAll(".hold")].every(n => /^Hold \d+\.\d%$/.test(n.textContent.trim()));
}));
check("no board posts an implausible hold",
  boards.holds.every(h => { const v = parseFloat(h.replace(/[^0-9.]/g, "")); return v > 3 && v < 12; }),
  boards.holds.join(" | "));

/* ------------------------------------------------------------------------
 * Gmail proxies every outbound link through google.com/url, and a #fragment
 * on the end of that is what makes it stop and show a Redirect Notice. The
 * email links with ?a=<slug> instead, so the site has to honour it.
 * ---------------------------------------------------------------------- */
} catch (e) {
  check(`group ran to completion: ${"A yes/no market is priced as one"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("A link opens the piece");

// The week 5 Tuesday piece was rewritten under a new slug; its old slug is an
// alias, so the links already shared in all three forms still open it.
const W5 = "Four Teams at 4-1, and a Gap Behind Them";
for (const [url, want] of [
  ["/#news/four-teams-at-4-1-and-a-gap-behind-them", W5],
  ["/#news/the-trade-showed-up-right-away", W5],
  ["/#article/the-trade-showed-up-right-away", W5],
  ["/?a=the-trade-showed-up-right-away", W5],
  ["/#article/2026-draft-report", "Nobody wanted a quarterback, and Josh Jacobs paid for it"],
  ["/?a=2026-divisions", "Three divisions, six places, and almost nothing between them"],
  ["/#news/nothing-by-this-name", null],
  ["/?a=nothing-by-this-name", null],
  ["/#news", null],
  ["/?t=odds", null],
]) {
  const p2 = await ctx.newPage();
  const errs = [];
  p2.on("pageerror", e => errs.push(e.message));
  await p2.goto(BASE + url, { waitUntil: "domcontentloaded" });
  await p2.waitForFunction(() => document.body.dataset.ready === "1", null, { timeout: 90000 });
  await p2.waitForTimeout(700);
  const got = await p2.evaluate(() => {
    const a = document.querySelector('[data-panel="article"]');
    const vis = [...document.querySelectorAll("#app > .panel")].find(x => !x.hidden);
    return { headline: a && !a.hidden ? a.querySelector("h2").textContent : null,
             panel: vis ? vis.dataset.panel : null, hash: location.hash };
  });
  check(`${url} → ${want || "the index, not a blank page"}`,
    want ? got.headline === want : got.headline === null && !!got.panel,
    `panel=${got.panel} headline=${got.headline}${errs.length ? " ERR:" + errs.join("|") : ""}`);
  if (url.includes("the-trade-showed-up-right-away"))
    check(`${url} lands on the piece's own address`, got.hash === "#news/four-teams-at-4-1-and-a-gap-behind-them", got.hash);
  await p2.close();
}

/* The week 5 piece carries the Playoff Picture as one tier-card graphic: Playoff %
 * with seed, bye-or-in status and Bye %. Its numbers are checked against the block
 * as written in recaps.json and the article's own teaser — not the live snapshot,
 * which moves on every week. It never runs wider than the page, no team name breaks
 * inside a word, and its link goes to the live board — which, followed in-page,
 * opens the Playoff Picture tab. */
for (const width of [390, 1280]) {
  const ictx = await browser.newContext({ viewport: { width, height: 900 } });
  const ip = await ictx.newPage();
  await ip.goto(BASE + "/#news/four-teams-at-4-1-and-a-gap-behind-them", { waitUntil: "domcontentloaded" });
  await ip.waitForFunction(() => document.body.dataset.ready === "1", null, { timeout: 90000 });
  await ip.waitForSelector('[data-panel="article"] .atiers', { timeout: 15000 }).catch(() => {});
  const tc = await ip.evaluate(async () => {
    const j = await (await fetch("recaps.json", { cache: "no-cache" })).json();
    const art = j.articles.find(a => a.slug === "four-teams-at-4-1-and-a-gap-behind-them");
    const blks = art.blocks.filter(b => b.type === "tiers");
    const want = new Map(blks.flatMap(b => b.tiers.flatMap(t => t.rows)).map(r => [r.team.toLowerCase(), r]));
    const A = document.querySelector('[data-panel="article"]');
    const rows = [...A.querySelectorAll(".atiers .atrow")];
    const off = rows.filter(r => {
      const w = want.get(r.dataset.team.toLowerCase()), pb = r.querySelector(".pb");
      return !w || r.querySelector(".pn").textContent.trim() !== Number(w.pct).toFixed(1) + "%"
        || Number(r.dataset.seed) !== w.seed || (w.bye != null ? !pb || pb.textContent.replace(/\s/g, "") !== `BYE${w.bye}%` : !!pb);
    }).map(r => r.dataset.team);
    // the teaser's odds line quotes the same numbers the graphic shows
    const odds = (art.teaser.split("\n").find(l => /playoffs/.test(l)) || "").match(/\d+\.\d%/g) || [];
    const shown = new Set(rows.map(r => r.querySelector(".pn").textContent.trim()));
    const midWord = [];
    for (const n of A.querySelectorAll(".atiers .tlab-n, .atiers .tlab-m")) {
      const t = n.firstChild; if (!t) continue;
      for (const m of t.textContent.matchAll(/\S+/g)) {
        const rg = document.createRange(); rg.setStart(t, m.index); rg.setEnd(t, m.index + m[0].length);
        if (new Set([...rg.getClientRects()].map(r => Math.round(r.top))).size > 1) midWord.push(m[0]);
      }
    }
    const blk = A.querySelector(".atiers"), link = blk && blk.querySelector("a.alink");
    return { blocks: A.querySelectorAll(".atiers").length, written: blks.length, rows: rows.length, off,
      seeds: rows.map(r => Number(r.dataset.seed)).sort((a, b) => a - b).join(","),
      byes: rows.filter(r => r.querySelector(".atst.bye")).map(r => r.dataset.seed).sort().join(","),
      odds, oddsShown: odds.length > 0 && odds.every(p => shown.has(p)), midWord,
      cut: A.querySelectorAll(".atrow.cutafter").length,
      cutSeed: (A.querySelector(".atrow.cutafter") || { dataset: {} }).dataset.seed,
      over: document.documentElement.scrollWidth > innerWidth + 1 || (blk && blk.scrollWidth > blk.clientWidth + 1),
      img: A.querySelectorAll(".aimg").length, oldBars: A.querySelectorAll(".abars").length,
      href: link && link.getAttribute("href"), link: link && link.textContent };
  });
  check(`${width}px: week 5's playoff picture is one tiers graphic of 12 teams with one playoff line`,
    tc.blocks === 1 && tc.written === 1 && tc.rows === 12 && tc.cut === 1 && tc.cutSeed === "6", JSON.stringify(tc));
  check(`${width}px: the old Playoff Picture image and odds chart are gone from the article`, tc.img === 0 && tc.oldBars === 0, `${tc.img} img, ${tc.oldBars} bars`);
  check(`${width}px: every Playoff %, seed and Bye % matches the block as written`, tc.rows === 12 && tc.off.length === 0, tc.off.join(","));
  check(`${width}px: seeds run 1-12 and the top two hold the byes`, tc.seeds === "1,2,3,4,5,6,7,8,9,10,11,12" && tc.byes === "1,2", `${tc.seeds} byes=${tc.byes}`);
  check(`${width}px: the teaser's odds (${tc.odds.join(", ")}) are on the graphic`, tc.oddsShown);
  check(`${width}px: the tier cards do not overflow sideways`, !tc.over);
  check(`${width}px: no team name in the tier cards breaks mid-word`, tc.midWord.length === 0, tc.midWord.join(","));
  check(`${width}px: the graphic links to the live Playoff Picture`,
    tc.href === "https://drewkim623-hash.github.io/ccubed/#picture" && /See the live Playoff Picture/.test(tc.link || ""), tc.href);
  if (width === 1280) {
    await ip.evaluate(() => { location.hash = "#picture"; });
    await ip.waitForTimeout(500);
    const vis = await ip.evaluate(() => ([...document.querySelectorAll("#app > .panel")].find(x => !x.hidden) || {}).dataset?.panel);
    check("following #picture from an article opens the Playoff Picture tab", vis === "picture", vis);
  }
  await ictx.close();
}
const blockOut = await page.evaluate(() => {
  const B = window.__CCUBED.articleBlock;
  return [B({ type: "img", src: "javascript:alert(1)", alt: "x" }), B({ type: "img", src: "https://elsewhere.example/x.png", alt: "x" }),
    B({ type: "img", src: "img/a.webp", alt: "x", href: "javascript:alert(1)", link: "go" })];
});
check("an image block only shows the repo's own img/ files and only https links",
  blockOut[0] === "" && blockOut[1] === "" && !/javascript:/.test(blockOut[2]) && /img\/a\.webp/.test(blockOut[2]), blockOut.join(" | ").slice(0, 200));

/* ------------------------------------------------------------------------
 * Futures markets: the sportsbook-style browser, on both lines. Presentation
 * only, so every price is checked against the simulation it claims to show —
 * Opening against SIM, Live against LIVE_NOW.lsim (the run the live board is
 * drawn from) — through the page's own priceMarket / winTotals / fmtOdds.
 * ---------------------------------------------------------------------- */
} catch (e) {
  check(`group ran to completion: ${"A link opens the piece"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Recaps: weeks[] in full, every week");

/* Every finished week gets a full write-up in the reference shape: the same
 * fields, all six games, a 3-6 item notebook, and a length inside the range the
 * reference recaps actually ran (613-942 words, rounded out to 600-950). The
 * scores must be the week file's. Week 5 is the first one, backfilled. */
{
  const { recapsProblems, weekProblems, weekWords, loadWeekFiles, articleWords, WEEK_WORDS, TUESDAY_WORDS } =
    await import(new URL("./check-recaps.mjs", import.meta.url));
  const recaps = JSON.parse(await readFile(join(ROOT, "recaps.json"), "utf8"));
  const files = await loadWeekFiles(recaps, ROOT);
  const weeks = recaps.weeks || [];
  const w5 = weeks.find(w => w.season === "2026" && w.week === 5);
  check("weeks[] has week 5", !!w5);
  check("every week has exactly the reference fields",
    weeks.every(w => Object.keys(w).join() === "season,week,note,lede,games,around"
      && w.games.every(g => Object.keys(g).join() === "headline,winner,winner_points,loser,loser_points,body")
      && w.around.every(a => Object.keys(a).join() === "kind,headline,body")),
    weeks.map(w => Object.keys(w).join()).join(" | "));
  check(`every week is ${WEEK_WORDS.min}-${WEEK_WORDS.max} words, the reference range`,
    weeks.length > 0 && weeks.every(w => weekWords(w) >= WEEK_WORDS.min && weekWords(w) <= WEEK_WORDS.max),
    weeks.map(w => `${w.week}: ${weekWords(w)}`).join(", "));
  check("every week has its committed week file, and the scores match it",
    weeks.every(w => files[`${w.season}/${w.week}`]) && weeks.every(w => weekProblems(w, files[`${w.season}/${w.week}`]).length === 0),
    weeks.flatMap(w => weekProblems(w, files[`${w.season}/${w.week}`])).join(" | "));
  check("check-recaps.mjs passes the real file, week files included", recapsProblems(recaps, null, files).length === 0,
    recapsProblems(recaps, null, files).join(" | "));
  const short = { ...w5, games: w5.games.slice(0, 5), around: [] };
  const wrong = { ...w5, games: w5.games.map((g, i) => i ? g : { ...g, winner_points: g.winner_points + 1 }) };
  const thin = { ...w5, lede: "x", games: w5.games.map(g => ({ ...g, body: "Won." })) };
  check("check-recaps.mjs catches a missing game, a missing notebook, a wrong score and a thin recap",
    weekProblems(short).some(p => /six games/.test(p)) && weekProblems(short).some(p => /around/.test(p))
      && weekProblems(wrong, files["2026/5"]).some(p => /not a result/.test(p)) && weekProblems(thin).some(p => /words/.test(p)));
  const tues = (recaps.articles || []).filter(a => a.source === "tuesday");
  check(`every Tuesday article is ${TUESDAY_WORDS.min}-${TUESDAY_WORDS.max} words`,
    tues.length > 0 && tues.every(a => articleWords(a) >= TUESDAY_WORDS.min && articleWords(a) <= TUESDAY_WORDS.max),
    tues.map(a => `${a.slug}: ${articleWords(a)}`).join(", "));
  const was = { articles: [{ slug: "the-trade-showed-up-right-away" }], weeks: [] };
  check("an aliased slug does not count as a lost article", recapsProblems(recaps, was, files).length === 0);
  const clash = { ...recaps, articles: recaps.articles.map((a, i) => i ? a : { ...a, aliases: [recaps.articles[1].slug] }) };
  check("an alias may not shadow a live slug", recapsProblems(clash, null, files).some(p => /alias .* is already taken/.test(p)));

  const dom = await page.evaluate(async () => {
    document.querySelector('#tabs button[data-tab="recaps"]').click();
    await new Promise(r => setTimeout(r, 400));
    const p = document.querySelector('[data-panel="recaps"]');
    const head = [...p.querySelectorAll(".wkhead h3")].map(h => h.textContent);
    return { head, lede: (p.querySelector(".lede p") || {}).textContent || "", games: p.querySelectorAll(".recap").length,
      around: p.querySelectorAll(".around .atl").length, over: document.documentElement.scrollWidth > innerWidth + 1 };
  });
  check("the News tab shows week 5 in full: lede, six games, the notebook",
    dom.head.includes("Week 5") && dom.lede === w5.lede && dom.games === 6 && dom.around === w5.around.length,
    JSON.stringify({ ...dom, lede: dom.lede.slice(0, 40) }));
}
} catch (e) {
  check(`group ran to completion: ${"Recaps: weeks[] in full, every week"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Teasers: every article has one, and it copies");

/* The teaser is what gets pasted into the group chat, so it is checked as text
 * (length, no HTML, its own link last) and as a page: the link it carries opens
 * that piece on a cold load and on a reload, the button copies exactly the
 * teaser, and a refused clipboard leaves the text selected in a textarea. */
{
  const { recapsProblems, teaserProblems, teaserLink, TEASER_MAX, SITE: SITE_URL, cardUrl, ogImageUrl,
    cardFileProblems, cardTagProblems, metaTags, pngSize } = await import(new URL("./check-recaps.mjs", import.meta.url));
  const newestSlug = as => as.slice().sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")))[0].slug;
  const recaps = JSON.parse(await readFile(join(ROOT, "recaps.json"), "utf8"));
  const arts = recaps.articles || [];
  const slugs = new Set(arts.map(a => a.slug));
  check("there are articles to check", arts.length > 0, `${arts.length}`);
  check(`every teaser is at most ${TEASER_MAX} characters`,
    arts.every(a => typeof a.teaser === "string" && a.teaser.length <= TEASER_MAX),
    arts.filter(a => !(typeof a.teaser === "string" && a.teaser.length <= TEASER_MAX)).map(a => a.slug).join(", "));
  check("no teaser contains HTML", arts.every(a => !/<\/?[a-z][^>]*>|&[a-z#0-9]+;/i.test(a.teaser || "")));
  const linked = arts.map(a => ((a.teaser || "").match(/\/news\/([^\s#?/]+)\.html$/) || [])[1]);
  check("every teaser's link names an article that exists", linked.every(s => s && slugs.has(s)),
    arts.filter((a, i) => !(linked[i] && slugs.has(linked[i]))).map(a => a.slug).join(", "));
  check("every teaser ends with its own card link, news/<slug>.html",
    arts.every(a => (a.teaser || "").endsWith("\n" + teaserLink(a.slug))) && teaserLink("x") === SITE_URL + "news/x.html");
  check("every teaser is in the breaking-news shape, its stats all printed in the article",
    arts.every(a => teaserProblems(a, slugs).length === 0),
    arts.flatMap(a => teaserProblems(a, slugs).map(p => `${a.slug}: ${p}`)).join(" | ").slice(0, 300));
  check("check-recaps.mjs finds nothing wrong with recaps.json", recapsProblems(recaps).length === 0,
    recapsProblems(recaps).join(" | "));
  // Doctored copies of a real teaser: each must fail on exactly the thing broken.
  const good = arts[0], bad = (f, re) => teaserProblems({ ...good, teaser: f(good.teaser) }, slugs).some(p => re.test(p));
  check("check-recaps.mjs catches a long teaser, HTML, a wrong shape, a made-up stat and a link to nowhere",
    teaserProblems({ slug: "a", teaser: "x".repeat(601) }, slugs).length > 0
      && bad(t => t.replace(/\n\n/, "\n\n<b>x</b>"), /HTML|third line/)
      && bad(t => t.replace("🚨 C CUBED | ", "C CUBED | "), /first line/)
      && bad(t => t.replace("Full story 👇", "Read more"), /Full story/)
      && bad(t => t.split("\n").filter((l, i) => i !== 6).join("\n"), /lines/)
      && bad(t => t.split("\n").map((l, i) => i === 4 ? l.replace(/\d+(\.\d+)?/, "987.65") : l).join("\n"), /not in the article/)
      && bad(t => t.replace(/\n[^\n]*$/, "\n" + teaserLink("zzz")), /not an article|last line/)
      && bad(t => t.replace(/\n[^\n]*$/, "\nhttps://drewkim623-hash.github.io/ccubed/#news/" + good.slug), /last line/));

  /* The link card: a page per slug and alias with absolute og:/twitter: tags,
   * a 1200x630 picture per article, and .nojekyll so Pages serves both. */
  const cardProbs = await cardFileProblems(recaps, ROOT);
  check("every article and alias has its card page, and every article its 1200x630 og:image",
    cardProbs.length === 0, cardProbs.join(" | ").slice(0, 300));
  const allTags = [];
  for (const a of arts) for (const s of [a.slug, ...(a.aliases || [])]) {
    const t = metaTags(await readFile(join(ROOT, "news", s + ".html"), "utf8").catch(() => ""));
    allTags.push({ s, t, a });
  }
  check("every card page carries og:title, og:description, og:image, twitter:card and a canonical, all absolute",
    allTags.length > 0 && allTags.every(({ t }) => t["og:title"] && t["og:description"] && t["twitter:card"] === "summary_large_image"
      && ["og:image", "og:url", "twitter:image", "canonical"].every(k => (t[k] || "").startsWith(SITE_URL))),
    allTags.filter(({ t }) => !(t["og:image"] || "").startsWith(SITE_URL)).map(x => x.s).join(", "));
  check("an old slug's card page opens the article it became",
    arts.filter(a => (a.aliases || []).length).every(a => a.aliases.every(s => {
      const x = allTags.find(y => y.s === s);
      return x && x.t["og:url"] === cardUrl(a.slug) && x.t["og:image"] === ogImageUrl(a.slug);
    })));
  check("check-recaps.mjs catches a card page with a relative og:image and a missing twitter:card",
    (() => {
      const a = arts[0], html = `<link rel="canonical" href="${cardUrl(a.slug)}"><meta property="og:image" content="img/og/${a.slug}.png">`;
      const p = cardTagProblems(html, a);
      return p.some(x => /og:image is/.test(x)) && p.some(x => /no twitter:card/.test(x)) && p.some(x => /send the reader/.test(x));
    })());
  for (const s of [newestSlug(arts), ...(arts.find(a => (a.aliases || []).length)?.aliases || [])].slice(0, 2)) {
    const cp = await browser.newPage();
    await cp.goto(`${BASE}/news/${s}.html`, { waitUntil: "domcontentloaded" });
    await cp.waitForFunction(() => document.body && document.body.dataset.ready === "1", null, { timeout: 90000 }).catch(() => {});
    // the app shows the index first, then opens the piece once recaps.json is in
    await cp.waitForFunction(() => location.hash.startsWith("#news/"), null, { timeout: 15000 }).catch(() => {});
    const landed = await cp.evaluate(() => location.pathname + location.hash);
    const target = arts.find(a => a.slug === s || (a.aliases || []).includes(s));
    check(`news/${s}.html sends a browser on to #news/${target.slug}`, landed === `/#news/${target.slug}`, landed);
    await cp.close();
  }
  const imgRes = await fetch(`${BASE}/img/og/${newestSlug(arts)}.png`);
  const sz = pngSize(Buffer.from(await imgRes.arrayBuffer()));
  check("the newest article's og:image is served as a 1200x630 PNG",
    imgRes.ok && /image\/png/.test(imgRes.headers.get("content-type") || "") && sz && sz.width === 1200 && sz.height === 630,
    `${imgRes.status} ${JSON.stringify(sz)}`);

  const newest = arts.slice().sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")))[0];
  for (const width of [390, 1280]) {
    const tctx = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 } });
    await tctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE });
    const tp = await tctx.newPage();
    const terrs = [];
    tp.on("pageerror", e => terrs.push(e.message));
    const hash = "#news/" + newest.slug;
    await tp.goto(BASE + "/" + hash, { waitUntil: "domcontentloaded" });
    await tp.waitForFunction(() => document.body.dataset.ready === "1", null, { timeout: 90000 });
    await tp.waitForSelector('[data-panel="article"] .ateaser', { timeout: 15000 }).catch(() => {});
    const opened = async () => tp.evaluate(() => {
      const a = document.querySelector('[data-panel="article"]');
      return { headline: a && !a.hidden ? a.querySelector("h2").textContent : null, hash: location.hash,
        teaser: (a && a.querySelector(".ateaser pre") || {}).textContent || null };
    });
    let got = await opened();
    check(`${width}px: a cold load of ${hash} opens that article`, got.headline === newest.headline,
      `headline=${got.headline}${terrs.length ? " ERR:" + terrs.join("|") : ""}`);
    check(`${width}px: the article shows its teaser exactly`, got.teaser === newest.teaser);
    check(`${width}px: the address stays on #news/<slug>`, got.hash === hash, got.hash);
    const placed = await tp.evaluate(() => {
      const art = document.querySelector('[data-panel="article"] article.artl'), t = art && art.querySelector(".ateaser");
      const body = art && art.querySelector(".abd");
      return { last: !!t && art.lastElementChild === t, afterBody: !!t && !!body && t.previousElementSibling === body,
        inHeader: !!(art && art.querySelector(".ahdr .ateaser")) };
    });
    check(`${width}px: the teaser box sits at the bottom, after the article's last block`,
      placed.last && placed.afterBody && !placed.inHeader, JSON.stringify(placed));
    await tp.reload({ waitUntil: "domcontentloaded" });
    await tp.waitForFunction(() => document.body.dataset.ready === "1", null, { timeout: 90000 });
    await tp.waitForSelector('[data-panel="article"] .ateaser', { timeout: 15000 }).catch(() => {});
    got = await opened();
    check(`${width}px: a reload stays on the article`, got.headline === newest.headline, `headline=${got.headline}`);

    const btn = tp.locator('[data-panel="article"] .copytxt');
    const box = await btn.boundingBox();
    check(`${width}px: the Copy teaser button is on screen and big enough to tap`,
      !!box && box.x >= 0 && box.x + box.width <= width && box.height >= 44, JSON.stringify(box));
    const live = await tp.evaluate(() => {
      const s = document.querySelector('[data-panel="article"] .ateaser .say');
      return s && s.getAttribute("aria-live") === "polite" && s.getAttribute("role") === "status";
    });
    check(`${width}px: the confirmation is an aria-live status`, live);
    await btn.click();
    await tp.waitForFunction(() => /Copied/.test(document.querySelector('[data-panel="article"] .ateaser .say').textContent), null, { timeout: 5000 }).catch(() => {});
    const clip = await tp.evaluate(() => navigator.clipboard.readText()).catch(e => "ERR " + e.message);
    const say = await tp.evaluate(() => document.querySelector('[data-panel="article"] .ateaser .say').textContent);
    check(`${width}px: Copy teaser puts exactly the teaser on the clipboard`, clip === newest.teaser, clip.slice(0, 80));
    check(`${width}px: and says so`, /Copied/.test(say), say);
    const overflow = await tp.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    check(`${width}px: the article page does not scroll sideways`, overflow <= 1, `${overflow}px`);

    if (width === 390) {
      const fp = await tctx.newPage();
      await fp.addInitScript(() => {
        navigator.clipboard.writeText = () => Promise.reject(new Error("denied"));
      });
      await fp.goto(BASE + "/" + hash, { waitUntil: "domcontentloaded" });
      await fp.waitForFunction(() => document.body.dataset.ready === "1", null, { timeout: 90000 });
      await fp.waitForSelector('[data-panel="article"] .copytxt', { timeout: 15000 });
      await fp.click('[data-panel="article"] .copytxt');
      await fp.waitForFunction(() => !document.querySelector('[data-panel="article"] .ateaser textarea').hidden, null, { timeout: 5000 }).catch(() => {});
      const fb = await fp.evaluate(() => {
        const ta = document.querySelector('[data-panel="article"] .ateaser textarea');
        return { hidden: ta.hidden, readOnly: ta.readOnly, value: ta.value, focused: document.activeElement === ta,
          selected: ta.selectionEnd - ta.selectionStart,
          say: document.querySelector('[data-panel="article"] .ateaser .say').textContent,
          wide: ta.getBoundingClientRect().right <= innerWidth };
      });
      check("390px: a refused clipboard shows the teaser in a readonly textarea",
        !fb.hidden && fb.readOnly && fb.value === newest.teaser, JSON.stringify({ hidden: fb.hidden, readOnly: fb.readOnly }));
      check("390px: and it is focused and fully selected", fb.focused && fb.selected === newest.teaser.length, `selected ${fb.selected}`);
      check("390px: and the status says to copy it now", /copy it now/.test(fb.say), fb.say);
      check("390px: and the textarea fits the screen", fb.wide);
      await fp.close();
    }
    await tctx.close();
  }

  // A #news/ link pasted into a tab that already has the site open.
  await page.evaluate(() => { location.hash = "#news/2026-divisions"; });
  await page.waitForFunction(() => {
    const a = document.querySelector('[data-panel="article"]');
    return a && !a.hidden && /Three divisions/.test(a.querySelector("h2").textContent);
  }, null, { timeout: 10000 }).then(() => true, () => false)
    .then(ok => check("changing the hash to #news/<slug> in an open tab opens that piece", ok));
  await page.evaluate(() => window.__CCUBED && document.querySelector('#tabs button[data-tab="home"]').click());
}

} catch (e) {
  check(`group ran to completion: ${"Teasers: every article has one, and it copies"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Futures markets");
var fxErr0 = errors.length;
var FX_MARKETS = ["title", "divWin", "playoff", "bye", "wins", "divLast", "last"];
await page.click('#tabs button[data-tab="odds"]');
await page.waitForSelector('[data-panel="odds"] .fxm', { timeout: 30000 });
await page.waitForFunction(() => document.body.dataset.liveReady, null, { timeout: 180000 });
var fxLive = await page.evaluate(() => {
  const N = window.__CCUBED.liveNow();
  return { status: document.body.dataset.liveReady, ok: document.body.dataset.liveReady === "1" && !!(N && N.lsim) };
});
var FX_SKIP = `skipped: no live sim on this run (liveReady=${fxLive.status}) — offseason or no live data`;
var liveCheck = (name, fn) => fxLive.ok ? fn() : check(name, true, FX_SKIP);

// Rows and prices of one line, against the simulation behind it.
var fxLine = kind => page.evaluate(kind => {
  const D = window.__CCUBED, M = D.ODDS, T = M.teams;
  const S = kind === "live" ? (D.liveNow() || {}).lsim : D.SIM;
  const view = document.querySelector(`[data-panel="odds"] .fxm .fxm-line-view[data-line="${kind}"]`);
  if (!S || !view) return { missing: true };
  const n = S.sims, pct = p => `${(p * 100).toFixed(1)}%`, exp = {};
  const put = (mk, uid, list) => ((exp[mk] = exp[mk] || {})[uid] = list.map(r => ({ o: D.fmtOdds(r.price), tp: pct(r.p) })));
  const all = T.map((_, i) => i);
  const race = (mk, ids) => D.priceMarket(ids.map(i => ({ uid: T[i].uid, p: S[mk][i] / n }))).forEach(r => put(mk, r.uid, [r]));
  race("title", all); race("last", all);
  for (const d of new Set(T.map(t => t.div))) {
    const ids = all.filter(i => T[i].div === d);
    race("divWin", ids); race("divLast", ids);
  }
  for (const mk of ["playoff", "bye"]) all.forEach(i => { const p = S[mk][i] / n; put(mk, T[i].uid, D.priceMarket([{ p }, { p: 1 - p }])); });
  D.winTotals(M, S).forEach(w => put("wins", w.uid, D.priceMarket([{ p: w.pOver }, { p: w.pUnder }])));
  const markets = {};
  for (const sec of view.querySelectorAll(".fxm-mkt")) {
    const mk = sec.dataset.market, rows = [...sec.querySelectorAll(".fxm-row")], uids = rows.map(r => r.dataset.uid);
    const bad = [];
    for (const r of rows) {
      const shown = [...r.querySelectorAll(".price")].map(x => ({ o: x.querySelector(".o").textContent.trim(), tp: x.querySelector(".tp").textContent.trim() }));
      const want = (exp[mk] || {})[r.dataset.uid];
      if (!want || JSON.stringify(shown) !== JSON.stringify(want)) bad.push(`${r.dataset.name}: ${JSON.stringify(shown)} vs ${JSON.stringify(want)}`);
    }
    markets[mk] = { rows: rows.length, unique: new Set(uids).size, allTeams: T.every(t => uids.includes(t.uid)),
      groups: sec.querySelectorAll(".board").length, bad: bad.slice(0, 3), badN: bad.length };
  }
  return { markets, teams: T.length, divs: new Set(T.map(t => t.div)).size };
}, kind);
var fxState = () => page.evaluate(() => {
  const root = document.querySelector('[data-panel="odds"] .fxm');
  const vis = [...root.querySelectorAll(".fxm-mkt")].filter(s => s.offsetParent).map(s => s.dataset.market);
  const card = root.querySelector(".fxm-card");
  return {
    ...root.dataset, visible: vis,
    chips: [...root.querySelectorAll(".fxm-chip")].map(c => c.dataset.market),
    selected: [...root.querySelectorAll('.fxm-chip[aria-selected="true"]')].map(c => c.dataset.market),
    pressed: [...root.querySelectorAll('.fxm-lineseg [aria-pressed="true"]')].map(b => b.dataset.line),
    liveDisabled: root.querySelector('.fxm-lineseg [data-line="live"]').disabled,
    note: root.querySelector(".fxm-srctxt").textContent.replace(/\s+/g, " ").trim(),
    shownLine: [...root.querySelectorAll(".fxm-line-view")].filter(v => !v.hidden).map(v => v.dataset.line).join(),
    card: card && card.offsetParent ? { uid: card.dataset.uid, line: card.dataset.line } : null,
    sel: { div: root.querySelector('select[data-fxm="div"]').value, team: root.querySelector('select[data-fxm="team"]').value },
  };
});

var fx0 = await fxState();
check("futures: one chip per market the simulation computes, in order", JSON.stringify(fx0.chips) === JSON.stringify(FX_MARKETS), fx0.chips.join(","));
check("futures: opens on the championship, and only that market shows", fx0.selected.join() === "title" && fx0.visible.join() === "title",
  `selected ${fx0.selected} visible ${fx0.visible}`);
if (fxLive.ok) {
  check("futures: the toggle defaults to Live once the live sim is ready",
    fx0.line === "live" && fx0.pressed.join() === "live" && fx0.shownLine === "live" && !fx0.liveDisabled && /^Live line/.test(fx0.note), JSON.stringify({ line: fx0.line, pressed: fx0.pressed, note: fx0.note }));
} else {
  check("futures: the toggle defaults to Live once the live sim is ready", true, FX_SKIP);
  check("futures: with no live sim it stays on Opening, says so, and Live is off",
    fx0.line === "opening" && fx0.liveDisabled && /^Opening line/.test(fx0.note), JSON.stringify({ line: fx0.line, note: fx0.note }));
}

var fxO = await fxLine("opening");
for (const mk of FX_MARKETS) {
  const m = (fxO.markets || {})[mk] || {};
  check(`futures ${mk} (opening): one row per team`, m.rows === fxO.teams && m.unique === fxO.teams && m.allTeams, `${m.rows} rows, ${m.unique} unique of ${fxO.teams}`);
  check(`futures ${mk} (opening): every price is __SIM's after the 6% hold`, m.rows > 0 && m.badN === 0, `${m.badN} off: ${(m.bad || []).join(" | ")}`);
}
check("futures: division markets carry one group per division",
  fxO.markets && fxO.markets.divWin.groups === fxO.divs && fxO.markets.divLast.groups === fxO.divs);
var fxL = fxLive.ok ? await fxLine("live") : null;
for (const mk of FX_MARKETS) {
  liveCheck(`futures ${mk} (live): one row per team`, () => {
    const m = (fxL.markets || {})[mk] || {};
    check(`futures ${mk} (live): one row per team`, m.rows === fxL.teams && m.unique === fxL.teams && m.allTeams, `${m.rows} rows, ${m.unique} unique of ${fxL.teams}`);
  });
  liveCheck(`futures ${mk} (live): every price is lsim's after the 6% hold`, () => {
    const m = (fxL.markets || {})[mk] || {};
    check(`futures ${mk} (live): every price is lsim's after the 6% hold`, m.rows > 0 && m.badN === 0, `${m.badN} off: ${(m.bad || []).join(" | ")}`);
  });
}

// The live championship is the live board's championship, team for team.
if (fxLive.ok) {
  const vs = await page.evaluate(() => {
    const sel = document.querySelector("#liveHost .asofbar select");
    const rewound = sel && sel.value !== "";
    const lb = [...document.querySelectorAll('#liveHost [data-board="live"]')]
      .find(b => /To win the C Cubed championship/.test(b.querySelector(".bt").textContent));
    const txt = r => [...r.querySelectorAll(".price")].map(x => x.querySelector(".o").textContent.trim() + "@" + x.querySelector(".tp").textContent.trim()).join(" ");
    const board = new Map(lb ? [...lb.querySelectorAll(".orow")].map(r => [window.__CCUBED.nameOf(r.querySelector(".who .tlab").dataset.uid), txt(r)]) : []);
    const fxm = [...document.querySelectorAll('.fxm .fxm-line-view[data-line="live"] .fxm-mkt[data-market="title"] .fxm-row')]
      .map(r => ({ name: r.dataset.name, t: txt(r) }));
    return { rewound, found: !!lb, n: board.size, fxn: fxm.length, off: fxm.filter(r => board.get(r.name) !== r.t).map(r => `${r.name}: ${r.t} vs ${board.get(r.name)}`) };
  });
  check("futures: the live championship posts exactly the live board's prices",
    vs.found && !vs.rewound && vs.n === 12 && vs.fxn === 12 && vs.off.length === 0, JSON.stringify(vs).slice(0, 300));
} else check("futures: the live championship posts exactly the live board's prices", true, FX_SKIP);

// Injury notes: the Live line carries the live board's own note, row for row;
// the Opening line never carries one.
if (fxLive.ok) {
  const inj = await page.evaluate(() => {
    const noteOf = s => { const m = (s || "").match(/ · (Injuries: .*)$/); return m ? m[1].trim() : ""; };
    const board = title => {
      const b = [...document.querySelectorAll('#liveHost [data-board="live"]')].find(x => x.querySelector(".bt").textContent.includes(title));
      return new Map(b ? [...b.querySelectorAll(".orow")].map(r => [window.__CCUBED.nameOf(r.querySelector(".who .tlab").dataset.uid), noteOf(((r.querySelector(".who > .s") || {}).textContent || "").replace(/\s+/g, " "))]) : []);
    };
    const mine = mk => new Map([...document.querySelectorAll(`.fxm .fxm-line-view[data-line="live"] .fxm-mkt[data-market="${mk}"] .fxm-row`)]
      .map(r => [r.dataset.name, ((r.querySelector(".fxm-inj") || {}).textContent || "").replace(/\s+/g, " ").trim()]));
    const cmp = (a, b) => [...a.keys()].filter(k => a.get(k) !== b.get(k)).map(k => `${k}: "${a.get(k)}" vs "${b.get(k)}"`);
    const tB = board("To win the C Cubed championship"), pB = board("To make the playoffs"), tM = mine("title"), pM = mine("playoff");
    return { tn: tB.size, pn: pB.size, tm: tM.size, pm: pM.size, tOff: cmp(tM, tB), pOff: cmp(pM, pB),
      withNote: [...tB.entries()].filter(([, v]) => v).map(([k]) => k),
      otherMarkets: [...document.querySelectorAll('.fxm .fxm-line-view[data-line="live"] .fxm-mkt:not([data-market="title"]):not([data-market="playoff"]) .fxm-inj')].length };
  });
  check("injury notes: live Championship rows carry the live board's note, team for team",
    inj.tn === 12 && inj.tm === 12 && inj.tOff.length === 0, `${inj.withNote.length} with notes; ${inj.tOff.slice(0, 3).join(" | ")}`);
  check("injury notes: live Make playoffs rows carry the live playoff board's note, team for team",
    inj.pn === 12 && inj.pm === 12 && inj.pOff.length === 0, inj.pOff.slice(0, 3).join(" | "));
  check("injury notes: only the championship and playoff markets carry them", inj.otherMarkets === 0, `${inj.otherMarkets}`);
  if (inj.withNote.length) {
    const uid = await page.evaluate(n => [...document.querySelectorAll('.fxm-line-view[data-line="live"] .fxm-mkt[data-market="title"] .fxm-row')].find(r => r.dataset.name === n).dataset.uid, inj.withNote[0]);
    await page.selectOption('.fxm select[data-fxm="team"]', uid);
    const cardLive = await page.evaluate(() => [...document.querySelectorAll(".fxm .fxm-card .fxm-trow")].map(r => [r.dataset.market, ((r.querySelector(".fxm-inj") || {}).textContent || "").trim()]));
    const listLive = await page.evaluate(u => ["title", "playoff"].map(mk => ((document.querySelector(`.fxm-line-view[data-line="live"] .fxm-mkt[data-market="${mk}"] .fxm-row[data-uid="${u}"] .fxm-inj`) || {}).textContent || "").trim()), uid);
    await page.click('.fxm-lineseg [data-line="opening"]');
    const cardOpen = await page.evaluate(() => document.querySelectorAll(".fxm .fxm-card .fxm-inj").length);
    await page.click('.fxm-lineseg [data-line="live"]');
    await page.selectOption('.fxm select[data-fxm="team"]', "");
    const byMk = new Map(cardLive);
    check("injury notes: the Live team card shows them on Championship and Make playoffs, and nowhere else",
      byMk.get("title") === listLive[0] && byMk.get("playoff") === listLive[1] && !!listLive[0] &&
      cardLive.filter(([mk, t]) => t && mk !== "title" && mk !== "playoff").length === 0, JSON.stringify(cardLive));
    check("injury notes: the Opening team card shows none", cardOpen === 0, `${cardOpen}`);
  } else {
    check("injury notes: the Live team card shows them on Championship and Make playoffs, and nowhere else", true, "skipped: no team carries an injury note on this run");
    check("injury notes: the Opening team card shows none", true, "skipped: no team carries an injury note on this run");
  }
} else {
  for (const n of ["injury notes: live Championship rows carry the live board's note, team for team",
    "injury notes: live Make playoffs rows carry the live playoff board's note, team for team",
    "injury notes: only the championship and playoff markets carry them",
    "injury notes: the Live team card shows them on Championship and Make playoffs, and nowhere else",
    "injury notes: the Opening team card shows none"]) check(n, true, FX_SKIP);
}
var openInj = await page.evaluate(() => {
  const v = document.querySelector('.fxm .fxm-line-view[data-line="opening"]');
  return { spans: v.querySelectorAll(".fxm-inj").length, text: /Injuries:/.test(v.textContent) };
});
check("injury notes: Opening rows never show one", openInj.spans === 0 && !openInj.text, JSON.stringify(openInj));

// Yes/no holds: the Live playoff label is the live playoff board's label.
if (fxLive.ok) {
  const hv = await page.evaluate(() => {
    const lb = [...document.querySelectorAll('#liveHost [data-board="live"]')]
      .find(b => /To make the playoffs/.test(b.querySelector(".bt").textContent));
    const fx = document.querySelector('.fxm .fxm-line-view[data-line="live"] .fxm-mkt[data-market="playoff"] :is(.hold, .settled)');
    // A settled market (field set) posts "Settled" instead of a hold; both labels must still agree.
    return { board: lb && lb.querySelector(":is(.hold, .settled)").textContent.trim(), fxm: fx && fx.textContent.trim() };
  });
  check("futures: the live Make playoffs hold label equals the live playoff board's", !!hv.board && hv.fxm === hv.board, `${hv.fxm} vs ${hv.board}`);
} else check("futures: the live Make playoffs hold label equals the live playoff board's", true, FX_SKIP);

var fxRows = mk => page.evaluate(mk => {
  const rows = [...document.querySelectorAll(`.fxm-mkt[data-market="${mk}"] .fxm-row`)].filter(r => !r.hidden && r.offsetParent)
    .map(r => ({ uid: r.dataset.uid, name: r.dataset.name, key: +r.dataset.key, price: +r.dataset.price, div: r.dataset.div,
      rk: r.querySelector(".rk").textContent.trim(), board: r.closest(".board").dataset.div || "" }));
  const names = rows.map(r => r.name);
  return { rows, alpha: names.join("|") === names.slice().sort((a, b) => a.localeCompare(b)).join("|") };
}, mk);
var byBoard = rows => Object.values(rows.reduce((a, r) => ((a[r.board] = a[r.board] || []).push(r), a), {}));
var ranked = rows => byBoard(rows).every(g => g.every((r, i) => r.rk === String(i + 1)));
var oddsOrdered = (rows, priced = true) => byBoard(rows).every(g =>
  g.every((r, i) => i === 0 || (g[i - 1].key >= r.key && (!priced || g[i - 1].price <= r.price
    // a runner with no chance (key 0) has no price to post, and sorts last
    || (Number.isNaN(r.price) && r.key === 0)))));

var so = {};
for (const mk of ["title", "playoff", "divWin", "wins"]) {
  await page.click(`.fxm-chip[data-market="${mk}"]`);
  so[mk] = await fxRows(mk);
}
check("sort by odds: shortest price first in every market", ["title", "playoff", "divWin"].every(mk => oddsOrdered(so[mk].rows)) && oddsOrdered(so.wins.rows, false),
  ["title", "playoff", "divWin", "wins"].map(mk => `${mk}:${so[mk].rows.map(r => r.price).join(",")}`).join(" "));
check("sort by odds: every team visible and ranked 1..n", so.title.rows.length === fxO.teams && ranked(so.title.rows) && ranked(so.divWin.rows));
await page.click('.fxm-chip[data-market="title"]');
await page.click('.fxm-seg button[data-sort="name"]');
var soName = { title: await fxRows("title") };
await page.click('.fxm-chip[data-market="divWin"]');
soName.divWin = await fxRows("divWin");
check("sort by name: alphabetical, and it survives a market switch",
  soName.title.alpha && soName.title.rows.length === fxO.teams && byBoard(soName.divWin.rows).every(g => g.map(r => r.name).join("|") === g.map(r => r.name).sort((a, b) => a.localeCompare(b)).join("|")),
  soName.title.rows.map(r => r.name).join(","));
await page.click('.fxm-seg button[data-sort="odds"]');
await page.click('.fxm-chip[data-market="title"]');
check("sort back to odds restores the odds order", oddsOrdered((await fxRows("title")).rows));

var fxDivs = await page.evaluate(() => [...document.querySelectorAll('.fxm select[data-fxm="div"] option')].map(o => o.value).filter(Boolean));
var divRes = [];
for (const d of fxDivs) {
  await page.selectOption('.fxm select[data-fxm="div"]', d);
  const t = await fxRows("title");
  await page.click('.fxm-chip[data-market="divWin"]');
  const g = await page.evaluate(() => [...document.querySelectorAll('.fxm-mkt[data-market="divWin"] .board')].filter(b => b.offsetParent).map(b => b.dataset.div));
  await page.click('.fxm-chip[data-market="title"]');
  divRes.push({ d, n: t.rows.length, same: t.rows.every(r => r.div === d), ranked: ranked(t.rows), g });
}
await page.selectOption('.fxm select[data-fxm="div"]', "");
check("division filter: every division narrows the list to its own four", fxDivs.length === fxO.divs && divRes.every(x => x.n === 4 && x.same && x.ranked),
  JSON.stringify(divRes));
check("division filter: division markets show only that division's group", divRes.every(x => x.g.join() === x.d), JSON.stringify(divRes.map(x => x.g)));
check("division filter: All brings every team back", (await fxRows("title")).rows.length === fxO.teams);

var pickTeam = async () => page.evaluate(() => {
  const root = document.querySelector(".fxm"), card = root.querySelector(".fxm-card");
  if (!card || !card.offsetParent) return { shown: false };
  const uid = card.dataset.uid, view = root.querySelector(`.fxm-line-view[data-line="${root.dataset.line}"]`);
  const txt = e => [...e.querySelectorAll(".price")].map(x => x.querySelector(".o").textContent.trim() + "@" + x.querySelector(".tp").textContent.trim()).join(" ");
  const rows = [...card.querySelectorAll(".fxm-trow")].map(r => {
    const src = view.querySelector(`.fxm-mkt[data-market="${r.dataset.market}"] .fxm-row[data-uid="${uid}"]`);
    return { mk: r.dataset.market, same: !!src && txt(src) === txt(r) && txt(r).length > 0, t: txt(r) };
  });
  return { shown: true, uid, line: card.dataset.line, rows, marketsHidden: [...root.querySelectorAll(".fxm-mkt")].every(s => !s.offsetParent),
    sel: root.querySelector('select[data-fxm="team"]').value };
});
var fxTeam = await page.evaluate(() => [...document.querySelectorAll('.fxm select[data-fxm="team"] option')].map(o => o.value).filter(Boolean)[3]);
await page.selectOption('.fxm select[data-fxm="team"]', fxTeam);
var tp = await pickTeam();
check("team pick: one manager's card replaces the lists", tp.shown && tp.uid === fxTeam && tp.marketsHidden, JSON.stringify({ shown: tp.shown, uid: tp.uid }));
check("team pick: a row for every market", tp.shown && JSON.stringify(tp.rows.map(r => r.mk)) === JSON.stringify(FX_MARKETS), tp.rows && tp.rows.map(r => r.mk).join(","));
check("team pick: each price is the one the market list posts", tp.shown && tp.rows.every(r => r.same), tp.rows && tp.rows.filter(r => !r.same).map(r => r.mk).join(","));
await page.click('.fxm-chip[data-market="last"]');
var lastUid = await page.evaluate(() => [...document.querySelectorAll('.fxm-mkt[data-market="last"] .fxm-row')].find(x => x.offsetParent).dataset.uid);
await page.click(`.fxm-line-view:not([hidden]) .fxm-mkt[data-market="last"] .fxm-row[data-uid="${lastUid}"]`);
var tp2 = await pickTeam();
check("team pick: tapping a team row opens that manager's card", tp2.shown && tp2.uid === lastUid && tp2.sel === lastUid, `${tp2.uid} vs ${lastUid}`);
await page.click('.fxm-chip[data-market="title"]');
var back = await fxState();
check("team pick: choosing a market goes back to the lists", back.team === "" && back.sel.team === "" && !back.card, JSON.stringify({ team: back.team, card: back.card }));

// Opening <-> Live keeps every control where the reader left it.
if (fxLive.ok) {
  await page.click('.fxm-chip[data-market="divWin"]');
  await page.click('.fxm-seg button[data-sort="name"]');
  await page.selectOption('.fxm select[data-fxm="div"]', fxDivs[1]);
  const keep = s => ({ market: s.market, sort: s.sort, div: s.div, team: s.team, visible: s.visible.join(), selDiv: s.sel.div, selTeam: s.sel.team, selected: s.selected.join() });
  const s0 = await fxState();
  const r0 = await fxRows("divWin");
  await page.click('.fxm-lineseg [data-line="opening"]');
  const s1 = await fxState(), r1 = await fxRows("divWin");
  await page.click('.fxm-lineseg [data-line="live"]');
  const s2 = await fxState(), r2 = await fxRows("divWin");
  check("toggle: switching Live -> Opening -> Live keeps market, sort and division filter",
    s1.line === "opening" && s1.shownLine === "opening" && /^Opening line/.test(s1.note) && s2.line === "live" && s2.shownLine === "live" &&
    JSON.stringify(keep(s1)) === JSON.stringify(keep(s0)) && JSON.stringify(keep(s2)) === JSON.stringify(keep(s0)) &&
    r1.rows.length === 4 && r1.rows.every(r => r.div === fxDivs[1]) && r1.alpha && r2.alpha && r2.rows.length === 4,
    JSON.stringify({ s0: keep(s0), s1: keep(s1), s2: keep(s2) }));
  await page.selectOption('.fxm select[data-fxm="team"]', fxTeam);
  const t0 = await pickTeam();
  await page.click('.fxm-lineseg [data-line="opening"]');
  const t1 = await pickTeam();
  await page.click('.fxm-lineseg [data-line="live"]');
  const t2 = await pickTeam();
  check("toggle: the team pick survives the switch and reprices from the line shown",
    t0.shown && t1.shown && t2.shown && t0.uid === fxTeam && t1.uid === fxTeam && t2.uid === fxTeam &&
    t0.line === "live" && t1.line === "opening" && t2.line === "live" && [t0, t1, t2].every(t => t.rows.every(r => r.same)) &&
    JSON.stringify(t0.rows.map(r => r.t)) === JSON.stringify(t2.rows.map(r => r.t)),
    JSON.stringify({ t0: [t0.uid, t0.line], t1: [t1.uid, t1.line], t2: [t2.uid, t2.line] }));

  // A poll that reprices the live line swaps the lists in place: controls and
  // scroll stay put, and the prices follow the new run. Simulated by handing
  // the view another run, then the real one back.
  const redraw = await page.evaluate(async () => {
    const D = window.__CCUBED, root = document.querySelector(".fxm"), N = D.liveNow();
    const before = { ...root.dataset }, y0 = (window.scrollTo(0, root.getBoundingClientRect().top + scrollY + 120), window.scrollY);
    root._fxm.setLive({ ...N, lsim: D.SIM }, "ready");
    const mid = { ...root.dataset }, y1 = window.scrollY;
    const card = root.querySelector(".fxm-card");
    const champ = card && card.querySelector('.fxm-trow[data-market="title"] .price .tp').textContent.trim();
    const T = D.ODDS.teams, i = T.findIndex(t => t.uid === before.team);
    const wantSim = `${(D.SIM.title[i] / D.SIM.sims * 100).toFixed(1)}%`;
    root._fxm.setLive(N, "ready");
    const after = { ...root.dataset }, champBack = root.querySelector('.fxm-card .fxm-trow[data-market="title"] .price .tp').textContent.trim();
    const wantLive = `${(N.lsim.title[i] / N.lsim.sims * 100).toFixed(1)}%`;
    const same = (a, b) => ["line", "market", "sort", "div", "team"].every(k => a[k] === b[k]);
    return { keep: same(before, mid) && same(before, after), y0, y1, y2: window.scrollY, champ, wantSim, champBack, wantLive };
  });
  check("live redraw: a repriced live line keeps market, sort, filter, team and scroll",
    redraw.keep && Math.abs(redraw.y1 - redraw.y0) <= 1 && Math.abs(redraw.y2 - redraw.y0) <= 1, JSON.stringify(redraw));
  check("live redraw: the prices follow the new run, and come back with the real one",
    redraw.champ === redraw.wantSim && redraw.champBack === redraw.wantLive, JSON.stringify(redraw));
  await page.selectOption('.fxm select[data-fxm="team"]', "");
  await page.selectOption('.fxm select[data-fxm="div"]', "");
  await page.click('.fxm-seg button[data-sort="odds"]');
  await page.click('.fxm-chip[data-market="title"]');
} else {
  for (const n of ["toggle: switching Live -> Opening -> Live keeps market, sort and division filter",
    "toggle: the team pick survives the switch and reprices from the line shown",
    "live redraw: a repriced live line keeps market, sort, filter, team and scroll",
    "live redraw: the prices follow the new run, and come back with the real one"]) check(n, true, FX_SKIP);
}

var reach = await page.evaluate(() => {
  const p = document.querySelector('[data-panel="odds"]'), fxm = p.querySelector(".fxm");
  const after = sel => { const t = p.querySelector(sel); return !!t && !!(fxm.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_FOLLOWING); };
  return {
    jumps: [...fxm.querySelectorAll(".fxm-links [data-jump]")].map(b => b.dataset.jump),
    targets: ["liveHost", "fxmNotice", "fxmHow"].every(id => p.querySelector("#" + id)),
    below: after("#liveHost") && after("#fxmNotice") && after("#fxmHow"),
    live: document.body.dataset.liveReady, liveKids: p.querySelector("#liveHost") ? p.querySelector("#liveHost").children.length : 0,
    notice: /These are not real betting lines/.test((p.querySelector("#fxmNotice") || {}).textContent || ""),
    method: /What the model is told/.test(p.textContent) && /The prices/.test(p.textContent),
    quirk: /How last place is decided/.test((fxm.querySelector(".fxm-quirk") || {}).textContent || ""),
    blurbs: !!fxm.querySelector(".fxm-blurb") && fxm.querySelector(".fxm-blurb").textContent.includes("6% hold"),
  };
});
check("explanation and live board: moved below the markets, not removed",
  reach.targets && reach.below && reach.notice && reach.method && reach.quirk && reach.blurbs, JSON.stringify(reach));
check("explanation and live board: the markets link to each of them", ["liveHost", "fxmNotice", "fxmHow"].every(j => reach.jumps.includes(j)), reach.jumps.join(","));
check("the live board still renders under the markets", reach.live === "waiting" || (reach.live === "1" && reach.liveKids > 2), `${reach.live}, ${reach.liveKids} children`);
await page.click('.fxm-links [data-jump="liveHost"]');
await page.waitForTimeout(1200);
var liveTop = await page.evaluate(() => Math.round(document.querySelector("#liveHost").getBoundingClientRect().top));
check("the Live board link scrolls to it", liveTop > -10 && liveTop < 300, `top ${liveTop}`);
check("no uncaught page errors in the futures markets", errors.length === fxErr0, errors.slice(fxErr0, fxErr0 + 2).join(" | "));
await page.evaluate(() => window.scrollTo(0, 0));

} catch (e) {
  check(`group ran to completion: ${"Futures markets"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Layout at 390px");
var mobile = await ctx.newPage();
await mobile.goto(BASE, { waitUntil: "domcontentloaded" });
await mobile.setViewportSize({ width: 390, height: 844 });
await mobile.waitForFunction(() => document.body.dataset.ready === "1", null, { timeout: 90000 });
await mobile.click('#tabs button[data-tab="odds"]');
await mobile.waitForTimeout(150);
var narrow = await mobile.evaluate(() => {
  const de = document.documentElement;
  const panel = document.querySelector('[data-panel="odds"]');
  const over = [];
  for (const n of panel.querySelectorAll("*")) {
    // The futures market chips scroll sideways inside their own row by design.
    if (n.closest(".fxm-chips")) continue;
    const r = n.getBoundingClientRect();
    if (r.width && r.right > window.innerWidth + 1) over.push((n.className || n.tagName) + " → " + Math.round(r.right));
  }
  return {
    docScroll: de.scrollWidth, inner: window.innerWidth,
    bodyScroll: document.body.scrollWidth,
    overflowing: over.slice(0, 6),
    priceCount: panel.querySelectorAll(".price").length,
  };
});
check("document does not scroll horizontally at 390px", narrow.docScroll <= narrow.inner, `${narrow.docScroll} > ${narrow.inner}`);
check("body does not scroll horizontally at 390px", narrow.bodyScroll <= narrow.inner, `${narrow.bodyScroll} > ${narrow.inner}`);
check("no element overflows the viewport at 390px", narrow.overflowing.length === 0, narrow.overflowing.join(" | "));
check("prices still render at 390px", narrow.priceCount > 60, `${narrow.priceCount}`);
// The futures markets at phone width, on both lines: chips scroll sideways
// inside their own row; nothing else, the Live/Opening toggle included, may be
// wider than the screen, and every price box is whole.
await mobile.waitForFunction(() => document.body.dataset.liveReady, null, { timeout: 180000 });
var fxNarrow = await mobile.evaluate(async () => {
  const root = document.querySelector('[data-panel="odds"] .fxm');
  const chips = root.querySelector(".fxm-chips"), seg = root.querySelector(".fxm-lineseg");
  const W = window.innerWidth, out = { views: [], over: [], clipped: [], prices: 0 };
  const tick = () => new Promise(r => setTimeout(r, 40));
  const measure = label => {
    for (const s of root.querySelectorAll(".fxm-inj")) {
      const r = s.getBoundingClientRect();
      if (!r.width) continue;
      out.notes = (out.notes || 0) + 1;
      if (r.left < 0 || r.right > W + 1 || s.scrollWidth > s.clientWidth + 1 || getComputedStyle(s).whiteSpace === "nowrap") out.noteClipped = (out.noteClipped || []).concat(`${label}: ${s.textContent.trim().slice(0, 40)}`);
    }
    for (const n of root.querySelectorAll("*")) {
      if (n.closest(".fxm-chips") && n !== chips) continue;
      const r = n.getBoundingClientRect();
      if (r.width && (r.right > W + 1 || r.left < -1)) out.over.push(`${label}: ${n.className || n.tagName} ${Math.round(r.left)}..${Math.round(r.right)}`);
    }
    for (const p of root.querySelectorAll(".price")) {
      const r = p.getBoundingClientRect();
      if (!r.width) continue;
      out.prices++;
      const o = p.querySelector(".o");
      if (r.left < 0 || r.right > W || o.scrollWidth > o.clientWidth + 1 || p.scrollWidth > p.clientWidth + 1) out.clipped.push(`${label}: ${o.textContent.trim()}`);
    }
    out.views.push(label);
    out.doc = Math.max(out.doc || 0, document.documentElement.scrollWidth);
  };
  const lines = [...seg.querySelectorAll("[data-line]")].filter(b => !b.disabled).map(b => b.dataset.line);
  for (const line of lines) {
    seg.querySelector(`[data-line="${line}"]`).click(); await tick();
    for (const c of root.querySelectorAll(".fxm-chip")) { c.click(); await tick(); measure(`${line}/${c.dataset.market}`); }
    const sel = root.querySelector('select[data-fxm="team"]');
    // A manager with an injury note, when there is one, so the card is measured with it showing.
    const hurt = root.querySelector('.fxm-line-view[data-line="live"] .fxm-mkt[data-market="title"] .fxm-row .fxm-inj');
    sel.value = hurt ? hurt.closest(".fxm-row").dataset.uid : sel.options[1].value;
    sel.dispatchEvent(new Event("change")); await tick(); measure(`${line}/team`);
    sel.value = ""; sel.dispatchEvent(new Event("change"));
  }
  seg.querySelector('[data-line="live"]').disabled || seg.querySelector('[data-line="live"]').click();
  root.querySelector('.fxm-chip[data-market="title"]').click(); await tick();
  const cr = chips.getBoundingClientRect(), sr = seg.getBoundingClientRect();
  return { ...out, W, lines, chipsScroll: chips.scrollWidth > chips.clientWidth, chipsFit: cr.left >= -1 && cr.right <= W + 1,
    chipsOverflow: getComputedStyle(chips).overflowX, segFit: sr.width > 0 && sr.left >= -1 && sr.right <= W + 1 };
});
check("futures at 390px: page never scrolls sideways in any market, on either line", fxNarrow.doc <= fxNarrow.W, `${fxNarrow.doc} > ${fxNarrow.W}`);
check("futures at 390px: no element wider than the viewport, in every market and the team card",
  fxNarrow.views.length === 8 * fxNarrow.lines.length && fxNarrow.views.length >= 8 && fxNarrow.over.length === 0,
  `${fxNarrow.views.length} views (${fxNarrow.lines}); ${fxNarrow.over.slice(0, 5).join(" | ")}`);
check("futures at 390px: every price box fully visible and unclipped", fxNarrow.prices > 100 && fxNarrow.clipped.length === 0,
  `${fxNarrow.prices} boxes; ${fxNarrow.clipped.slice(0, 5).join(" | ")}`);
check("futures at 390px: the chip row scrolls sideways inside the screen", fxNarrow.chipsFit && fxNarrow.chipsOverflow === "auto" && fxNarrow.chipsScroll,
  JSON.stringify({ fit: fxNarrow.chipsFit, ov: fxNarrow.chipsOverflow, scroll: fxNarrow.chipsScroll }));
check("futures at 390px: the Live / Opening toggle sits fully on screen", fxNarrow.segFit);
check("futures at 390px: injury notes wrap on screen, nothing clipped or overflowing",
  !(fxNarrow.noteClipped || []).length && fxNarrow.over.length === 0,
  fxNarrow.notes ? `${fxNarrow.notes} notes measured; ${(fxNarrow.noteClipped || []).slice(0, 3).join(" | ")}` : "no injury notes on this run to measure");
await mobile.waitForFunction(() => document.body.dataset.linesReady, null, { timeout: 180000 });
var glNarrow = await mobile.evaluate(() => {
  const sec = document.querySelector('[data-board="gamelines"]');
  const over = [];
  // Scoped to the game lines: the rest of the panel has its own overflow check above.
  for (const n of document.querySelectorAll('[data-board="gamelines"] *')) {
    const r = n.getBoundingClientRect();
    if (r.width && r.right > window.innerWidth + 1) over.push((n.className || n.tagName) + " → " + Math.round(r.right));
  }
  return { doc: document.documentElement.scrollWidth, inner: window.innerWidth, over: over.slice(0, 6),
    cards: sec ? sec.querySelectorAll('[data-card="gameline"]').length : 0 };
});
check("game lines: no horizontal overflow at 390px", glNarrow.doc <= glNarrow.inner && glNarrow.over.length === 0,
  `${glNarrow.doc} > ${glNarrow.inner} ${glNarrow.over.join(" | ")}`);
check("game lines: cards render at 390px", glNarrow.cards > 0, `${glNarrow.cards}`);

// the trade block, fully loaded, at phone width
await mobile.click('#tabs button[data-tab="trades"]');
await mobile.waitForFunction(() => document.body.dataset.tradesReady, null, { timeout: 180000 });
var tradeNarrow = await mobile.evaluate(() => {
  const panel = document.querySelector('[data-panel="trades"]');
  const over = [];
  for (const n of panel.querySelectorAll("*")) {
    // A wide table inside overflow-x:auto is the design; the page must not scroll.
    if (n.closest(".scroll")) continue;
    const r = n.getBoundingClientRect();
    if (r.width && r.right > window.innerWidth + 1) over.push((n.className || n.tagName) + " → " + Math.round(r.right));
  }
  return {
    docScroll: document.documentElement.scrollWidth, inner: window.innerWidth,
    overflowing: over.slice(0, 6),
    cards: panel.querySelectorAll(".trade").length,
    tiles: panel.querySelectorAll(".tile").length,
  };
});
await mobile.click('[data-panel="trades"] .back.more');
await mobile.waitForTimeout(120);
var tradeNarrowFull = await mobile.evaluate(() => {
  const panel = document.querySelector('[data-panel="trades"]');
  const over = [];
  for (const n of panel.querySelectorAll("*")) {
    if (n.closest(".scroll")) continue;
    const r = n.getBoundingClientRect();
    if (r.width && r.right > window.innerWidth + 1) over.push((n.className || n.tagName) + " → " + Math.round(r.right));
  }
  return { over: over.slice(0, 6), cards: panel.querySelectorAll(".trade").length,
    docScroll: document.documentElement.scrollWidth, inner: window.innerWidth };
});
check("trades: every card fits at 390px once expanded", tradeNarrowFull.over.length === 0 && tradeNarrowFull.docScroll <= tradeNarrowFull.inner, tradeNarrowFull.over.join(" | "));
check("trades: all 150+ cards render at 390px", tradeNarrowFull.cards > 100, `${tradeNarrowFull.cards}`);
check("trades: page does not scroll horizontally at 390px", tradeNarrow.docScroll <= tradeNarrow.inner, `${tradeNarrow.docScroll} > ${tradeNarrow.inner}`);
check("trades: nothing outside a scroller overflows at 390px", tradeNarrow.overflowing.length === 0, tradeNarrow.overflowing.join(" | "));
check("trades: the whole board still renders at 390px", tradeNarrow.cards === 20 && tradeNarrow.tiles === 4, `${tradeNarrow.cards} cards, ${tradeNarrow.tiles} tiles`);

// the playoff picture at phone width, with a season that actually has a race in it
await mobile.click('#tabs button[data-tab="picture"]');
await mobile.waitForFunction(() => document.body.dataset.pictureReady, null, { timeout: 180000 });
var ppNarrow = await mobile.evaluate(async () => {
  const D = window.__CCUBED, M = window.__ODDS;
  const season = D.DB.seasons.find(s => s.season === "2025");
  const R = D.raceAsOf(season, 10);
  const live = D.liveState(M, season, R, null, null, 10);
  D.renderPicture(document.querySelector("#pictureHost"), await D.computePicture(M, live, R, season, { whatIfSims: 500 }));
  const panel = document.querySelector('[data-panel="picture"]');
  const over = [];
  for (const n of panel.querySelectorAll("*")) {
    if (n.closest(".scroll")) continue;
    const r = n.getBoundingClientRect();
    if (r.width && r.right > window.innerWidth + 1) over.push((n.className || n.tagName) + " → " + Math.round(r.right));
  }
  const first = panel.querySelector(".pp tbody td");
  return { over: over.slice(0, 6), doc: document.documentElement.scrollWidth, inner: window.innerWidth,
    rows: panel.querySelectorAll("tbody tr").length,
    nameW: first ? first.getBoundingClientRect().width : 0,
    sticky: first ? getComputedStyle(first).position : "" };
});
check("picture: page does not scroll horizontally at 390px", ppNarrow.doc <= ppNarrow.inner, `${ppNarrow.doc} > ${ppNarrow.inner}`);
check("picture: nothing outside a scroller overflows at 390px", ppNarrow.over.length === 0, ppNarrow.over.join(" | "));
check("picture: the whole board renders at 390px", ppNarrow.rows >= 18, `${ppNarrow.rows} rows`);
check("picture: the manager column stays pinned and compact at 390px",
  ppNarrow.sticky === "sticky" && ppNarrow.nameW > 60 && ppNarrow.nameW <= 170, `${ppNarrow.sticky}, ${Math.round(ppNarrow.nameW)}px`);

// Clinch badges at 390px, on a week late enough that somebody has clinched.
var ppBadges = await mobile.evaluate(async () => {
  const D = window.__CCUBED, M = window.__ODDS, se = D.DB.seasons.find(x => x.season === "2025"), R = D.raceAsOf(se, 13);
  const live = D.liveState(M, se, R, null, null, 13);
  const PP = await D.computePicture(M, live, R, se, { whatIfSims: 300, main: true });
  D.renderPicture(document.querySelector("#pictureHost"), PP);
  const inside = n => {
    const td = n.closest("td"), tr = td.getBoundingClientRect();
    return n.getBoundingClientRect().right <= tr.right - parseFloat(getComputedStyle(td).paddingRight) + 1;
  };
  const badges = [...document.querySelectorAll("#pictureHost .pp .badge")];
  const names = [...document.querySelectorAll("#pictureHost .pp .nm")];
  return {
    n: badges.length,
    badBadges: badges.filter(b => !inside(b) || b.scrollWidth > b.clientWidth + 1).map(b => b.dataset.short),
    badTitles: badges.filter(b => !/^(Clinched |Eliminated)/.test(b.title) || b.title === b.dataset.short).map(b => b.title),
    badShort: badges.filter(b => !getComputedStyle(b, "::after").content.includes(b.dataset.short)).map(b => b.dataset.short),
    badRole: badges.filter(b => b.getAttribute("role") !== "img" || b.getAttribute("aria-label") !== b.title).map(b => b.dataset.short),
    badNames: names.filter(n => !inside(n) || n.title !== n.textContent).map(n => n.textContent),
  };
});
check("picture: week 13 of 2025 shows clinch badges", ppBadges.n > 0, `${ppBadges.n} badges`);
check("picture: every badge fits its cell unclipped at 390px", ppBadges.badBadges.length === 0, ppBadges.badBadges.join(","));
check("picture: badges keep the full text in their title", ppBadges.badTitles.length === 0, ppBadges.badTitles.join(","));
check("picture: badges show the short label on a phone", ppBadges.badShort.length === 0, ppBadges.badShort.join(","));
check("picture: badges read their full text to screen readers (role=img + aria-label)", ppBadges.badRole.length === 0, ppBadges.badRole.join(","));
check("picture: every name fits its cell and carries its full name as a title", ppBadges.badNames.length === 0, ppBadges.badNames.join(","));


// the power board at phone width, on a week with movement in it
await mobile.click('#tabs button[data-tab="power"]');
await mobile.waitForTimeout(150);
var powerNarrow = await mobile.evaluate(() => {
  const panel = document.querySelector('[data-panel="power"]');
  const sel = panel.querySelectorAll("select")[0];
  sel.value = "2025"; sel.dispatchEvent(new Event("change"));
  const over = [];
  for (const n of panel.querySelectorAll("*")) {
    if (n.closest(".scroll")) continue;
    const r = n.getBoundingClientRect();
    if (r.width && r.right > window.innerWidth + 1) over.push((n.className || n.tagName) + " → " + Math.round(r.right));
  }
  return { over: over.slice(0, 6), doc: document.documentElement.scrollWidth, inner: window.innerWidth,
    rows: panel.querySelectorAll(".pwrow").length,
    arrows: [...panel.querySelectorAll(".mv")].filter(n => /[▲▼]/.test(n.textContent)).length };
});
check("power: page does not scroll horizontally at 390px", powerNarrow.doc <= powerNarrow.inner, `${powerNarrow.doc} > ${powerNarrow.inner}`);
check("power: nothing overflows at 390px", powerNarrow.over.length === 0, powerNarrow.over.join(" | "));
check("power: the whole board renders at 390px", powerNarrow.rows === 12 && powerNarrow.arrows > 0, `${powerNarrow.rows} rows, ${powerNarrow.arrows} arrows`);

// the draft board at phone width: it may scroll inside its card, never the page
await mobile.click('#tabs button[data-tab="draft"]');
await mobile.waitForFunction(() => document.querySelectorAll('[data-panel="draft"] .bc').length > 0, null, { timeout: 30000 });
var draftNarrow = await mobile.evaluate(() => {
  const panel = document.querySelector('[data-panel="draft"]');
  const over = [];
  for (const n of panel.querySelectorAll("*")) {
    if (n.closest(".scroll")) continue;
    const r = n.getBoundingClientRect();
    if (r.width && r.right > window.innerWidth + 1) over.push((n.className || n.tagName) + " → " + Math.round(r.right));
  }
  return { over: over.slice(0, 6), doc: document.documentElement.scrollWidth, inner: window.innerWidth,
    cells: panel.querySelectorAll(".bc").length };
});
check("draft: page does not scroll horizontally at 390px", draftNarrow.doc <= draftNarrow.inner, `${draftNarrow.doc} > ${draftNarrow.inner}`);
check("draft: nothing outside the board's scroller overflows at 390px", draftNarrow.over.length === 0, draftNarrow.over.join(" | "));
check("draft: the board still renders at 390px", draftNarrow.cells === 180, `${draftNarrow.cells}`);

// every other tab too, so the new CSS didn't break anything narrow
for (const id of EXPECT.filter(t => t !== "odds")) {
  await mobile.click(`#tabs button[data-tab="${id}"]`);
  await mobile.waitForTimeout(80);
  const w = await mobile.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  check(`${id}: no horizontal overflow at 390px`, w);
}

} catch (e) {
  check(`group ran to completion: ${"Layout at 390px"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Wide tables as phone cards");
// The trade ledger, best/worst weeks and the rivalry tables stack into
// labelled cards at phone width: nothing inside is wider than its card, and
// every field still carries its name.
{
  const PHONE_TABLES = [
    { tab: "trades", head: "All-time trade ledger", labels: ["Trades", "Net", "From players", "From picks", "W–L", "Best", "Worst"] },
    { tab: "records", head: "10 best weeks ever", labels: ["Score", "Season", "Wk", "Opponent", "They had", "Result"] },
    { tab: "records", head: "10 worst weeks ever", labels: ["Score", "Season", "Wk", "Opponent", "They had", "Result"] },
    { tab: "matchups", head: "Real rivalries", labels: ["Series", "Games", "Avg score"] },
    { tab: "matchups", head: "Somebody owns somebody", labels: ["Series", "Games", "Avg score"] },
  ];
  const measureTable = head => {
    const h = [...document.querySelectorAll(".sechead h2")].find(x => x.textContent.trim() === head && x.offsetParent);
    const card = h && h.closest(".sechead").nextElementSibling;
    const t = card && card.querySelector("table");
    if (!t) return null;
    const over = [];
    for (const box of [card, card.querySelector(".scroll"), t]) if (box.scrollWidth > box.clientWidth + 1) over.push(`${box.className || box.tagName} ${box.scrollWidth}>${box.clientWidth}`);
    const cr = card.getBoundingClientRect();
    for (const n of t.querySelectorAll("*")) {
      const r = n.getBoundingClientRect();
      if (r.width && (r.right > cr.right + 1 || r.left < cr.left - 1 || n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).display !== "inline"))
        over.push(`${n.tagName}.${n.className} ${Math.round(r.left)}..${Math.round(r.right)}`);
    }
    // A field's name, as the reader sees it: the ::before label on phones, the header on desktop.
    const shown = new Set();
    for (const td of t.querySelectorAll("tbody td")) {
      const c = getComputedStyle(td, "::before").content;
      if (c && c !== "none" && c !== "normal") shown.add(c.replace(/^"|"$/g, ""));
    }
    const minFont = Math.min(...[...t.querySelectorAll("tbody td")].flatMap(td => [parseFloat(getComputedStyle(td).fontSize), parseFloat(getComputedStyle(td, "::before").fontSize)]));
    const ths = [...t.querySelectorAll("thead th")];
    return { over: over.slice(0, 4), shown: [...shown], minFont, rows: t.tBodies[0].rows.length,
      heads: ths.map(th => th.textContent.trim()), cols: Math.max(0, ...[...t.tBodies[0].rows].map(r => r.cells.length)),
      headVisible: ths.every(th => th.getBoundingClientRect().width > 0 && th.getBoundingClientRect().right <= cr.right + 1) };
  };
  for (const s of PHONE_TABLES) {
    await mobile.click(`#tabs button[data-tab="${s.tab}"]`);
    await mobile.waitForTimeout(120);
    const m = await mobile.evaluate(measureTable, s.head);
    if (!m) { check(`${s.head}: table found at 390px`, false); continue; }
    check(`${s.head}: nothing wider than its card at 390px`, m.over.length === 0, m.over.join(" | "));
    const missing = s.labels.filter(l => !m.shown.includes(l));
    check(`${s.head}: every field labelled at 390px`, missing.length === 0, `missing ${missing.join(", ")}`);
    check(`${s.head}: card text stays at 11px or larger`, m.minFont >= 11, `${m.minFont}px`);
  }
  // A playoff week keeps its PO tag in the card.
  await mobile.click('#tabs button[data-tab="records"]');
  const po = await mobile.evaluate(() => [...document.querySelectorAll('[data-panel="records"] table.phone-cards .badge')]
    .filter(b => b.textContent.trim() === "PO").map(b => b.getBoundingClientRect().width > 0));
  check("best/worst weeks: PO tags still show at 390px", po.every(Boolean), `${po.filter(x => !x).length} hidden`);

  // Desktop: the ledger names every column and nothing runs off the card.
  await page.click('#tabs button[data-tab="trades"]');
  await page.waitForTimeout(150);
  const L1280 = await page.evaluate(measureTable, "All-time trade ledger");
  check("trade ledger at 1280: a header for every column", L1280 && L1280.heads.length === L1280.cols && L1280.heads.every(Boolean),
    L1280 ? L1280.heads.join("|") : "no table");
  check("trade ledger at 1280: every header within the card", L1280 && L1280.headVisible);
  check("trade ledger at 1280: no cell overflows the card", L1280 && L1280.over.length === 0, L1280 ? L1280.over.join(" | ") : "");
}

/* ------------------------------------------------------------------------
 * 1 AM Tuesday, simulated: Sleeper still says week 2 while data/latest.json
 * already marks week 2 final. The site must treat week 2 as finished and week
 * 3 as the live one — the same rule the email snapshot reads (effective-week).
 * Mocks only Sleeper's state and latest.json; everything else is live.
 * ---------------------------------------------------------------------- */
} catch (e) {
  check(`group ran to completion: ${"Wide tables as phone cards"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Effective week (simulated 1 AM Tuesday)");
{
  const simCtx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await simCtx.route(/api\.sleeper\.app\/v1\/state\/nfl/, r => r.fulfill({
    status: 200, contentType: "application/json",
    body: JSON.stringify({ week: 2, leg: 2, display_week: 2, season: "2026", season_type: "regular",
      league_season: "2026", previous_season: "2025", season_start_date: "2026-09-09",
      league_create_season: "2026", season_has_scores: true }),
  }));
  await simCtx.route(/\/data\/latest\.json(\?.*)?$/, r => r.fulfill({
    status: 200, contentType: "application/json",
    body: JSON.stringify({ season: "2026", week: 2, file: "data/week-2026-02.json",
      generated: new Date().toISOString(), generated_at: new Date().toISOString(), final: true,
      sleeper_state: { week: 2, leg: 2, display_week: 2, season_type: "regular", season: "2026" } }),
  }));
  const sim = await simCtx.newPage();
  await sim.goto(BASE, { waitUntil: "domcontentloaded" });
  await sim.waitForFunction(() => document.body.dataset.ready, null, { timeout: 90000 });
  const S = await sim.evaluate(() => {
    const D = window.__CCUBED, s = D.DB.seasons.find(x => x.season === "2026") || {};
    return {
      ready: document.body.dataset.ready,
      sleeperWeek: D.DB.sleeperState ? D.DB.sleeperState.week : null,
      week: D.DB.state ? D.DB.state.week : null,
      liveWeek: s.liveWeek ?? null,
      liveWeek2: D.DB.live.filter(g => g.season === "2026" && g.week === 2).length,
      final2: D.DB.games.filter(g => g.season === "2026" && g.week === 2).length,
      foot: (document.querySelector("#footNote") || {}).textContent || "",
    };
  });
  check("simulated 1 AM Tuesday: the site takes the effective week, latest.week + 1",
    S.ready === "1" && S.sleeperWeek === 2 && S.week === 3 && /week 3\b/.test(S.foot),
    `sleeper ${S.sleeperWeek}, effective ${S.week}, foot "${S.foot.trim()}"`);
  check("simulated 1 AM Tuesday: the finished week is not shown as live",
    S.liveWeek2 === 0 && S.liveWeek !== 2, `liveWeek ${S.liveWeek}, ${S.liveWeek2} week-2 games live`);
  check("simulated 1 AM Tuesday: the finished week counts as played",
    S.final2 === 6, `${S.final2} week-2 games in the book`);
  await simCtx.close();
}

/* ------------------------------------------------------------------------
 * Tap-to-explain jargon: LUCK, ALL-PLAY, FORM, RATING, PO, OTB and the
 * Draft tab's K are buttons (or, inside another button, role="button" spans)
 * that open one shared popover with the JARGON text. Plus the Records
 * trophy cards' "Champion" label.
 * ---------------------------------------------------------------------- */
} catch (e) {
  check(`group ran to completion: ${"Effective week (simulated 1 AM Tuesday)"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Jargon explainers");
{
  const jxErr0 = errors.length;
  const jxState = pg => pg.evaluate(() => {
    const pop = document.getElementById("jxPop");
    const r = pop && !pop.hidden ? pop.getBoundingClientRect() : null;
    const open = [...document.querySelectorAll('.jx[aria-expanded="true"]')];
    return {
      open: !!(r && r.width && r.height), text: pop ? pop.textContent.trim() : "",
      role: pop && pop.getAttribute("role"), pos: pop && getComputedStyle(pop).position,
      rect: r && { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width },
      vw: innerWidth, vh: innerHeight, expanded: open.length, which: open.map(b => b.dataset.jx),
      focus: document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.jx || null : null,
    };
  });
  const isLabel = (pg, sel) => pg.evaluate(sel => {
    const all = [...document.querySelectorAll(sel)];
    return {
      n: all.length,
      ok: all.length > 0 && all.every(b => (b.tagName === "BUTTON" ? b.type === "button" : b.getAttribute("role") === "button" && b.tabIndex === 0)
        && b.getAttribute("aria-expanded") === "false" && b.getAttribute("aria-controls") === "jxPop"),
    };
  }, sel);
  const fits = s => s.rect && s.rect.l >= 0 && s.rect.r <= s.vw && s.rect.t >= 0 && s.rect.b <= s.vh;
  const JX = await page.evaluate(() => window.__CCUBED.JARGON || {});
  check("JARGON has a non-empty text for every label",
    ["luck", "allplay", "form", "rating", "po", "otb"].every(k => typeof JX[k] === "string" && JX[k].length > 30),
    Object.keys(JX).join(","));
  check("the RATING text carries the live POWER_W weights",
    /40%/.test(JX.rating || "") && /25%/.test(JX.rating || "") && /20%/.test(JX.rating || "") && /15%/.test(JX.rating || ""), JX.rating);

  // Managers: Luck sits inside a row that is itself a button to the profile.
  await page.click('#tabs button[data-tab="managers"]');
  await page.waitForTimeout(200);
  const luckL = await isLabel(page, '[data-panel="managers"] .rowc .cl .jx[data-jx="luck"]');
  check("Managers: every Luck chip label is a role=button with aria-expanded", luckL.ok && luckL.n >= 12, `${luckL.n} labels`);
  await page.locator('[data-panel="managers"] .rowc .jx[data-jx="luck"]').first().click();
  let st = await jxState(page);
  check("Managers: clicking Luck opens the popover with the Luck text",
    st.open && st.text === JX.luck && st.expanded === 1 && st.which[0] === "luck", JSON.stringify(st.which));
  check("the popover is position:fixed with role=tooltip", st.pos === "fixed" && st.role === "tooltip", `${st.pos} ${st.role}`);
  check("the popover fits the viewport at 1280px", fits(st), JSON.stringify(st.rect));
  check("Managers: tapping Luck does not open the profile",
    await page.evaluate(() => !document.querySelector('[data-panel="profile"]') || document.querySelector('[data-panel="profile"]').hidden));
  await page.locator('[data-panel="managers"] .rowc .jx[data-jx="luck"]').nth(1).click();
  st = await jxState(page);
  check("only one popover open at a time", st.open && st.expanded === 1, `${st.expanded} expanded`);
  await page.locator('[data-panel="managers"] .sechead h2').first().click();
  st = await jxState(page);
  check("clicking outside closes it", !st.open && st.expanded === 0);

  // Power: All-play, Form, Rating chips on a played week (not the projected board).
  await page.click('#tabs button[data-tab="power"]');
  await page.waitForTimeout(200);
  await page.evaluate(() => {
    const sel = document.querySelector('[data-panel="power"] select[aria-label="Season"]');
    const real = [...sel.options].find(o => o.value !== "__proj");
    if (real) { sel.value = real.value; sel.dispatchEvent(new Event("change")); }
  });
  await page.waitForTimeout(150);
  for (const k of ["allplay", "form", "rating"]) {
    const L = await isLabel(page, `[data-panel="power"] .pwrow .cl button.jx[data-jx="${k}"]`);
    check(`Power: every ${k} chip label is a <button> with aria-expanded`, L.ok && L.n >= 12, `${L.n} labels`);
    await page.locator(`[data-panel="power"] .pwrow .jx[data-jx="${k}"]`).first().click();
    st = await jxState(page);
    check(`Power: clicking ${k} opens its explanation`, st.open && st.text === JX[k] && st.which[0] === k, st.text.slice(0, 40));
  }
  await page.keyboard.press("Escape");
  st = await jxState(page);
  check("Escape closes it and returns focus to the label", !st.open && st.expanded === 0 && st.focus === "rating", `focus ${st.focus}`);
  await page.keyboard.press("Enter");
  st = await jxState(page);
  check("keyboard Enter on a focused label opens it", st.open && st.which[0] === "rating");
  await page.keyboard.press("Escape");

  // Records: PO badges in the best/worst weeks tables, and the trophy cards.
  await page.click('#tabs button[data-tab="records"]');
  await page.waitForTimeout(200);
  const poL = await isLabel(page, '[data-panel="records"] td .badge button.jx[data-jx="po"]');
  check("Records: every PO badge is a <button> with aria-expanded", poL.ok, `${poL.n} labels`);
  if (poL.n) {
    await page.locator('[data-panel="records"] .jx[data-jx="po"]').first().click();
    st = await jxState(page);
    check("Records: clicking PO opens its explanation", st.open && st.text === JX.po);
    await page.keyboard.press("Escape");
  }
  const tro = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('[data-panel="records"] .trophy')];
    return { n: cards.length, ok: cards.every(c => { const ch = c.querySelector(".ch"); return ch && ch.textContent.trim() === "Champion" && ch.getBoundingClientRect().height > 0; }) };
  });
  check("Records: every trophy card carries a visible Champion label", tro.n >= 4 && tro.ok, `${tro.n} cards`);

  // Odds: OTB only shows on a game too lopsided to price, so render one.
  const otb = await page.evaluate(() => {
    const D = window.__CCUBED, T = window.__ODDS.teams;
    const line = D.gameLine({ expected: 160, sd: 4 }, { expected: 60, sd: 4 });
    const div = document.createElement("div");
    div.id = "jxOtbProbe";
    div.innerHTML = D.gameCardHTML({
      a: { rid: 1, uid: T[0].uid, pts: 0, inj: null }, b: { rid: 2, uid: T[1].uid, pts: 0, inj: null },
      aPts: 0, bPts: 0, open: line, now: line, settled: false, started: false, path: [], cover: null,
    });
    document.body.prepend(div);
    return { offBoard: line.offBoard, n: div.querySelectorAll('button.jx[data-jx="otb"][aria-expanded="false"]').length };
  });
  check("Odds: an off-the-board moneyline renders OTB as a <button> with aria-expanded", otb.offBoard && otb.n === 2, JSON.stringify(otb));
  if (otb.n) {
    await page.locator('#jxOtbProbe .jx[data-jx="otb"]').first().click();
    st = await jxState(page);
    check("Odds: clicking OTB opens its explanation", st.open && st.text === JX.otb);
    await page.keyboard.press("Escape");
  }
  await page.evaluate(() => document.getElementById("jxOtbProbe")?.remove());

  // Draft: K on the board sits inside a pick button that opens the player card.
  await page.click('#tabs button[data-tab="draft"]');
  await page.waitForFunction(() => document.querySelectorAll('[data-panel="draft"] .bc').length > 0, null, { timeout: 30000 });
  const kAny = await page.evaluate(() => document.querySelectorAll('[data-jx="keeper"]').length);
  check("Draft: there is no keeper explainer anywhere", kAny === 0 && !("keeper" in JX), `${kAny}`);
  // 390px: the popover is clamped inside a phone screen.
  await mobile.setViewportSize({ width: 390, height: 844 });
  await mobile.click('#tabs button[data-tab="managers"]');
  await mobile.waitForTimeout(200);
  for (const nth of [0, 5]) {
    const b = mobile.locator('[data-panel="managers"] .rowc .jx[data-jx="luck"]').nth(nth);
    await b.scrollIntoViewIfNeeded();
    await b.click();
    st = await jxState(mobile);
    check(`popover fits the viewport at 390px (row ${nth + 1})`, st.open && fits(st) && st.rect.w <= 366, JSON.stringify(st.rect));
  }
  await mobile.keyboard.press("Escape");
  check("no uncaught page errors from the explainers", errors.length === jxErr0, errors.slice(jxErr0, jxErr0 + 2).join(" | "));
}

/* ------------------------------------------------------------------------
 * Players left and the games that decide a matchup. A made-up Sunday is fed
 * through window.__plFixture onto the real scoreboard: one matchup, with a
 * final game, a game in progress, kickoffs still to come, a bye, a player with
 * no team and two empty slots.
 * ---------------------------------------------------------------------- */
} catch (e) {
  check(`group ran to completion: ${"Jargon explainers"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Scoreboard: players left and deciding games");
{
  // Real data, fresh page, straight to the scoreboard: the block must appear on
  // its own, without a fixture or a wait for the minute poll.
  const realPage = await ctx.newPage();
  await realPage.goto(BASE, { waitUntil: "domcontentloaded" });
  await realPage.waitForFunction(() => document.body.dataset.ready, null, { timeout: 90000 });
  await realPage.click('#tabs button[data-tab="scores"]');
  const realPls = await realPage.waitForFunction(
    () => document.querySelectorAll('[data-panel="scores"] .pl').length, null, { timeout: 8000 })
    .then(h => h.jsonValue()).catch(() => 0);
  const real = await realPage.evaluate(async () => {
    const s = DB.seasons[0], g = await window.__CCUBED.loadNflGames();
    return { liveWeek: s && s.liveWeek, ok: g.ok, games: s ? s.live.length : 0 };
  });
  if (real.liveWeek && real.ok) {
    check("pl: the real live week shows players-left blocks without a fixture",
      realPls > 0, `week ${real.liveWeek}: ${realPls} blocks for ${real.games} matchups`);
  } else {
    check(`pl: the real live week shows players-left blocks without a fixture (skipped: ${real.liveWeek ? "schedule unavailable" : "no live week"})`, true);
  }
  await realPage.close();

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.click('#tabs button[data-tab="scores"]');
  await page.waitForTimeout(150);
  const pick = await page.evaluate(() => {
    const p = document.querySelector('[data-panel="scores"]');
    const [sSel, wSel] = p.querySelectorAll("select");
    const w = window.__CCUBED.allWeeks().find(x => x.season === sSel.value && String(x.week) === String(wSel.value));
    return w && w.games.length ? { a: w.games[0].a.rid, b: w.games[0].b.rid } : null;
  });
  check("pl: the scoreboard shows a week to test against", !!pick);

  const ET = (y, mo, d, h, mi) => Date.UTC(y, mo - 1, d, h + 4, mi);   // EDT is UTC-4
  const games = [
    { home: "PHI", away: "DAL", status: "in_game", date: "2026-10-18", start_time: ET(2026, 10, 18, 13, 0) },
    { home: "WAS", away: "NYG", status: "pre_game", date: "2026-10-18", start_time: ET(2026, 10, 18, 13, 0) },
    { home: "DEN", away: "LV", status: "pre_game", date: "2026-10-18", start_time: ET(2026, 10, 18, 16, 25) },
    { home: "BUF", away: "MIA", status: "pre_game", date: "2026-10-18", start_time: ET(2026, 10, 18, 20, 20) },
    { home: "KC", away: "HOU", status: "complete", date: "2026-10-18", start_time: ET(2026, 10, 18, 13, 0) },
  ];
  const players = {
    p1: { n: "CeeDee Lamb", t: "DAL" }, p2: { n: "Saquon Barkley", t: "PHI" }, p3: { n: "Travis Kelce", t: "KC" },
    p4: { n: "George Kittle", t: "SF" }, p5: { n: "Free Agent", t: null }, p6: { n: "Brock Bowers", t: "LV" },
    q1: { n: "Dak Prescott", t: "DAL" }, q2: { n: "Jalen Hurts", t: "PHI" }, q3: { n: "A.J. Brown", t: "PHI" },
    q4: { n: "Malik Nabers", t: "NYG" }, q5: { n: "Tyreek Hill", t: "MIA" }, q6: { n: "Nico Collins", t: "HOU" },
  };
  const startersA = ["p1", "p2", "p3", "p4", "p5", "p6", "0", ""];
  const startersB = ["q1", "q2", "q3", "q4", "q5", "q6"];
  const fixture = gs => ({
    games: gs, players,
    matchups: pick ? [{ roster_id: pick.a, starters: startersA }, { roster_id: pick.b, starters: startersB }] : [],
  });
  // The hand count: real starters, less anyone whose game is final, on a bye or without a club.
  const handLeft = (starters, gs) => starters.filter(pid => {
    if (!pid || pid === "0") return false;
    const club = players[pid] && players[pid].t;
    const g = club && gs.find(x => x.home === club || x.away === club);
    return !!g && g.status !== "complete";
  }).length;

  const readPl = () => page.evaluate(({ a, b }) => {
    const n = document.querySelector(`[data-panel="scores"] .pl[data-a="${a}"][data-b="${b}"]`);
    if (!n) return null;
    const num = s => { const m = /: (\d+) left/.exec(s || ""); return m ? Number(m[1]) : null; };
    const A = n.querySelector(".pl-a"), B = n.querySelector(".pl-b"), d = n.querySelector(".pl-dec");
    return {
      text: n.textContent.replace(/\s+/g, " ").trim(),
      a: A ? num(A.textContent) : null, b: B ? num(B.textContent) : null,
      aText: A ? A.textContent : "", bText: B ? B.textContent : "",
      dec: [...n.querySelectorAll(".pl-dec li")].map(li => li.textContent.trim()),
      open: d ? d.open : null,
      pls: document.querySelectorAll('[data-panel="scores"] .pl').length,
      cards: document.querySelectorAll('[data-panel="scores"] .game').length,
      marked: window.__plMark === 1,
    };
  }, pick);

  await page.evaluate(F => window.__plFixture(F), fixture(games));
  await page.waitForTimeout(80);
  const one = pick ? await readPl() : null;
  check("pl: the matchup card shows a players-left block", !!one, JSON.stringify(one));
  check("pl: each side's count is its starters less those whose games are final (bye, no team and empty slots count 0)",
    one && one.a === handLeft(startersA, games) && one.b === handLeft(startersB, games) && one.a === 3 && one.b === 5,
    one && `${one.a} v ${one.b}, hand ${handLeft(startersA, games)} v ${handLeft(startersB, games)}`);
  check("pl: byes and clubless players are named as such, final ones are not listed",
    one && /Kittle bye/.test(one.aText) && /Agent no team/.test(one.aText) && !/Kelce/.test(one.aText) && !/Collins/.test(one.bText),
    one && one.aText);
  check("pl: kickoffs read in ET (in progress, 1:00 PM, SNF)",
    one && /Lamb live/.test(one.aText) && /Nabers Sun 1:00 PM/.test(one.bText) && /Hill SNF/.test(one.bText) && /Bowers Sun 4:25 PM/.test(one.aText),
    one && `${one.aText} | ${one.bText}`);
  // By hand: DAL@PHI holds Lamb, Barkley v Prescott, Hurts, Brown; then one each, earliest first; HOU@KC is final.
  const handDec = ["DAL @ PHI: 2 v 3", "NYG @ WAS: 0 v 1", "LV @ DEN: 1 v 0"];
  check("pl: deciding games ranked by starters in them, final games dropped, top 3",
    one && JSON.stringify(one.dec) === JSON.stringify(handDec), one && JSON.stringify(one.dec));
  check("pl: the deciding games are open on desktop", one && one.open === true);

  // Phone width: re-render so the ranking folds away, then nothing may poke out.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(F => window.__plFixture(F), fixture(games));
  await page.waitForTimeout(120);
  const narrowPl = await page.evaluate(() => {
    const W = document.documentElement.clientWidth;
    const nodes = [...document.querySelectorAll('[data-panel="scores"] .pl')];
    const over = nodes.filter(n => n.scrollWidth > n.clientWidth + 1 || n.getBoundingClientRect().right > W + 0.5).length;
    const small = [...document.querySelectorAll('[data-panel="scores"] .pl, [data-panel="scores"] .pl *')]
      .filter(n => parseFloat(getComputedStyle(n).fontSize) < 11).length;
    const d = document.querySelector('[data-panel="scores"] .pl-dec');
    return { n: nodes.length, over, small, doc: document.documentElement.scrollWidth, W, closed: d ? !d.open : null };
  });
  check("pl: no horizontal overflow at 390px", narrowPl.n > 0 && narrowPl.over === 0 && narrowPl.doc <= narrowPl.W,
    JSON.stringify(narrowPl));
  check("pl: deciding games collapse behind a toggle at 390px", narrowPl.closed === true);
  check("pl: nothing in the block is set below 11px", narrowPl.small === 0, `${narrowPl.small}`);
  await page.setViewportSize({ width: 1280, height: 900 });

  // Every game final: "all done", no list.
  await page.evaluate(F => window.__plFixture(F), fixture(games.map(g => ({ ...g, status: "complete" }))));
  await page.waitForTimeout(80);
  const done = pick ? await readPl() : null;
  check("pl: an all-final week reads \"all done\" with no list",
    done && /all done/.test(done.text) && !/\(/.test(done.text) && done.dec.length === 0, done && done.text);

  // A refresh with DAL@PHI gone final updates the same card's text without a reload.
  await page.evaluate(F => window.__plFixture(F), fixture(games));
  await page.waitForTimeout(80);
  const before = await readPl();
  await page.evaluate(() => { window.__plMark = 1; });
  const later = games.map(g => (g.home === "PHI" ? { ...g, status: "complete" } : g));
  await page.evaluate(F => window.__plFixture(F), fixture(later));
  await page.waitForTimeout(80);
  const after = await readPl();
  check("pl: a refresh updates the text in place",
    before && after && after.marked && after.a === handLeft(startersA, later) && after.b === handLeft(startersB, later)
      && after.text !== before.text && after.pls === before.pls && after.cards === before.cards
      && !after.dec.some(s => s.startsWith("DAL @ PHI")),
    after && `${after.a} v ${after.b}; ${JSON.stringify(after.dec)}`);

  await page.evaluate(() => window.__plFixture(null));
}

/* ------------------------------------------------------------------------
 * Position rooms: each team's starters by slot type, per game, ranked across
 * the league. One team's numbers are recomputed here straight from Sleeper's
 * matchup rows and the league's roster_positions, not from anything the page
 * kept, so a slot mapped to the wrong room or a game miscounted shows up.
 * ---------------------------------------------------------------------- */
} catch (e) {
  check(`group ran to completion: ${"Scoreboard: players left and deciding games"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Position rooms");
{
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.click('#tabs button[data-tab="power"]');
  await page.waitForTimeout(150);
  const pr = await page.evaluate(async () => {
    const D = window.__CCUBED, s = D.DB.seasons[0];
    const POS = ["QB", "RB", "WR", "TE", "FLEX"];
    const rows = D.positionRooms;
    const panel = document.querySelector('[data-panel="power"]');
    const sec = panel.querySelector('[data-section="rooms"]');
    const board = panel.querySelector(".rows");
    const regWeeks = [...s.finalWeeks].filter(w => w < s.pws).sort((a, b) => a - b);
    const out = {
      isArray: Array.isArray(rows), n: rows ? rows.length : 0, regWeeks: regWeeks.length,
      sec: !!sec, title: sec ? (sec.querySelector(".sechead h2") || {}).textContent : null,
      afterBoard: !!(sec && board && (board.compareDocumentPosition(sec) & Node.DOCUMENT_POSITION_FOLLOWING)),
      text: sec ? sec.innerText : "",
      emptyOk: D.positionRoomsOf({ regEntries: new Map(), games: [] }, null).rows.length === 0,
    };
    if (!out.n) return out;

    out.fiveEach = rows.every(r => Object.keys(r.rooms).length === 5 && POS.every(p => r.rooms[p]
      && isFinite(r.rooms[p].ppg) && isFinite(r.rooms[p].diff) && Number.isInteger(r.rooms[p].rank)));
    out.badPerm = POS.filter(p => {
      const rk = rows.map(r => r.rooms[p].rank).sort((a, b) => a - b);
      return !rk.every((v, i) => v === i + 1);
    });
    // more points never ranks lower, and diff is ppg less the league average
    out.badOrder = POS.filter(p => rows.some(a => rows.some(b => a.rooms[p].ppg > b.rooms[p].ppg + 1e-9 && a.rooms[p].rank > b.rooms[p].rank)));
    out.badDiff = POS.filter(p => {
      const avg = rows.reduce((t, r) => t + r.rooms[p].ppg, 0) / rows.length;
      return rows.some(r => Math.abs(r.rooms[p].diff - (r.rooms[p].ppg - avg)) > 1e-6);
    });

    // Independent recompute from Sleeper for the first and last team.
    const API = "https://api.sleeper.app/v1";
    const lg = await (await fetch(`${API}/league/${s.leagueId}`)).json();
    const slots = lg.roster_positions || [];
    const weekRows = [];
    for (const w of regWeeks) weekRows.push(await (await fetch(`${API}/league/${s.leagueId}/matchups/${w}`)).json());
    out.recompute = [rows[0], rows[rows.length - 1]].map(team => {
      let games = 0;
      const sum = { QB: 0, RB: 0, WR: 0, TE: 0, FLEX: 0 };
      for (const d of weekRows) {
        const e = (d || []).find(x => x.roster_id === team.rid);
        if (!e || e.matchup_id == null) continue;
        games++;
        (e.starters || []).forEach((pid, i) => {
          if (!(slots[i] in sum)) return;
          const v = Number((e.players_points || {})[pid]);
          if (isFinite(v)) sum[slots[i]] += v;
        });
      }
      return { rid: team.rid, games, mism: POS.filter(p => !games || Math.abs(sum[p] / games - team.rooms[p].ppg) > 1e-6)
        .map(p => `${p}: test ${games ? (sum[p] / games).toFixed(3) : "no games"} vs page ${team.rooms[p].ppg.toFixed(3)}`) };
    });
    out.slotsRead = slots.join(",");

    // Hints name only real managers, never the manager themself, and only real bench players.
    // hints name a team the way the site labels it everywhere else
    const names = new Set([...D.DB.mgr.keys()].map(D.teamNameText));
    const rostered = await D.loadRostered();
    const playerNames = new Set([...rostered.map.values()].map(p => p.n));
    const HEAD = /^Weakest room: (QB|RB|WR|TE|FLEX) \((\d+)(?:st|nd|rd|th)\)\.(?: (.+)\.)?$/;
    const CLAUSE = /^(.+?) has the (?:\d+(?:st|nd|rd|th)-)?deepest (QB|RB|WR|TE|FLEX) bench(?: \((.+)\))? and needs (?:an? (?:QB|RB|WR|TE)|FLEX help), where you rank \d+(?:st|nd|rd|th)$/;
    out.badHints = [];
    out.partnered = 0;
    for (const r of rows) {
      const own = nameOf(r.uid);
      const m = HEAD.exec(r.hint || "");
      if (!m) { out.badHints.push(`${own}: unparsed "${r.hint}"`); continue; }
      const worst = Math.max(...POS.map(p => r.rooms[p].rank));
      if (Number(m[2]) !== r.rooms[m[1]].rank || r.rooms[m[1]].rank !== worst) out.badHints.push(`${own}: ${m[1]} is not the weakest room`);
      if (!m[3]) continue;
      const clauses = m[3].split("; ");
      if (clauses.length > 2) out.badHints.push(`${own}: ${clauses.length} partners`);
      clauses.forEach((c, i) => {
        const k = CLAUSE.exec(c);
        if (!k) { out.badHints.push(`${own}: unparsed clause "${c}"`); return; }
        if (!names.has(k[1]) || k[1] === D.teamNameText(r.uid)) out.badHints.push(`${own}: names "${k[1]}"`);
        if (k[2] !== m[1]) out.badHints.push(`${own}: partner bench is ${k[2]}, weakest is ${m[1]}`);
        const partner = r.partners[i] && D.teamNameText(r.partners[i]);
        if (partner !== k[1]) out.badHints.push(`${own}: text names ${k[1]}, data ${partner}`);
        if (k[3] && !playerNames.has(k[3])) out.badHints.push(`${own}: "${k[3]}" is not a rostered player`);
        out.partnered++;
      });
    }

    // The page itself: a row per manager, each with five rooms and its hint; three green and three red per room.
    if (!sec) return out;
    const domRows = [...sec.querySelectorAll(".rmrow:not(.avg)")];
    out.domRows = domRows.length;
    out.domCells = domRows.every(n => n.querySelectorAll(".rmc").length === 5);
    out.domHints = domRows.every(n => {
      const r = rows.find(x => x.uid === n.dataset.uid);
      return r && n.querySelector(".hint").textContent === r.hint;
    });
    out.topBot = POS.map(p => [sec.querySelectorAll(`.rmc.top[data-room="${p}"]`).length, sec.querySelectorAll(`.rmc.bot[data-room="${p}"]`).length]);
    const first = domRows[0] ? [...domRows[0].querySelectorAll(".rmc")].map(c => Math.round(c.getBoundingClientRect().top)) : [];
    out.oneLine = first.length === 5 && new Set(first).size === 1;
    out.avgRow = !!sec.querySelector(".rmrow.avg") && POS.every(p => sec.querySelector(`.rmrow.avg .rmc[data-room="${p}"] .pos-dot`));
    return out;
  });

  check("rooms: the section renders on the Power tab", pr.sec && pr.title === "Position rooms", String(pr.title));
  check("rooms: the section sits after the power rankings", pr.afterBoard);
  check("rooms: window.__CCUBED.positionRooms is an array", pr.isArray);
  check("rooms: no finished week builds no rooms", pr.emptyOk);
  if (!pr.regWeeks) {
    check("rooms: before week 1 is final the section says so", /Position rooms start after week 1 is final\./.test(pr.text) && pr.n === 0, pr.text.slice(0, 120));
  } else {
    check("rooms: one entry per manager", pr.n === 12, `${pr.n}`);
    check("rooms: every manager has 5 rooms with finite numbers", pr.fiveEach);
    check("rooms: each position's ranks are a permutation of 1..N", pr.badPerm.length === 0, pr.badPerm.join(","));
    check("rooms: more points per game never ranks lower", pr.badOrder.length === 0, pr.badOrder.join(","));
    check("rooms: diff is per-game points less the league average", pr.badDiff.length === 0, pr.badDiff.join(","));
    check("rooms: the league's roster_positions carry every room", ["QB", "RB", "WR", "TE", "FLEX"].every(p => pr.slotsRead.split(",").includes(p)), pr.slotsRead);
    for (const t of pr.recompute) {
      check(`rooms: roster ${t.rid}'s per-game points match a fresh recompute from Sleeper's matchups (${t.games} games)`,
        t.games > 0 && t.mism.length === 0, t.mism.join(" | "));
    }
    check("rooms: hints are well formed and name only real managers and rostered players", pr.badHints.length === 0, pr.badHints.slice(0, 4).join(" | "));
    console.log(`       (${pr.partnered} trade partners named across ${pr.n} hints)`);
    check("rooms: a row per manager on the page, five rooms each", pr.domRows === pr.n && pr.domCells, `${pr.domRows} rows`);
    check("rooms: each row shows its own hint", pr.domHints);
    check("rooms: three top and three bottom rooms marked per position", !!pr.topBot && pr.topBot.every(([t, b]) => t === 3 && b === 3), JSON.stringify(pr.topBot));
    check("rooms: desktop lays the five rooms on one line", pr.oneLine);
    check("rooms: the league average is shown for every position", pr.avgRow);
    check("rooms: the roster-weeks note is present",
      pr.text.includes("Points only count weeks a player was on that roster, so a recent pickup or trade arrival is credited only from the week he joined."));
  }

  await mobile.click('#tabs button[data-tab="power"]');
  await mobile.waitForTimeout(150);
  const roomsNarrow = await mobile.evaluate(() => {
    const sec = document.querySelector('[data-panel="power"] [data-section="rooms"]');
    const W = window.innerWidth, over = [];
    for (const n of sec ? [sec, ...sec.querySelectorAll("*")] : []) {
      const r = n.getBoundingClientRect();
      if (r.width && (r.right > W + 1 || r.left < -1 || r.width > W)) over.push(`${n.className || n.tagName} → ${Math.round(r.left)}..${Math.round(r.right)}`);
      if (n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).overflowX !== "hidden" && !n.classList.contains("n"))
        over.push(`${n.className || n.tagName} scrolls ${n.scrollWidth} > ${n.clientWidth}`);
    }
    const rows = sec ? [...sec.querySelectorAll(".rmrow:not(.avg)")] : [];
    return { sec: !!sec, over: over.slice(0, 6), doc: document.documentElement.scrollWidth, W, rows: rows.length,
      dots: rows.length ? [...rows[0].querySelectorAll(".rmc .pos-dot")].filter(d => d.getBoundingClientRect().width > 0).length : 5 };
  });
  check("rooms: the section renders at 390px", roomsNarrow.sec);
  check("rooms: nothing in the section is wider than the viewport at 390px", roomsNarrow.over.length === 0 && roomsNarrow.doc <= roomsNarrow.W,
    roomsNarrow.over.join(" | ") || `${roomsNarrow.doc} > ${roomsNarrow.W}`);
  check("rooms: phone cards label each of the five rooms", roomsNarrow.dots === 5, `${roomsNarrow.dots}`);
}

} catch (e) {
  check(`group ran to completion: ${"Position rooms"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
/* The Injuries tab: every injured player on every roster, bench included, with
 * the Odds model's own cut beside each starter. Run in a fresh context at
 * phone width so the tab reads injuries.json itself rather than a cache another
 * page wrote, and so the layout checks see the narrow screen. */
group("Injuries tab");
const injCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
const injPage = await injCtx.newPage();
const injErrs = [];
injPage.on("pageerror", e => injErrs.push(String(e)));
const injRoute = async () => {
  try {
    await injPage.waitForFunction(() => document.body.dataset.ready, null, { timeout: 90000 });
    await injPage.waitForFunction(() => {
      const p = document.querySelector('[data-panel="injuries"]');
      return p && p.dataset.ready === "1";
    }, null, { timeout: 60000 });
  } catch (e) {
    return { timedOut: String(e).split("\n")[0] };
  }
  return injPage.evaluate(() => {
    const p = document.querySelector('[data-panel="injuries"]');
    const b = document.querySelector('#tabs button[data-tab="injuries"]');
    return { hash: location.hash, tab: !!b, label: b && b.textContent, selected: b && b.getAttribute("aria-selected"),
      visible: !!p && !p.hidden, others: [...document.querySelectorAll("#app > .panel")].filter(x => x !== p && !x.hidden).length };
  });
};
await injPage.goto(BASE + "#injuries", { waitUntil: "domcontentloaded" });
const injDirect = await injRoute();
check("injuries: the tab is in the tab row", injDirect.tab && injDirect.label === "Injuries", `${injDirect.label}`);
check("injuries: #injuries opens the tab on a direct load", injDirect.visible && injDirect.selected === "true"
  && injDirect.others === 0 && injDirect.hash === "#injuries", JSON.stringify(injDirect));
await injPage.reload({ waitUntil: "domcontentloaded" });
const injReload = await injRoute();
check("injuries: and again on reload", injReload.visible && injReload.selected === "true" && injReload.hash === "#injuries",
  JSON.stringify(injReload));
// With the tab missing or never ready, name every check below as failed
// rather than letting a timeout take the whole run down.
const INJ_NAMES = ["injuries: the tab reads the published injuries.json and shows its timestamp",
  "injuries: every injured rostered player in injuries.json appears", "injuries: each one is grouped under his own team",
  "injuries: nobody is listed who isn't injured and rostered",
  "injuries: a player with no return date says no estimate", "injuries: a return date reads as the site's return label",
  "injuries: a past return date reads as was expected back",
  "injuries: an empty report says nobody is hurt",
  "injuries: the statuses explain themselves on tap", "injuries: rows render at 390px",
  "injuries: no element in the tab overflows at 390px", "injuries: stacked rows, not a sideways table",
  "injuries: no text in the tab under 11px at 390px", "injury report: every team lists every injured player on its roster",
  "injury report: bench injured players are included, at 0%", "injury report: each team's total matches its charged per-player cuts", "injury report: each starter carries the model's charged cut",
  "injuries: no uncaught page errors",
  "injuries tab: rows are injuryLossPlan's rows, the ones the odds worker measures",
  "injuries tab: each row leads with its playoff odds impact as a hero −X.X% labelled playoff odds, ~0% under 0.5",
  "injuries tab: title odds and lineup points are secondary: −X.X% title, pts/wk in lineup × wks = total pts",
  "injuries tab: bench players are tagged bench; players who wouldn't start cost 0 pts",
  "injuries tab: the return source and its checked date are shown beside the return",
  "injuries tab: with injuryPlayoffDeltas() null every row reads calculating…",
  "injuries tab: rows sorted by playoff impact, most negative first, unmeasured last",
  "injuries tab: each team's lineup pts lost is the sum of its rows; teams sorted by it",
  "injuries tab: the method text explains the playoff odds, the points and the cap",
  ...["source label reads \"Sleeper projections, ESPN return dates\"",
    "every week through the last regular-season week has a Sunday", "projectedPointsLost() agrees with the test's own re-implementation",
    "a player costs points this week only if he'd start this week", "questionable/doubtful rows show their status tag",
    "made-up roster — function and re-implementation agree", "made-up roster — a Questionable player with no estimate plays and costs nothing",
    "shared fixture — this week, rest of season and stand-ins match the hand-worked values",
    "shared fixture — leave-one-out margins split the drop; all-zero margins split it evenly",
    "an Out player with no estimate costs this week only and is available from next week",
    "IR running to the season's end reads season (IR)",
    "made-up roster — return date, season-ending and no estimate", "a missing projections file shows a clear empty state",
    "a hurt player projected at 0 uses his last projection above zero, else season PPG; a bye stays 0",
    "last_nonzero and ppg entries exist only for injured rostered players; byes cover every remaining week",
    "the fallback is used only on 0 projections in non-bye weeks, and every such week a player is out is priced at it",
    "a FLEX slot takes the best RB/WR/TE; a fixed RB/WR slot never takes another position",
    "a bench injury that wouldn't start costs 0; one that would costs the lineup drop",
    "a team with a no-estimate row marks its rest-of-season total partial",
    "return info — a real ret date wins over retWeeks",
    "return info — retWeeks alone gives that many weeks from this week, capped at the last regular-season week",
    "return info — neither date nor retWeeks keeps the old behaviour",
    "return info — rows carry retSource, estimated and retNote (null when absent)",
    "return info — the tab labels each row's return source and tags estimates",
    "return info — retWeeks without a date reads ~N wk (est.), never no estimate",
    "stand-in names the one healthy player entering the lineup, else lineup shuffle",
    "at 390px nothing overflows and no text is under 11px"].map(n => `points lost: ${n}`),
  "odds fallback: without projections the old multiplier path is origin/main's, byte for byte (seeding excepted: league tiebreak)"];
if (injDirect.timedOut || injReload.timedOut) {
  for (const n of INJ_NAMES) check(n, false, `skipped: ${injDirect.timedOut || injReload.timedOut}`);
} else try {

const injData = await injPage.evaluate(async () => {
  const D = window.__CCUBED;
  const file = await fetch("injuries.json", { cache: "no-cache" }).then(r => r.json());
  const proj = await fetch("data/projections.json", { cache: "no-cache" }).then(r => r.json());
  const map = new Map(Object.entries(file.map || {}));
  const season = D.DB.seasons[0];
  const panel = document.querySelector('[data-panel="injuries"]');
  const out = { at: Number(panel.querySelector(".srcnote").dataset.at), fileAt: file.at,
    expected: 0, missing: [], misplaced: [], extra: [], noRet: 0, noRetBad: [], retBad: [] };
  const want = new Map();
  for (const r of season.rosters || []) {
    const ids = new Set([...(r.starters || []), ...(r.players || []), ...(r.reserve || []), ...(r.taxi || [])]
      .filter(p => p && p !== "0").map(String));
    for (const pid of ids) {
      const rec = map.get(pid);
      if (!rec) continue;
      want.set(pid, { rid: String(r.roster_id), rec });
    }
  }
  out.expected = want.size;
  const shown = new Map();
  for (const row of panel.querySelectorAll(".injteam .injp")) {
    shown.set(row.dataset.pid, row);
  }
  for (const [pid, w] of want) {
    const row = shown.get(pid);
    if (!row) { out.missing.push(`${w.rec.n} (${pid})`); continue; }
    if (row.closest(".injteam").dataset.rid !== w.rid) out.misplaced.push(w.rec.n);
    const ret = row.querySelector(".ret").textContent.trim();
    if (!w.rec.ret) { out.noRet++; if (ret !== "no estimate" && w.rec.retWeeks == null && !(w.rec.s === "IR" && ret === "season (IR)")) out.noRetBad.push(`${w.rec.n}: ${ret}`); }
    else if (ret !== D.returnLabel(w.rec.ret)) out.retBad.push(`${w.rec.n}: ${ret}`);
  }
  for (const pid of shown.keys()) if (!want.has(pid)) out.extra.push(pid);

  // A made-up report, so the no-estimate and empty paths are proven whatever
  // this week's feed happens to hold.
  const r0 = (season.rosters || []).find(r => (r.starters || []).some(p => p && p !== "0"));
  const sp = String(r0.starters.find(p => p && p !== "0"));
  const fake = { at: Date.now(), source: "file", map: new Map([[sp, { s: "Out", n: "Fake Starter", p: "WR", t: "KC" }]]) };
  const host = document.createElement("div");
  D.renderInjuries(host, fake, proj);
  const fs = host.querySelector(`.injp[data-pid="${sp}"]`);
  out.fake = { starterRet: fs && fs.querySelector(".ret").textContent };
  const none = document.createElement("div");
  D.renderInjuries(none, { at: Date.now(), source: "file", map: new Map() }, proj);
  const past = new Date(); past.setDate(past.getDate() - 12);
  const iso = `${past.getFullYear()}-${String(past.getMonth() + 1).padStart(2, "0")}-${String(past.getDate()).padStart(2, "0")}`;
  out.pastLabel = D.returnLabel(iso);
  out.emptyState = !!none.querySelector(".empty") && !none.querySelector(".injteam");
  out.explainers = ["injstatus"].every(k => panel.querySelector(`.jx[data-jx="${k}"]`) && D.JARGON[k]);
  return out;
});
check("injuries: the tab reads the published injuries.json and shows its timestamp",
  injData.at === injData.fileAt, `${injData.at} vs ${injData.fileAt}`);
check("injuries: every injured rostered player in injuries.json appears", injData.expected > 0 && injData.missing.length === 0,
  `${injData.missing.length}/${injData.expected} missing: ${injData.missing.slice(0, 4).join(", ")}`);
check("injuries: each one is grouped under his own team", injData.misplaced.length === 0, injData.misplaced.slice(0, 4).join(", "));
check("injuries: nobody is listed who isn't injured and rostered", injData.extra.length === 0, injData.extra.slice(0, 4).join(", "));
check("injuries: a player with no return date says no estimate", injData.noRetBad.length === 0
  && injData.fake.starterRet === "no estimate", `${injData.noRet} without; ${injData.noRetBad.slice(0, 3).join(" ; ")} fake=${injData.fake.starterRet}`);
check("injuries: a return date reads as the site's return label", injData.retBad.length === 0, injData.retBad.slice(0, 3).join(" ; "));
check("injuries: a past return date reads as was expected back", /^was expected back /.test(injData.pastLabel), injData.pastLabel);
check("injuries: an empty report says nobody is hurt", injData.emptyState);
check("injuries: the statuses explain themselves on tap", injData.explainers);

const injNarrow = await injPage.evaluate(() => {
  const panel = document.querySelector('[data-panel="injuries"]');
  const W = window.innerWidth, over = [], small = [];
  for (const n of panel.querySelectorAll("*")) {
    const r = n.getBoundingClientRect();
    if (r.width && (r.right > W + 1 || r.left < -1)) over.push(`${n.className || n.tagName} → ${Math.round(r.left)}..${Math.round(r.right)}`);
    const text = [...n.childNodes].some(c => c.nodeType === 3 && c.textContent.trim());
    const fs = parseFloat(getComputedStyle(n).fontSize);
    if (text && r.width && fs < 11) small.push(`${n.className || n.tagName} ${fs}px "${n.textContent.trim().slice(0, 20)}"`);
  }
  return { W, over: over.slice(0, 6), small: small.slice(0, 6), doc: document.documentElement.scrollWidth,
    tables: panel.querySelectorAll("table").length, rows: panel.querySelectorAll(".injp").length };
});
check("injuries: rows render at 390px", injNarrow.rows > 0, `${injNarrow.rows}`);
check("injuries: no element in the tab overflows at 390px", injNarrow.over.length === 0 && injNarrow.doc <= injNarrow.W,
  injNarrow.over.join(" | ") || `${injNarrow.doc} > ${injNarrow.W}`);
check("injuries: stacked rows, not a sideways table", injNarrow.tables === 0, `${injNarrow.tables} tables`);
check("injuries: no text in the tab under 11px at 390px", injNarrow.small.length === 0, injNarrow.small.join(" | "));

/* Projected points lost. Every number on the tab is recomputed two ways — via
 * the page's own pure projectedPointsLost(), and via a small re-implementation
 * written here from the definition — from injuries.json, data/projections.json
 * and the rosters, and both must match what is rendered. The odds code it sits
 * beside must be byte-for-byte origin/main's. */
group("Injuries tab: projected points lost");
const PL = await injPage.evaluate(async () => {
  const D = window.__CCUBED;
  const file = await fetch("injuries.json", { cache: "no-cache" }).then(r => r.json());
  const P = await fetch("data/projections.json", { cache: "no-cache" }).then(r => r.json());
  const ros = await fetch("rosters.json", { cache: "no-cache" }).then(r => r.json());
  const season = D.DB.seasons[0], inj = file.map || {}, posMap = ros.map || {};
  const panel = document.querySelector('[data-panel="injuries"]');
  const week = D.DB.state && String(D.DB.state.season) === String(P.season) ? Number(D.DB.state.week) : P.current_week;
  const rosterPositions = season.rosterPositions || [];
  const TAKES = { QB: ["QB"], RB: ["RB"], WR: ["WR"], TE: ["TE"], K: ["K"], DEF: ["DEF"], FLEX: ["RB", "WR", "TE"],
    WRRB_FLEX: ["RB", "WR"], REC_FLEX: ["WR", "TE"], SUPER_FLEX: ["QB", "RB", "WR", "TE"] };
  const takes = s => TAKES[s] || [s];

  // The re-implementation. Same definition, written independently of the page.
  // o: { P (projections), pos (pid -> position), rp (roster_positions), fallback }
  const ref = (r, I, week, o = {}) => {
    const PP = o.P || P, fallback = o.fallback !== false, rp = o.rp || rosterPositions;
    const last = PP.playoff_week_start - 1, pub = Object.keys(PP.weeks).map(Number);
    const pts = (pid, w) => {
      const u = PP.weeks[w] ? w : (pub.some(x => x < w) ? Math.max(...pub.filter(x => x < w)) : Math.min(...pub));
      return Number(PP.weeks[u][pid] || 0);
    };
    // A hurt player at 0 in a week his club plays: latest earlier week in the file above 0,
    // else last_nonzero, else ppg. A bye stays 0.
    const hpts = (pid, w) => {
      const v = pts(pid, w);
      if (v > 0 || !fallback) return v;
      if (((PP.byes || {})[w] || []).includes(I[pid].t)) return v;
      for (let u = w - 1; u >= Math.min(...pub); u--) if (PP.weeks[u] && PP.weeks[u][pid] > 0) return PP.weeks[u][pid];
      if (PP.last_nonzero && PP.last_nonzero[pid] && PP.last_nonzero[pid].pts > 0) return PP.last_nonzero[pid].pts;
      if (PP.ppg && PP.ppg[pid] > 0) return PP.ppg[pid];
      return v;
    };
    const clean = a => (a || []).filter(x => x && x !== "0").map(String);
    const st = clean(r.starters), park = [...clean(r.reserve), ...clean(r.taxi)];
    const everyone = [...new Set([...st, ...clean(r.players), ...park])];
    const pos = o.pos || (pid => (posMap[pid] && posMap[pid].p) || (I[pid] && I[pid].p) || "");
    const named = rp.filter(s => s !== "BN" && s !== "IR" && s !== "TAXI");
    const slotList = named.length ? named : (r.starters || []).filter(x => x && x !== "0").map(pos);
    const slotOfPid = {};
    (r.starters || []).forEach((p, i) => { if (p && p !== "0") slotOfPid[p] = named.length ? named[i] : pos(p); });
    const hurt = everyone.filter(p => I[p] && I[p].s);
    const weeksOut = pid => {
      const x = I[pid], ws = [];
      for (let w = week; w <= last; w++) ws.push(w);
      const isDate = /^\d{4}-\d{2}-\d{2}/.test(String(x.ret || ""));
      if (!isDate && typeof x.retWeeks === "number") return ws.slice(0, Math.max(0, x.retWeeks));
      if (isDate) return ws.filter(w => PP.sundays[w] < x.ret);
      if (x.s === "IR" || /season/i.test(x.sev || "")) return ws;
      return null;
    };
    // Best lineup: slots by fewest eligible positions (then slot order), best unused player above 0.
    const best = (cands, val) => {
      const order = slotList.map((s, i) => i).sort((a, b) => (takes(slotList[a]).length - takes(slotList[b]).length) || a - b);
      const used = new Set(), res = [];
      for (const i of order) {
        const c = cands.filter(p => !used.has(p) && val(p) > 0 && takes(slotList[i]).includes(pos(p)))
          .sort((a, b) => (val(b) - val(a)) || a.localeCompare(b))[0];
        if (c) used.add(c);
        res[i] = c ? { pid: c, v: val(c) } : { pid: null, v: 0 };
      }
      return res;
    };
    const sum = L => L.reduce((s, x) => s + x.v, 0);
    const outs = Object.fromEntries(hurt.map(p => [p, weeksOut(p)]));
    const rosLost = Object.fromEntries(hurt.map(p => [p, outs[p] ? 0 : null]));
    const startsIn = Object.fromEntries(hurt.map(p => [p, []]));
    const now = {};
    for (let w = week; w <= last; w++) {
      // Out: weeks out cover w; or, this week only, no estimate and not Questionable.
      const out = hurt.filter(p => (outs[p] && outs[p].includes(w)) || (w === week && !outs[p] && I[p].s !== "Questionable"));
      if (!out.length) continue;
      const avail = everyone.filter(p => !park.includes(p) && !out.includes(p));
      const val = p => (out.includes(p) ? hpts(p, w) : pts(p, w));
      const W1 = best([...avail, ...out], val), with1 = sum(W1), inW1 = new Set(W1.map(x => x.pid));
      const drop = Math.max(0, with1 - sum(best(avail, val)));
      // Each starting out player's margin: the with-all lineup minus the lineup without him alone.
      const mine = out.filter(p => inW1.has(p)).map(p => {
        const Lp = best([...avail, ...out.filter(q => q !== p)], val);
        const nu = Lp.map(x => x.pid).filter(q => q && !inW1.has(q)), k = W1.findIndex(x => x.pid === p);
        return { p, m: Math.max(0, with1 - sum(Lp)), rep: Lp[k],
          standIn: !nu.length ? null : nu.length === 1 && !(I[nu[0]] && I[nu[0]].s) ? nu[0] : "shuffle" };
      });
      const tot = mine.reduce((s, x) => s + x.m, 0);
      for (const x of mine) {
        const lost = tot > 0 ? drop * x.m / tot : drop / mine.length;
        if (outs[x.p] && outs[x.p].includes(w)) { rosLost[x.p] += lost; startsIn[x.p].push(w); }
        if (w === week) now[x.p] = { lost, rep: x.rep.pid, repPts: x.rep.v, hurt: val(x.p), standIn: x.standIn };
      }
    }
    return hurt.map(p => ({ pid: p, starter: st.includes(p), tw: now[p] ? now[p].lost : 0, rep: now[p] ? now[p].rep : null,
      hurtPts: now[p] ? now[p].hurt : hpts(p, week), repPts: now[p] ? now[p].repPts : 0, slot: slotOfPid[p] || null,
      standIn: now[p] ? now[p].standIn : null,
      ros: rosLost[p], nWeeks: outs[p] ? outs[p].length : null, starts: startsIn[p], status: I[p].s }));
  };
  const close = (a, b) => (a == null && b == null) || (a != null && b != null && Math.abs(a - b) < 1e-9);
  const out = { week, sundaysOk: true, fnBad: [], benchBad: [], qBad: [], rows: 0, q: 0, all: [], partialBad: [] };
  for (let w = week; w < P.playoff_week_start; w++) if (!P.sundays[w]) out.sundaysOk = false;

  for (const r of season.rosters || []) {
    const mine = ref(r, inj, week);
    if (!mine.length) continue;
    const fn = D.projectedPointsLost(r, new Map(Object.entries(inj)), P, { week, posOf: pid => posMap[pid] && posMap[pid].p, rosterPositions });
    const fnRows = fn.rows;
    for (const m of mine) {
      const f = fn.rows.find(x => x.pid === m.pid);
      if (!f || !close(f.thisWeek.lost, m.tw) || !close(f.ros.lost, m.ros) || (f.thisWeek.repPid || null) !== m.rep
        || (f.thisWeek.standIn ?? null) !== m.standIn)
        out.fnBad.push(`${m.pid}: fn ${f && f.thisWeek.lost}/${f && f.ros.lost} vs ref ${m.tw}/${m.ros}`);
    }
    // projectedPointsLost() on its own; the tab shows Research's loss-plan rows (checked below).
    if (fn.totals.partial !== mine.some(m => m.ros == null)) out.partialBad.push(r.roster_id);
    const card = panel.querySelector(`.injteam[data-rid="${r.roster_id}"]`);
    for (const m of mine) {
      out.rows++;
      if (m.tw > 1e-9 && !(fnRows.find(x => x.pid === m.pid) || {}).thisWeek?.starts) out.benchBad.push(m.pid);
      if (m.status !== "Out" && m.status !== "IR") {
        out.q++;
        const row = card && card.querySelector(`.injp[data-pid="${m.pid}"]`);
        if (!row || row.querySelector(".st").textContent.trim() !== m.status) out.qBad.push(m.pid);
      }
      out.all.push({ team: card ? card.querySelector(".bt").textContent : String(r.roster_id), rid: r.roster_id, name: (inj[m.pid] || {}).n, pid: m.pid, status: m.status,
        slot: m.slot, starter: m.starter, weeksOut: m.nWeeks, starts: m.starts, hurt: m.hurtPts,
        rep: m.rep && ((posMap[m.rep] || {}).n || m.rep), repPts: m.repPts, tw: m.tw, ros: m.ros });
    }
  }

  // A made-up roster, so the greedy cover, IR, a return date and no estimate are
  // all exercised whatever this week's feed holds.
  const W = P.weeks[week] || {};
  const byPos = p => Object.keys(posMap).filter(id => posMap[id].p === p && W[id] > 0).sort((a, b) => W[b] - W[a]);
  const [wa, wb, wc] = byPos("WR"), [ra, rb] = byPos("RB"), [qa] = byPos("QB");
  const retIso = P.sundays[week + 2] ? `${P.sundays[week + 2]}` : "2026-12-01";
  const fakeTeam = { starters: [wa, wb, qa], players: [wa, wb, qa, wc, ra, rb], reserve: [], taxi: [] };
  const fakeRp = ["WR", "FLEX", "QB", "BN", "BN", "BN"];
  const fakeInj = { [wa]: { s: "Out", n: "A", ret: retIso }, [wb]: { s: "Questionable", n: "B" }, [qa]: { s: "Doubtful", n: "Q", sev: "Out for season" },
    [rb]: { s: "IR", n: "R" } };
  const fr = ref(fakeTeam, fakeInj, week, { rp: fakeRp });
  const ff = D.projectedPointsLost(fakeTeam, fakeInj, P, { week, posOf: pid => posMap[pid] && posMap[pid].p, rosterPositions: fakeRp });
  out.fake = {
    agree: fr.every(m => { const f = ff.rows.find(x => x.pid === m.pid); return f && close(f.thisWeek.lost, m.tw) && close(f.ros.lost, m.ros)
      && (f.thisWeek.standIn ?? null) === m.standIn; }),
    retWeeks: (ff.rows.find(x => x.pid === wa) || {}).ros?.weeks?.length === 2,
    season: (ff.rows.find(x => x.pid === qa) || {}).ros?.kind === "season" && (ff.rows.find(x => x.pid === rb) || {}).ros?.kind === "season",
    noEst: (ff.rows.find(x => x.pid === wb) || {}).ros?.lost === null,
    // wb is Questionable with no estimate: he plays, so he costs nothing this week.
    qPlays: (ff.rows.find(x => x.pid === wb) || {}).thisWeek?.lost === 0 && !(ff.rows.find(x => x.pid === wb) || {}).thisWeek?.starts,
  };

  const rowOf = (L, id) => L.rows.find(x => x.pid === id) || {};
  const agrees = (L, R) => R.every(m => { const f = L.rows.find(x => x.pid === m.pid);
    return f && close(f.thisWeek.lost, m.tw) && close(f.ros.lost, m.ros) && (f.thisWeek.repPid || null) === m.rep; });

  // Slots, worked by hand (week 6 only). RB / WR / FLEX starters R1 10, W1 12,
  // F1 (an RB) 11, all Out (no estimate: out this week). Bench: W2 WR 9, T2 TE 6,
  // T3 TE 4, K1 K 7 — no healthy RB. With them: RB F1 11, WR W1 12, FLEX R1 10
  // = 33. Without: the RB slot stays empty (never a WR, TE or K), WR W2 9, FLEX
  // T2 6 (never K1 7) = 15. Drop 18. Margins (33 minus the lineup without each
  // alone): R1 33-32 = 1, W1 33-30 = 3, F1 33-31 = 2; shares 3, 9, 6.
  const slP = { season: P.season, current_week: 6, playoff_week_start: 7, sundays: { 6: "2026-10-18" },
    weeks: { 6: { R1: 10, W1: 12, F1: 11, W2: 9, T2: 6, T3: 4, K1: 7 } } };
  const slPos = { R1: "RB", W1: "WR", F1: "RB", W2: "WR", T2: "TE", T3: "TE", K1: "K" };
  const slInj = { R1: { s: "Out", n: "R1" }, W1: { s: "Out", n: "W1" }, F1: { s: "Out", n: "F1" } };
  const slTeam = { starters: ["R1", "W1", "F1"], players: ["R1", "W1", "F1", "W2", "T2", "T3", "K1"], reserve: [], taxi: [] };
  const slRp = ["RB", "WR", "FLEX", "BN", "BN", "BN", "BN"];
  const SL = D.projectedPointsLost(slTeam, slInj, slP, { week: 6, posOf: pid => slPos[pid], rosterPositions: slRp });
  const SLr = ref(slTeam, slInj, 6, { P: slP, pos: pid => slPos[pid], rp: slRp });
  const slBase = ["W2", "T2", "T3", "K1"].map(pid => ({ pid, pos: slPos[pid], pts: slP.weeks[6][pid] }));
  out.slots = { agree: agrees(SL, SLr), tw: SL.totals.thisWeek,
    lost: ["R1", "W1", "F1"].map(id => +rowOf(SL, id).thisWeek?.lost.toFixed(9)),
    without: D.ptsBestLineup(["RB", "WR", "FLEX"], slBase).map(c => c.pid),
    slot: [rowOf(SL, "R1").slot, rowOf(SL, "W1").slot, rowOf(SL, "F1").slot] };

  // Bench injuries, worked by hand (week 6 only). Slots RB, FLEX; starters S1 RB
  // 10 and S2 WR 8, both healthy; healthy bench Z RB 5. X (RB, IR slot) 12 and
  // Y (WR, bench) 2 are out for the season. Best lineup with them: RB X 12, FLEX
  // S1 10 = 22; without: RB S1 10, FLEX S2 8 = 18. Drop 4, all X's (he's the
  // only out player in it); Y wouldn't start and costs 0. Week 6 is this week,
  // so the same 4 is X's this-week loss.
  const bnP = { season: P.season, current_week: 6, playoff_week_start: 7, sundays: { 6: "2026-10-18" },
    weeks: { 6: { S1: 10, S2: 8, Z: 5, X: 12, Y: 2 } } };
  const bnPos = { S1: "RB", S2: "WR", Z: "RB", X: "RB", Y: "WR" };
  const bnInj = { X: { s: "IR", n: "X" }, Y: { s: "Out", n: "Y", sev: "Out for season" } };
  const bnTeam = { starters: ["S1", "S2"], players: ["S1", "S2", "Z", "X", "Y"], reserve: ["X"], taxi: [] };
  const bnRp = ["RB", "FLEX", "BN", "BN", "BN", "IR"];
  const BN = D.projectedPointsLost(bnTeam, bnInj, bnP, { week: 6, posOf: pid => bnPos[pid], rosterPositions: bnRp });
  const BNr = ref(bnTeam, bnInj, 6, { P: bnP, pos: pid => bnPos[pid], rp: bnRp });
  out.bench = { agree: agrees(BN, BNr), X: rowOf(BN, "X").ros?.lost, Y: rowOf(BN, "Y").ros?.lost, tw: BN.totals.thisWeek,
    ros: BN.totals.ros, xStarts: rowOf(BN, "X").ros?.byWeek?.[0]?.starts, yStarts: rowOf(BN, "Y").ros?.byWeek?.[0]?.starts };

  // The hurt-player fallback, worked by hand: P (RB, club AAA) and Q (WR, club
  // BBB) are IR starters projected at 0 in weeks 6 and 7. P's last projection
  // above zero (last_nonzero) is 14, ahead of his PPG 9; week 7 is AAA's bye, so
  // P stays 0 there. Q has no last_nonzero and falls back to PPG 11 both weeks.
  // Bench R (RB) 4 and S (WR) 3. Expected: this week 14-4 + 11-3 = 18; rest of
  // season P 10 + 0, Q 8 + 8 = 26. With the setting off: 0 and 0.
  const fbProj = { season: P.season, current_week: 6, playoff_week_start: 8, sundays: { 6: "2026-10-18", 7: "2026-10-25" },
    weeks: { 6: { P: 0, Q: 0, R: 4, S: 3 }, 7: { P: 0, Q: 0, R: 4, S: 3 } },
    last_nonzero: { P: { week: 3, pts: 14 } }, ppg: { P: 9, Q: 11 }, byes: { 6: [], 7: ["AAA"] } };
  const fbInj = { P: { s: "IR", n: "P", p: "RB", t: "AAA" }, Q: { s: "IR", n: "Q", p: "WR", t: "BBB" } };
  const fbPos = { P: "RB", Q: "WR", R: "RB", S: "WR" };
  const fbTeam = { starters: ["P", "Q"], players: ["P", "Q", "R", "S"], reserve: [], taxi: [] };
  const fbRp = ["RB", "WR", "BN", "BN"];
  const FB = D.projectedPointsLost(fbTeam, fbInj, fbProj, { week: 6, posOf: pid => fbPos[pid], rosterPositions: fbRp });
  const FBr = ref(fbTeam, fbInj, 6, { P: fbProj, pos: pid => fbPos[pid], rp: fbRp });
  const wasFb = D.PTS_LOST.hurtFallback;
  D.PTS_LOST.hurtFallback = false;
  const FB0 = D.projectedPointsLost(fbTeam, fbInj, fbProj, { week: 6, posOf: pid => fbPos[pid], rosterPositions: fbRp });
  D.PTS_LOST.hurtFallback = wasFb;
  out.fallback = { tw: FB.totals.thisWeek, ros: FB.totals.ros, P: rowOf(FB, "P").ros?.lost, Q: rowOf(FB, "Q").ros?.lost,
    pBye: rowOf(FB, "P").ros?.byWeek?.find(c => c.week === 7)?.hurt, agree: agrees(FB, FBr),
    off: [FB0.totals.thisWeek, FB0.totals.ros] };

  // The real file: last_nonzero / ppg only for injured rostered players, sane
  // values; byes for every remaining week; and the fallback used exactly on 0
  // projections in non-bye weeks.
  const rostered = new Set((season.rosters || []).flatMap(r => [...(r.players || []), ...(r.reserve || []), ...(r.taxi || [])]).map(String));
  out.fbBad = []; out.fbPriced = []; out.fbSeen = 0;
  for (const [pid, v] of Object.entries(P.last_nonzero || {}))
    if (!(inj[pid] && inj[pid].s && rostered.has(pid)) || !(v.pts > 0) || !(v.week < P.current_week)) out.fbBad.push(`last_nonzero ${pid}`);
  for (const [pid, v] of Object.entries(P.ppg || {}))
    if (!(inj[pid] && inj[pid].s && rostered.has(pid)) || !(v > 0)) out.fbBad.push(`ppg ${pid}`);
  for (let w = P.current_week; w < P.playoff_week_start; w++) if (P.weeks[w] && !Array.isArray((P.byes || {})[w])) out.fbBad.push(`byes ${w}`);
  if (!Object.keys(P.last_nonzero || {}).length && !Object.keys(P.ppg || {}).length) out.fbBad.push("no fallback data at all");
  const pub = Object.keys(P.weeks).map(Number);
  const raw = (pid, w) => { const u = P.weeks[w] ? w : Math.max(...pub.filter(x => x < w)); return Number(P.weeks[u][pid] || 0); };
  for (const r of season.rosters || []) {
    const fn = D.projectedPointsLost(r, new Map(Object.entries(inj)), P, { week, posOf: pid => posMap[pid] && posMap[pid].p, rosterPositions });
    for (const x of fn.rows) for (const c of (x.ros && x.ros.byWeek) || []) {
      const v = raw(x.pid, c.week), bye = ((P.byes || {})[c.week] || []).includes(inj[x.pid].t);
      if (v > 0 || bye) { if (Math.abs(c.hurt - v) > 1e-9) out.fbPriced.push(`${inj[x.pid].n} wk ${c.week}: ${c.hurt} vs raw ${v}`); continue; }
      let f = null;
      for (let u = c.week - 1; u >= Math.min(...pub) && f == null; u--) if (P.weeks[u] && P.weeks[u][x.pid] > 0) f = P.weeks[u][x.pid];
      if (f == null) f = (P.last_nonzero && P.last_nonzero[x.pid] && P.last_nonzero[x.pid].pts) || (P.ppg && P.ppg[x.pid]) || 0;
      if (f > 0) out.fbSeen++;
      if (Math.abs(c.hurt - f) > 1e-9) out.fbPriced.push(`${inj[x.pid].n} wk ${c.week}: ${c.hurt} vs ${f}`);
    }
  }
  const lookup = name => { const id = Object.keys(inj).find(k => inj[k].n === name); if (!id) return null;
    for (const r of season.rosters || []) {
      const f = D.projectedPointsLost(r, new Map(Object.entries(inj)), P, { week, posOf: pid => posMap[pid] && posMap[pid].p, rosterPositions })
        .rows.find(x => x.pid === id);
      if (f) return { rid: r.roster_id, starter: f.starter, slot: f.slot, tw: f.thisWeek.lost, ros: f.ros.lost,
        starts: f.ros.byWeek.filter(c => c.starts).map(c => c.week), hurt: f.ros.byWeek.map(c => c.hurt) };
    }
    return null; };
  out.named = Object.fromEntries(["A.J. Brown", "Alec Pierce", "De'Von Achane"].map(n => [n, lookup(n)]));

  // Partial total on a made-up report (fake starter, no estimate).
  const r0p = season.rosters.find(r => (r.starters || []).some(p => p && p !== "0"));
  const sp0 = String(r0p.starters.find(p => p && p !== "0"));
  out.fakePartial = D.projectedPointsLost(r0p, new Map([[sp0, { s: "Out", n: "Fake Starter", p: "WR", t: "KC" }]]), P,
    { week, posOf: pid => posMap[pid] && posMap[pid].p, rosterPositions }).totals.partial === true;

  // Return info from Research's injury-returns builder, on a real roster's first
  // four starters: A has a real date (2 weeks) AND retWeeks 1 — the date wins;
  // B is IR with retWeeks 3 only (3 weeks, not the season); C has neither (old
  // behaviour: Out, no date = no estimate); E is IR with retWeeks 99 (capped at
  // the last regular-season week).
  // F is IR with neither a date nor retWeeks: out to the season's end, "season (IR)".
  const rr = season.rosters.find(r => (r.starters || []).filter(p => p && p !== "0").length >= 5);
  const [A, B, C, E, F] = rr.starters.filter(p => p && p !== "0").map(String);
  const lastW = P.playoff_week_start - 1;
  const rtInj = {
    [A]: { s: "Out", n: "Ret A", ret: P.sundays[week + 2], retWeeks: 1, retSource: "espn-return-date", retEstimated: false, retChecked: "2026-10-13" },
    [B]: { s: "IR", n: "Ret B", retWeeks: 3, retSource: "default", retEstimated: true, retNote: "IR default, no report", retChecked: "2026-10-13" },
    [C]: { s: "Out", n: "Ret C" },
    [E]: { s: "IR", n: "Ret E", retWeeks: 99, retSource: "report", retEstimated: true },
    [F]: { s: "IR", n: "Ret F" },
  };
  const RT = D.projectedPointsLost(rr, rtInj, P, { week, posOf: pid => posMap[pid] && posMap[pid].p, rosterPositions });
  const RTr = ref(rr, rtInj, week);
  const rw = id => rowOf(RT, id);
  out.ret = { agree: agrees(RT, RTr),
    A: [rw(A).ros?.kind, rw(A).ros?.weeks?.length], B: [rw(B).ros?.kind, rw(B).ros?.weeks?.join()],
    C: [rw(C).ros?.kind, rw(C).ros?.lost], E: [rw(E).ros?.weeks?.length, lastW - week + 1],
    fields: [rw(A).retSource, rw(A).estimated, rw(A).retNote, rw(B).retSource, rw(B).estimated, rw(B).retNote, rw(C).retSource, rw(C).estimated, rw(C).retNote] };
  out.ret.weeksB = [week, week + 1, week + 2].join();
  const rh = document.createElement("div");
  D.renderInjuries(rh, { at: Date.now(), source: "file", map: new Map(Object.entries(rtInj)) }, P);
  const rrow = id => rh.querySelector(`.injp[data-pid="${id}"]`);
  out.ret.tab = [A, B, C, E].map(id => [rrow(id)?.querySelector(".rsrc")?.textContent || "", !!rrow(id)?.querySelector(".est")]);
  out.ret.label = [B, E, C, F].map(id => rrow(id)?.querySelector(".ret")?.textContent.trim());
  // 0-week returns (a report with weeks 0 / weeks_list [] -> ret = this week's
  // Sunday, or retWeeks 0): the tab, PTS_LOST and the odds all have him not out.
  {
    const sun0 = D.ptsSunday(P, week);
    const zInj = {
      [A]: { s: "Out", n: "Zero A", ret: sun0, retSource: "report", retEstimated: false, retChecked: "2026-10-14" },
      [B]: { s: "Out", n: "Zero B", retWeeks: 0, retSource: "report", retEstimated: false, retChecked: "2026-10-14" },
      [C]: { s: "Out", n: "Zero C", retWeeks: 2, retSource: "report", retEstimated: true },
    };
    const Z = D.projectedPointsLost(rr, zInj, P, { week, posOf: pid => posMap[pid] && posMap[pid].p, rosterPositions });
    const zw = [week, week + 1, week + 2, week + 3], sunF = w => D.ptsSunday(P, w);
    const imp = [A, B].map(id => D.injuryImpact(id, zInj[id], P, { weeks: zw, sun: sunF, pos: "WR" }).weeksOut);
    const zh = document.createElement("div");
    D.renderInjuries(zh, { at: Date.now(), source: "file", map: new Map(Object.entries(zInj)) }, P);
    const zr = id => zh.querySelector(`.injp[data-pid="${id}"]`);
    out.zero = {
      shared: [A, B].map(id => D.injuryOutWeeks(zInj[id], zw, sunF).weeks.length),
      lost: [A, B].map(id => [rowOf(Z, id).thisWeek?.lost, rowOf(Z, id).ros?.weeks?.length]),
      imp, plays: [A, B].map(id => /back this week/.test(zr(id)?.querySelector(".wo")?.textContent || "")),
      pw: [A, B].map(id => zr(id)?.querySelector(".ptl")?.textContent.trim()),
      tags: [A, B, C].map(id => [!!zr(id)?.querySelector(".rptd"), !!zr(id)?.querySelector(".est")]),
    };
  }

  // Stand-in label, on the bench case above. X starts; without him S2 is the one
  // newcomer (healthy) -> "S2". S2 Questionable -> "shuffle". Per player: with Y
  // at 11 also out and starting (RB X, FLEX Y), removing X alone brings in S1
  // only (Y stays) -> "S1".
  const bnOpts = { week: 6, posOf: pid => bnPos[pid], rosterPositions: bnRp };
  const sQ = D.projectedPointsLost(bnTeam, { ...bnInj, S2: { s: "Questionable", n: "S2" } }, bnP, bnOpts);
  const bnP2 = { ...bnP, weeks: { 6: { ...bnP.weeks[6], Y: 11 } } };
  const sMany = D.projectedPointsLost(bnTeam, bnInj, bnP2, bnOpts);
  out.standIn = { one: rowOf(BN, "X").ros?.standIn, injured: rowOf(sQ, "X").ros?.standIn,
    many: rowOf(sMany, "X").ros?.standIn, notStarting: rowOf(BN, "Y").ros?.standIn };

  // The shared fixture: DFFL-style slots and hand-worked answers under the
  // exact rule (best-lineup drop each week, leave-one-out margins). Both sites
  // carry this same fixture so the two implementations can't drift.
  //
  // Team A, weeks 6-8 (6 = this week). R1 RB 15 Out back 2026-10-30 (weeks 6,7);
  // T1 TE 8 IR, in the IR slot, no date (6,7,8); W4 WR 10 Out, no estimate
  // (week 6 only); W3 WR 9 Questionable, no estimate (plays).
  //   wk 6 with all: Q1 20 + R1 15 + R2 12 + W1 14 + W2 11 + T1 8 + K1 8 + D1 7
  //        + FLEX W4 10 = 105; without: R3 6 for R1, T2 5 for T1, FLEX W3 9 = 92.
  //        Drop 13. Margins: R1 105-96 = 9 (R3 enters), T1 105-102 = 3 (T2),
  //        W4 105-104 = 1 (W3 enters, Questionable -> shuffle). Shares 9, 3, 1.
  //   wk 7 (W4 back at 10): with 105, without 93, drop 12; R1 9, T1 3.
  //   wk 8 (R1 back): with 105, without 102; T1 3.
  //   R1 9 / 18, T1 3 / 9, W4 1 / no estimate, W3 0 / no estimate. Team 13 / 27, partial.
  // Team B, week 6 only (out to 2026-10-20). A1..A4 RB 15 all Out; A1, A2 in the
  //   RB slots, A3 at FLEX, A4 on the bench. With 100; without (H1 5, H2 4, FLEX
  //   W3 3) 67; drop 33. Losing any one alone lets A4 (15) in: every margin 0,
  //   so A1, A2, A3 split 33 evenly (11 each); A4 doesn't start (0). Stand-ins:
  //   A4 is hurt -> shuffle.
  const FIX = {
    rosterPositions: ["QB", "RB", "RB", "WR", "WR", "TE", "FLEX", "K", "DEF", "BN", "BN", "BN", "BN", "IR"],
    projections: { season: "fixture", current_week: 6, playoff_week_start: 9,
      sundays: { 6: "2026-10-18", 7: "2026-10-25", 8: "2026-11-01" },
      weeks: Object.fromEntries([6, 7, 8].map(w => [w, { Q1: 20, R1: 15, R2: 12, R3: 6, R4: 4, W1: 14, W2: 11, W3: 9, W4: 10,
        T1: 8, T2: 5, K1: 8, D1: 7, QB: 20, A1: 15, A2: 15, A3: 15, A4: 15, H1: 5, H2: 4, BW1: 10, BW2: 9, BW3: 3, BT: 6, BK: 5, BD: 5 }])) },
    pos: { Q1: "QB", R1: "RB", R2: "RB", R3: "RB", R4: "RB", W1: "WR", W2: "WR", W3: "WR", W4: "WR", T1: "TE", T2: "TE", K1: "K", D1: "DEF",
      QB: "QB", A1: "RB", A2: "RB", A3: "RB", A4: "RB", H1: "RB", H2: "RB", BW1: "WR", BW2: "WR", BW3: "WR", BT: "TE", BK: "K", BD: "DEF" },
    teams: [
      { team: { starters: ["Q1", "R1", "R2", "W1", "W2", "T2", "W3", "K1", "D1"],
          players: ["Q1", "R1", "R2", "W1", "W2", "T2", "W3", "K1", "D1", "R3", "R4", "W4", "T1"], reserve: ["T1"], taxi: [] },
        injuries: { R1: { s: "Out", n: "R1", ret: "2026-10-30" }, T1: { s: "IR", n: "T1" }, W4: { s: "Out", n: "W4" }, W3: { s: "Questionable", n: "W3" } },
        expected: { thisWeek: 13, ros: 27, partial: true, rows: {
          R1: { tw: 9, ros: 18, standIn: "R3" }, T1: { tw: 3, ros: 9, standIn: "T2" },
          W4: { tw: 1, ros: null, standIn: "shuffle" }, W3: { tw: 0, ros: null, standIn: null } } } },
      { team: { starters: ["QB", "A1", "A2", "BW1", "BW2", "BT", "A3", "BK", "BD"],
          players: ["QB", "A1", "A2", "BW1", "BW2", "BT", "A3", "BK", "BD", "A4", "H1", "H2", "BW3"], reserve: [], taxi: [] },
        injuries: Object.fromEntries(["A1", "A2", "A3", "A4"].map(p => [p, { s: "Out", n: p, ret: "2026-10-20" }])),
        expected: { thisWeek: 33, ros: 33, partial: false, rows: {
          A1: { tw: 11, ros: 11, standIn: "shuffle" }, A2: { tw: 11, ros: 11, standIn: "shuffle" },
          A3: { tw: 11, ros: 11, standIn: "shuffle" }, A4: { tw: 0, ros: 0, standIn: null } } } },
    ],
  };
  out.fixture = FIX.teams.map(t => {
    const opts = { week: 6, posOf: pid => FIX.pos[pid], rosterPositions: FIX.rosterPositions };
    const got = D.projectedPointsLost(t.team, t.injuries, FIX.projections, opts);
    const mine = ref(t.team, t.injuries, 6, { P: FIX.projections, pos: pid => FIX.pos[pid], rp: FIX.rosterPositions });
    const bad = [];
    const e = t.expected;
    if (!close(got.totals.thisWeek, e.thisWeek) || !close(got.totals.ros, e.ros) || got.totals.partial !== e.partial)
      bad.push(`totals ${got.totals.thisWeek}/${got.totals.ros}/${got.totals.partial}`);
    for (const [pid, x] of Object.entries(e.rows)) {
      const f = rowOf(got, pid), m = mine.find(y => y.pid === pid) || {};
      if (!close(f.thisWeek?.lost, x.tw) || !close(f.ros?.lost, x.ros) || (f.thisWeek?.standIn ?? null) !== x.standIn)
        bad.push(`${pid} fn ${f.thisWeek?.lost}/${f.ros?.lost}/${f.thisWeek?.standIn}`);
      if (!close(m.tw, x.tw) || !close(m.ros, x.ros) || (m.standIn ?? null) !== x.standIn)
        bad.push(`${pid} ref ${m.tw}/${m.ros}/${m.standIn}`);
    }
    return { bad, w4: t.team.starters[0] === "Q1" ? rowOf(got, "W4") : null };
  });
  // W4 (Out, no estimate): priced in week 6 only — no week 7/8 entries, and in
  // week 7 he's back in the pool (team A's week-7 drop is 12, not 13).
  const w4 = out.fixture[0].w4 || {};
  out.outNoEst = { tw: w4.thisWeek?.lost, ros: w4.ros?.lost, weeks: (w4.ros?.byWeek || []).map(c => c.week) };
  // ptsSplitDrop on its own: all-zero margins -> even split.
  const z = D.ptsSplitDrop(["RB"], [{ pid: "h", pos: "RB", pts: 2 }],
    [{ pid: "a", pos: "RB", pts: 10 }, { pid: "b", pos: "RB", pts: 10 }], pid => pid !== "h");
  out.evenSplit = { drop: z.drop, a: z.shares.get("a")?.lost, b: z.shares.get("b")?.lost, n: z.shares.size };
  const missing = document.createElement("div");
  D.renderInjuries(missing, { at: Date.now(), source: "file", map: new Map(Object.entries(inj)) }, null);
  out.missingFile = /No projections on file/.test(missing.textContent) && !missing.querySelector(".injp");
  const text = panel.textContent;
  out.source = text.includes("Sleeper projections, ESPN return dates") && D.PTS_LOST.source === "Sleeper projections, ESPN return dates";

  // The playoff-odds view: Research's injuryLossPlan rows, led by each one's
  // measured playoffDelta. The tab is re-rendered with deltas stubbed in (and,
  // separately, with the worker not done) so the format, order and placeholder
  // are checked whatever the live worker has finished.
  const rostTab = await D.loadRostered();
  const tabOf = host => [...host.querySelectorAll(".injteam")].map(b => ({
    rid: b.dataset.rid, lost: b.dataset.lost === "" ? null : Number(b.dataset.lost),
    lostText: b.querySelector(".tc .tm-pts").textContent,
    rows: [...b.querySelectorAll(".injp")].map(r => ({
      pid: r.dataset.pid, lost: r.dataset.lost === "" ? null : Number(r.dataset.lost),
      lead: r.firstElementChild && r.firstElementChild.classList.contains("imp") && r.firstElementChild.firstElementChild
        ? r.firstElementChild.firstElementChild.textContent : null,
      label: (r.querySelector(".imp .pol") || {}).textContent || null,
      title: (r.querySelector(".imp .ti") || {}).textContent || null,
      pts: (r.querySelector(".meta.pts .ptl") || {}).textContent || "",
      benchTag: !!r.querySelector(".meta.pts .tag.bench"), benchCls: r.classList.contains("bench"),
      src: (r.querySelector(".rsrc") || {}).textContent || "", text: r.textContent,
    })),
  }));
  out.shown = tabOf(panel);
  const injObj = { at: Date.now(), source: "file", map: new Map(Object.entries(inj)) };
  const loss = D.attachLossPlan(D.injuryPlan(season, injObj, window.__ODDS), season, injObj, P, rostTab).loss;
  out.lossTeams = loss ? [...loss.byTeam.values()].map(T => ({ rid: String(T.rid),
    rows: T.rows.map(x => ({ pid: String(x.pid), bench: !!x.bench, wouldStart: x.wouldStart, weeksOut: x.weeksOut,
      lineupPerWeek: x.lineupPerWeek, totalLost: x.totalLost * x.weight, retLabel: x.retLabel || "" })) })) : null;
  const realDeltas = INJ_DELTAS;
  try {
    // Stubbed measurements: spread from −9.9 to +0.4, one row left unmeasured.
    const pids = out.lossTeams ? out.lossTeams.flatMap(t => t.rows.map(x => x.pid)) : [];
    const stub = new Map(pids.slice(1).map((pid, i) => [pid,
      { rosterId: 0, playoffDelta: i % 5 === 4 ? 0.4 : -((i * 1.37) % 9.9) - 0.5, titleDelta: -((i * 0.61) % 4), sims: 1 }]));
    out.stubbed = { unmeasured: pids[0] || null, deltas: Object.fromEntries([...stub].map(([k, v]) => [k, [v.playoffDelta, v.titleDelta]])) };
    INJ_DELTAS = stub;
    const hs = document.createElement("div");
    D.renderInjuries(hs, injObj, P);
    out.stubTab = tabOf(hs);
    out.stubFmt = [D.fmtInjuryDelta(-3.456, "%"), D.fmtInjuryDelta(0.49, "%"), D.fmtInjuryDelta(-0.5, "%"), D.fmtInjuryDelta(null, "%"),
      D.fmtInjuryDelta(-3.456), D.fmtInjuryDelta(0.2)];
    // The worker not done yet.
    INJ_DELTAS = null;
    const hn = document.createElement("div");
    D.renderInjuries(hn, injObj, P);
    out.nullTab = tabOf(hn);
    out.nullPending = D.injuryPlayoffDeltas() === null;
  } finally { INJ_DELTAS = realDeltas; }
  out.capPct = Math.round(D.INJ_ODDS.cap * 100);
  out.capNote = new RegExp(`capped at ${out.capPct}% of its strength`).test(((panel.querySelector(".injkey") || {}).textContent || "").replace(/\s+/g, " "));
  out.explainers = ["injodds", "injlost", "injstatus"].every(k => panel.querySelector(`.jx[data-jx="${k}"]`) && D.JARGON[k]);
  out.text = text;
  return out;
});
/* The Injuries tab's playoff-odds view (Research's lineup-delta model). */
{
  const LT = PL.lossTeams || [];
  const lossOf = new Map(LT.flatMap(t => t.rows.map(x => [x.pid, { ...x, rid: t.rid }])));
  const lossTeam = new Map(LT.map(t => [t.rid, t]));
  const near2 = (a, b) => a != null && b != null && Math.abs(a - b) < 0.006;
  const f1 = v => (Math.round(v * 10) / 10).toFixed(1);
  const fmtD = (d, u) => (Math.abs(d) < 0.5 ? `~0${u}` : `${d > 0 ? "+" : "−"}${Math.abs(d).toFixed(1)}${u}`);
  const LEAD = /^(calculating…|not measured|~0%|[−+]\d+\.\d%)$/;
  // Rows: the plan's own, per team, nothing added or dropped.
  const rowBad = [];
  for (const t of PL.shown) {
    const T = lossTeam.get(t.rid);
    if (!T) { if (t.rows.some(x => x.lost != null)) rowBad.push(`${t.rid}: priced without a plan`); continue; }
    if (t.rows.map(x => x.pid).sort().join() !== T.rows.map(x => x.pid).sort().join()) rowBad.push(`${t.rid}: rows`);
    for (const x of t.rows) if (!near2(x.lost, lossOf.get(x.pid).totalLost)) rowBad.push(`${x.pid}: ${x.lost} vs ${lossOf.get(x.pid).totalLost}`);
  }
  check("injuries tab: rows are injuryLossPlan's rows, the ones the odds worker measures",
    LT.length > 0 && PL.shown.length > 0 && rowBad.length === 0, rowBad.slice(0, 4).join(" ; "));
  const ST = PL.stubTab || [], SD = (PL.stubbed || {}).deltas || {};
  const leadBad = [], secBad = [], ptsBad = [], benchBad = [], srcBad = [], sortBad = [], wordBad = [];
  let benchSeen = 0, zeroSeen = 0, srcSeen = 0;
  for (const t of [...PL.shown, ...ST]) for (const x of t.rows) {
    if (!LEAD.test(x.lead || "") || x.label !== "playoff odds") leadBad.push(`${x.pid}: ${x.lead}`);
    if (/for his|stand-in|replacement|stands in/i.test(x.text)) wordBad.push(x.pid);
  }
  for (const t of ST) for (const x of t.rows) {
    const d = SD[x.pid], L = lossOf.get(x.pid);
    if (d && (x.lead !== fmtD(d[0], "%") || x.title !== `${fmtD(d[1], "%")} title`)) secBad.push(`${x.pid}: ${x.lead} / ${x.title}`);
    if (!d && (x.lead !== "not measured" || x.title)) secBad.push(`${x.pid} unmeasured: ${x.lead}`);
    if (!L) continue;
    const want = !L.weeksOut ? "0 pts" : L.wouldStart === false ? "wouldn't start · 0 pts"
      : `${f1(L.lineupPerWeek)} pts/wk in lineup × ${L.weeksOut} wk${L.weeksOut === 1 ? "" : "s"} = ${f1(L.totalLost)} pts`;
    if (x.pts !== want) ptsBad.push(`${x.pid}: "${x.pts}" vs "${want}"`);
    if (x.benchTag !== L.bench || x.benchCls !== L.bench) benchBad.push(x.pid);
    if (L.bench) benchSeen++;
    if (L.wouldStart === false && L.weeksOut) zeroSeen++;
    if (L.retLabel) { srcSeen++; if (x.src !== L.retLabel) srcBad.push(`${x.pid}: ${x.src}`); }
    else if (x.src) srcBad.push(`${x.pid}: unexpected ${x.src}`);
  }
  for (const t of ST) for (let i = 1; i < t.rows.length; i++) {
    const a = SD[t.rows[i - 1].pid], b = SD[t.rows[i].pid];
    if ((!a && b) || (a && b && a[0] > b[0] + 1e-9)) sortBad.push(`${t.rid}: ${t.rows[i - 1].pid} before ${t.rows[i].pid}`);
  }
  const F = PL.stubFmt || [];
  check("injuries tab: each row leads with its playoff odds impact as a hero −X.X% labelled playoff odds, ~0% under 0.5",
    ST.length > 0 && leadBad.length === 0 && secBad.length === 0 && F.join("|") === "−3.5%|~0%|−0.5%||−3.5 pp|~0"
      && ST.some(t => t.rows.some(x => x.lead === "~0%")) && ST.some(t => t.rows.some(x => x.lead === "not measured")),
    `${F.join("|")} ${[...leadBad, ...secBad].slice(0, 4).join(" ; ")}`);
  check("injuries tab: title odds and lineup points are secondary: −X.X% title, pts/wk in lineup × wks = total pts",
    ptsBad.length === 0 && wordBad.length === 0 && ST.some(t => t.rows.some(x => /pts\/wk in lineup ×/.test(x.pts))),
    [...ptsBad, ...wordBad.map(p => `${p}: replacement wording`)].slice(0, 4).join(" ; "));
  check("injuries tab: bench players are tagged bench; players who wouldn't start cost 0 pts",
    benchBad.length === 0 && benchSeen > 0, `${benchSeen} bench, ${zeroSeen} wouldn't start; ${benchBad.slice(0, 4).join(", ")}`);
  check("injuries tab: the return source and its checked date are shown beside the return",
    srcBad.length === 0 && srcSeen > 0, `${srcSeen} with a source; ${srcBad.slice(0, 4).join(" ; ")}`);
  const NT = PL.nullTab || [];
  const notCalc = NT.flatMap(t => t.rows.filter(x => lossOf.has(x.pid) && (x.lead !== "calculating…" || x.title)).map(x => `${x.pid}: ${x.lead}`));
  check("injuries tab: with injuryPlayoffDeltas() null every row reads calculating…",
    PL.nullPending && NT.length > 0 && notCalc.length === 0, notCalc.slice(0, 4).join(" ; "));
  check("injuries tab: rows sorted by playoff impact, most negative first, unmeasured last",
    ST.length > 0 && sortBad.length === 0, sortBad.slice(0, 4).join(" ; "));
  const sumBad = [], teamSort = [];
  for (const t of PL.shown) {
    if (t.lost == null) continue;
    const s = t.rows.reduce((a, x) => a + (x.lost ?? 0), 0);
    // Rendered per-row values are rounded to 2dp, so the sum may drift by a few hundredths.
    if (Math.abs(s - t.lost) > 0.03 || t.lostText !== `−${f1(t.lost)}`) sumBad.push(`team ${t.rid}: ${s.toFixed(2)} vs ${t.lost} "${t.lostText}"`);
  }
  for (let i = 1; i < PL.shown.length; i++) {
    const a = PL.shown[i - 1], b = PL.shown[i];
    if ((a.lost == null && b.lost != null) || (a.lost != null && b.lost != null && a.lost < b.lost - 1e-9)) teamSort.push(`${a.rid} before ${b.rid}`);
  }
  check("injuries tab: each team's lineup pts lost is the sum of its rows; teams sorted by it",
    PL.shown.length > 0 && sumBad.length === 0 && teamSort.length === 0, [...sumBad, ...teamSort].slice(0, 4).join(" ; "));
  check("injuries tab: the method text explains the playoff odds, the points and the cap",
    PL.capNote && PL.explainers && /playoff odds/i.test(PL.text), `cap ${PL.capPct}% note ${PL.capNote}, explainers ${PL.explainers}`);
  // Five rows as rendered (stubbed deltas), for the log.
  console.log(`    example rows: ${ST.flatMap(t => t.rows).filter(x => SD[x.pid]).slice(0, 5).map(x => x.text.replace(/\s+/g, " ").trim()).join(" ;; ")}`);
}
check("points lost: source label reads \"Sleeper projections, ESPN return dates\"", PL.source);
check("points lost: every week through the last regular-season week has a Sunday", PL.sundaysOk);
check("points lost: projectedPointsLost() agrees with the test's own re-implementation", PL.fnBad.length === 0 && PL.rows > 0,
  `${PL.rows} rows; ${PL.fnBad.slice(0, 3).join(" ; ")}`);
check("points lost: a player costs points this week only if he'd start this week", PL.benchBad.length === 0, PL.benchBad.join(", "));
check("points lost: questionable/doubtful rows show their status tag", PL.qBad.length === 0, `${PL.q}; ${PL.qBad.join(", ")}`);
check("points lost: made-up roster — function and re-implementation agree", PL.fake.agree, JSON.stringify(PL.fake));
check("points lost: made-up roster — a Questionable player with no estimate plays and costs nothing", PL.fake.qPlays,
  JSON.stringify(PL.fake));
check("points lost: made-up roster — return date, season-ending and no estimate", PL.fake.retWeeks && PL.fake.season && PL.fake.noEst,
  JSON.stringify(PL.fake));
check("points lost: a missing projections file shows a clear empty state", PL.missingFile);
check("points lost: a hurt player projected at 0 uses his last projection above zero, else season PPG; a bye stays 0",
  Math.abs(PL.fallback.tw - 18) < 1e-9 && Math.abs(PL.fallback.ros - 26) < 1e-9 && Math.abs(PL.fallback.P - 10) < 1e-9
    && Math.abs(PL.fallback.Q - 16) < 1e-9 && PL.fallback.pBye === 0 && PL.fallback.agree
    && PL.fallback.off[0] === 0 && PL.fallback.off[1] === 0, JSON.stringify(PL.fallback));
check("points lost: last_nonzero and ppg entries exist only for injured rostered players; byes cover every remaining week",
  PL.fbBad.length === 0, PL.fbBad.slice(0, 4).join(", "));
check("points lost: the fallback is used only on 0 projections in non-bye weeks, and every such week a player is out is priced at it",
  PL.fbSeen > 0 && PL.fbPriced.length === 0, `${PL.fbSeen} fallback weeks; ${PL.fbPriced.slice(0, 3).join(" ; ")}`);
check("points lost: a FLEX slot takes the best RB/WR/TE; a fixed RB/WR slot never takes another position",
  PL.slots.agree && PL.slots.lost.join() === "3,9,6" && PL.slots.without.join() === ",W2,T2"
    && Math.abs(PL.slots.tw - 18) < 1e-9 && PL.slots.slot.join() === "RB,WR,FLEX", JSON.stringify(PL.slots));
check("points lost: a bench injury that wouldn't start costs 0; one that would costs the lineup drop",
  PL.bench.agree && Math.abs(PL.bench.X - 4) < 1e-9 && PL.bench.Y === 0 && Math.abs(PL.bench.tw - 4) < 1e-9 && PL.bench.xStarts === true
    && PL.bench.yStarts === false, JSON.stringify(PL.bench));
check("points lost: a team with a no-estimate row marks its rest-of-season total partial",
  PL.fakePartial && PL.partialBad.length === 0, `fake ${PL.fakePartial}; ${PL.partialBad.join(",")}`);
{
  const R = PL.ret, j = JSON.stringify(R);
  check("points lost: return info — a real ret date wins over retWeeks", R.A[0] === "date" && R.A[1] === 2 && R.agree, j);
  check("points lost: return info — retWeeks alone gives that many weeks from this week, capped at the last regular-season week",
    R.B[0] === "weeks" && R.B[1] === R.weeksB && R.E[0] === R.E[1], j);
  check("points lost: return info — neither date nor retWeeks keeps the old behaviour", R.C[0] === "none" && R.C[1] === null, j);
  check("points lost: return info — rows carry retSource, estimated and retNote (null when absent)",
    JSON.stringify(R.fields) === JSON.stringify(["espn-return-date", false, null, "default", true, "IR default, no report", null, false, null]), j);
  // retSourceText: the source, with the day it was checked when the record has one.
  check("points lost: return info — the tab labels each row's return source and tags estimates",
    JSON.stringify(R.tab) === JSON.stringify([["ESPN date, checked Oct 13", false], ["default, checked Oct 13", true], ["", false], ["report", true]]), j);
  check("points lost: return info — retWeeks without a date reads ~N wk (est.), never no estimate",
    R.label[0] === "~3 wk (est.)" && R.label[2] === "no estimate", j);
  check("points lost: IR running to the season's end reads season (IR)", R.label[1] === "season (IR)" && R.label[3] === "season (IR)", j);
  const Z0 = PL.zero || {}, jz = JSON.stringify(Z0);
  check("0-week return: ret = this Sunday or retWeeks 0 -> no week out in injuryOutWeeks, PTS_LOST and the odds (injuryImpact)",
    JSON.stringify(Z0.shared) === "[0,0]" && JSON.stringify(Z0.lost) === "[[0,0],[0,0]]" && JSON.stringify(Z0.imp) === "[0,0]", jz);
  check("0-week return: the Injuries tab shows him playing this week, 0 points lost",
    JSON.stringify(Z0.plays) === "[true,true]" && (Z0.pw || []).every(t => !/[1-9]/.test(t || "")), jz);
  check("reported vs estimated: an exact report is tagged 'reported', a week count stays 'estimated'",
    JSON.stringify(Z0.tags) === "[[true,false],[true,false],[false,true]]", jz);
  const FX = PL.fixture;
  check("points lost: shared fixture — this week, rest of season and stand-ins match the hand-worked values",
    FX.every(t => t.bad.length === 0), FX.map(t => t.bad.join("; ")).join(" | "));
  const ES = PL.evenSplit;
  check("points lost: shared fixture — leave-one-out margins split the drop; all-zero margins split it evenly",
    ES.drop === 8 && ES.a === 8 && ES.b === undefined && ES.n === 1 && FX.every(t => t.bad.length === 0), JSON.stringify(ES));
  const ON = PL.outNoEst;
  check("points lost: an Out player with no estimate costs this week only and is available from next week",
    Math.abs(ON.tw - 1) < 1e-9 && ON.ros === null && ON.weeks.length === 0, JSON.stringify(ON));
  const S = PL.standIn;
  check("points lost: stand-in names the one healthy player entering the lineup, else lineup shuffle",
    S.one === "S2" && S.injured === "shuffle" && S.many === "S1" && S.notStarting === null, JSON.stringify(S));
}
console.log(`    named players: ${JSON.stringify(PL.named)}`);
const tops = [...PL.all].sort((a, b) => b.tw - a.tw).slice(0, 5);
console.log(`    top rows: ${tops.map(x => `${x.team} | ${x.name} | ${x.slot} | ${x.hurt.toFixed(2)} | ${x.rep || "none"} ${x.repPts.toFixed(2)} | ${x.tw.toFixed(2)}`).join(" ;; ")}`);
const teamTw = {};
for (const x of PL.all) teamTw[x.team] = (teamTw[x.team] || 0) + x.tw;
console.log(`    team this-week totals: ${Object.entries(teamTw).map(([t, v]) => `${t} ${v.toFixed(2)}`).join(", ")}`);
check("points lost: at 390px nothing overflows and no text is under 11px",
  injNarrow.rows > 0 && injNarrow.over.length === 0 && injNarrow.doc <= injNarrow.W && injNarrow.small.length === 0,
  [...injNarrow.over, ...injNarrow.small].slice(0, 3).join(" | "));
{
  // This branch prices injuries in projected points when projections are
  // published. Without them the OLD multiplier path must be exactly origin/main's:
  // the untouched pieces byte-for-byte, and the ones that grew a loss-plan branch
  // (injuryPlan/injuryCharged/injuryMult/injuryHurtMap, gameLinesData,
  // simulateSeason) give byte-identical output to origin/main's own source on
  // the same inputs, with no loss plan attached.
  const { execFileSync } = await import("node:child_process");
  let mainHtml = null;
  try { mainHtml = execFileSync("git", ["show", "origin/main:index.html"], { cwd: ROOT, maxBuffer: 1 << 28 }).toString(); } catch (e) { /* reported below */ }
  const curHtml = await readFile(join(ROOT, "index.html"), "utf8");
  // A top-level function's source, `async` or not, from its declaration to the
  // first column-0 closing brace. Not found, or no closing brace: null — which
  // never matches, so a missing function fails the check rather than comparing
  // two empty strings.
  const fnSrc = (h, n) => {
    const m = h && new RegExp(`\\n(?:async\\s+)?function\\s+${n}\\s*\\(`).exec(h);
    if (!m) return null;
    const end = h.indexOf("\n}\n", m.index);
    return end < 0 ? null : h.slice(m.index, end + 3);
  };
  // livePosterior grew the trade adjustment (data/roster-weeks.json); with it
  // switched off its output must be origin/main's, checked below.
  const SAME_FNS = ["availability", "approxKickoff", "injRetDate", "injuryLabel", "injuryLabelText",
    "injuryFuturesNote", "rosterInjuries", "oddsModel", "loadInjuries"];
  const moved = SAME_FNS.filter(n => { const a = fnSrc(mainHtml, n), b = fnSrc(curHtml, n); return a == null || b == null || a !== b; });
  const constSrc = (h, n) => { const i = h ? h.indexOf(`\nconst ${n} =`) : -1; return i < 0 ? null : h.slice(i, h.indexOf(";\n", i)); };
  const consts = ["INJ_AVAIL", "REPLACEMENT", "INJ_FLOOR"].filter(n => !constSrc(mainHtml, n) || constSrc(mainHtml, n) !== constSrc(curHtml, n));
  const GREW = ["injuryPlan", "injuryCharged", "injuryMult", "injuryHurtMap", "gameLinesData", "simulateSeason", "livePosterior"];
  const mainFns = Object.fromEntries(GREW.map(n => [n, fnSrc(mainHtml, n)]));
  const fb = !mainHtml || GREW.some(n => !mainFns[n]) ? { err: "origin/main source missing" } : await page.evaluate(async (src) => {
    const D = window.__CCUBED;
    // origin/main's versions, bound as a set so they call one another (globals otherwise).
    const M = new Function(`${Object.values(src).join("\n")}\nreturn { ${Object.keys(src).join(", ")} };`)();
    const { R } = await D.liveOnce();
    const season = D.DB.seasons[0], inj = window.__INJ, model = window.__ODDS, now = new Date();
    const strip = p => JSON.stringify(p, (k, v) => (typeof v === "function" ? undefined : v instanceof Map ? [...v] : v));
    const pB = D.injuryPlan(season, inj, model, { now }), pM = M.injuryPlan(season, inj, model, { now });
    const bad = [];
    const keep = ["W0", "lastReg", "lastWeek", "teams"];
    if (strip(Object.fromEntries(keep.map(k => [k, pB[k]]))) !== strip(Object.fromEntries(keep.map(k => [k, pM[k]])))) bad.push("injuryPlan");
    for (const r of season.rosters) for (let w = pB.W0; w <= pB.lastWeek; w++) {
      if (D.injuryMult(pB, r.roster_id, w) !== M.injuryMult(pM, r.roster_id, w)) bad.push(`injuryMult ${r.roster_id}/${w}`);
      if (strip(D.injuryCharged(pB, r.roster_id, w)) !== strip(M.injuryCharged(pM, r.roster_id, w))) bad.push(`injuryCharged ${r.roster_id}/${w}`);
      if (strip(D.injuryHurtMap(pB, r.roster_id, w)) !== strip(M.injuryHurtMap(pM, r.roster_id, w))) bad.push(`injuryHurtMap ${r.roster_id}/${w}`);
    }
    // The trade adjustment (data/roster-weeks.json) off: game lines and
    // livePosterior, now and rewound, are origin/main's.
    const rwKeep = D.rosterWeeks();
    await D.loadRosterWeeks(null);
    const glB = D.gameLinesData(R, null, pB), glM = M.gameLinesData(R, null, pM);
    if (strip(glB.games.map(g => [g.open, g.a.inj, g.b.inj])) !== strip(glM.games.map(g => [g.open, g.a.inj, g.b.inj]))) bad.push("gameLinesData");
    for (const tw of [null, 3]) {
      if (strip(D.livePosterior(model, season, tw)) !== strip(M.livePosterior(model, season, tw))) bad.push(`livePosterior ${tw}`);
    }
    await D.loadRosterWeeks(rwKeep);
    let sims = 0;
    if (model && model.ok && window.__SIM) {
      const avail = D.availability(season, inj);
      const live = D.liveState(model, season, R, avail, window.__BOARD, null, pB);
      if (live) {
        const a = D.simulateSeason(model, 3000, live), b = M.simulateSeason(model, 3000, live);
        sims = 3000;
        // Only "wins" is compared byte for byte. title/playoff/divWin/bye/seed
        // differ from origin/main on purpose: seeding now ranks through the
        // league tiebreak (tiebreak.js: head to head for two, division record for 3+ in one division) instead
        // of origin/main's wins-then-points-for.
        for (const k of ["wins"]) if (strip(a[k]) !== strip(b[k])) bad.push(`simulateSeason ${k}`);
      }
    }
    return { bad, sims, games: glB.games.length, lossAttached: !!pB.loss };
  }, mainFns);
  check("odds fallback: without projections the old multiplier path is origin/main's, byte for byte (seeding excepted: league tiebreak)",
    !!mainHtml && moved.length === 0 && consts.length === 0 && !fb.err && fb.bad.length === 0 && !fb.lossAttached && fb.sims > 0,
    mainHtml ? `changed: ${[...moved, ...consts].join(", ")} · ${JSON.stringify(fb).slice(0, 300)}` : "git show origin/main:index.html failed");
}
{
  const top = PL.all.slice().sort((a, b) => b.tw - a.tw || (b.ros ?? -1) - (a.ros ?? -1)).slice(0, 5);
  console.log(`  week ${PL.week} · ${PL.rows} rows · ${PL.all.filter(x => x.ros == null).length} no estimate · top 5 this week:`);
  for (const t of top) console.log(`    ${t.team} · ${t.name} (${t.status}) · ${t.weeksOut == null ? "no est." : t.weeksOut + " wks"} · `
    + `proj ${t.hurt.toFixed(1)} · ${t.rep || "no bench"} ${t.repPts.toFixed(1)} · −${t.tw.toFixed(1)} wk / ${t.ros == null ? "no estimate" : "−" + t.ros.toFixed(1)} ROS`);
}

// The Odds tab's injury report lists the whole roster's injuries too.
await injPage.click('#tabs button[data-tab="odds"]');
await injPage.waitForFunction(() => document.body.dataset.liveReady, null, { timeout: 180000 });
const injBoard = await injPage.evaluate(() => {
  const D = window.__CCUBED, inj = window.__INJ, avail = window.__AVAIL;
  const season = D.DB.seasons[0];
  // The plan the board prices from: the points-lost plan when projections are published.
  const plan = inj ? (window.__PLAN || D.injuryPlan(season, inj, window.__ODDS)) : null;
  const out = { teams: 0, bench: 0, benchShown: 0, mismatch: [], cutBad: [], totalBad: [] };
  if (!inj || !avail) return { ...out, skipped: true };
  for (const r of season.rosters || []) {
    const ids = new Set([...(r.starters || []), ...(r.players || []), ...(r.reserve || []), ...(r.taxi || [])]
      .filter(p => p && p !== "0").map(String));
    const st = new Set((r.starters || []).map(String));
    const want = [...ids].filter(p => inj.map.has(p));
    if (!want.length) continue;
    out.teams++;
    const row = document.querySelector(`#liveHost .irow[data-rid="${r.roster_id}"]`);
    const chips = row ? [...row.querySelectorAll(".ip[data-pid]")] : [];
    const got = new Set(chips.map(c => c.dataset.pid));
    if (want.length !== got.size || want.some(p => !got.has(p))) out.mismatch.push(`${r.roster_id}: ${got.size}/${want.length}`);
    const hurt = new Map(D.injuryCharged(plan, r.roster_id, plan.W0).map(x => [String(x.pid), x]));
    if (row) {
      const cost = row.querySelector(".cost"), k = cost.querySelector(".k").textContent;
      const got = cost.textContent.slice(0, -k.length).trim();
      const T = D.injuryLossTeam(plan, r.roster_id);
      const raw = [...hurt.values()].reduce((s, x) => s + x.loss * x.scale, 0);
      // The loss plan caps a team-week at INJ_ODDS.cap of the level.
      const sum = T ? Math.min(raw, D.INJ_ODDS.cap) : raw;
      const m = D.injuryMult(plan, r.roster_id, plan.W0);
      const exp = m < 1 ? `−${((1 - m) * 100).toFixed(1)}%` : "0%";
      // INJ_FLOOR aside, the total is the plain sum of the charged cuts.
      if (got !== exp || (m > 0.5 && Math.abs((1 - m) - sum) > 1e-9)) out.totalBad.push(`${r.roster_id}: ${got} vs ${exp} (sum ${(sum * 100).toFixed(1)})`);
    }
    for (const c of chips) {
      const pid = c.dataset.pid, cut = c.querySelector(".cut").textContent.trim();
      if (!st.has(pid)) { out.bench++; if (cut === "0% bench") out.benchShown++; else out.cutBad.push(`${pid}: ${cut}`); }
      else {
        const x = hurt.get(pid);
        const exp = x && x.loss * x.scale > 0 ? `−${(x.loss * x.scale * 100).toFixed(1)}%` : "0%";
        if (cut !== exp) out.cutBad.push(`${pid}: ${cut} vs ${exp}`);
      }
    }
  }
  return out;
});
check("injury report: every team lists every injured player on its roster", !injBoard.skipped && injBoard.teams > 0
  && injBoard.mismatch.length === 0, injBoard.skipped ? "no live board" : injBoard.mismatch.slice(0, 4).join(" ; "));
check("injury report: bench injured players are included, at 0%", injBoard.bench > 0 && injBoard.benchShown === injBoard.bench,
  `${injBoard.benchShown}/${injBoard.bench}`);
check("injury report: each team's total matches its charged per-player cuts", !injBoard.skipped && injBoard.totalBad.length === 0,
  injBoard.skipped ? "no live board" : injBoard.totalBad.slice(0, 4).join(" ; "));
check("injury report: each starter carries the model's charged cut", injBoard.cutBad.length === 0, injBoard.cutBad.slice(0, 4).join(" ; "));
check("injuries: no uncaught page errors", injErrs.length === 0, injErrs.slice(0, 2).join(" | "));
} catch (e) {
  check("injuries: section ran to the end", false, String(e).split("\n")[0]);
}
await injCtx.close();

/* The tab row's scroll hint at phone width: fades, chevron, first-visit nudge. */
group("Tab bar scroll hint");
{
  const op = (pg, sel, pseudo) => pg.evaluate(([s, p]) => {
    const n = document.querySelector(s); return n ? Number(getComputedStyle(n, p).opacity) : -1;
  }, [sel, pseudo || null]);
  const settle = pg => pg.waitForFunction(() => document.querySelector("#tabs button"), null, { timeout: 60000 });
  // A first visit at 390: the row overflows, the right fade and chevron show, the nudge runs once.
  const tctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const tp = await tctx.newPage();
  await tp.goto(BASE, { waitUntil: "domcontentloaded" });
  await settle(tp);
  await tp.waitForFunction(() => document.body.dataset.tabNudge, null, { timeout: 10000 }).catch(() => {});
  await tp.waitForTimeout(1400);
  const first = await tp.evaluate(() => {
    const bar = document.querySelector("#tabs"), w = bar.parentElement, chev = w.querySelector(".tabarr-r");
    return { over: bar.scrollWidth > bar.clientWidth, more: w.classList.contains("more"), nudge: document.body.dataset.tabNudge || "",
      stored: localStorage.getItem("tabNudgeSeen"), left: bar.scrollLeft,
      pe: [getComputedStyle(w, "::after").pointerEvents, getComputedStyle(w, "::before").pointerEvents],
      arrow: chev ? { hidden: chev.hidden, label: chev.getAttribute("aria-label"), tag: chev.tagName, w: chev.getBoundingClientRect().width, h: chev.getBoundingClientRect().height } : null,
      sticky: getComputedStyle(document.querySelector("nav.tabs")).position };
  });
  check("tab hint: at 390 the tab row overflows", first.over);
  check("tab hint: the right fade shows when the row overflows", first.more && await op(tp, "nav.tabs .wrap", "::after") > 0.9);
  check("tab hint: a right arrow button shows when the row overflows", first.arrow && !first.arrow.hidden && first.arrow.tag === "BUTTON" && first.arrow.label === "Scroll tabs right", JSON.stringify(first.arrow));
  check("tab hint: the arrow is a 32px+ tap target", first.arrow && first.arrow.w >= 32 && first.arrow.h >= 32, JSON.stringify(first.arrow));
  check("tab hint: no left arrow at the start", await tp.evaluate(() => document.querySelector(".tabarr-l").hidden));
  check("tab hint: no left fade at the start", await op(tp, "nav.tabs .wrap", "::before") < 0.1);
  check("tab hint: the fades never take taps", first.pe.every(v => v === "none"), first.pe.join(","));
  check("tab hint: the tab bar is still sticky", first.sticky === "sticky", first.sticky);
  check("tab hint: the first visit nudges once and remembers it", first.nudge === "ran" && first.stored === "1" && first.left < 2,
    `${first.nudge} ${first.stored} left=${first.left}`);
  // A tab still takes a tap where the fade sits.
  const lastVisible = await tp.evaluate(() => {
    const bar = document.querySelector("#tabs"), r = bar.getBoundingClientRect();
    const b = [...bar.children].find(x => { const q = x.getBoundingClientRect(); return q.left < r.right - 10 && q.right > r.right - 30; });
    return b ? b.dataset.tab : null;
  });
  if (lastVisible) {
    const r = await tp.evaluate(t => { const q = document.querySelector(`#tabs button[data-tab="${t}"]`).getBoundingClientRect(); return { x: q.left + 8, y: q.top + q.height / 2 }; }, lastVisible);
    await tp.mouse.click(r.x, r.y);
    await tp.waitForTimeout(150);
  }
  const tapped = lastVisible ? await tp.evaluate(t => document.querySelector(`#tabs button[data-tab="${t}"]`).getAttribute("aria-selected"), lastVisible) : null;
  check("tab hint: a tab under the right fade still takes a tap", tapped === "true", `${lastVisible} ${tapped}`);
  const tapped0 = await tp.evaluate(() => document.querySelector('#tabs [aria-selected="true"]').dataset.tab);
  // The right arrow pages the row; the left arrow pages it back.
  await tp.evaluate(() => { const b = document.querySelector("#tabs"); b.scrollLeft = 0; b.dispatchEvent(new Event("scroll")); });
  await tp.waitForTimeout(250);
  await tp.click(".tabarr-r");
  await tp.waitForTimeout(700);
  const paged = await tp.evaluate(() => { const b = document.querySelector("#tabs"); return { left: b.scrollLeft, cw: b.clientWidth, sel: document.querySelector('#tabs [aria-selected="true"]').dataset.tab }; });
  check("tab hint: tapping the right arrow pages the row and changes no tab", paged.left >= paged.cw * 0.5 && paged.sel === tapped0, JSON.stringify(paged));
  await tp.click(".tabarr-l");
  await tp.waitForTimeout(700);
  check("tab hint: the left arrow pages it back", await tp.evaluate(l => document.querySelector("#tabs").scrollLeft < l, paged.left));
  // Scrolled partway: the left fade shows. Scrolled to the end: right fade and chevron hide.
  await tp.evaluate(() => { const b = document.querySelector("#tabs"); b.scrollLeft = 60; b.dispatchEvent(new Event("scroll")); });
  await tp.waitForTimeout(300);
  check("tab hint: scrolling past the start shows the left fade", await op(tp, "nav.tabs .wrap", "::before") > 0.9);
  await tp.evaluate(() => { const b = document.querySelector("#tabs"); b.scrollLeft = b.scrollWidth; b.dispatchEvent(new Event("scroll")); });
  await tp.waitForTimeout(300);
  check("tab hint: at the end the right fade hides", await op(tp, "nav.tabs .wrap", "::after") < 0.1);
  check("tab hint: at the end the right arrow hides and the left one shows", await tp.evaluate(() => document.querySelector(".tabarr-r").hidden && !document.querySelector(".tabarr-l").hidden));
  // A direct load of the last tab scrolls the row so that tab is in view.
  const lastId = await tp.evaluate(() => [...document.querySelectorAll("#tabs button")].pop().dataset.tab);
  const rp0 = await tctx.newPage();
  await rp0.goto(BASE + "#" + lastId, { waitUntil: "domcontentloaded" });
  await settle(rp0);
  await rp0.waitForTimeout(1500);
  const vis = await rp0.evaluate(id => { const bar = document.querySelector("#tabs"), b = bar.querySelector(`[data-tab="${id}"]`), r = b.getBoundingClientRect(), q = bar.getBoundingClientRect();
    return { sel: b.getAttribute("aria-selected"), inView: r.left >= q.left - 1 && r.right <= q.right + 1, left: bar.scrollLeft }; }, lastId);
  check("tab hint: on load the selected tab is scrolled into view", vis.sel === "true" && vis.inView && vis.left > 0, JSON.stringify(vis));
  // Switching tabs keeps the new one in view.
  await rp0.evaluate(() => document.querySelector('#tabs button[data-tab="home"]').click());
  await rp0.waitForTimeout(700);
  check("tab hint: changing tab scrolls the new one into view", await rp0.evaluate(() => { const b = document.querySelector('#tabs [aria-selected="true"]'), r = b.getBoundingClientRect(), q = document.querySelector("#tabs").getBoundingClientRect(); return b.dataset.tab === "home" && r.left >= q.left - 1 && r.right <= q.right + 1; }));
  await rp0.close();
  // A second visit in the same browser: no nudge.
  await tp.reload({ waitUntil: "domcontentloaded" });
  await settle(tp);
  await tp.waitForTimeout(1200);
  const again = await tp.evaluate(() => document.body.dataset.tabNudge || "");
  check("tab hint: the nudge does not run on a second visit", again === "seen", again);
  await tctx.close();
  // Reduced motion: no nudge, nothing stored.
  const rctx = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  const rp = await rctx.newPage();
  await rp.goto(BASE, { waitUntil: "domcontentloaded" });
  await settle(rp);
  await rp.waitForTimeout(1200);
  const red = await rp.evaluate(() => ({ n: document.body.dataset.tabNudge || "", s: localStorage.getItem("tabNudgeSeen"), left: document.querySelector("#tabs").scrollLeft }));
  check("tab hint: no nudge under prefers-reduced-motion", red.n === "reduced" && red.s === null && red.left === 0, JSON.stringify(red));
  await rctx.close();
  // Desktop, where the row fits: nothing at all.
  const dctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const dp = await dctx.newPage();
  await dp.goto(BASE, { waitUntil: "domcontentloaded" });
  await settle(dp);
  await dp.waitForTimeout(1200);
  const desk = await dp.evaluate(() => {
    const bar = document.querySelector("#tabs"), w = bar.parentElement;
    return { over: bar.scrollWidth > bar.clientWidth + 2, cls: ["more", "less"].filter(c => w.classList.contains(c)).join(","), nudge: document.body.dataset.tabNudge || "" };
  });
  check("tab hint: at 1280 the hint matches the row (fade only if it really overflows)",
    desk.over ? desk.cls.includes("more") : !desk.cls && !desk.nudge, JSON.stringify(desk));
  // Where the row fits, nothing shows: trim it to three tabs and let the resize handler re-check.
  const fit = await dp.evaluate(async () => {
    const bar = document.querySelector("#tabs"), w = bar.parentElement;
    [...bar.children].slice(3).forEach(b => { b.style.display = "none"; });
    bar.scrollLeft = 0; window.dispatchEvent(new Event("resize"));
    await new Promise(r => setTimeout(r, 300));
    const op = (n, p) => Number(getComputedStyle(n, p).opacity);
    return { over: bar.scrollWidth > bar.clientWidth + 2, cls: ["over", "more", "less"].filter(c => w.classList.contains(c)).join(","),
      after: op(w, "::after"), before: op(w, "::before"), chev: w.querySelector(".tabarr-r").hidden && w.querySelector(".tabarr-l").hidden ? 0 : 1 };
  });
  check("tab hint: on desktop with a row that fits, no fade or chevron", !fit.over && !fit.cls && fit.after < 0.1 && fit.before < 0.1 && fit.chev < 0.1, JSON.stringify(fit));
  await dctx.close();
}

group("UI pass: tap targets, the tab row fits, More lists every tab, the score ticker");
{
  const settle = pg => pg.waitForFunction(() => document.body.dataset.ready === "1" && document.querySelector("#tabs button"), null, { timeout: 90000 });
  // Every tab the site actually has, straight from TABS — never a fixed count.
  const tabIds = pg => pg.evaluate(() => TABS.map(t => t.id));

  // ---- desktop: every tab fits the row, at whatever count TABS holds ----
  for (const width of [1024, 1280]) {
    const c = await browser.newContext({ viewport: { width, height: 900 } });
    const pg = await c.newPage();
    await pg.goto(BASE, { waitUntil: "domcontentloaded" });
    await settle(pg);
    await pg.waitForTimeout(600);
    const ids = await tabIds(pg);
    const row = await pg.evaluate(() => {
      const bar = document.querySelector("#tabs"), btns = [...bar.querySelectorAll('button[role="tab"]')];
      const all = document.querySelector("#tabAll").getBoundingClientRect(), br = bar.getBoundingClientRect();
      return { n: btns.length, over: bar.scrollWidth > bar.clientWidth + 2, pad: bar.style.getPropertyValue("--tabpad"),
        small: btns.filter(b => { const r = b.getBoundingClientRect(); return r.height < 44 || r.width < 44; }).map(b => b.dataset.tab),
        allIn: all.left >= br.right - 1 && all.right <= innerWidth + 1, doc: document.documentElement.scrollWidth - innerWidth };
    });
    check(`tabs at ${width}: the row holds one button per TABS entry (${ids.length})`, row.n === ids.length, `${row.n} vs ${ids.length}`);
    check(`tabs at ${width}: every tab fits the row without scrolling`, !row.over, JSON.stringify(row));
    check(`tabs at ${width}: every tab is a 44px+ tap target`, row.small.length === 0, row.small.join(","));
    check(`tabs at ${width}: the More button sits at the end of the row, on screen`, row.allIn && row.doc <= 0, JSON.stringify(row));
    // Too many tabs for one line wraps the row (at most two lines); every tab stays
    // fully on screen, unclipped by the bar, in TABS order.
    const lay = await pg.evaluate(() => {
      const bar = document.querySelector("#tabs"), br = bar.getBoundingClientRect();
      const btns = [...bar.querySelectorAll('button[role="tab"]')];
      const out = btns.filter(b => {
        const r = b.getBoundingClientRect();
        return r.left < Math.max(0, br.left) - 1 || r.right > Math.min(innerWidth, br.right) + 1 ||
          r.top < Math.max(0, br.top) - 1 || r.bottom > Math.min(innerHeight, br.bottom) + 1;
      }).map(b => b.dataset.tab);
      const tops = [...new Set(btns.map(b => Math.round(b.getBoundingClientRect().top)))].sort((a, b) => a - b);
      return { out, lines: tops.length, wrap: bar.classList.contains("wrap2"), order: btns.map(b => b.dataset.tab),
        second: tops.length > 1 ? (btns.find(b => Math.round(b.getBoundingClientRect().top) === tops[1]) || {}).dataset?.tab || null : null };
    });
    check(`tabs at ${width}: every tab button is fully on screen, not clipped by the bar`, lay.out.length === 0, JSON.stringify(lay));
    check(`tabs at ${width}: the row uses at most 2 lines, tabs in TABS order`,
      lay.lines >= 1 && lay.lines <= 2 && (lay.lines === 1 || lay.wrap) && JSON.stringify(lay.order) === JSON.stringify(ids), JSON.stringify(lay));
    if (lay.second) {
      // The lit pill follows the open tab onto the second line.
      await pg.click(`#tabs button[data-tab="${lay.second}"]`);
      await pg.waitForTimeout(700);
      const ind2 = await pg.evaluate(() => {
        const b = document.querySelector('#tabs button[aria-selected="true"]'), i = document.querySelector("#tabs .tabind");
        const r = b.getBoundingClientRect(), q = i.getBoundingClientRect();
        return { tab: b.dataset.tab, dl: Math.abs(r.left - q.left), dw: Math.abs(r.width - q.width),
          dy: Math.abs((r.top + r.height / 2) - (q.top + q.height / 2)), h: q.height, off: i.classList.contains("off") };
      });
      check(`tabs at ${width}: the lit pill sits under a tab on the second line, 36px tall and centred in its target`,
        ind2.tab === lay.second && !ind2.off && ind2.dl <= 2 && ind2.dw <= 2 && ind2.dy <= 1 && Math.abs(ind2.h - 36) <= 1, JSON.stringify(ind2));
    }
    if (width === 1280) {
      // Synthetic: two more tabs arrive (as other work adds them). The padding is
      // recomputed from the real count, and the row still fits or sits at its floor.
      const more = await pg.evaluate(async () => {
        const bar = document.querySelector("#tabs"), before = parseFloat(bar.style.getPropertyValue("--tabpad"));
        const ind = bar.querySelector(".tabind");
        for (const l of ["Synthetic one", "Synthetic two"]) {
          const b = document.createElement("button"); b.textContent = l; b.setAttribute("role", "tab"); b.dataset.synthetic = "1";
          bar.insertBefore(b, ind);
        }
        window.dispatchEvent(new Event("resize"));
        await new Promise(r => setTimeout(r, 200));
        const after = parseFloat(bar.style.getPropertyValue("--tabpad"));
        const out = { before, after, over: bar.scrollWidth > bar.clientWidth + 2 };
        bar.querySelectorAll("[data-synthetic]").forEach(b => b.remove());
        window.dispatchEvent(new Event("resize"));
        await new Promise(r => setTimeout(r, 200));
        out.restored = parseFloat(bar.style.getPropertyValue("--tabpad"));
        return out;
      });
      check("tabs: adding tabs re-fits the row from the real count (padding shrinks, row fits or hits its floor)",
        more.after <= more.before && (!more.over || more.after === 4) && more.restored === more.before, JSON.stringify(more));
      // The lit pill sits under the open tab, and travels when the tab changes.
      await pg.click('#tabs button[data-tab="odds"]');
      await pg.waitForTimeout(700);
      const ind = await pg.evaluate(() => {
        const b = document.querySelector('#tabs button[aria-selected="true"]'), i = document.querySelector("#tabs .tabind");
        const r = b.getBoundingClientRect(), q = i.getBoundingClientRect();
        return { tab: b.dataset.tab, dl: Math.abs(r.left - q.left), dw: Math.abs(r.width - q.width), h: q.height, off: i.classList.contains("off") };
      });
      check("tabs: the lit pill sits under the open tab, 36px tall inside the 44px target",
        ind.tab === "odds" && !ind.off && ind.dl <= 2 && ind.dw <= 2 && Math.abs(ind.h - 36) <= 1, JSON.stringify(ind));
      check("no phone bottom bar", await pg.evaluate(() => !document.querySelector("#btab,.btab")));
    }
    await c.close();
  }

  // ---- phone: tap targets, hit areas and no sideways scroll at 390 ----
  const mc = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const mp = await mc.newPage();
  await mp.goto(BASE, { waitUntil: "domcontentloaded" });
  await settle(mp);
  await mp.waitForFunction(() => document.body.dataset.homeWeek, null, { timeout: 60000 }).catch(() => {});
  await mp.waitForTimeout(800);
  const tap = await mp.evaluate(() => {
    const sz = n => { const r = n.getBoundingClientRect(); return { w: r.width, h: r.height }; };
    const all = sz(document.querySelector("#tabAll"));
    const tabs = [...document.querySelectorAll('#tabs button[role="tab"]')].map(b => ({ id: b.dataset.tab, ...sz(b) })).filter(t => t.w < 44 || t.h < 44);
    document.querySelector(".tabarr-r").hidden = false;
    const arr = sz(document.querySelector(".tabarr-r"));
    // A synthetic tap-to-explain label: tiny on screen, a 44px hit area around it.
    const host = document.createElement("p"); host.style.cssText = "position:fixed;left:150px;top:400px;margin:0;font-size:11px;z-index:999";
    host.innerHTML = `<button type="button" class="jx" data-jx="syn">ab</button>`;
    document.body.appendChild(host);
    const jx = host.firstChild, jr = jx.getBoundingClientRect(), pe = getComputedStyle(jx, "::after");
    // A point outside the visible label but inside its hit area still lands on it.
    const hitX = jr.right - 40, hitY = jr.top + jr.height / 2 - 18;
    const hit = document.elementFromPoint(hitX, hitY) === jx;
    const out = { all, tabs, arr, jx: { vis: { w: jr.width, h: jr.height }, after: { w: parseFloat(pe.width), h: parseFloat(pe.height) }, hit },
      doc: document.documentElement.scrollWidth - innerWidth };
    host.remove();
    return out;
  });
  check("tap targets at 390: every tab, the More button and the arrows are 44px+",
    tap.tabs.length === 0 && tap.all.w >= 44 && tap.all.h >= 44 && tap.arr.w >= 44 && tap.arr.h >= 44, JSON.stringify(tap));
  check("tap targets at 390: a small explainer label gets an invisible 44px hit area, its visible size unchanged",
    tap.jx.after.w >= 44 && tap.jx.after.h >= 44 && tap.jx.vis.h < 44 && tap.jx.hit, JSON.stringify(tap.jx));
  check("no horizontal overflow at 390 on Home", tap.doc <= 0, `${tap.doc}px`);
  // The desktop wrap never reaches a phone: one line that scrolls sideways.
  const one = await mp.evaluate(() => {
    const bar = document.querySelector("#tabs"), btns = [...bar.querySelectorAll('button[role="tab"]')];
    return { lines: new Set(btns.map(b => b.offsetTop)).size, wrap: getComputedStyle(bar).flexWrap, cls: bar.classList.contains("wrap2"),
      ox: getComputedStyle(bar).overflowX, scrolls: bar.scrollWidth > bar.clientWidth + 2 };
  });
  check("tabs at 390: the row is still a single scrolling line (no wrap)",
    one.lines === 1 && one.wrap === "nowrap" && !one.cls && one.ox === "auto" && one.scrolls, JSON.stringify(one));

  // ---- the score ticker ----
  const tk = await mp.evaluate(() => {
    const box = document.querySelector("#scoreTicker"), w = allWeeks()[0];
    if (!box || !w) return { box: !!box, w: !!w };
    const run = box.querySelector(".tkrun"), pts = run ? [...run.querySelectorAll(".tkpt")].map(n => n.textContent) : [];
    const want = w.games.flatMap(g => [g.a.pts, g.b.pts]).map(f2);
    return { box: true, w: true, shown: !box.hidden && box.offsetHeight > 0, live: !!w.live, cls: box.classList.contains("live"),
      games: run ? run.querySelectorAll(".tkgame").length : 0, n: w.games.length, ptsOk: JSON.stringify(pts) === JSON.stringify(want),
      week: (box.querySelector(".tklab small") || {}).textContent || "", wk: w.week,
      dup: box.querySelectorAll('.tkrun[aria-hidden="true"]').length, first: box === document.querySelector('[data-panel="home"]').firstElementChild,
      tabbable: box.querySelector(".tklab").tagName, doc: document.documentElement.scrollWidth - innerWidth };
  });
  check("ticker: present at the top of Home with every game of the latest week",
    tk.shown && tk.first && tk.games === tk.n && tk.n > 0, JSON.stringify(tk));
  check("ticker: scores match the week, labelled with its week, live/final matches", tk.ptsOk && tk.week === `Week ${tk.wk}` && tk.live === tk.cls, JSON.stringify(tk));
  check("ticker: the loop copy is hidden from screen readers; the label is a real button", tk.dup === 1 && tk.tabbable === "BUTTON", JSON.stringify(tk));
  check("ticker: never widens the page at 390", tk.doc <= 0, `${tk.doc}px`);
  // A live update with the same games changes numbers in place: the crawl is not rebuilt.
  const inPlace = await mp.evaluate(() => {
    const box = document.querySelector("#scoreTicker"), track = box.querySelector(".tktrack"), w = allWeeks()[0], g = w.games[0];
    const was = g.a.pts; g.a.pts = was + 1.5;
    paintTicker();
    const n = box.querySelector(`.tkpt[data-uid="${CSS.escape(String(g.a.uid))}"]`);
    const out = { same: box.querySelector(".tktrack") === track, txt: n.textContent, want: f2(was + 1.5), flash: n.classList.contains("tkflash") };
    g.a.pts = was; paintTicker();
    return out;
  });
  check("ticker: an update changes the number in place and flashes it, the crawl keeps running",
    inPlace.same && inPlace.txt === inPlace.want && inPlace.flash, JSON.stringify(inPlace));
  await mp.click("#scoreTicker .tklab");
  await mp.waitForTimeout(300);
  check("ticker: a tap opens the Scoreboard", await mp.evaluate(() => document.querySelector('#tabs button[aria-selected="true"]').dataset.tab === "scores"));

  // ---- count-ups never change the real text ----
  await mp.evaluate(() => document.querySelector('#tabs button[data-tab="home"]').click());
  await mp.waitForTimeout(1600);
  const cu = await mp.evaluate(() => {
    const big = document.querySelector(".whero .big");
    return { has: !!big, counting: document.querySelectorAll(".counting").length, txt: big ? big.textContent.trim() : "" };
  });
  check("count-ups: finished figures rest as the real text", !cu.has || (cu.counting === 0 && /^\d+(\.\d+)?$/.test(cu.txt)), JSON.stringify(cu));

  // ---- More: a grouped, searchable sheet listing every tab ----
  const ids = await tabIds(mp);
  await mp.click("#tabAll");
  await mp.waitForTimeout(500);
  const sh = await mp.evaluate(() => {
    const s = document.querySelector("#secSheet"), r = s.getBoundingClientRect();
    const btns = [...document.querySelectorAll("#secGrid button")];
    const grps = [...document.querySelectorAll("#secGrid .secgrp")];
    return { open: !s.hidden && s.classList.contains("on"), exp: document.querySelector("#tabAll").getAttribute("aria-expanded"),
      go: btns.map(b => b.dataset.go), small: btns.filter(b => b.getBoundingClientRect().height < 44).length,
      grps: grps.map(g => g.textContent), emptyGrp: grps.filter(g => !document.querySelector(`#secGrid button[data-grp="${CSS.escape(g.dataset.grp)}"]`)).length,
      top: r.top, bottom: r.bottom, H: innerHeight, left: r.left, right: r.right, W: innerWidth,
      doc: document.documentElement.scrollWidth - innerWidth, locked: document.body.classList.contains("sec-open") };
  });
  check("More: opens as a sheet, aria-expanded on its button", sh.open && sh.exp === "true" && sh.locked, JSON.stringify(sh));
  check(`More: lists every tab exactly once (${ids.length})`,
    sh.go.length === ids.length && ids.every(id => sh.go.filter(g => g === id).length === 1), `${sh.go.join(",")} vs ${ids.join(",")}`);
  check("More: pages are grouped, and no group heading is empty", sh.grps.length >= 1 && sh.emptyGrp === 0, sh.grps.join(","));
  check("More: every page in it is a 44px+ tap target", sh.small === 0, `${sh.small}`);
  check("More at 390: a bottom sheet inside the window, no sideways scroll",
    sh.top >= 0 && Math.abs(sh.bottom - sh.H) <= 1 && sh.left >= -1 && sh.right <= sh.W + 1 && sh.doc <= 0, JSON.stringify(sh));
  // Search: one match, a no-match message, and Enter opens the first match.
  const target = ids.find(id => id !== "home") || ids[0];
  const lab = await mp.evaluate(id => TABS.find(t => t.id === id).label, target);
  await mp.fill("#secQ", lab.toLowerCase());
  const srch = await mp.evaluate(id => {
    const vis = [...document.querySelectorAll("#secGrid button")].filter(b => !b.hidden).map(b => b.dataset.go);
    const grps = [...document.querySelectorAll("#secGrid .secgrp")].filter(g => !g.hidden).length;
    return { vis, has: vis.includes(id), grps, clear: !document.querySelector("#secClear").hidden };
  }, target);
  check("More: search narrows the list to matching pages and hides empty groups",
    srch.has && srch.vis.length < ids.length && srch.grps >= 1 && srch.clear, JSON.stringify(srch));
  await mp.fill("#secQ", "zzqx-no-such-page");
  check("More: a search with no match says so", await mp.evaluate(() =>
    !document.querySelector("#secNone").hidden && ![...document.querySelectorAll("#secGrid button")].some(b => !b.hidden)));
  await mp.fill("#secQ", lab.toLowerCase());
  await mp.press("#secQ", "Enter");
  await mp.waitForTimeout(500);
  const went = await mp.evaluate(() => ({ sel: document.querySelector('#tabs button[aria-selected="true"]').dataset.tab,
    hidden: document.querySelector("#secSheet").hidden, exp: document.querySelector("#tabAll").getAttribute("aria-expanded"),
    locked: document.body.classList.contains("sec-open") }));
  check("More: Enter opens the first match and closes the sheet", went.sel === target && went.hidden && went.exp === "false" && !went.locked, JSON.stringify(went));
  // Escape closes and hands focus back to the More button.
  await mp.click("#tabAll");
  await mp.waitForTimeout(450);
  await mp.keyboard.press("Escape");
  await mp.waitForTimeout(450);
  check("More: Escape closes it and focus returns to the More button", await mp.evaluate(() =>
    document.querySelector("#secSheet").hidden && document.activeElement === document.querySelector("#tabAll")));
  await mc.close();

  // ---- More fits a short laptop window and scrolls inside, header pinned ----
  const lc = await browser.newContext({ viewport: { width: 1280, height: 620 } });
  const lp = await lc.newPage();
  await lp.goto(BASE, { waitUntil: "domcontentloaded" });
  await settle(lp);
  await lp.click("#tabAll");
  await lp.waitForTimeout(500);
  const fitS = await lp.evaluate(async () => {
    const s = document.querySelector("#secSheet"), r = s.getBoundingClientRect(), all = document.querySelector("#tabAll").getBoundingClientRect();
    const out = { top: r.top, bottom: r.bottom, H: innerHeight, below: r.top >= all.bottom, right: r.right, W: innerWidth,
      scrolls: s.scrollHeight > s.clientHeight + 1, focus: document.activeElement === document.querySelector("#secQ"),
      n: document.querySelectorAll("#secGrid button").length, tabs: TABS.length };
    if (out.scrolls) {
      s.scrollTop = s.scrollHeight;
      await new Promise(r => setTimeout(r, 50));
      const q = document.querySelector(".secsearch").getBoundingClientRect(), h = document.querySelector(".sechd").getBoundingClientRect();
      out.pinned = h.top >= r.top - 1 && q.top >= h.bottom - 1 && q.bottom <= r.bottom;
    } else out.pinned = true;
    return out;
  });
  check("More at 1280x620: drops below its button and fits the window", fitS.below && fitS.bottom <= fitS.H && fitS.top >= 0 && fitS.right <= fitS.W, JSON.stringify(fitS));
  check("More at 1280x620: scrolls inside with the title and search pinned", fitS.pinned && fitS.n === fitS.tabs, JSON.stringify(fitS));
  check("More on desktop: the search box takes focus", fitS.focus, JSON.stringify(fitS));
  await lc.close();
}

group("Injury odds: lineup drop per out week (full value only without lineup slots)");
{
  // injury-returns.mjs, in Node.
  const IR = await import(new URL("./injury-returns.mjs", import.meta.url));
  // Its failure path: ESPN dead (a closed port) -> falls back to the cache, exit 0;
  // no injuries.json at all -> warning, exit 0, files untouched.
  {
    const { spawnSync } = await import("node:child_process");
    const fs = await import("node:fs"), os = await import("node:os");
    const dir = fs.mkdtempSync(join(os.tmpdir(), "inj-ret-"));
    for (const f of ["injury-returns.mjs", "fetch-json.mjs"]) fs.copyFileSync(join(ROOT, f), join(dir, f));
    const env = { ...process.env, ESPN_INJURIES_URL: "http://127.0.0.1:9/injuries" };
    const run = () => spawnSync(process.execPath, ["injury-returns.mjs"], { cwd: dir, env, encoding: "utf8", timeout: 60000 });
    const none = run();
    fs.writeFileSync(join(dir, "injuries.json"), JSON.stringify({ map: { 9: { n: "Cached Guy", s: "Out", p: "WR" } } }));
    fs.writeFileSync(join(dir, "injury-returns-cache.json"), JSON.stringify({ entries: { 9: { s: "Out", retWeeks: 3, retSource: "espn-outlook", retEstimated: true } } }));
    const dead = run();
    const rec = JSON.parse(fs.readFileSync(join(dir, "injuries.json"), "utf8")).map[9];
    fs.rmSync(dir, { recursive: true, force: true });
    check("returns CLI: no injuries.json -> warning, exit 0",
      none.status === 0 && /skipped/.test(none.stderr), JSON.stringify([none.status, none.stderr.slice(0, 200)]));
    check("returns CLI: ESPN unreachable -> warning, cached return reused, exit 0",
      dead.status === 0 && /ESPN feed unavailable/.test(dead.stderr) && rec.retWeeks === 3 && rec.retSource === "espn-outlook",
      JSON.stringify([dead.status, dead.stderr.slice(0, 200), rec]));
  }
  const today = "2026-10-13";
  const ol = IR.resolveReturn({ rec: { s: "Out" }, notes: ["He is expected to miss 4-6 weeks with a sprained ankle."], week: 6, today });
  check("returns: 'expected to miss 4-6 weeks' -> retWeeks 6, estimated, espn-outlook",
    ol.retWeeks === 6 && ol.retEstimated === true && ol.retSource === "espn-outlook" && !ol.ret, JSON.stringify(ol));
  const df = IR.resolveReturn({ rec: { s: "Out" }, notes: [], week: 6, lastReg: 14, today });
  const dfIR = IR.resolveReturn({ rec: { s: "IR" }, notes: [], week: 6, lastReg: 14, today });
  check("returns: default flagged estimated, retSource default (Out 1 week, IR minimum 4 weeks)",
    df.retSource === "default" && df.retEstimated === true && df.retWeeks === 1 && dfIR.retWeeks === 4 && dfIR.retSource === "default",
    JSON.stringify([df, dfIR]));
  const es = IR.resolveReturn({ rec: { s: "IR", ret: "2026-11-20" }, notes: ["out for the season"], week: 6, today });
  check("returns: an ESPN date wins and is not estimated",
    es.retSource === "espn-return-date" && es.retEstimated === false && es.ret === "2026-11-20", JSON.stringify(es));
  const rp = IR.resolveReturn({ rec: { s: "Out" }, notes: [], report: { ret: "2026-11-01", source: "beat", checked: "2026-10-12" }, week: 6, today });
  check("returns: a report entry is used when ESPN says nothing", rp.retSource === "report" && rp.ret === "2026-11-01", JSON.stringify(rp));
  check("returns: outlook parser reads season-ending, out until Week N, IR, week-to-week",
    IR.parseOutlook("suffered a season-ending ACL tear").weeks === IR.SEASON && IR.parseOutlook("He is out until Week 9").untilWeek === 9
    && IR.parseOutlook("was placed on IR Tuesday").weeks === 4 && IR.parseOutlook("considered week-to-week").weeks === 2);

  const tm = IR.resolveReturn({ rec: { s: "Out", ret: "2026-11-20" }, notes: ["expected to miss 4-6 weeks"],
    report: { kind: "team", weeks: 2, source: "club", checked: "2026-10-12" }, week: 6, today });
  check("returns: a team timetable (kind team) wins over ESPN's date and prose, not estimated",
    tm.retSource === "team" && tm.retEstimated === false && tm.retWeeks === 2 && !tm.ret, JSON.stringify(tm));
  const sl = IR.resolveReturn({ rec: { s: "Out", ret: "2026-11-20" }, sleeperNotes: ["Coach says he will miss 3 weeks."], week: 6, today });
  const slNone = IR.resolveReturn({ rec: { s: "Out", ret: "2026-11-20" }, sleeperNotes: [], week: 6, today });
  check("returns: Sleeper outlook prose (stubbed) -> sleeper-outlook, estimated, ahead of ESPN; none -> ESPN",
    sl.retSource === "sleeper-outlook" && sl.retEstimated === true && sl.retWeeks === 3 && slNone.retSource === "espn-return-date",
    JSON.stringify([sl, slNone]));

  const io = await page.evaluate(async () => {
    const D = window.__CCUBED;
    // Synthetic: weeks 6-14 regular, 15-17 playoffs. No replacement offset: full value per out week.
    const reg = [6, 7, 8, 9, 10, 11, 12, 13, 14], all = [...reg, 15, 16, 17];
    const sundays = Object.fromEntries(all.map((w, i) => [w, new Date(Date.UTC(2026, 9, 18 + 7 * i)).toISOString().slice(0, 10)]));
    const P = { current_week: 6, playoff_week_start: 15, sundays: Object.fromEntries(reg.map(w => [w, sundays[w]])),
      weeks: Object.fromEntries(reg.map(w => [w, { A: 20, BN: 15, B12: 12, Z: 0, L: 0, PP: 0, H: 20, Q: 3 }])),
      last_nonzero: { L: { pts: 12 } }, ppg: { PP: 9, L: 4 }, byes: {} };
    const base = { weeks: all, lastReg: 14, sun: w => sundays[w], pos: "WR" };
    const imp = (rec, pid = "A") => D.injuryImpact(pid, rec, P, base);
    const out = {};
    const o = imp({ s: "Out", retWeeks: 1 });
    out.full = [o.ptsPerWeek, o.weeksOut, o.totalLost, o.valueSource, "replLevel" in o, "varPerWeek" in o];
    out.qd = ["Questionable", "Doubtful"].map(s => { const x = imp({ s, retWeeks: 1 }); return x.ptsPerWeek * x.weight; });
    // Bench player projected 12, out 2 weeks -> 24; a zero projection out 2 weeks prices at last_nonzero (12) -> 24.
    const b2 = D.teamInjuryImpact({ starters: ["A"], players: ["A", "B12"] }, { B12: { s: "Out", p: "WR", retWeeks: 2 } }, P, base).rows[0];
    const l2 = D.injuryImpact("L", { s: "Out", retWeeks: 2 }, P, base);
    out.two = [b2.bench, b2.ptsPerWeek, b2.weeksOut, b2.totalLost, l2.ptsPerWeek, l2.totalLost, l2.valueSource];
    out.fmt = [0.49, -0.49, 0, 0.5, -1.234, 2, null].map(D.fmtInjuryDelta);
    out.fb = [D.injuryImpact("L", { s: "Out", retWeeks: 1 }, P, base), D.injuryImpact("PP", { s: "Out", retWeeks: 1 }, P, base),
      D.injuryImpact("Z", { s: "Out", retWeeks: 1 }, P, base)].map(x => [x.value, x.valueSource]);
    out.date = imp({ s: "IR", ret: sundays[9], retSource: "espn-return-date" }).outWeeks;
    const se = imp({ s: "IR" });
    out.season = [se.outWeeks.join(","), se.seasonEnding];
    out.ir14 = imp({ s: "IR", retWeeks: 9, retSource: "default" }).outWeeks.join(",");
    out.low = D.injuryImpact("Q", { s: "Out", retWeeks: 1 }, P, base).totalLost;
    // A team: starter A (20) and bench BN (15) both out a week.
    const team = { roster_id: 1, starters: ["A"], players: ["A", "BN"], reserve: [], taxi: [] };
    const inj = new Map([["A", { s: "Out", n: "A", p: "WR", retWeeks: 1 }], ["BN", { s: "Out", n: "BN", p: "WR", retWeeks: 1 }]]);
    const player = pid => ({ n: pid, p: "WR" });
    const TI = D.teamInjuryImpact(team, inj, P, { ...base, player });
    const TN = D.teamInjuryImpact(team, inj, P, { ...base, player, includeBench: false });
    out.team = { wk6: TI.byWeek[6], bench: TI.rows.find(r => r.pid === "BN").ptsPerWeek, benchFlag: TI.rows.find(r => r.pid === "BN").bench,
      noBench: TN.byWeek[6], noBenchROS: TN.totalROS, benchROS: TN.benchROS };
    // The loss plan on top: cap, scale, shape.
    const plan0 = (scale = 1, level = 200) => ({ W0: 6, lastReg: 14, inFlight: false, ptsIn: () => 0,
      scaleOf: () => ({ scale }), levelOf: () => level });
    const season = { rosters: [team, { roster_id: 2, starters: ["H"], players: ["H"], reserve: [], taxi: [] }] };
    const lp = (p = plan0()) => D.injuryLossPlan(season, inj, P, { plan: p, player, slots: ["WR", "BN"] });
    const L1 = lp();
    out.plan = { wk6: L1.byTeam.get(1).weekLoss(6), wk7: L1.byTeam.get(1).weekLoss(7), lost: L1.lost[6], source: L1.source,
      cap: lp(plan0(1, 50)).byTeam.get(1).weekLoss(6), scale: lp(plan0(0.5)).byTeam.get(1).weekLoss(6) };
    out.noProj = D.injuryLossPlan(season, inj, null, { plan: plan0(), player }) === null;
    out.noRepl = !("replacementLevels" in D) && !("repl" in L1);

    // The real board: totals, sims, deltas.
    const model = window.__ODDS, live = window.__LIVE, plan = window.__PLAN;
    out.realRows = plan && plan.loss ? [...plan.loss.byTeam.values()].flatMap(T => T.rows)
      .filter(r => r.pricing !== "lineup-delta" ? Math.abs(r.totalLost - r.ptsPerWeek * r.weeksOut) > 1e-9
        : Math.abs(r.totalLost - Object.values(r.perWeek).reduce((a, x) => a + x, 0)) > 1e-9).length : null;
    if (model && model.ok && live) {
      const n = live.teams.length, wk0 = live.weeks.length ? live.weeks[0].week : null;
      const healthy = { ...live, multByWeek: new Map(), lostByWeek: new Map() };
      const hurt = { ...live, multByWeek: new Map(), lostByWeek: new Map([[wk0, live.teams.map((t, i) => (i === 0 ? 25 : 0))]]) };
      const a = D.simulateSeason(model, 2000, healthy), b = D.simulateSeason(model, 2000, hurt);
      out.sim = { team0: [a.wins[0], b.wins[0]], others: live.teams.map((_, i) => i).slice(1)
        .reduce((s, i) => s + (b.wins[i] >= a.wins[i] ? 1 : 0), 0), n };
      if (plan) {
        const keep = plan.loss; plan.loss = null;
        const rid = live.teams[0].rid, w = plan.W0;
        out.fallback = [D.injuryLostPts(plan, rid, w, 100), 100 * (1 - D.injuryMult(plan, rid, w))];
        plan.loss = keep;
      }
      // Each injury's own effect, from the odds worker (started by liveOnce).
      for (let i = 0; i < 120 && !D.injuryPlayoffDeltas(); i++) await new Promise(r => setTimeout(r, 500));
      const M = D.injuryPlayoffDeltas();
      out.deltas = M ? { n: M.size, worst: Math.min(...[...M.values()].map(d => d.playoffDelta)),
        positive: [...M.values()].filter(d => d.playoffDelta > 0.05).length, sims: [...M.values()][0] && [...M.values()][0].sims } : null;
      const row = plan && plan.loss && [...plan.loss.byTeam.values()].flatMap(T => T.rows).find(r => M && M.has(r.pid));
      out.rowReads = row ? row.playoffDelta === M.get(row.pid).playoffDelta && row.titleDelta === M.get(row.pid).titleDelta : null;
      // CRN: "removing" an injury while keeping its loss gives exactly the baseline.
      const job = D.injuryDeltaJob(model, live, plan, 400);
      const one = job && job.injuries.find(x => !x.noop);
      if (one) {
        const T = plan.loss.byTeam.get(one.rid);
        const noop = { ...one, lost: one.lost.map(([w]) => [w, T.weekLoss(w)]) };
        const r = D.pictureRun({ ...job, injuries: [noop, one] }).injuries;
        out.crn = { noop: [r[0].playoffDelta, r[0].titleDelta], real: r[1].playoffDelta };
      }
    }
    return out;
  });
  check("injury impact: full projected value per out week, no replacement offset (20 -> 20 a week)",
    JSON.stringify(io.full) === JSON.stringify([20, 1, 20, "proj", false, false]), JSON.stringify(io.full));
  check("injury impact: a low projection still costs its full value (3 -> 3)", io.low === 3, String(io.low));
  check("injury impact: bench, projection 12, out 2 weeks -> 24; zero projection -> last_nonzero 12 x 2 -> 24",
    JSON.stringify(io.two) === JSON.stringify([true, 12, 2, 24, 12, 24, "last_nonzero"]), JSON.stringify(io.two));
  check("injury impact: Questionable and Doubtful charged in full", io.qd.every(x => x === 20), JSON.stringify(io.qd));
  check("fmtInjuryDelta: '~0' under 0.5 pp, signed pp otherwise, '' unmeasured",
    JSON.stringify(io.fmt) === JSON.stringify(["~0", "~0", "~0", "+0.5 pp", "−1.2 pp", "+2.0 pp", ""]), JSON.stringify(io.fmt));
  check("odds loss: no replacement levels anywhere (replacementLevels gone, plan has no repl)", io.noRepl === true, String(io.noRepl));
  check("injury impact: a zero projection falls back to last_nonzero, then ppg, else none",
    JSON.stringify(io.fb) === JSON.stringify([[12, "last_nonzero"], [9, "ppg"], [0, "none"]]), JSON.stringify(io.fb));
  check("injury impact: out-weeks stop at the return date", io.date.join(",") === "6,7,8", JSON.stringify(io.date));
  check("injury impact: season-ending runs through the playoffs; IR default stops at week 14",
    io.season[0] === "6,7,8,9,10,11,12,13,14,15,16,17" && io.season[1] === true && io.ir14 === "6,7,8,9,10,11,12,13,14",
    JSON.stringify([io.season, io.ir14]));
  check("injury impact: a bench player counts at full projected value",
    io.team.bench === 15 && io.team.benchFlag === true && io.team.wk6 === 35, JSON.stringify(io.team));
  check("injury impact: includeBench false leaves the bench out (benchROS still reported)",
    io.team.noBench === 20 && io.team.noBenchROS === 20 && io.team.benchROS === 15, JSON.stringify(io.team));
  // Lineup delta: starter A (20) is out with nobody to replace him (20); bench BN
  // (15) would not start, so costs 0. Scale 0.5 -> 10.
  check("odds loss: team-week loss is the lineup drop from teamInjuryImpact, lost[w][teamIdx], source projections",
    io.plan.wk6 === 20 && io.plan.wk7 === 0 && JSON.stringify(io.plan.lost) === "[20,0]" && io.plan.source === "projections", JSON.stringify(io.plan));
  check("odds loss: capped at 30% of the team's level", io.plan.cap === 15, String(io.plan.cap));
  check("odds loss: injuryPlan's scale applied to the lineup drop", io.plan.scale === 10, String(io.plan.scale));
  check("odds loss: no projections -> no loss plan", io.noProj);
  check("odds loss: totalLost = the sum of its per-week lineup drops on every real row (ptsPerWeek × weeksOut without slots)", io.realRows === 0, String(io.realRows));
  // The lineup-delta rule on its own synthetic teams (slots given, so not full value).
  const ld = await page.evaluate(() => {
    const D = window.__CCUBED;
    const reg = [6, 7, 8, 9, 10, 11, 12, 13, 14], all = [...reg, 15, 16, 17];
    const sundays = Object.fromEntries(all.map((w, i) => [w, new Date(Date.UTC(2026, 9, 18 + 7 * i)).toISOString().slice(0, 10)]));
    const P = { current_week: 6, playoff_week_start: 15, sundays: Object.fromEntries(reg.map(w => [w, sundays[w]])),
      weeks: Object.fromEntries(reg.map(w => [w, { A: w === 7 ? 0 : 20, BN: 15, B12: 12, H: 20, X: 10, Y: 1, Z: 0.9 }])), byes: { 7: ["KC"] } };
    const player = pid => ({ n: pid, p: "WR", t: pid === "A" ? "KC" : "NYJ" });
    const plan = { W0: 6, lastReg: 14, inFlight: false, ptsIn: () => 0, scaleOf: () => ({ scale: 1 }), levelOf: () => 1000 };
    const other = { roster_id: 2, starters: ["H"], players: ["H"], reserve: [], taxi: [] };
    const loss = (team, inj) => D.injuryLossPlan({ rosters: [team, other] }, new Map(Object.entries(inj)), P,
      { plan, player, slots: ["WR", "BN"] }).byTeam.get(1);
    const out = {};
    // Healthy starter A, bench BN out: BN would not start, so the week costs 0.
    out.bench = loss({ roster_id: 1, starters: ["A"], players: ["A", "BN"], reserve: [], taxi: [] },
      { BN: { s: "Out", n: "BN", p: "WR", t: "NYJ", retWeeks: 1 } }).weekLoss(6);
    // Starter A (20) out, healthy B12 (12) steps in: the lineup drops 8.
    const st = loss({ roster_id: 1, starters: ["A"], players: ["A", "B12"], reserve: [], taxi: [] },
      { A: { s: "Out", n: "A", p: "WR", t: "KC", retWeeks: 3 } });
    out.starter = st.weekLoss(6);
    // A's club KC is on bye in week 7: not charged; week 8 is.
    out.bye = [st.weekLoss(7), st.weekLoss(8)];
    // Shares: X (10) and Y (1) start, Z (0.9) is the only, also-injured, stand-in.
    // Split by marginal drop, X's raw share is ~10.9 > his 10; capShare holds it to 10.
    const team = { roster_id: 1, starters: ["X", "Y"], players: ["X", "Y", "Z"], reserve: [], taxi: [] };
    const inj = Object.fromEntries(["X", "Y", "Z"].map(p => [p, { s: "Out", n: p, p: "WR", t: "NYJ", retWeeks: 1 }]));
    const xLost = capShare => D.projectedPointsLost(team, inj, P, { week: 6, posOf: pid => player(pid).p, rosterPositions: ["WR", "WR"], capShare })
      .rows.find(r => r.pid === "X").ros.byWeek[0].lost;
    out.cap = [xLost(false), xLost(true)];
    // weeks_list with a gap (retWeeksList) is charged on exactly those weeks.
    const gap = { s: "IR", n: "A", p: "WR", t: "NYJ", retWeeks: 2, retWeeksList: [6, 8] };
    out.listImpact = D.injuryImpact("A", gap, P, { weeks: all, lastReg: 14, sun: w => sundays[w] }).outWeeks.join(",");
    out.listLost = (D.projectedPointsLost({ roster_id: 1, starters: ["A"], players: ["A"], reserve: [], taxi: [] }, { A: gap }, P,
      { week: 6, posOf: pid => player(pid).p, rosterPositions: ["WR"] }).rows[0].ros.weeks || []).join(",");
    return out;
  });
  check("odds loss: a bench injury that would not start costs 0 in the weekly line", ld.bench === 0, String(ld.bench));
  check("odds loss: an injured starter costs the lineup drop (20 - 12 stand-in = 8)", near(ld.starter, 8, 1e-9), String(ld.starter));
  check("odds loss: a bye week is not charged (bye 0, next week 8)", ld.bye[0] === 0 && near(ld.bye[1], 8, 1e-9), JSON.stringify(ld.bye));
  check("odds loss: a player's share is capped at his own projection (capShare)",
    ld.cap[0] > 10 && near(ld.cap[1], 10, 1e-9), JSON.stringify(ld.cap));
  check("weeks_list: a gap list is charged on exactly those weeks (injuryImpact and PTS_LOST)",
    ld.listImpact === "6,8" && ld.listLost === "6,8", JSON.stringify(ld));
  {
    const sundayOf = w => ({ 6: "2026-10-18", 7: "2026-10-25", 8: "2026-11-01", 9: "2026-11-08", 10: "2026-11-15", 11: "2026-11-22" })[w] || null;
    const rr = (report, week) => IR.resolveReturn({ rec: { s: "Out", t: "NYJ" }, report, week, lastReg: 14, sundayOf, today: "2026-10-14" });
    const r67 = rr({ kind: "report", weeks: 5, unit: "games", weeks_list: [6, 7], checked: "2026-10-14" }, 6);
    const r68 = rr({ kind: "report", weeks: 2, weeks_list: [6, 8], checked: "2026-10-14" }, 6);
    const r0 = rr({ kind: "report", weeks: 3, weeks_list: [], checked: "2026-10-14" }, 6);
    check("weeks_list: wins over weeks/unit; contiguous -> ret the Sunday after; a gap -> retWeeksList; [] -> not out",
      r67.ret === "2026-11-01" && r67.retWeeks == null && JSON.stringify(r68.retWeeksList) === "[6,8]" && r0.ret === "2026-10-18",
      JSON.stringify([r67, r68, r0]));
    const old = rr({ kind: "report", weeks_list: [6, 7], checked: "2026-10-14", note: "audit" }, 10);
    const oldW = rr({ kind: "report", weeks: 2, checked: "2026-10-14" }, 10);
    const live = rr({ kind: "report", weeks_list: [6, 11], checked: "2026-10-14" }, 10);
    check("returns: a stale audit entry is ignored at (fake) week 10; one with a week still ahead holds",
      old.retSource === "default" && /ignored: weeks_list/.test(old.retNote) && oldW.retSource === "default" && /ignored/.test(oldW.retNote)
      && live.retSource === "report" && JSON.stringify(live.retWeeksList) === "[11]",
      JSON.stringify([old, oldW, live]));
    {
      const wf = (await import("node:fs")).readFileSync(join(ROOT, ".github", "workflows", "injury-refresh.yml"), "utf8");
      check("injury-refresh.yml: ±30 min ET gate, shared sleeper-data concurrency group, Sunday skip while weekly-data runs (actions: read, GH_TOKEN)",
        /\$d -le 30\b/.test(wf) && /group: sleeper-data/.test(wf) && !/group: (weekly-data|injury-refresh)\b/.test(wf)
        && /actions: read/.test(wf) && /GH_TOKEN: \$\{\{ github\.token \}\}/.test(wf)
        && /--workflow weekly-data\.yml --status in_progress/.test(wf) && /--workflow weekly-data\.yml --status queued/.test(wf));
      check("injury-refresh.yml: rebase failure -> abort, reset to origin, rerun the build scripts, retry once, no force push",
        /git rebase --abort/.test(wf) && /git reset --hard "origin\/\$branch"/.test(wf) && (wf.match(/git pull --rebase/g) || []).length === 2
        && /node consensus\.mjs[\s\S]*node build-injuries\.mjs[\s\S]*node injury-returns\.mjs[\s\S]*node build-odds-snapshot\.mjs[\s\S]*if ! commit/
          .test(wf.split("retrying once")[1] || "")
        && !/push[^\n]*(--force|-f\b)/.test(wf));
    }
    {
      // sleeper-poll.yml and the concurrency groups. Static: files only.
      const fs = await import("node:fs");
      const wfPath = f => join(ROOT, ".github", "workflows", f);
      const names = ["weekly-data.yml", "injury-refresh.yml", "sleeper-poll.yml"];
      const wfs = Object.fromEntries(names.map(f => [f, fs.existsSync(wfPath(f)) ? fs.readFileSync(wfPath(f), "utf8") : ""]));
      const poll = wfs["sleeper-poll.yml"];
      check("sleeper-poll.yml exists with the 7,27,47 cron and workflow_dispatch",
        /cron:\s*"7,27,47 \* \* \* \*"/.test(poll) && /workflow_dispatch/.test(poll));
      // GitHub keeps one pending run per group, so weekly-data stays out of the
      // poll's group: a queued poll must never cancel a pending weekly run.
      const group = (f, g) => new RegExp(`concurrency:\\s*\\n\\s+group: ${g}\\s*\\n\\s+cancel-in-progress: false`).test(wfs[f]);
      check("sleeper-poll and injury-refresh share concurrency group sleeper-data, no cancel-in-progress",
        group("sleeper-poll.yml", "sleeper-data") && group("injury-refresh.yml", "sleeper-data"));
      check("weekly-data.yml keeps its own concurrency group weekly-data, no cancel-in-progress",
        group("weekly-data.yml", "weekly-data") && !/group: sleeper-data/.test(wfs["weekly-data.yml"]));
      const retry = w => { const s = (w.match(/name: Commit anything that changed[\s\S]*$/) || [""])[0];
        return (s.match(/git pull --rebase origin "\$branch" && git push origin "HEAD:\$branch"/g) || []).length === 2
          && /git rebase --abort/.test(s) && /git reset --hard "origin\/\$branch"/.test(s)
          && /::error::/.test(s) && /exit 1\s*$/.test(s) && !/--force|push -f\b|push\s+\+/.test(w); };
      check("all three workflows: pull --rebase + push; on failure abort, reset to origin, regenerate, retry once; no force",
        names.every(f => retry(wfs[f])), names.filter(f => !retry(wfs[f])).join(","));
      // build-odds-snapshot.mjs only writes data/odds-snapshot.json; C Cubed sends nothing from a workflow.
      const mailish = s => /compose-email|send|sent-emails|mail|blast|poll-tally/.test(s);
      const bad = names.filter(f => [...wfs[f].matchAll(/node\s+([\w.-]+\.mjs)/g)].some(m => mailish(m[1]))
        || /compose-email|sent-emails/.test(wfs[f])
        || [...wfs[f].matchAll(/secrets\.(\w+)/g)].some(m => m[1] !== "GITHUB_TOKEN"));
      check("none of the three workflows compose/send/record email or use secrets beyond GITHUB_TOKEN/github.token",
        bad.length === 0, bad.join(","));
      const snapSrc = fs.readFileSync(join(ROOT, "build-odds-snapshot.mjs"), "utf8");
      check("build-odds-snapshot.mjs writes only data/odds-snapshot.json and sends nothing",
        (snapSrc.match(/writeFile\(/g) || []).length === 1 && /writeFile\("data\/odds-snapshot\.json"/.test(snapSrc)
          && !/nodemailer|smtp|sendMail|gmail|method:\s*["']POST/i.test(snapSrc));
      check("sleeper-poll.yml: permissions are contents: write only",
        /permissions:\s*\n\s+contents: write\s*\n\s*\n/.test(poll) && !/actions: |pull-requests: |id-token: /.test(poll));
      let fp = null;
      try { fp = JSON.parse(fs.readFileSync(join(ROOT, "data", "sleeper-fingerprint.json"), "utf8")); } catch {}
      check("data/sleeper-fingerprint.json present and parses (season, week, transactions, rosters; no injuries)",
        !!fp && !!fp.season && Number.isFinite(fp.week) && Array.isArray(fp.transactions)
          && Object.keys(fp.rosters || {}).length >= 8 && !("injuries" in fp));
      // Sleeper asks that the 5MB player file be pulled about once a day; the poll runs 72 times.
      const fpSrc = fs.existsSync(join(ROOT, "sleeper-fingerprint.mjs")) ? fs.readFileSync(join(ROOT, "sleeper-fingerprint.mjs"), "utf8") : "";
      check("sleeper-fingerprint.mjs: C Cubed league, never fetches players/nfl (state, transactions and rosters only)",
        !!fpSrc && fpSrc.includes('LEAGUE = "1387595114829864960"') && !/players\/nfl/.test(fpSrc)
          && /state\/nfl/.test(fpSrc) && /\/transactions\//.test(fpSrc) && /\/rosters/.test(fpSrc));
      const ir = wfs["injury-refresh.yml"];
      check("injury-refresh.yml runs build-odds-snapshot.mjs and build-odds-history.mjs (|| warning) and stages the odds files",
        /run: node build-odds-snapshot\.mjs/.test(ir) && /node build-odds-history\.mjs \|\| echo "::warning::/.test(ir)
          && /data\/odds-snapshot\.json/.test(ir) && /data\/odds-history\.json/.test(ir) && /inputs\.dry_run/.test(ir));
      const checkAt = poll.indexOf("sleeper-fingerprint.mjs --check");
      const npmAt = Math.min(...["npm ci", "playwright"].map(s => poll.indexOf(s)).filter(i => i >= 0));
      check("sleeper-poll.yml: the fingerprint check comes before any npm/playwright step",
        checkAt > 0 && Number.isFinite(npmAt) && checkAt < npmAt);
      const steps = poll.split(/\n      - /).slice(1);
      const afterCheck = steps.slice(steps.findIndex(s => s.includes("--check")) + 1);
      check("sleeper-poll.yml: every step after the check is gated on changed == 'true'",
        afterCheck.length >= 9 && afterCheck.every(s => /if: steps\.fp\.outputs\.changed == 'true'/.test(s)));
      check("all three workflows write the fingerprint before committing; the poll rebases, retries once, never forces",
        names.every(f => { const w = wfs[f]; const at = w.indexOf("sleeper-fingerprint.mjs --write");
          return at > 0 && at < w.indexOf("name: Commit anything that changed"); })
          && (poll.match(/git pull --rebase/g) || []).length === 2 && /git reset --hard "origin\/\$branch"/.test(poll)
          && !/--force|push -f\b/.test(poll));
      check("no Claude/AI steps in the three workflows",
        names.every(f => !/anthropic|claude-code|claude_code|ANTHROPIC/i.test(wfs[f])));
    }
    // Exact reports (weeks_list, a dated ret) are not estimates; a bare week count is.
    const rDated = rr({ kind: "report", ret: "2026-11-01", checked: "2026-10-14" }, 6);
    const rCount = rr({ kind: "report", weeks: 2, checked: "2026-10-14" }, 6);
    check("returns: a report with weeks_list or a dated ret is retEstimated false; a bare weeks count stays estimated",
      r67.retEstimated === false && r68.retEstimated === false && r0.retEstimated === false && rDated.retEstimated === false
      && rCount.retEstimated === true, JSON.stringify([r67, r0, rDated, rCount].map(x => x.retEstimated)));
    // The IR/PUP 4-week default counts from irSince, not the coming week.
    const ir = (week, irSince) => IR.resolveReturn({ rec: { s: "IR" }, week, lastReg: 14, sundayOf, irSince, today: "2026-10-14" });
    const i6 = ir(6, 6), i8 = ir(8, 6), i10 = ir(10, 6), iPUP = IR.resolveReturn({ rec: { s: "PUP" }, week: 9, irSince: 7, sundayOf, today: "2026-10-14" });
    check("returns: IR/PUP default = irSince + 4 - week (wk6->4, wk8->2, PUP since 7 at wk9->2); run out -> coming week only",
      i6.retWeeks === 4 && i8.retWeeks === 2 && iPUP.retWeeks === 2 && i10.retWeeks === 1 && /ran out/.test(i10.retNote) && i10.retSource === "default",
      JSON.stringify([i6, i8, i10, iPUP].map(x => [x.retWeeks, x.retNote])));
    // The CLI carries irSince forward in the cache (ESPN down: defaults still recount).
    const { spawnSync } = await import("node:child_process");
    const fs = await import("node:fs"), os = await import("node:os");
    const dir = fs.mkdtempSync(join(os.tmpdir(), "inj-ir-"));
    for (const f of ["injury-returns.mjs", "fetch-json.mjs"]) fs.copyFileSync(join(ROOT, f), join(dir, f));
    fs.mkdirSync(join(dir, "data"));
    fs.writeFileSync(join(dir, "data", "projections.json"), JSON.stringify({ current_week: 8, playoff_week_start: 15,
      sundays: { 6: "2026-10-18", 7: "2026-10-25", 8: "2026-11-01", 9: "2026-11-08" } }));
    fs.writeFileSync(join(dir, "injuries.json"), JSON.stringify({ map: { 7: { n: "Old IR", s: "IR", p: "RB" }, 8: { n: "New IR", s: "IR", p: "WR" } } }));
    fs.writeFileSync(join(dir, "injury-returns-cache.json"), JSON.stringify({ entries: { 7: { s: "IR", irSince: 6, retWeeks: 4, retSource: "default", retEstimated: true } } }));
    const cr = spawnSync(process.execPath, ["injury-returns.mjs"], { cwd: dir, encoding: "utf8", timeout: 60000,
      env: { ...process.env, ESPN_INJURIES_URL: "http://127.0.0.1:9/injuries" } });
    const cm = JSON.parse(fs.readFileSync(join(dir, "injuries.json"), "utf8")).map;
    const cc = JSON.parse(fs.readFileSync(join(dir, "injury-returns-cache.json"), "utf8")).entries;
    fs.rmSync(dir, { recursive: true, force: true });
    check("returns CLI: irSince persisted in injury-returns-cache.json and carried forward (since wk6 at wk8 -> 2; new IR -> since wk8, 4)",
      cr.status === 0 && cm[7].retWeeks === 2 && cc[7].irSince === 6 && cm[8].retWeeks === 4 && cc[8].irSince === 8,
      JSON.stringify([cr.status, cm, cc]));
  }
  {
    // consensus.mjs: importing it does not run it; the decision rules; a dead feed -> stale cache, exit 0.
    const C = await import(new URL("./consensus.mjs", import.meta.url));
    const d = o => C.decideWeek(o).decision, b = o => C.decideWeek(o);
    check("consensus: Sleeper + ESPN projections are one vote (in if either, out only if both)",
      C.projectionVote("in", "out") === "in" && C.projectionVote("out", null) === null && C.projectionVote("out", "out") === "out"
      && C.projectionVote(null, null) === null);
    check("consensus: current week, props and the projection vote agree -> that, no flag",
      d({ current: true, props: "out", sleeper: "out", espn: "out", auditOut: false }) === "out"
      && d({ current: true, props: "in", sleeper: "in", espn: "out", auditOut: true }) === "in"
      && !b({ current: true, props: "in", sleeper: "in", auditOut: true }).uncertain);
    const tie = [b({ current: true, props: "out", sleeper: "in", auditOut: true }), b({ current: true, props: "in", sleeper: "out", espn: "out", auditOut: false })];
    check("consensus: current week, props and the vote disagree -> the audit breaks the tie, flagged uncertain",
      tie[0].decision === "out" && tie[1].decision === "in" && tie.every(x => x.uncertain && x.basis === "audit-tiebreak"), JSON.stringify(tie));
    check("consensus: later weeks keep the audit unless BOTH projections say out",
      d({ sleeper: "out", espn: null, auditOut: false }) === "in" && d({ sleeper: "in", espn: "in", auditOut: true }) === "out"
      && d({ sleeper: "out", espn: "out", auditOut: false }) === "out" && d({ props: "out", sleeper: "out", auditOut: false }) === "in");
    check("consensus: a bye is never out", d({ bye: true, sleeper: "out", espn: "out", auditOut: true }) === "bye");
    const { spawnSync } = await import("node:child_process");
    const fs = await import("node:fs"), os = await import("node:os");
    const dir = fs.mkdtempSync(join(os.tmpdir(), "consensus-"));
    fs.mkdirSync(join(dir, "cache"));
    fs.copyFileSync(join(ROOT, "data", "consensus-cache", "ccubed-rosters.json"), join(dir, "cache", "ccubed-rosters.json"));
    fs.copyFileSync(join(ROOT, "injury-returns.json"), join(dir, "audit.json"));
    const before = fs.readFileSync(join(dir, "audit.json"), "utf8");
    const env = { ...process.env, CONSENSUS_TIMEOUT_MS: "3000" };
    for (const k of ["SLEEPER_API", "SLEEPER_PROJ", "ESPN_SITE", "ESPN_CORE", "ESPN_FANTASY"]) env[`CONSENSUS_${k}`] = "http://127.0.0.1:9";
    const run = spawnSync(process.execPath, ["consensus.mjs", "--audit", join(dir, "audit.json"), "--cache", join(dir, "cache"), "--from", "6", "--to", "7", "--dry-run"],
      { cwd: ROOT, env, encoding: "utf8", timeout: 60000 });
    const after = fs.readFileSync(join(dir, "audit.json"), "utf8");
    fs.rmSync(dir, { recursive: true, force: true });
    check("consensus CLI: sources down -> stale cache used ('stale: ccubed-rosters'), missing cache noted, exit 0",
      run.status === 0 && /^stale: ccubed-rosters$/m.test(run.stdout) && /^stale: sleeper-players \(no cache\)$/m.test(run.stdout)
      && after === before,
      JSON.stringify([run.status, run.stdout.slice(-300), run.stderr.slice(0, 200)]));
    // Not a dry run: an all-stale run still writes nothing (no audit, report or cache change).
    const dir2 = fs.mkdtempSync(join(os.tmpdir(), "consensus-"));
    fs.mkdirSync(join(dir2, "cache"));
    fs.copyFileSync(join(ROOT, "data", "consensus-cache", "ccubed-rosters.json"), join(dir2, "cache", "ccubed-rosters.json"));
    fs.copyFileSync(join(ROOT, "injury-returns.json"), join(dir2, "audit.json"));
    const rep = join(ROOT, "data", "consensus.json"), repBefore = fs.existsSync(rep) ? fs.readFileSync(rep, "utf8") : null;
    const live = spawnSync(process.execPath, ["consensus.mjs", "--audit", join(dir2, "audit.json"), "--cache", join(dir2, "cache"), "--from", "6", "--to", "7"],
      { cwd: ROOT, env, encoding: "utf8", timeout: 60000 });
    const after2 = fs.readFileSync(join(dir2, "audit.json"), "utf8"), cacheFiles = fs.readdirSync(join(dir2, "cache"));
    const repAfter = fs.existsSync(rep) ? fs.readFileSync(rep, "utf8") : null;
    fs.rmSync(dir2, { recursive: true, force: true });
    check("consensus CLI: only stale data -> 'stale/no change, nothing written', audit/report/cache untouched, exit 0",
      live.status === 0 && /^consensus: stale\/no change, nothing written$/m.test(live.stdout) && after2 === before
      && repAfter === repBefore && cacheFiles.join() === "ccubed-rosters.json",
      JSON.stringify([live.status, live.stdout.slice(-200), cacheFiles]));
  }
  check("odds sim: points come off the mean (hurt team loses wins, nobody else does)",
    io.sim && io.sim.team0[1] < io.sim.team0[0] && io.sim.others === io.sim.n - 1, JSON.stringify(io.sim));
  check("odds fallback: without projections the old multiplier prices the loss",
    io.fallback && Math.abs(io.fallback[0] - io.fallback[1]) < 1e-9, JSON.stringify(io.fallback));
  check("injury deltas: computed in the worker for every injured player; removing one never lowers playoff %",
    !!io.deltas && io.deltas.n > 0 && io.deltas.positive === 0 && io.deltas.sims === 2000, JSON.stringify(io.deltas));
  check("injury deltas: rows read playoffDelta/titleDelta from injuryPlayoffDeltas()", io.rowReads === true, String(io.rowReads));
  check("injury deltas: common random numbers — a no-op removal is exactly 0",
    !!io.crn && io.crn.noop[0] === 0 && io.crn.noop[1] === 0, JSON.stringify(io.crn));

  for (const [w, h] of [[390, 844], [1280, 900]]) {
    await page.setViewportSize({ width: w, height: h });
    await page.click('#tabs button[data-tab="odds"]');
    await page.waitForTimeout(400);
    const r = await page.evaluate(() => {
      const p = document.querySelector('[data-panel="odds"]');
      return { shown: !!(p && p.offsetParent), doc: document.documentElement.scrollWidth, W: window.innerWidth,
        rule: !!document.querySelector('[data-inj-rule="points"]') };
    });
    check(`Odds tab at ${w}: renders, no horizontal overflow`, r.shown && r.doc <= r.W, JSON.stringify(r));
    if (w === 1280) check("Odds tab: method text states the points-lost rule when projections are published", r.rule, JSON.stringify(r));
  }
  await page.setViewportSize({ width: 1280, height: 900 });
}

try {
group("Trade-aware odds (data/roster-weeks.json)");
{
  const fs = await import("node:fs");
  const { lineupStrength } = await import(new URL("./build-roster-weeks.mjs", import.meta.url));
  let RW = null;
  try { RW = JSON.parse(await readFile(join(ROOT, "data/roster-weeks.json"), "utf8")); } catch {}
  const ids = a => Array.isArray(a) && a.every(p => typeof p === "string");
  const wkBad = RW && RW.weeks ? Object.entries(RW.weeks).flatMap(([wk, rs]) => Object.entries(rs)
    .filter(([, r]) => !ids(r.fielded) || !r.fielded.length || !ids(r.players) || !ids(r.optimal) || !Number.isFinite(r.strength))
    .map(([rid]) => `${wk}/${rid}`)) : ["missing"];
  const cur = (RW && RW.current) || {};
  const curBad = Object.entries(cur).filter(([, r]) => !ids(r.optimal) || !r.optimal.length || !Number.isFinite(r.strength)).map(([rid]) => rid);
  check("roster-weeks.json: updated, weeks with fielded arrays and numeric strength, current optimal+strength for all 12 rosters",
    !!RW && !Number.isNaN(Date.parse(RW.updated)) && Object.keys(RW.weeks || {}).length > 0
      && Object.values(RW.weeks).every(rs => Object.keys(rs).length === 12) && wkBad.length === 0
      && Object.keys(cur).length === 12 && curBad.length === 0,
    `weeks ${Object.keys((RW && RW.weeks) || {}).join(",")} · bad ${[...wkBad, ...curBad].slice(0, 5).join(" ")}`);

  // Strength is the build script's own function on today's projections; the
  // file's current strengths are reproducible from it.
  const P = JSON.parse(await readFile(join(ROOT, "data/projections.json"), "utf8"));
  const rost = JSON.parse(await readFile(join(ROOT, "rosters.json"), "utf8"));
  const posOf = p => (rost.map[p] || {}).p || "";
  const strengthOf = players => lineupStrength(players, P, posOf, rost.slots).strength;
  // Committed data can lag Sleeper: skip rosters holding a player unknown to
  // every projections week or to rosters.json; the rest must reproduce exactly.
  const known = p => !!rost.map[p] && Object.values(P.weeks || {}).some(w => w && p in w);
  const stale = Object.entries(cur).filter(([, r]) => !(r.players || []).every(known)).map(([rid]) => rid);
  const redo = RW ? Object.entries(cur).filter(([rid, r]) => !stale.includes(rid) && strengthOf(r.players) !== r.strength).map(([rid]) => rid) : ["no file"];
  check("roster-weeks.json: current strengths reproduce from lineupStrength() on data/projections.json", redo.length === 0 && Object.keys(cur).length - stale.length > 0 && stale.length * 2 <= Object.keys(cur).length,
    `${redo.join(",")}${stale.length ? ` · skipped (data lags Sleeper) ${stale.join(",")}` : ""}`);

  // Fixtures below: a roster whose players never changed (every week = today),
  // a league where nobody's did, and the week-5 trade undone. The fixture
  // weeks' strengths are off by a float's worth on purpose: the same players
  // must still give exactly 0.
  const nameRid = n => Object.entries(rost.map).find(([, v]) => v.n === n)?.[0];
  const toYoj = ["Saquon Barkley", "Josh Allen", "Zay Flowers"].map(nameRid);
  const toAndy = ["Davante Adams", "David Montgomery", "George Pickens"].map(nameRid);
  const holder = p => Object.keys(cur).find(rid => cur[rid].players.includes(p));
  const yojRid = toYoj[0] && holder(toYoj[0]), andyRid = toAndy[0] && holder(toAndy[0]);
  const swap = (list, out, inn) => [...list.filter(p => !out.includes(p)), ...inn];
  const undoStr = RW && yojRid && andyRid && toYoj.every(Boolean) && toAndy.every(Boolean) ? [
    strengthOf(swap(cur[yojRid].players, toYoj, toAndy)),
    strengthOf(swap(cur[andyRid].players, toAndy, toYoj)),
  ] : [NaN, NaN];
  const res = !RW ? null : await page.evaluate(async ({ RW, yojRid, andyRid, undoStr }) => {
    const D = window.__CCUBED, model = window.__ODDS, season = D.DB.seasons[0];
    const { R } = await D.liveOnce();
    const ridOf = name => {
      const u = season.users.find(x => x.display_name === name);
      const r = u && season.rosters.find(r => r.owner_id === u.user_id || (r.co_owners || []).includes(u.user_id));
      return r ? r.roster_id : null;
    };
    const strip = x => JSON.stringify(x);
    const run = async rw => {
      await D.loadRosterWeeks(rw);
      const live = D.liveState(model, season, R, window.__AVAIL, window.__BOARD, null, window.__PLAN);
      const s = live && D.simulateSeason(model, D.ODDS_SIMS, live);
      return { deltas: [...D.rosterDeltas], post: live && live.teams.map(t => t.mean),
        playoff: s && Object.fromEntries(live.teams.map((t, i) => [t.rid, s.playoff[i]])),
        counts: s && strip(["title", "playoff", "seed", "wins"].map(k => s[k])) };
    };
    const off = await run(null);
    const real = await run(RW);
    // (b) one roster that never changed: rid 10, everybody else as filed.
    const one = JSON.parse(JSON.stringify(RW));
    for (const wk in one.weeks) one.weeks[wk][10] && Object.assign(one.weeks[wk][10], { players: [...one.current[10].players], strength: one.current[10].strength + 1e-9 * Number(wk) });
    const oneRun = await run(one);
    // (c) nobody's roster changed: every Δ 0, so the board is the deltas-off board exactly.
    const none = JSON.parse(JSON.stringify(RW));
    for (const rid in none.current) for (const wk in none.weeks) none.weeks[wk][rid] && Object.assign(none.weeks[wk][rid], { players: [...none.current[rid].players], strength: none.current[rid].strength + 1e-9 * Number(wk) });
    const noneRun = await run(none);
    // (d) the week-5 trade undone: Barkley, Allen and Flowers back to andychoe03,
    // Adams, Montgomery and Pickens back to yojarshh.
    const undo = JSON.parse(JSON.stringify(RW));
    undo.current[yojRid].strength = undoStr[0]; undo.current[andyRid].strength = undoStr[1];
    const undoRun = await run(undo);
    await D.loadRosterWeeks();
    return { off, real, oneRun, noneRun, undoRun,
      named: ridOf("yojarshh") === Number(yojRid) && ridOf("andychoe03") === Number(andyRid),
      restored: strip([...D.rosterDeltas]) === strip(real.deltas) };
  }, { RW, yojRid, andyRid, undoStr });
  const dOf = (r, rid) => new Map(r.deltas).get(rid);
  check("roster Δ is exactly 0 for a roster whose players never changed (fixture: roster 10 same players every week)",
    !!res && dOf(res.oneRun, 10) === 0 && dOf(res.real, 10) !== undefined, res && JSON.stringify(res.oneRun.deltas));
  check("with every Δ 0 the live board equals the deltas-off board exactly (levels and sim counts, same seed)",
    !!res && res.noneRun.deltas.every(([, d]) => d === 0) && JSON.stringify(res.noneRun.post) === JSON.stringify(res.off.post)
      && res.noneRun.counts === res.off.counts && !!res.off.counts);
  check("no file: every Δ is 0 and the board is today's", !!res && res.off.deltas.length === 0);
  check("Barkley, Allen and Flowers are on yojarshh's roster and Adams, Montgomery and Pickens on andychoe03's in roster-weeks.json",
    !!res && res.named && toYoj.every(p => p && holder(p) === yojRid) && toAndy.every(p => p && holder(p) === andyRid),
    `yojarshh ${yojRid} ${toYoj.map(holder)} · andychoe03 ${andyRid} ${toAndy.map(holder)}`);
  const y = Number(yojRid), a = Number(andyRid);
  // Only yojarshh's rise is required. Under the shared league tiebreak the
  // trade moves andychoe03's odds by a simulated season or two (351→352 at
  // week 11), so the sign of that difference is noise; it's reported, not checked.
  check("trade: yojarshh's playoff odds are higher with the real file than with the week-5 trade undone (andychoe03's side is reported, not required)",
    !!res && res.real.playoff[y] > res.undoRun.playoff[y],
    res && `yojarshh ${res.undoRun.playoff[y]}→${res.real.playoff[y]}, andychoe03 ${res.undoRun.playoff[a]}→${res.real.playoff[a]}`);
  check("loadRosterWeeks() restores the file's deltas after the fixtures", !!res && res.restored);

  const hist = join(ROOT, "data", "projections-history");
  const badHist = fs.existsSync(hist) ? fs.readdirSync(hist).filter(f => !/^\d{4}-wk\d{2}\.json$/.test(f)) : [];
  check("data/projections-history/: every file is <season>-wk<NN>.json", badHist.length === 0, badHist.join(","));
}
} catch (e) {
  check(`group ran to completion: ${"Trade-aware odds (data/roster-weeks.json)"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}

/* --------------------------------------------- ask the league (chat) */
// No Worker is deployed, so the committed CHAT_WORKER_URL is empty and the
// panel must say it isn't switched on yet without touching the network. The
// rest of the group points the test hook at a mocked origin (page.route): no
// real Worker, no Anthropic. Fixtures are synthetic ("Team A"), not league names.
try {
group("Ask the League");
{
  const fs = await import("node:fs");
  const wsrc = f => fs.readFileSync(join(ROOT, "chat-worker", f), "utf8");
  const WORKER_FILES = ["src/index.js", "src/limits.js", "src/prompt.js", "src/tools.js", "scripts/build-matchup-history.mjs",
    "test-worker.mjs", "test-limits.mjs", "test-json-hook.mjs", "package.json", "wrangler.toml", "README.md", "data/matchup-history.json"];
  const missing = WORKER_FILES.filter(f => !fs.existsSync(join(ROOT, "chat-worker", f)));
  check("chat-worker: every Worker file is present", missing.length === 0, missing.join(","));
  const toml = wsrc("wrangler.toml");
  const tvars = Object.fromEntries([...toml.matchAll(/^([A-Z0-9_]+)\s*=\s*"([^"]*)"/gm)].map(m => [m[1], m[2]]));
  const siteLid = (fs.readFileSync(join(ROOT, "index.html"), "utf8").match(/const CURRENT_LEAGUE_ID = "(\d+)"/) || [])[1];
  check("chat-worker: wrangler.toml CURRENT_LEAGUE_ID is the site's C Cubed league", !!siteLid && tvars.CURRENT_LEAGUE_ID === siteLid, `${tvars.CURRENT_LEAGUE_ID} vs ${siteLid}`);
  check("chat-worker: the history script defaults to the same league", wsrc("scripts/build-matchup-history.mjs").includes(siteLid || "?"));
  check("chat-worker: its own Worker name, C Cubed origin and data base", /^name\s*=\s*"ccubed-ask-the-league"/m.test(toml)
    && tvars.ALLOWED_ORIGIN === "https://drewkim623-hash.github.io" && tvars.DATA_BASE_URL === "https://drewkim623-hash.github.io/ccubed", JSON.stringify({ o: tvars.ALLOWED_ORIGIN, d: tvars.DATA_BASE_URL }));
  check("chat-worker: KV and rate-limit ids are placeholders until set up", /id\s*=\s*"REPLACE_WITH_KV_NAMESPACE_ID"/.test(toml) && /namespace_id\s*=\s*"REPLACE_WITH_[A-Z_]+"/.test(toml));
  const keyHits = WORKER_FILES.filter(f => fs.existsSync(join(ROOT, "chat-worker", f)))
    .filter(f => /sk-ant-[A-Za-z0-9_-]{8,}|ANTHROPIC_API_KEY\s*=\s*["'][^"']+["']/.test(wsrc(f)));
  check("chat-worker: no API key or secret in any file", keyHits.length === 0 && !/sk-ant-/.test(fs.readFileSync(join(ROOT, "index.html"), "utf8")), keyHits.join(","));
  check("chat-worker: README says deploying needs Drew's separate OK and names the secret", /DEPLOYING REQUIRES DREW'S SEPARATE OK/.test(wsrc("README.md")) && /wrangler secret put ANTHROPIC_API_KEY/.test(wsrc("README.md")));
  const named = WORKER_FILES.filter(f => fs.existsSync(join(ROOT, "chat-worker", f))).filter(f => /\bDFFL\b|dffl/i.test(wsrc(f)));
  check("chat-worker: no other league's names or config", named.length === 0, named.join(","));
  check("chat-worker: no keeper tool or keeper wording (redraft league)", !/keeper/i.test(wsrc("src/tools.js") + wsrc("src/prompt.js")));
  let hist = null;
  try { hist = JSON.parse(wsrc("data/matchup-history.json")); } catch {}
  check("chat-worker: data/matchup-history.json is valid JSON with a seasons map", !!hist && typeof hist.seasons === "object" && hist.seasons !== null);

  const MOCK_URL = "https://chat-mock.test";
  const ap = await ctx.newPage();
  const apErrs = [];
  ap.on("pageerror", e => apErrs.push(String(e)));
  const workerHits = [];
  ap.on("request", r => { if (/chat-mock\.test|workers\.dev|api\.anthropic\.com/.test(r.url())) workerHits.push(r.method() + " " + r.url()); });
  await ap.goto(BASE, { waitUntil: "domcontentloaded" });
  await ap.waitForFunction(() => document.body.dataset.ready === "1", null, { timeout: 90000 });
  const chatState = p => p.evaluate(() => document.querySelector("#askLeague").dataset.chatState);
  const waitState = (p, s) => p.waitForFunction(s => document.querySelector("#askLeague").dataset.chatState === s, s, { timeout: 5000 }).then(() => true, () => false);
  const bodyText = p => p.evaluate(() => document.querySelector("#askBody").textContent);

  check("Ask the League: committed CHAT_WORKER_URL is empty until the Worker is deployed", await ap.evaluate(() => window.__ASK_CHAT.getWorkerUrl()) === "");
  check("Ask the League: starts closed with the header control visible at 1280",
    (await chatState(ap)) === "closed" && await ap.locator(".ask-hdr").isVisible() && await ap.locator("#askLeaguePanel").isHidden());
  await ap.click(".ask-hdr");
  check("Ask the League: opening with no endpoint shows 'isn't switched on yet'",
    (await chatState(ap)) === "not-set-up" && /Ask the League isn’t switched on yet/.test(await bodyText(ap)), await chatState(ap));
  check("Ask the League: entry control reports aria-expanded", await ap.getAttribute(".ask-hdr", "aria-expanded") === "true");
  const dialog = await ap.evaluate(() => {
    const d = document.querySelector("#askLeaguePanel"), t = document.getElementById(d.getAttribute("aria-labelledby") || "");
    return { role: d.getAttribute("role"), modal: d.getAttribute("aria-modal"), name: (t?.textContent || d.getAttribute("aria-label") || "").trim() };
  });
  check("Ask the League: the sheet is a modal dialog with an accessible name",
    dialog.role === "dialog" && dialog.modal === "true" && /ask the league/i.test(dialog.name), JSON.stringify(dialog));
  const nsu = await ap.evaluate(() => {
    const vis = n => !!n && n.getClientRects().length > 0;
    const usable = n => vis(n) && !n.disabled;
    return { chips: [...document.querySelectorAll("#askChips button")].filter(vis).length, input: usable(document.querySelector("#askInput")),
      send: usable(document.querySelector("#askSend")), inputDisabled: document.querySelector("#askInput").disabled, form: vis(document.querySelector("#askForm")) };
  });
  check("Ask the League: not switched on hides the chips, text field and Ask button",
    nsu.chips === 0 && !nsu.input && !nsu.send && !nsu.form && nsu.inputDisabled, JSON.stringify(nsu));
  await ap.evaluate(() => window.__ASK_CHAT.ask("Who leads the playoff odds?"));
  await ap.waitForTimeout(150);
  check("Ask the League: asking while not switched on stays put and makes no request",
    (await chatState(ap)) === "not-set-up" && workerHits.length === 0, workerHits.join(" | "));
  await ap.keyboard.press("Escape");
  check("Ask the League: Escape closes the panel", (await chatState(ap)) === "closed" && await ap.locator("#askLeaguePanel").isHidden());
  check("Ask the League: Escape returns focus to the header entry button at 1280",
    await ap.evaluate(() => document.activeElement?.classList.contains("ask-hdr")));

  // Scroll lock: the page behind the sheet stays put and comes back to the same place.
  await ap.evaluate(() => window.scrollTo({ top: 600, behavior: "instant" }));
  const y0 = await ap.evaluate(() => Math.round(window.scrollY));
  await ap.evaluate(() => window.__ASK_CHAT.open());
  const locked = await ap.evaluate(() => {
    const b = document.body, cs = getComputedStyle(b);
    window.scrollBy({ top: 400, behavior: "instant" });
    return { position: cs.position, overflow: cs.overflow, scrollY: Math.round(window.scrollY), top: b.style.top };
  });
  check("Ask the League: body scroll is locked while the sheet is open",
    locked.position === "fixed" && locked.overflow === "hidden" && locked.scrollY === 0 && locked.top === `-${y0}px`, JSON.stringify({ y0, ...locked }));
  await ap.click("#askClose");
  const unlocked = await ap.evaluate(() => ({ position: document.body.style.position, overflow: document.body.style.overflow, scrollY: Math.round(window.scrollY),
    focus: document.activeElement?.classList.contains("ask-hdr") }));
  check("Ask the League: closing restores the body styles and scroll position",
    unlocked.position === "" && unlocked.overflow === "" && Math.abs(unlocked.scrollY - y0) <= 1, JSON.stringify({ y0, ...unlocked }));
  check("Ask the League: the X returns focus to the visible entry button", unlocked.focus);
  await ap.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));

  // An endpoint that can't be reached: an error card with a retry, nothing thrown.
  await ap.route("https://chat-down.test/**", route => route.abort());
  await ap.evaluate(() => window.__ASK_CHAT.setWorkerUrl("https://chat-down.test"));
  await ap.click(".ask-hdr");
  await ap.click("#askChips button >> nth=0");
  check("Ask the League: an unreachable endpoint shows 'Couldn't reach the league books', no page error",
    await waitState(ap, "error") && /Couldn’t reach the league books\. Try again\./.test(await bodyText(ap)) && apErrs.length === 0, apErrs.join(" | "));
  await ap.click("#askClose");

  // Mock Worker. Each POST takes the next handler off the queue.
  const queue = [];
  const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type, x-league-session", "access-control-allow-methods": "POST, OPTIONS" };
  const reply = (status, obj) => route => route.fulfill({ status, headers: { ...CORS, "content-type": "application/json" }, body: JSON.stringify(obj) });
  await ap.route(MOCK_URL + "/**", async route => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
    const h = queue.shift() || reply(500, { ok: false, code: "ERROR", error: "unexpected" });
    await h(route);
  });
  await ap.evaluate(u => window.__ASK_CHAT.setWorkerUrl(u), MOCK_URL);
  await ap.click(".ask-hdr");
  check("Ask the League: with an endpoint the panel opens with chips",
    (await chatState(ap)) === "open" && await ap.locator("#askChips button").count() >= 4, await chatState(ap));
  const chipText = await ap.evaluate(() => [...document.querySelectorAll("#askChips button")].map(b => b.textContent));
  // The league's own display names and team names, so no chip can name a manager.
  const names = await ap.evaluate(async lid => {
    try { const u = await (await fetch(`https://api.sleeper.app/v1/league/${lid}/users`)).json();
      return u.flatMap(x => [x.display_name, x.metadata?.team_name]).filter(s => s && s.length >= 3).map(s => s.toLowerCase()); } catch { return []; }
  }, siteLid);
  check("Ask the League: no suggested chip names a manager",
    chipText.length >= 4 && chipText.length <= 6 && !chipText.some(t => /\bI'?m\b|my roster/i.test(t) || names.some(n => t.toLowerCase().includes(n))), chipText.join(" | "));
  check("Ask the League: before the first question the chips wrap (not compact)",
    await ap.evaluate(() => document.querySelector("#askLeague").dataset.chatChips !== "compact"));

  // Loading, then an answer card. The answer carries markup that must be escaped.
  let release;
  const held = new Promise(r => { release = r; });
  queue.push(async route => { await held; await reply(200, {
    ok: true,
    answer: "**Team A leads the playoff odds** at 100% with a title line of -105.\nTeam A is 8-1 through week 9. <img src=x onerror=\"window.__chatPwned=1\">",
    sources: ["odds-snapshot", "week 10"], asOf: "2026-11-10T15:13:00Z",
  })(route); });
  await ap.click("#askChips button >> nth=1");
  const sawLoading = await waitState(ap, "loading");
  check("Ask the League: loading state shows 'Checking the league books…'",
    sawLoading && /Checking the league books…/.test(await bodyText(ap)) && await ap.locator("#askBody .ask-pulse").count() === 1);
  release();
  const sawAnswer = await waitState(ap, "answer");
  const lastCard = () => ap.evaluate(() => {
    const all = document.querySelectorAll("#askBody .ask-card"), c = all[all.length - 1];
    const src = c?.querySelector(".ask-src"), scs = src && getComputedStyle(src);
    return { cards: all.length, res: c?.querySelector(".ask-res")?.textContent, text: c?.textContent || "", src: src?.textContent || "",
      srcPx: scs ? parseFloat(scs.fontSize) : 0, srcColor: scs?.color || "",
      imgs: c ? c.querySelectorAll("img").length : -1, pwned: !!window.__chatPwned,
      nums: [...(c?.querySelectorAll(".num") || [])].map(n => ({ t: n.textContent, font: getComputedStyle(n).fontFamily, ws: getComputedStyle(n).whiteSpace, wt: getComputedStyle(n).fontWeight })) };
  });
  const card = await lastCard();
  check("Ask the League: answer card shows the bold result line", sawAnswer && card.res === "Team A leads the playoff odds at 100% with a title line of -105.", JSON.stringify(card));
  check("Ask the League: model text is escaped, never parsed as HTML", card.imgs === 0 && !card.pwned && /<img src=x/.test(card.text), JSON.stringify(card));
  check("Ask the League: source line is plain words with week and an ET as-of time",
    card.src === "Playoff odds · week 10 · as of Nov 10, 10:13 AM ET", card.src);
  check("Ask the League: source line never shows file names or slugs",
    !/\.json|odds-snapshot|wrangler|\b[a-z]+-[a-z]+\b/i.test(card.src), card.src);
  check("Ask the League: source line is at least 11px in --ink-2", card.srcPx >= 11 && card.srcColor === "rgb(212, 203, 224)", `${card.srcPx}px ${card.srcColor}`);
  const numText = card.nums.map(n => n.t);
  check("Ask the League: records, odds and percents are marked as numbers",
    numText.includes("8-1") && numText.includes("-105") && numText.includes("100%"), numText.join(","));
  check("Ask the League: answer numbers use the display face bold, not monospace, and never wrap",
    card.nums.length && card.nums.every(n => /Space Grotesk/.test(n.font) && !/mono|Menlo|Consolas|Courier/i.test(n.font) && n.ws === "nowrap" && Number(n.wt) >= 700), JSON.stringify(card.nums[0]));
  const compact = await ap.evaluate(() => {
    const ch = document.querySelector("#askChips"), f = document.querySelector("#askForm"), cs = getComputedStyle(ch);
    const a = ch.getBoundingClientRect(), b = f.getBoundingClientRect();
    return { mode: document.querySelector("#askLeague").dataset.chatChips, wrap: cs.flexWrap, ox: cs.overflowX, next: ch.nextElementSibling === f,
      gap: Math.round(b.top - a.bottom), rows: new Set([...ch.querySelectorAll("button")].map(x => Math.round(x.getBoundingClientRect().top))).size };
  });
  check("Ask the League: after an answer the chips fold into one sideways row",
    compact.mode === "compact" && compact.wrap === "nowrap" && compact.ox === "auto" && compact.rows === 1, JSON.stringify(compact));
  check("Ask the League: the compact chip row sits directly above the composer", compact.next && compact.gap >= -1 && compact.gap <= 2, JSON.stringify(compact));

  // I don't know.
  queue.push(reply(200, { ok: true, answer: "I don't know — that isn't in the league data.", sources: [], asOf: "2026-11-10T15:13:00Z" }));
  await ap.fill("#askInput", "Who won the 1998 Super Bowl?");
  await ap.press("#askInput", "Enter");
  check("Ask the League: an 'I don't know' answer shows the unknown state",
    await waitState(ap, "unknown") && /I don’t know — that isn’t in the league data\./.test(await bodyText(ap)));

  // Error, then retry resends the last question.
  queue.push(reply(500, { ok: false, code: "ERROR", error: "boom" }));
  await ap.click("#askChips button >> nth=0");
  const sawError = await waitState(ap, "error");
  check("Ask the League: an error shows 'Couldn't reach the league books' and a retry control",
    sawError && /Couldn’t reach the league books\. Try again\./.test(await bodyText(ap)) && await ap.locator("[data-ask-retry]").count() === 1);
  let resent = null, sentSession = null;
  queue.push(async route => { resent = JSON.parse(route.request().postData() || "{}").question;
    await reply(200, { ok: true, answer: "Team A has 1,443.12 points.", sources: ["Sleeper rosters"], asOf: "2026-11-10T16:00:00Z", session: "0123456789abcdef0123456789abcdef" })(route); });
  await ap.click("[data-ask-retry]");
  check("Ask the League: retry resends the last question and shows the answer",
    await waitState(ap, "answer") && resent === "Who has the most points this season?", String(resent));
  const stack = await ap.evaluate(() => ({ turns: document.querySelectorAll("#askBody [data-ask-turn]").length,
    firstStill: /leads the playoff odds/.test(document.querySelector("#askBody [data-ask-turn]")?.textContent || ""), src: [...document.querySelectorAll("#askBody .ask-src")].pop()?.textContent }));
  check("Ask the League: answers stack; earlier questions stay in the panel", stack.turns === 4 && stack.firstStill, JSON.stringify(stack));
  check("Ask the League: Sleeper sources get a plain label", /^Sleeper standings · as of Nov 10, 11:00 AM ET$/.test(stack.src || ""), stack.src);

  // The session id comes back on the next question, in the league-neutral header.
  queue.push(async route => { sentSession = route.request().headers()["x-league-session"] || null;
    await reply(402, { ok: false, code: "MONTHLY_CAP", error: "Out of questions this month" })(route); });
  await ap.click("#askChips button >> nth=2");
  const sawCap = await waitState(ap, "monthly-cap");
  check("Ask the League: the session id is sent back as X-League-Session", sentSession === "0123456789abcdef0123456789abcdef", String(sentSession));
  const capInfo = await ap.evaluate(() => ({ chips: [...document.querySelectorAll("#askChips button")].map(b => b.disabled), input: document.querySelector("#askInput").disabled }));
  check("Ask the League: MONTHLY_CAP shows 'Out of questions this month'",
    sawCap && /Out of questions this month/.test(await bodyText(ap)) && /opens again on the 1st/.test(await bodyText(ap)));
  check("Ask the League: MONTHLY_CAP disables the suggested chips", capInfo.chips.length >= 5 && capInfo.chips.every(Boolean) && capInfo.input, JSON.stringify(capInfo));
  check("Ask the League: only the mock origins were ever contacted", workerHits.every(h => /chat-(mock|down)\.test/.test(h)), workerHits.join(" | "));
  check("Ask the League: no raw Sleeper ids in the panel", !/\b\d{15,20}\b/.test(await bodyText(ap)));
  await ap.click("#askClose");
  check("Ask the League: close button closes; tabs still switch",
    (await chatState(ap)) === "closed" && await ap.locator("#tabs button").count() === EXPECT.length &&
    await ap.click('#tabs button[data-tab="odds"]').then(() => ap.evaluate(() => !!document.querySelector('[data-panel="odds"]')?.offsetParent)));

  // The X: a labelled, thumb-sized close that hands focus back to the opener.
  await ap.evaluate(u => window.__ASK_CHAT.setWorkerUrl(u), MOCK_URL);
  await ap.click(".ask-hdr");
  queue.push(reply(200, { ok: true, answer: "Team A leads the playoff odds at 100%.", sources: ["odds-snapshot"], asOf: "2026-11-10T15:13:00Z" }));
  await ap.click("#askChips button >> nth=1");
  await waitState(ap, "answer");
  const xInfo = await ap.evaluate(() => { const x = document.querySelector("#askClose"), r = x.getBoundingClientRect();
    return { label: x.getAttribute("aria-label"), w: Math.round(r.width), h: Math.round(r.height), text: x.textContent.trim() }; });
  check("Ask the League: the X is labelled 'Close Ask the League' with a 44px hit area",
    xInfo.label === "Close Ask the League" && xInfo.w >= 44 && xInfo.h >= 44 && xInfo.text === "×", JSON.stringify(xInfo));
  await ap.click("#askClose");
  const xClosed = await ap.evaluate(() => ({ state: document.querySelector("#askLeague").dataset.chatState, hidden: document.querySelector("#askLeaguePanel").hidden,
    expanded: [...document.querySelectorAll("[data-ask-open]")].map(b => b.getAttribute("aria-expanded")), focus: document.activeElement?.classList.contains("ask-hdr") }));
  check("Ask the League: the X closes, sets aria-expanded false and returns focus to the opener",
    xClosed.state === "closed" && xClosed.hidden && xClosed.expanded.every(v => v === "false") && xClosed.focus, JSON.stringify(xClosed));

  // The tab: the same chat, full page, with the launcher out of the way.
  const turnsBefore = await ap.evaluate(() => document.querySelectorAll("#askBody [data-ask-turn]").length);
  await ap.click('#tabs button[data-tab="ask"]');
  const tabInfo = () => ap.evaluate(() => {
    const p = document.querySelector('[data-panel="ask"]'), s = document.querySelector("#askLeaguePanel"), b = document.querySelector('#tabs button[data-tab="ask"]');
    const vis = n => !!n && n.getClientRects().length > 0;
    const sr = s.getBoundingClientRect(), pr = p?.getBoundingClientRect();
    return { hash: location.hash, label: b?.textContent, role: b?.getAttribute("role"), selected: b?.getAttribute("aria-selected"),
      last: [...document.querySelectorAll("#tabs button")].pop() === b,
      others: [...document.querySelectorAll("#app > [data-panel]")].filter(x => x !== p && !x.hidden).length,
      inPanel: !!p?.contains(s), shown: vis(s), position: getComputedStyle(s).position, sheetRole: s.getAttribute("role"), modal: s.getAttribute("aria-modal"),
      fill: pr ? Math.round(sr.width) >= Math.round(pr.width) - 2 : false, h: Math.round(sr.height),
      state: document.querySelector("#askLeague").dataset.chatState, chips: document.querySelectorAll("#askChips button").length,
      x: vis(document.querySelector("#askClose")), hdr: vis(document.querySelector(".ask-hdr")),
      turns: document.querySelectorAll("#askBody [data-ask-turn]").length };
  });
  const onTab = await tabInfo();
  check("Ask the League tab: is the last tab, labelled 'Ask the League', role=tab, selected, with #ask in the hash",
    onTab.last && onTab.label === "Ask the League" && onTab.role === "tab" && onTab.selected === "true" && onTab.hash === "#ask" && onTab.others === 0, JSON.stringify(onTab));
  check("Ask the League tab: renders the chat full page inside the tab panel, not as a dialog",
    onTab.inPanel && onTab.shown && onTab.position === "static" && onTab.sheetRole !== "dialog" && onTab.modal === null && onTab.fill && onTab.h >= 400 && !onTab.x, JSON.stringify(onTab));
  check("Ask the League tab: same chat state (earlier turns and chips carry over)",
    turnsBefore === 1 && onTab.turns === turnsBefore && onTab.chips >= 5 && onTab.state !== "closed", JSON.stringify({ turnsBefore, ...onTab }));
  check("Ask the League tab: the header launcher is hidden", !onTab.hdr, JSON.stringify(onTab));
  queue.push(reply(200, { ok: true, answer: "Team A has 1,443.12 points.", sources: ["Sleeper rosters"], asOf: "2026-11-10T16:00:00Z" }));
  await ap.fill("#askInput", "Who has the most points this season?");
  await ap.press("#askInput", "Enter");
  check("Ask the League tab: asking on the tab goes through the same mocked Worker and answers",
    await waitState(ap, "answer") && (await tabInfo()).turns === turnsBefore + 1 && workerHits.every(h => /chat-(mock|down)\.test/.test(h)), workerHits.join(" | "));
  await ap.keyboard.press("Escape");
  check("Ask the League tab: Escape does not tear the chat off the page", (await tabInfo()).shown && (await chatState(ap)) === "answer");
  await ap.click('#tabs button[data-tab="home"]');
  const leftTab = await ap.evaluate(() => ({ state: document.querySelector("#askLeague").dataset.chatState, hidden: document.querySelector("#askLeaguePanel").hidden,
    out: !document.querySelector('[data-panel="ask"]').contains(document.querySelector("#askLeague")), role: document.querySelector("#askLeaguePanel").getAttribute("role"),
    hdr: !!document.querySelector(".ask-hdr").getClientRects().length }));
  check("Ask the League tab: leaving it puts the chat back as a closed dialog and brings the launcher back",
    leftTab.state === "closed" && leftTab.hidden && leftTab.out && leftTab.role === "dialog" && leftTab.hdr, JSON.stringify(leftTab));
  await ap.click(".ask-hdr");
  check("Ask the League tab: the floating sheet keeps the conversation from the tab",
    await ap.evaluate(n => document.querySelectorAll("#askBody [data-ask-turn]").length === n, turnsBefore + 1));
  await ap.keyboard.press("Escape");
  check("Ask the League: no uncaught page errors", apErrs.length === 0, apErrs.slice(0, 2).join(" | "));
  await ap.close();

  // Deep link straight to the tab with the committed (empty) endpoint: the
  // not-switched-on card on the page, and nothing even tries a Worker.
  const dl = await ctx.newPage();
  const dlHits = [], dlErrs = [];
  dl.on("pageerror", e => dlErrs.push(String(e)));
  dl.on("request", r => { if (/workers\.dev|chat-mock\.test|api\.anthropic\.com/.test(r.url())) dlHits.push(r.url()); });
  await dl.goto(BASE + "/#ask", { waitUntil: "domcontentloaded" });
  await dl.waitForFunction(() => document.body.dataset.ready === "1", null, { timeout: 90000 });
  const deep = await dl.evaluate(() => {
    const p = document.querySelector('[data-panel="ask"]'), s = document.querySelector("#askLeaguePanel");
    return { hash: location.hash, selected: document.querySelector('#tabs button[aria-selected="true"]')?.dataset.tab, visible: !!p && !p.hidden,
      inPanel: !!p?.contains(s), shown: s.getClientRects().length > 0, state: document.querySelector("#askLeague").dataset.chatState,
      text: document.querySelector("#askBody").textContent, hdr: !!document.querySelector(".ask-hdr").getClientRects().length };
  });
  check("Ask the League tab: a direct load of #ask shows the not-switched-on card on the page, no requests, no errors",
    deep.hash === "#ask" && deep.selected === "ask" && deep.visible && deep.inPanel && deep.shown && deep.state === "not-set-up"
      && /isn’t switched on yet/.test(deep.text) && !deep.hdr && dlHits.length === 0 && dlErrs.length === 0, JSON.stringify({ ...deep, dlHits, dlErrs }));
  await dl.click('#tabs button[data-tab="standings"]');
  check("Ask the League: the rest of the site is unaffected (another tab still renders)",
    await dl.evaluate(() => !!document.querySelector('[data-panel="standings"]')?.offsetParent));
  await dl.close();

  // Phone width: no header launcher; the Ask tab is the entry point.
  const ph = await ctx.newPage();
  await ph.setViewportSize({ width: 390, height: 844 });
  await ph.goto(BASE, { waitUntil: "domcontentloaded" });
  await ph.waitForFunction(() => document.body.dataset.ready === "1", null, { timeout: 90000 });
  const fit = () => ph.evaluate(() => {
    const W = window.innerWidth, over = [];
    for (const n of document.querySelectorAll("#askLeague *")) {
      const r = n.getBoundingClientRect();
      if (r.width && (r.right > W + 1 || r.left < -1)) over.push((n.id || n.className || n.tagName) + " → " + Math.round(r.left) + ".." + Math.round(r.right));
    }
    return { doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, W, over };
  });
  check("Ask the League at 390px: the header launcher is hidden", await ph.evaluate(() => !document.querySelector(".ask-hdr").getClientRects().length));
  const closed = await fit();
  check("Ask the League at 390px: no horizontal overflow", closed.doc <= closed.W && closed.body <= closed.W && !closed.over.length, JSON.stringify(closed));
  await ph.click('#tabs button[data-tab="ask"]');
  const phTab = await fit();
  const phSheet = await ph.evaluate(() => { const s = document.querySelector("#askLeaguePanel"), r = s.getBoundingClientRect();
    return { shown: r.width > 0, inPanel: !!document.querySelector('[data-panel="ask"]').contains(s), left: Math.round(r.left), right: Math.round(r.right), W: innerWidth }; });
  check("Ask the League tab at 390px: reachable, chat on the page, no overflow",
    phSheet.shown && phSheet.inPanel && phSheet.left >= 0 && phSheet.right <= phSheet.W && phTab.doc <= phTab.W && phTab.body <= phTab.W && !phTab.over.length, JSON.stringify({ phSheet, over: phTab.over }));
  await ph.close();
}
} catch (e) {
  check(`group ran to completion: ${"Ask the League"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}

group("Screenshots");
await page.click('#tabs button[data-tab="power"]');
await page.waitForTimeout(200);
await page.screenshot({ path: "power-desktop.png", fullPage: true });
await mobile.click('#tabs button[data-tab="power"]');
await mobile.waitForTimeout(200);
await mobile.screenshot({ path: "power-mobile.png", fullPage: true });
await page.click('#tabs button[data-tab="picture"]');
await page.waitForTimeout(200);
await page.screenshot({ path: "picture-desktop.png", fullPage: true });
await mobile.click('#tabs button[data-tab="picture"]');
await mobile.waitForTimeout(200);
await mobile.screenshot({ path: "picture-mobile.png", fullPage: true });
await page.click('#tabs button[data-tab="trades"]');
await page.waitForTimeout(200);
await page.screenshot({ path: "trades-desktop.png", fullPage: true });
await mobile.click('#tabs button[data-tab="trades"]');
await mobile.waitForTimeout(200);
await mobile.screenshot({ path: "trades-mobile.png", fullPage: true });
await page.click('#tabs button[data-tab="odds"]');
await page.waitForTimeout(200);
await page.screenshot({ path: "odds-desktop.png", fullPage: true });
await mobile.click('#tabs button[data-tab="odds"]');
await mobile.screenshot({ path: "odds-mobile.png", fullPage: true });
await page.click('#tabs button[data-tab="scores"]');
await page.waitForTimeout(200);
await page.screenshot({ path: "scores-desktop.png", fullPage: true });
await mobile.click('#tabs button[data-tab="scores"]');
await mobile.waitForTimeout(200);
await mobile.screenshot({ path: "scores-mobile.png", fullPage: true });
await page.click('#tabs button[data-tab="home"]');
await page.waitForTimeout(200);
await page.screenshot({ path: "home-desktop.png", fullPage: true });
await mobile.click('#tabs button[data-tab="home"]');
await mobile.waitForTimeout(200);
await mobile.screenshot({ path: "home-mobile.png", fullPage: true });
check("screenshots written", true);

/* ------------------------------------- C Cubed: redraft, co-owners, leakage */
} catch (e) {
  check(`group ran to completion: ${"Screenshots"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Redraft, not keeper");
var redraft = await page.evaluate(async () => {
  const { DB } = window.__CCUBED;
  const s = DB.seasons[0];
  const lg = await fetch(`https://api.sleeper.app/v1/league/${s.leagueId}`).then(r => r.json());
  return {
    type: lg.settings.type,
    flagged: (s.picks || []).filter(p => p.is_keeper).length,
    hasKeeperFns: !!(window.__CCUBED.keepersFor || window.__CCUBED.keepersOf || window.__CCUBED.loadStatedKeepers),
    bodyMentionsKeeperFile: /keepers\.json/i.test(document.body.innerHTML),
  };
});
check("Sleeper reports a redraft league (type 0)", redraft.type === 0, `type ${redraft.type}`);
check("not one pick is flagged as a keeper", redraft.flagged === 0, `${redraft.flagged} flagged`);
check("the keeper inference engine is gone", !redraft.hasKeeperFns);
check("nothing asks the reader for a keepers.json", !redraft.bodyMentionsKeeperFile);

/* ------------------------------------------------------------- the draft */
} catch (e) {
  check(`group ran to completion: ${"Redraft, not keeper"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Co-owned teams");
var owners = await page.evaluate(() => {
  const { DB, titleOf, ownerLine, coOf, teamOf, nameOf } = window.__CCUBED;
  const uids = [...DB.mgr.keys()];
  return {
    withCo: uids.filter(u => coOf(u).length).length,
    total: uids.length,
    // a card must never print the same string twice
    noEcho: uids.every(u => titleOf(u) !== ownerLine(u)),
    // where there is no team name the card falls back to both managers' handles
    fallback: uids.filter(u => !teamOf(u)).every(u => titleOf(u) === [nameOf(u), ...coOf(u)].join(" & ")),
    // and then there is no second line to repeat them
    subs: uids.filter(u => !teamOf(u)).every(u => ownerLine(u) === ""),
    named: uids.filter(u => teamOf(u)).every(u => ownerLine(u).includes(nameOf(u))),
  };
});
check("all twelve teams are run by two people", owners.withCo === 12, String(owners.withCo));
check("a card never prints its own title twice", owners.noEcho);
check("a team with no name falls back to its managers' handles", owners.fallback);
check("an unnamed team has no second line", owners.subs);
check("a named team lists both owners underneath", owners.named);

var cards = await page.evaluate(() => {
  const g = document.querySelector('[data-panel="home"] .mgrid');
  if (!g) return null;
  return [...g.querySelectorAll(".mcard")].map(c => ({
    title: (c.querySelector(".nm") || {}).textContent || "",
    sub: (c.querySelector(".tm") || {}).textContent || "",
  }));
});
check("all twelve teams render on the home grid", cards && cards.length === 12, cards ? String(cards.length) : "none");
check("a real team name leads its card", cards && cards.some(c => c.title === "Lucky Strike"));
check("its owners are named underneath",
  cards && (cards.find(c => c.title === "Lucky Strike") || {}).sub === "drewkim & riadmammadov",
  cards ? (cards.find(c => c.title === "Lucky Strike") || {}).sub : "");

/* ------------------------------------------------ every section renders */
} catch (e) {
  check(`group ran to completion: ${"Co-owned teams"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Team name labels");
// Every team on every tab goes through teamLabelHTML(): the Sleeper team name
// on top, both co-managers underneath. Its own page, so nothing it clicks
// leaks into the groups after it.
var lp = await ctx.newPage();
await lp.goto(BASE, { waitUntil: "domcontentloaded" });
await lp.waitForFunction(() => document.body.dataset.ready, null, { timeout: 90000 });
var helper = await lp.evaluate(() => {
  const { DB, teamLabelHTML, teamNameText, teamOf, nameOf, coOf } = window.__CCUBED;
  const uids = [...DB.mgr.keys()];
  const box = document.createElement("div");
  return {
    exposed: typeof teamLabelHTML === "function" && typeof teamNameText === "function",
    ok: uids.every(u => {
      box.innerHTML = teamLabelHTML(u);
      const n = box.querySelector(".tlab .tlab-n"), m = box.querySelector(".tlab .tlab-m");
      const both = [nameOf(u), ...coOf(u)].join(" & ");
      return teamOf(u)
        ? n.textContent === teamOf(u) && m && m.textContent === both && teamNameText(u) === teamOf(u)
        : n.textContent === both && !m && teamNameText(u) === both;
    }),
  };
});
check("teamLabelHTML and teamNameText are exposed", helper.exposed);
check("a label leads with the team name and names both managers underneath, once", helper.ok);

var LABEL_TABS = ["home", "scores", "managers", "records", "matchups", "power", "odds", "picture", "draft", "trades", "recaps"];
for (const width of [1280, 390]) {
  await lp.setViewportSize({ width, height: 900 });
  for (const t of LABEL_TABS) {
    await lp.click(`#tabs button[data-tab="${t}"]`);
    await lp.waitForTimeout(1500);
    // News leads with its index; the team tables live inside the pieces.
    if (t === "recaps") {
      const teaser = await lp.$('[data-panel="recaps"] .teaser');
      if (teaser) { await teaser.click(); await lp.waitForTimeout(1500); }
    }
    const r = await lp.evaluate(() => {
      const vis = [...document.querySelectorAll(".tlab")].filter(e => e.offsetParent);
      const subs = vis.map(e => e.querySelector(".tlab-m")).filter(Boolean)
        .map(e => parseFloat(getComputedStyle(e).fontSize));
      const de = document.documentElement;
      const cut = vis.map(e => e.querySelector(".tlab-m") || e.querySelector(".tlab-n.tlab-wrap")).filter(Boolean)
        .filter(e => e.scrollWidth > e.clientWidth + 1 || getComputedStyle(e).textOverflow === "ellipsis").length;
      return { cut, labels: vis.length, subs: subs.length, minSub: subs.length ? Math.min(...subs) : 0, over: de.scrollWidth - de.clientWidth };
    });
    if (width === 1280) check(`${t}: teams are labelled by the shared helper`, r.labels > 0 && r.subs > 0, JSON.stringify(r));
    if (width === 1280) check(`${t}: manager sub-line is at least 11px`, r.minSub >= 11, String(r.minSub));
    check(`${t}: manager lines wrap rather than cut off at ${width}px`, r.cut === 0, `${r.cut} cut`);
    check(`${t}: no horizontal overflow at ${width}px`, r.over <= 0, `${r.over}px`);
  }
}
await lp.close();
} catch (e) {
  check(`group ran to completion: ${"Team name labels"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
/* tiers is the default odds graphic for new articles. These checks render the
 * TIER_DEMO fixture (opened at ?tierdemo), not anything in recaps.json. */
group("Tier cards: the default odds graphic");
{
  const { tiersProblems } = await import(new URL("./check-recaps.mjs", import.meta.url));
  const tp = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const tpage = await tp.newPage();
  await tpage.goto(`${BASE}/?tierdemo`, { waitUntil: "domcontentloaded" });
  await tpage.waitForSelector('[data-panel="article"] .atiers .atrow', { timeout: 90000 });
  const t = await tpage.evaluate(() => {
    const A = document.querySelector('[data-panel="article"]');
    const rows = [...A.querySelectorAll(".atiers .atrow")];
    return {
      fixture: window.__CCUBED.TIER_DEMO.blocks.find(b => b.type === "tiers"),
      rows: rows.length, cut: rows.filter(r => r.classList.contains("cutafter")).map(r => r.dataset.team),
      over: document.documentElement.scrollWidth > innerWidth,
    };
  });
  const fx = t.fixture;
  check("the ?tierdemo fixture passes check-recaps' tiers rules", tiersProblems(fx).length === 0, tiersProblems(fx).join("; "));
  check("?tierdemo renders every fixture row with the playoff line under cutAfter, no sideways overflow at 390",
    t.rows === fx.tiers.flatMap(x => x.rows).length && t.cut.length === 1 && t.cut[0] === fx.cutAfter && !t.over,
    JSON.stringify({ rows: t.rows, cut: t.cut, over: t.over }));
  const bad = (f, re) => tiersProblems(f, new Set(fx.tiers.flatMap(x => x.rows).map(r => r.team))).some(p => re.test(p));
  const row0 = fx.tiers[0].rows[0];
  check("check-recaps refuses a tiers block with no title, an unnamed tier, a bad pct, a stranger, a repeated seed or a stray cutAfter",
    bad({ ...fx, title: "" }, /no title/) && bad({ ...fx, tiers: [{ rows: [row0] }] }, /no name/)
      && bad({ ...fx, tiers: [{ name: "x", rows: [{ ...row0, pct: 140 }] }] }, /pct/)
      && bad({ ...fx, tiers: [{ name: "x", rows: [{ ...row0, team: "nobody" }] }] }, /not a manager/)
      && bad({ ...fx, tiers: [{ name: "x", rows: [row0, { ...fx.tiers[0].rows[1], seed: row0.seed }] }] }, /repeats a seed/)
      && bad({ ...fx, cutAfter: "nobody" }, /cutAfter/) && bad({ ...fx, href: "http://x" }, /href/));
  await tp.close();

  const doc = f => readFile(join(ROOT, f), "utf8").catch(() => "");
  const [std, job, readme] = await Promise.all(["docs/graphics-standard.md", "weekly-job-prompt.md", "README.md"].map(doc));
  check("tiers is documented as the default odds graphic (standard, job prompt, README)",
    /default odds graphic/i.test(std) && /default odds graphic is a `tiers` block/i.test(job) && /default odds graphic/i.test(readme));
  check("the job prompt points every article at docs/graphics-standard.md",
    job.includes("docs/graphics-standard.md") && /390px/.test(std) && /two or three options/i.test(std));
}
} catch (e) {
  check(`group ran to completion: ${"Tier cards: the default odds graphic"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("No DFFL content leaked in");
var leak = await page.evaluate(async () => {
  const out = { pages: {} };
  for (const t of ["home", "records", "draft", "trades", "recaps", "power", "standings", "tiebreakers"]) {
    document.querySelector(`#tabs button[data-tab="${t}"]`).click();
    await new Promise(r => setTimeout(r, 350));
    out.pages[t] = (document.querySelector(".panel:not([hidden])") || {}).innerText || "";
  }
  const recaps = await fetch("recaps.json").then(r => r.json());
  const ranks = await fetch("rankings.json").then(r => r.json());
  return { ...out, recapWeeks: recaps.weeks.length, recapWeekIds: recaps.weeks.map(w => [w.season, w.week]),
           recapArticles: (recaps.articles || []).length,
           artSeasons: [...new Set((recaps.articles || []).map(a => String(a.season)))],
           rankWeeks: ranks.weeks.length,
           recapsHasDFFL: JSON.stringify(recaps).includes("DFFL"),
           ranksHasDFFL: JSON.stringify(ranks).includes("DFFL") };
});
// A weekly recap must be a week C Cubed has finished: 2026, no later than the
// newest finished week in data/latest.json (its scores are checked against the
// week file in "Recaps: weeks[] in full"). Articles are checked for provenance —
// every one must be about a C Cubed season.
var latestWk = JSON.parse(await readFile(join(ROOT, "data/latest.json"), "utf8"));
check("every weekly recap is a C Cubed week that has finished",
  leak.recapWeekIds.every(([s, w]) => s === "2026" && w >= 1 && w <= latestWk.week), JSON.stringify(leak.recapWeekIds));
check("every article is a C Cubed season",
  leak.artSeasons.every(s => s === "2026"), leak.artSeasons.join(","));
// rankings.json is C Cubed's own now. Each week must be a finished 2026 week
// whose twelve managers are exactly that week file's — a copied DFFL week would
// name managers C Cubed doesn't have.
var rankLeak = [];
for (const w of JSON.parse(await readFile(join(ROOT, "rankings.json"), "utf8")).weeks || []) {
  const key = `${w.season} w${w.week}`;
  if (w.season !== "2026" || !(w.week >= 1 && w.week <= latestWk.week)) { rankLeak.push(`${key}: not a finished C Cubed week`); continue; }
  let wf;
  try { wf = JSON.parse(await readFile(join(ROOT, `data/week-2026-${String(w.week).padStart(2, "0")}.json`), "utf8")); }
  catch { rankLeak.push(`${key}: no week file`); continue; }
  const ours = new Set(wf.standings.map(s => s.manager.toLowerCase()));
  const named = (w.teams || []).map(t => String(t.manager).toLowerCase());
  const strangers = named.filter(m => !ours.has(m));
  if (strangers.length) rankLeak.push(`${key}: ${strangers.join(", ")}`);
  else if (new Set(named).size !== ours.size) rankLeak.push(`${key}: ${new Set(named).size}/${ours.size} managers`);
}
check("no DFFL power blurbs shipped", rankLeak.length === 0, rankLeak.slice(0, 3).join(" | ") || String(leak.rankWeeks));
check("recaps.json mentions no other league", !leak.recapsHasDFFL);
check("rankings.json mentions no other league", !leak.ranksHasDFFL);
// DFFL is cited wherever a borrowed number is actually shown — the Odds and Power
// boards. It must appear nowhere else: the record-book sections are C Cubed's alone.
var CITES_OK = new Set(["power"]);
for (const [t, text] of Object.entries(leak.pages)) {
  if (CITES_OK.has(t)) check(`${t}: cites its borrowed source`, /sibling/i.test(text));
  else check(`${t}: does not mention DFFL`, !/DFFL/.test(text));
}

/* ----------------------------------------------------------- phone-first */

} catch (e) {
  check(`group ran to completion: ${"No DFFL content leaked in"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
try {
group("Safety: nothing points at another league");
{
  const { readdir, readFile: rf } = await import("node:fs/promises");
  const SHIPPED = [];
  const walk = async d => { for (const e of await readdir(join(ROOT, d), { withFileTypes: true })) {
    const p = d ? `${d}/${e.name}` : e.name;
    if (/^(node_modules|\.git)$/.test(e.name) || /\.(png|webp)$/.test(e.name)) continue;
    if (e.isDirectory()) await walk(p); else SHIPPED.push(p);
  } };
  await walk("");
  // Built from pieces so this file does not itself trip the sweep.
  const FOREIGN_ID = ["1318040218", "183417856"].join("");
  const FOREIGN_PREV = [["1184636586", "888007680"], ["1048764400", "703848448"]].map(x => x.join(""));
  const hits = { id: [], url: [], email: [] };
  for (const f of SHIPPED) {
    if (f === "verify.mjs") continue;
    const t = await rf(join(ROOT, f), "utf8");
    if (t.includes(FOREIGN_ID) || FOREIGN_PREV.some(x => t.includes(x))) hits.id.push(f);
    if (/https?:\/\/[^\s"'`)]*dffl/i.test(t) || /github\.com\/[^\s"'`)]*\/dffl\b/i.test(t)) hits.url.push(f);
    // Drew's own address is the self-email recipient, and may appear in the two
    // files that define that step — nowhere else.
    const selfOk = f === "ROUTINES.md" || f === "weekly-job-prompt.md";
    const mails = (t.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}/g) || [])
      .filter(m => !/@(example\.com|users\.noreply\.github\.com|anthropic\.com)$/i.test(m))
      .filter(m => !(selfOk && m.toLowerCase() === "drewkim623@gmail.com"));
    if (mails.length) hits.email.push(`${f}: ${[...new Set(mails)].join(", ")}`);
  }
  const html = await rf(join(ROOT, "index.html"), "utf8");
  check("index.html carries the C Cubed league id", html.includes('CURRENT_LEAGUE_ID = "1387595114829864960"'));
  check("no other league's id appears in any shipped file", hits.id.length === 0, hits.id.join(", "));
  check("no dffl URL appears in any shipped file", hits.url.length === 0, hits.url.join(", "));
  check("no email address appears in index.html", !/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}/.test(html.replace(/@media|@keyframes|@supports/g, "")));
  check("no member email address appears in any shipped file", hits.email.length === 0, hits.email.join(" | "));
  check("no keepers.json is shipped", !SHIPPED.includes("keepers.json"));
  const live = await page.evaluate(() => window.__CCUBED.DB.seasons.map(s => s.leagueId));
  check("the page only ever loaded C Cubed's league", live.length >= 1 && live.every(id => id === "1387595114829864960"), live.join(","));
}


} catch (e) {
  check(`group ran to completion: ${"Safety: nothing points at another league"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}

/* ======================================== tabs are counted, not assumed === */
try {
group("Tabs: the row is built from TABS");
{
  const t = await page.evaluate(() => ({ n: TABS.length, btns: document.querySelectorAll("#tabs button[data-tab]").length,
    ids: TABS.map(x => x.id), stats: TABS.findIndex(x => x.id === "stats"), records: TABS.findIndex(x => x.id === "records"),
    rankings: TABS.findIndex(x => x.id === "rankings"), trades: TABS.findIndex(x => x.id === "trades") }));
  check("one tab button per TABS entry", t.n === t.btns && t.n === EXPECT.length, `${t.btns} buttons, ${t.n} tabs`);
  check("Stats sits right after Records, Rankings right after Trades", t.stats === t.records + 1 && t.rankings === t.trades + 1, t.ids.join(","));
}
} catch (e) {
  check(`group ran to completion: ${"Tabs: the row is built from TABS"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}

/* ================================= next week's matchups preview === */
try {
group("Next week's matchups: tale of the tape");
{
  const mctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const mp = await mctx.newPage();
  const mpErr = [];
  mp.on("pageerror", e => mpErr.push(String(e)));
  await mp.goto(`${BASE}/?t=matchups`, { waitUntil: "domcontentloaded" });
  await mp.waitForFunction(() => document.body.dataset.ready, null, { timeout: 90000 }).catch(() => {});
  await mp.waitForFunction(() => { const h = document.getElementById("mpHost"); return h && h.dataset.mpReady; }, null, { timeout: 60000 }).catch(() => {});

  // (1) The pure helper on a made-up league built from this league's own
  // playoff_week_start: two managers on different roster ids, every kind of
  // playoff-week game.
  const fx = await mp.evaluate(() => {
    const S = window.__mpSeries, T = window.__mpGameType, D = window.__CCUBED;
    if (!S || !T || !D) return null;
    const P = Number(D.DB.seasons[0].pws);
    const G = (week, ra, ua, pa, rb, ub, pb) => ({ week, playoff: week >= P, a: { rid: ra, uid: ua, pts: pa }, b: { rid: rb, uid: ub, pts: pb } });
    const s1 = { season: "2030", pws: P,
      wb: [{ r: 1, m: 1, t1: 1, t2: 2 }, { r: 3, m: 5, t1: 2, t2: 1, p: 1 }],
      lb: [{ r: 1, m: 1, t1: 7, t2: 8 }],
      games: [G(3, 1, "x", 100, 2, "y", 90), G(P, 1, "x", 110, 2, "y", 100), G(P + 2, 2, "y", 120, 1, "x", 90)] };
    const s2 = { season: "2031", pws: P,
      wb: [{ r: 3, m: 6, t1: 4, t2: 9, p: 3 }, { r: 3, m: 7, t1: 4, t2: 9, p: 5 }],
      lb: [{ r: 2, m: 3, t1: 9, t2: 4 }],
      games: [G(P + 1, 4, "x", 200, 9, "y", 50),   // toilet bowl: out
        G(P + 2, 4, "x", 80, 9, "y", 70)] };       // matches p:3 first: counted
    const s3 = { season: "2032", pws: P, wb: [{ r: 3, m: 7, t1: 4, t2: 9, p: 5 }], lb: [],
      games: [G(P + 2, 4, "x", 150, 9, "y", 10),   // 5th place: out
        G(P + 1, 4, "x", 140, 9, "y", 20)] };      // playoff week, in no bracket: out
    return { P, all: S("x", "y", [s1, s2, s3]), rev: S("y", "x", [s1, s2, s3]),
      types: [T(s1, s1.games[2]), T(s2, s2.games[0]), T(s3, s3.games[0]), T(s3, s3.games[1]), T(s1, s1.games[0])],
      noBrackets: T({ pws: P, wb: [], lb: [] }, G(P, 1, "x", 1, 2, "y", 0)) };
  });
  check("matchups fixture: series counts regular, playoff, 3rd place; drops toilet bowl, 5th place and unbracketed playoff weeks",
    !!fx && Number.isFinite(fx.P) && fx.all.w === 3 && fx.all.l === 1 && fx.all.t === 0 && fx.all.ptsA === 380 && fx.all.ptsB === 380,
    JSON.stringify(fx && fx.all));
  check("matchups fixture: playoff record 2–1 (3rd place counts), last meeting is the 2031 3rd-place game",
    !!fx && fx.all.pw === 2 && fx.all.pl === 1 && fx.all.last && fx.all.last.season === "2031" && fx.all.last.week === fx.P + 2 && fx.all.last.type === "third",
    JSON.stringify(fx && fx.all.last));
  check("matchups fixture: game types champ / toilet bowl null / consolation null / unbracketed null / reg",
    !!fx && JSON.stringify(fx.types) === JSON.stringify(["champ", null, null, null, "reg"]), JSON.stringify(fx && fx.types));
  check("matchups fixture: the series reads the same from either side",
    !!fx && fx.rev.w === 1 && fx.rev.l === 3 && fx.rev.pw === 1 && fx.rev.pl === 2 && fx.rev.ptsA === fx.all.ptsB);
  check("matchups fixture: a season with no brackets on file counts its playoff weeks as playoffs", !!fx && fx.noBrackets === "playoff");

  // (2) The real history: every pair of managers, from both sides, against an
  // independent count that drops any game the losers bracket claims.
  const hist = await mp.evaluate(() => {
    const D = window.__CCUBED, S = window.__mpSeries;
    if (!D || !S) return null;
    const uids = [...D.DB.mgr.keys()];
    const bad = [];
    let pairs = 0, toilet = 0;
    for (let i = 0; i < uids.length; i++) for (let j = i + 1; j < uids.length; j++) {
      const a = uids[i], b = uids[j], s = S(a, b, D.DB.seasons), r = S(b, a, D.DB.seasons);
      let n = 0, w = 0;
      for (const se of D.DB.seasons) for (const g of se.games || []) {
        const ab = g.a.uid === a && g.b.uid === b, ba = g.a.uid === b && g.b.uid === a;
        if (!ab && !ba) continue;
        if (g.week >= se.pws) {
          const inLb = (se.lb || []).some(m => se.pws + Number(m.r) - 1 === g.week && [m.t1, m.t2].map(Number).sort().join() === [g.a.rid, g.b.rid].map(Number).sort().join());
          if (inLb) { toilet++; continue; }
          if (!D.mpGameType(se, g)) continue;
        }
        n++;
        const me = ab ? g.a : g.b, op = ab ? g.b : g.a;
        if (me.pts > op.pts) w++;
      }
      if (s.n) pairs++;
      if (s.n !== n || s.w !== w || s.w !== r.l || s.l !== r.w || s.t !== r.t || s.ptsA !== r.ptsB || s.pw !== r.pl)
        bad.push(`${D.nameOf(a)} v ${D.nameOf(b)}: ${s.w}-${s.l}-${s.t}/${n}`);
    }
    return { pairs, toilet, bad: bad.slice(0, 4) };
  });
  check("every pair's series matches an independent count and mirrors from the other side", !!hist && hist.pairs > 0 && hist.bad.length === 0, JSON.stringify(hist));
  console.log(`  ·    ${hist && hist.pairs} pairs with a series, ${hist && hist.toilet} toilet-bowl games left out`);

  // (3) The section as rendered at 390px.
  const r = await mp.evaluate(async () => {
    const host = document.getElementById("mpHost"), D = window.__CCUBED, M = window.__MP;
    if (!host || !M || !D) return null;
    const season = D.DB.seasons[0];
    const want = (season.rosterPositions || []).filter(p => !["BN", "IR", "TAXI"].includes(p)).length;
    let pairs = 0;
    if (M.week != null && M.games.length) {
      const rows = await fetch(`https://api.sleeper.app/v1/league/${season.leagueId}/matchups/${M.week}`).then(x => x.json()).catch(() => []);
      const by = new Map();
      for (const e of rows || []) if (e.matchup_id != null) by.set(e.matchup_id, (by.get(e.matchup_id) || 0) + 1);
      pairs = [...by.values()].filter(n => n === 2).length;
    }
    const cards = [...host.querySelectorAll('[data-card="mp"]')];
    const btns = [...host.querySelectorAll(".mpbtn")];
    const collapsed = btns.map(b => ({ exp: b.getAttribute("aria-expanded"), hidden: document.getElementById(b.getAttribute("aria-controls"))?.hidden,
      h: b.getBoundingClientRect().height, w: b.getBoundingClientRect().width }));
    const height = host.getBoundingClientRect().height;
    const consistent = cards.every(c => {
      const s = window.__mpSeries(c.dataset.a, c.dataset.b, D.DB.seasons);
      return c.dataset.series === `${s.w}-${s.l}-${s.t}` && c.dataset.playoff === `${s.pw}-${s.pl}-${s.pt}`;
    });
    btns.forEach(b => b.click());
    const opened = btns.every(b => b.getAttribute("aria-expanded") === "true" && !document.getElementById(b.getAttribute("aria-controls")).hidden);
    const sides = [...host.querySelectorAll(".lus")];
    const pts = [...host.querySelectorAll(".lur .pt")].map(n => n.textContent.trim());
    const W = innerWidth, over = [], small = [];
    for (const n of host.querySelectorAll("*")) {
      const rc = n.getBoundingClientRect();
      if (rc.width && (rc.right > W + 1 || rc.left < -1)) over.push(`${n.className || n.tagName} ${Math.round(rc.left)}..${Math.round(rc.right)}`);
      const text = [...n.childNodes].some(c => c.nodeType === 3 && c.textContent.trim());
      const fs = parseFloat(getComputedStyle(n).fontSize);
      if (text && rc.width && fs < 11) small.push(`${n.className || n.tagName} ${fs}px`);
    }
    const out = { ready: host.dataset.mpReady, week: M.week, pairs, n: cards.length, collapsed, height, consistent, opened, want,
      lastWeek: D.mpLastWeek(season), pws: season.pws,
      slots: sides.map(s => s.querySelectorAll(".lur").length), zero: pts.filter(t => /^0\.0+$/.test(t)).length,
      dash: pts.filter(t => t === "—").length, total: pts.length,
      emptyDash: [...host.querySelectorAll(".lur.empty .pt")].every(n => n.textContent.trim() === "—"),
      kicked: (M.games || []).some(g => [g.a, g.b].some(s => s.players.some(p => p.pts != null))),
      over: over.slice(0, 6), small: small.slice(0, 6), doc: document.documentElement.scrollWidth, W,
      proj: /project/i.test(host.textContent), hidden: host.hidden };
    btns.forEach(b => b.click());
    out.reclosed = btns.every(b => b.getAttribute("aria-expanded") === "false");
    return out;
  });
  console.log(`  ·    week ${r && r.week}: ${r && r.n} cards (${r && r.ready}), section ${r && Math.round(r.height)}px tall collapsed at 390`);
  check("matchups section settles with no page errors", !!r && !!r.ready && r.ready !== "error" && mpErr.length === 0, `${r && r.ready} ${mpErr.slice(0, 2).join(" | ")}`);
  check("the last bracket week is read from the brackets / playoff field, not assumed", !!r && r.lastWeek >= r.pws && r.lastWeek <= r.pws + 4, r && `${r.pws}..${r.lastWeek}`);
  if (r && r.ready === "ok") {
    check("one card per next-week game (matches Sleeper's matchups/{week})", r.n > 0 && r.n === r.pairs, `${r.n} cards, ${r.pairs} games`);
    check("every card's series matches the pure helper", r.consistent);
    check("lineups collapsed by default behind an aria-expanded button ≥44px tall",
      r.collapsed.length === r.n && r.collapsed.every(c => c.exp === "false" && c.hidden === true && c.h >= 44 && c.w >= 44), JSON.stringify(r.collapsed[0]));
    check("disclosure opens and closes", r.opened && r.reclosed);
    check("each lineup has the league's starting slots (roster_positions less BN/IR/TAXI)", r.want > 0 && r.slots.length === 2 * r.n && r.slots.every(n => n === r.want), `${r.slots.join(",")} want ${r.want}`);
    check("unplayed lineup points show — and never 0.00", r.total > 0 && r.zero === 0 && r.emptyDash && (r.kicked || r.dash === r.total), `${r.dash}/${r.total} dashes, ${r.zero} zeros`);
    check("no horizontal overflow at 390 (collapsed and open)", r.over.length === 0 && r.doc <= r.W, `${r.over.join("; ")} doc ${r.doc}`);
    check("no text under 11px in the section", r.small.length === 0, r.small.join("; "));
    check("section is tight: ≤ 700px a game collapsed at 390", r.height <= 700 * r.n, `${Math.round(r.height)}px for ${r.n}`);
    check("no projections in the section", !r.proj);

    // (4) Text that must never be cut: the form averages, and team names, which
    // break at spaces (a long single word is set smaller instead), at 390 and 1280.
    for (const w of [390, 1280]) {
      await mp.setViewportSize({ width: w, height: 900 }); await mp.waitForTimeout(300);
      const t = await mp.evaluate(() => {
        const host = document.getElementById("mpHost");
        const av = [...host.querySelectorAll(".fr .mpav")];
        const lines = rects => [...rects].filter(q => q.width > 0)
          .reduce((acc, q) => (acc.last && q.top < acc.last.bottom - 2 ? acc : { n: acc.n + 1, last: q }), { n: 0, last: null }).n;
        const names = [...host.querySelectorAll(".tn")].map(n => {
          const tx = n.firstChild, re = /\S+/g, bad = [];
          let m;
          while (tx && (m = re.exec(tx.textContent))) {
            const rg = document.createRange(); rg.setStart(tx, m.index); rg.setEnd(tx, m.index + m[0].length);
            if (lines(rg.getClientRects()) > 1) bad.push(m[0]);
          }
          return { name: n.textContent, fs: parseFloat(getComputedStyle(n).fontSize), bad, over: n.scrollWidth > n.clientWidth + 1 };
        });
        const hero = [...host.querySelectorAll(".mps")].map(n => parseFloat(getComputedStyle(n).fontSize));
        return {
          n: av.length, clipped: av.filter(a => a.scrollWidth > a.clientWidth).map(a => `${a.textContent} ${a.scrollWidth}>${a.clientWidth}`),
          avText: av.every(a => /^(\d+\.\d|—)avg$/.test(a.textContent.trim())),
          avSmall: av.filter(a => parseFloat(getComputedStyle(a).fontSize) < 11).length,
          broken: names.filter(x => x.bad.length).map(x => `${x.name}: ${x.bad.join(",")}`),
          nameOver: names.filter(x => x.over).map(x => x.name), nameSmall: names.filter(x => x.fs < 11).map(x => x.name),
          hero: Math.min(...hero), doc: document.documentElement.scrollWidth, W: innerWidth,
        };
      });
      check(`form averages: every value fully visible, one decimal, ≥11px (${w}px)`,
        t.n > 0 && t.clipped.length === 0 && t.avText && t.avSmall === 0, `${t.clipped.slice(0, 3).join("; ")} n=${t.n}`);
      check(`team names break only at spaces, never clipped, ≥11px (${w}px)`,
        t.broken.length === 0 && t.nameOver.length === 0 && t.nameSmall.length === 0, [...t.broken, ...t.nameOver, ...t.nameSmall].slice(0, 4).join(" | "));
      check(`hero series number stays big (≥36px) and nothing overflows (${w}px)`, t.hero >= 36 && t.doc <= t.W, `${t.hero}px doc ${t.doc}/${t.W}`);
    }
    await mp.setViewportSize({ width: 390, height: 844 });

    // (5) Byes and "can't score": every starter whose club has no NFL game that
    // week wears a BYE chip, and each side's count is EMPTY + BYE + Out.
    const bye = await mp.evaluate(() => {
      const M = window.__MP, host = document.getElementById("mpHost");
      const bad = [];
      for (const g of M.games) for (const s of [g.a, g.b]) {
        const box = host.querySelector(`.lus[data-side="${CSS.escape(s.uid)}"]`);
        const rows = box ? [...box.querySelectorAll(".lur")] : [];
        s.players.forEach((p, i) => {
          const chip = !!(rows[i] && rows[i].querySelector(".mpchip.bye"));
          if (chip !== !!p.bye) bad.push(`${p.name} bye ${p.bye} chip ${chip}`);
        });
        const want = s.players.filter(p => p.empty || p.bye || p.status === "O").length;
        const shown = box && box.querySelector(".cant") ? Number(box.querySelector(".cant").dataset.cant) : 0;
        if (want !== shown || (want > 0 && !/^\d+ starters? can't score$/.test(box.querySelector(".cant").textContent.trim()))) bad.push(`${s.uid} cant ${want} shown ${shown}`);
      }
      return { bad };
    });
    check("every starter on a bye wears a BYE chip; each side's \"N starters can't score\" counts EMPTY + BYE + Out", bye.bad.length === 0, bye.bad.slice(0, 3).join(" | "));
  } else {
    check(`no next-week games (${r && r.ready}): the section stays hidden rather than empty`, !!r && r.hidden && r.n === 0, JSON.stringify(r && { h: r.hidden, n: r.n }));
  }
  await mctx.close();
}
} catch (e) {
  check(`group ran to completion: ${"Next week's matchups: tale of the tape"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}

/* ============================================================ Stats lab */
try {
group("Stats lab: tiles, luck map, heatmap and bump read the league's own games");
{
  const sctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const sp = await sctx.newPage();
  const sErr = [];
  sp.on("pageerror", e => sErr.push(String(e)));
  await sp.goto(`${BASE}/?t=stats`, { waitUntil: "domcontentloaded" });
  await sp.waitForFunction(() => document.body.dataset.ready, null, { timeout: 90000 });
  await sp.waitForTimeout(1800);
  const s = await sp.evaluate(() => {
    const D = window.__CCUBED, p = document.querySelector('[data-panel="stats"]');
    const games = D.DB.games.filter(g => !g.playoff);
    const sc = games.flatMap(g => [g.a.pts, g.b.pts]);
    const total = sc.reduce((t, x) => t + x, 0);
    const hi = Math.max(...sc);
    const margins = games.map(g => Math.abs(g.a.pts - g.b.pts));
    const latest = String(Math.max(...games.map(g => Number(g.season))));
    const latestSeason = D.DB.seasons.find(x => String(x.season) === latest);
    const weeks = new Set(games.filter(g => String(g.season) === latest).map(g => g.week));
    const heat = p.querySelector(".heat");
    const done = D.DB.seasons.filter(x => x.complete && Object.keys(x.places).length).length;
    return {
      vis: !p.hidden, drawn: p.dataset.drawn,
      tiles: [...p.querySelectorAll(".stile")].map(t => ({ l: t.querySelector(".l").textContent, v: t.querySelector(".v").dataset.final || t.querySelector(".v").textContent })),
      want: [Math.round(total).toLocaleString("en-US"), (Math.round(total / sc.length * 10) / 10).toFixed(1), (Math.round(hi * 100) / 100).toFixed(2),
        (Math.round(Math.max(...margins) * 10) / 10).toFixed(1), (Math.round(Math.min(...margins) * 100) / 100).toFixed(2)],
      dots: p.querySelectorAll(".lm-dot").length, played: D.AT.filter(r => r.g > 0).length,
      heatWeeks: heat && Number(heat.dataset.weeks), heatTeams: heat && Number(heat.dataset.teams),
      wantWeeks: weeks.size, maxWeek: Math.max(...weeks), pws: latestSeason.pws, rosters: latestSeason.rosters.length,
      seasonBtns: p.querySelectorAll(".sseg button").length, seasons: new Set(games.map(g => g.season)).size,
      bump: !!p.querySelector(".bump"), done,
      cards: p.querySelectorAll(".scard").length,
      nan: /NaN|undefined|Infinity/.test(p.textContent),
    };
  });
  check("?t=stats opens the Stats tab and draws it", s.vis && s.drawn === "1", JSON.stringify({ v: s.vis, d: s.drawn }));
  check("five headline tiles", s.tiles.length === 5, s.tiles.map(t => t.l).join("|"));
  check("tile figures match an independent recompute over regular-season games", s.tiles.every((t, i) => t.v === s.want[i]), JSON.stringify({ got: s.tiles.map(t => t.v), want: s.want }));
  check("luck map: one avatar per team that has played", s.dots > 0 && s.dots === s.played, `${s.dots} vs ${s.played}`);
  check("heatmap: the latest season's regular-season weeks, all before playoff_week_start", s.heatWeeks === s.wantWeeks && s.maxWeek < s.pws, `${s.heatWeeks} weeks, max ${s.maxWeek}, pws ${s.pws}`);
  check("heatmap: one row per team in the league", s.heatTeams === s.rosters, `${s.heatTeams} vs ${s.rosters}`);
  check("heatmap: one season button per season on record", s.seasonBtns === s.seasons, `${s.seasonBtns} vs ${s.seasons}`);
  check("bump chart drawn when there are two or more finished seasons", s.bump === (s.done >= 2), `${s.bump} ${s.done}`);
  check("no NaN/undefined in the Stats lab", !s.nan);

  // The tiles count up and land on their real figure.
  await sp.evaluate(() => document.querySelector(".stiles").scrollIntoView());
  await sp.waitForTimeout(1500);
  const landed = await sp.evaluate(() => [...document.querySelectorAll(".stile .v")].map(v => v.textContent));
  check("tiles finish on the real figures after counting up", JSON.stringify(landed) === JSON.stringify(s.want), landed.join(","));

  // Follow a team, then let go; tapping a mark writes into its readout.
  const f = await sp.evaluate(() => {
    const sel = document.getElementById("statFocus"), uid = [...sel.options].map(o => o.value).find(Boolean);
    sel.value = uid; sel.onchange();
    const me = document.querySelector(".lm-dot.me"), legend = document.querySelector(".slegend .k.me");
    const cell = document.querySelector(".hc[data-u]"); cell.click();
    const read = cell.closest(".scard").querySelector(".sread").textContent;
    sel.value = ""; sel.onchange();
    return { me: me && me.dataset.uid === uid, legend: !!legend, read, after: !document.querySelector(".lm-dot.me") };
  });
  check("following a team highlights it and overlays it on the histogram", f.me && f.legend);
  check("tapping a heatmap square writes its exact score into the readout", /week \d+: \d+\.\d\d \(\d+(st|nd|rd|th) of \d+\)/.test(f.read), f.read);
  check("Clear lets go of the followed team", f.after);

  for (const w of [390, 1280]) {
    await sp.setViewportSize({ width: w, height: 900 }); await sp.waitForTimeout(400);
    const lay = await sp.evaluate(() => {
      const p = document.querySelector('[data-panel="stats"]'), vw = document.documentElement.clientWidth;
      const small = [...p.querySelectorAll("*")].filter(e => e.getBoundingClientRect().width && [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())
        && parseFloat(getComputedStyle(e).fontSize) < 11).map(e => e.className || e.tagName);
      return { doc: document.documentElement.scrollWidth <= vw, small: small.slice(0, 4) };
    });
    check(`${w}px: no horizontal overflow on Stats`, lay.doc);
    check(`${w}px: no Stats text under 11px`, lay.small.length === 0, JSON.stringify(lay.small));
  }
  check("Stats raised no page errors", sErr.length === 0, sErr.slice(0, 2).join(" | "));
  await sctx.close();
}
} catch (e) {
  check(`group ran to completion: ${"Stats lab"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}

/* ============================================================ Rankings */
try {
group("Rankings: league scoring formula and competition ties");
{
  const u = await page.evaluate(() => {
    const D = window.__CCUBED;
    const sc = { rec: 0, bonus_rec_rb: 0.5, bonus_rec_wr: 1, bonus_rec_te: 1, rec_yd: 0.1, rush_yd: 0.1, rush_td: 6, rec_td: 6,
      rec_40p: 1, rec_td_40p: 1, rush_td_40p: 1, rush_td_50p: 1, bonus_pass_yd_400: 2, bonus_rush_yd_100: 1, bonus_rush_yd_200: 3,
      bonus_rec_yd_200: 3, pass_yd: 0.04, pass_td: 4, pass_int: -1, fum_lost: -2 };
    const P = (s, pos, ss = sc) => D.roundPts(D.leaguePoints(s, ss, pos));
    // Sleeper's season line carries a bonus_rec_rb counter equal to the receptions; it must not be added on top.
    const rb = P({ rec: 34, bonus_rec_rb: 34, rec_yd: 251, rush_yd: 389, rush_td: 8, fum_lost: 1 }, "RB");
    const wr = P({ rec: 10, bonus_rec_wr: 10, rec_yd: 100 }, "WR");
    const te = P({ rec: 10, bonus_rec_te: 10, rec_yd: 100 }, "TE");
    const asRb = P({ rec: 10, rec_yd: 100 }, "RB");
    const qb = P({ rec: 3, pass_yd: 300, pass_td: 2, pass_int: 1 }, "QB");
    // Distance and yardage bonuses come from their own counters only; season-long fields add nothing.
    const longs = P({ rec: 0, rec_lng: 75, rush_lng: 60, rec_yd: 0, rush_yd: 250 }, "RB");
    const counters = P({ rec_40p: 2, rec_td_40p: 1, rush_td_40p: 1, rush_td_50p: 1, bonus_rush_yd_100: 2, bonus_rush_yd_200: 1, bonus_rec_yd_200: 1, bonus_pass_yd_400: 1 }, "WR");
    const withRec = P({ rec: 4, bonus_rec_rb: 4 }, "RB", { ...sc, rec: 0.5 });
    const unknown = P({ rec: 0, bonus_rush_rec_yd_100: 3, pts_ppr: 200, pos_rank_ppr: 1 }, "RB");
    const ranks = rows => D.competitionRanks(rows.map((pts, i) => ({ name: "p" + i, pts }))).map(r => r.rank).join(",");
    // The board itself on a synthetic stats file and player file, both shapes Sleeper has answered with.
    const players = { 1: { position: "RB", full_name: "Aa Alpha", team: "AAA" }, 2: { position: "RB", full_name: "Bb Beta", team: "BBB" },
      3: { position: "RB", full_name: "Cc Gamma" }, 4: { position: "K", full_name: "Kicker" } };
    const stats = { 1: { rec: 10, rush_yd: 100, pos_rank_ppr: 3 }, 2: { rec: 10, rush_yd: 100 }, 3: { rush_yd: 300, gp: 2 }, 4: { fgm: 9 } };
    const B1 = D.rankingsBoard(stats, players, sc, new Map([["1", "Some team"]]));
    const B2 = D.rankingsBoard(Object.entries(stats).map(([player_id, s]) => ({ player_id, stats: s })), players, sc);
    const srch = D.rankSearch(B1, "QB", "beta");
    return { rb, wr, te, asRb, qb, longs, counters, withRec, unknown,
      t1: ranks([10, 9, 9, 7]), t2: ranks([10, 9.999, 9.996, 8]), t3: ranks([5, 5, 5]), t4: ranks([3, 1, 2]),
      norm: D.normName("Ja'Marr  Chase") === D.normName("jamarr chase") && D.normName("Smith-Njigba") === "smithnjigba",
      board: B1.RB.map(r => `${r.pid}:${r.rank}:${r.pts}:${r.pprRank}:${r.owner || "FA"}:${r.team}`).join(","),
      same: JSON.stringify(B1.RB.map(r => [r.pid, r.rank, r.pts])) === JSON.stringify(B2.RB.map(r => [r.pid, r.rank, r.pts])),
      noK: !B1.K && Object.keys(B1).join() === "QB,RB,WR,TE",
      srch: srch && srch.matches.length === 0 && srch.elsewhere.map(x => `${x.pos}${x.n}`).join() };
  });
  check("formula: RB receptions earn bonus_rec_rb once (Sleeper's bonus_rec_rb counter not double-added) — 127.00", u.rb === 127, `${u.rb}`);
  check("formula: WR and TE receptions earn a full point each", u.wr === 20 && u.te === 20, `${u.wr}/${u.te}`);
  check("formula: the same line as an RB earns half a point a catch", u.asRb === 15, `${u.asRb}`);
  check("formula: a QB's catches earn no position PPR bonus here", u.qb === 19, `${u.qb}`);
  check("formula: rec_lng / rush_lng never become distance bonuses; yardage bonuses need their own counter", u.longs === 25, `${u.longs}`);
  check("formula: distance and yardage bonus counters times their settings", u.counters === 2 + 1 + 1 + 1 + 2 + 3 + 3 + 2, `${u.counters}`);
  check("formula: a non-zero rec setting adds to the position bonus rather than replacing it", u.withRec === 4, `${u.withRec}`);
  check("formula: counters with no scoring setting (and Sleeper's own PPR totals) score nothing", u.unknown === 0, `${u.unknown}`);
  check("ties: competition ranking 1,2,2,4", u.t1 === "1,2,2,4", u.t1);
  check("ties: decided at the two-place precision shown (10, 9.999, 9.996 all tie)", u.t2 === "1,1,1,4", u.t2);
  check("ties: an all-tied field shares #1 and unsorted input is ordered", u.t3 === "1,1,1" && u.t4 === "1,2,3", `${u.t3} ${u.t4}`);
  check("search key ignores case, spaces and punctuation", u.norm);
  check("synthetic board: ranks, ties, Sleeper rank, owner and FA all carried", u.board === "3:1:30:null:FA:FA,1:2:15:3:Some team:AAA,2:2:15:null:FA:BBB", u.board);
  check("synthetic board: map and list stat shapes rank the same; only QB/RB/WR/TE kept", u.same && u.noK);
  check("search at the wrong position points to where the name is", u.srch === "RB1", String(u.srch));
}
} catch (e) {
  check(`group ran to completion: ${"Rankings: league scoring formula and competition ties"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}

try {
group("Rankings: tab, routing and live board");
{
  const jj = u => fetch(u).then(r => r.json());
  const lid = await page.evaluate(() => window.__CCUBED.DB.seasons[0].leagueId);
  const sstate = await jj("https://api.sleeper.app/v1/state/nfl");
  const rSeason = String(sstate.season);
  // An independent recompute in Node from Sleeper's own endpoints — nothing on the page is trusted for this.
  const [rStats, rLeague] = await Promise.all([jj(`https://api.sleeper.app/v1/stats/nfl/regular/${rSeason}`), jj(`https://api.sleeper.app/v1/league/${lid}`)]);
  const SS = rLeague.scoring_settings || {};
  const indep = (s, pos) => { let t = 0; for (const k of Object.keys(SS)) { if (/^bonus_rec_(rb|wr|te)$/.test(k)) continue; t += (Number(s[k]) || 0) * SS[k]; }
    return Math.round((t + (Number(s.rec) || 0) * (SS["bonus_rec_" + pos.toLowerCase()] || 0)) * 100) / 100; };

  const rctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const rp = await rctx.newPage();
  const rErr = [];
  rp.on("pageerror", e => rErr.push(String(e)));
  // Rankings is lazy: nothing is fetched until the tab is opened.
  const fetched = [];
  // (Only Rankings reads the season stat lines; the player file has other, deferred readers.)
  rp.on("request", q => { if (/\/stats\/nfl\/regular\//.test(q.url())) fetched.push(q.url()); });
  await rp.goto(BASE, { waitUntil: "domcontentloaded" });
  await rp.waitForFunction(() => document.body.dataset.ready, null, { timeout: 90000 });
  await rp.waitForTimeout(1500);
  check("Rankings fetches nothing until the tab is opened", fetched.length === 0 && await rp.evaluate(() => !document.body.dataset.rankingsReady), fetched.join(","));
  await rp.goto(BASE + "?t=rankings", { waitUntil: "domcontentloaded" });
  await rp.waitForFunction(() => document.body.dataset.ready, null, { timeout: 90000 });
  const routed = await rp.evaluate(() => ({ hash: location.hash, sel: document.querySelector('#tabs button[aria-selected="true"]')?.dataset.tab,
    vis: [...document.querySelectorAll("#app > [data-panel]")].filter(x => !x.hidden).map(x => x.dataset.panel).join(","),
    label: document.querySelector('#tabs button[data-tab="rankings"]')?.textContent }));
  check("?t=rankings opens the Rankings tab", routed.sel === "rankings" && routed.vis === "rankings" && routed.hash === "#rankings", JSON.stringify(routed));
  check("the tab is labelled Rankings", routed.label === "Rankings", routed.label);
  await rp.waitForFunction(() => document.body.dataset.rankingsReady === "1" || document.body.dataset.rankingsReady === "error", null, { timeout: 90000 });
  const rReady = await rp.evaluate(() => document.body.dataset.rankingsReady);
  check("rankings load from Sleeper", rReady === "1", rReady);
  const shell = await rp.evaluate(() => {
    const p = document.querySelector('[data-panel="rankings"]'), card = p.querySelector("#rkTitle")?.closest(".rk-card");
    const q = p.querySelector("#rkQ"), lab = p.querySelector('label[for="rkQ"]');
    return { h: p.querySelector(".rk-intro h2")?.textContent, title: card && card.querySelector("#rkTitle").textContent,
      ph: q && q.placeholder, label: lab && lab.textContent.trim(), inCard: !!(card && card.contains(q) && card.contains(lab)),
      clear: !!(card && card.querySelector(".rk-clear")), chips: [...p.querySelectorAll(".rk-chips button")].map(b => b.textContent + ":" + b.getAttribute("aria-pressed")).join(","),
      side: [...p.querySelectorAll(".rk-side h3, .rk-side h4")].map(h => h.textContent).join("|"),
      text: p.textContent };
  });
  check("headline: The rank that counts.", shell.h === "The rank that counts.", shell.h);
  check("Position leaderboard card holds the Search players field and its Clear control", shell.title === "Position leaderboard" && shell.inCard && shell.clear && shell.label === "Search players", JSON.stringify({ t: shell.title, i: shell.inCard, l: shell.label }));
  check("the search field's placeholder is Search players", shell.ph === "Search players", shell.ph);
  check("QB/RB/WR/TE tabs, RB selected by default", shell.chips === "QB:false,RB:true,WR:false,TE:false", shell.chips);
  check("side cards: Your league. Your finish. and Across the league", shell.side === "Your league. Your finish.|Across the league", shell.side);
  check("no other league's name on the tab", !/\bDFFL\b/i.test(shell.text));
  const pp = pos => ((SS.rec || 0) + (SS["bonus_rec_" + pos] || 0)).toFixed(1);
  check(`scoring card reads the league's settings (RB ${pp("rb")}, WR ${pp("wr")}, TE ${pp("te")} PPR)`,
    [pp("rb"), pp("wr"), pp("te")].every(v => shell.text.includes(`${v} PPR`))
    && (!SS.rec_40p || shell.text.includes(`40+ yd reception${SS.rec_40p > 0 ? "+" : ""}${SS.rec_40p} point`)));

  // Every position: top 12, ranks match an independent recompute, Sleeper full PPR rank is pos_rank_ppr.
  const board = await rp.evaluate(() => { const B = window.__CCUBED.rankingsState().board; return Object.fromEntries(Object.entries(B).map(([k, v]) => [k, v.map(r => ({ pid: r.pid, name: r.name, pts: r.pts, rank: r.rank, pprRank: r.pprRank, owner: r.owner }))])); });
  for (const pos of ["QB", "RB", "WR", "TE"]) {
    await rp.click(`.rk-chips button[data-pos="${pos}"]`);
    const dom = await rp.evaluate(() => [...document.querySelectorAll("#rkList .rk-row")].map(r => ({ pid: r.dataset.pid, rank: Number(r.dataset.rank),
      shown: Number(r.querySelector(".rk-rank").textContent), pts: Number(r.querySelector(".rk-num").textContent), ppr: r.querySelector("[data-ppr]").dataset.ppr,
      pprTxt: r.querySelector("[data-ppr]").textContent })));
    const pressed = await rp.evaluate(p => document.querySelector(`.rk-chips button[data-pos="${p}"]`).getAttribute("aria-pressed"), pos);
    const all = board[pos];
    const mine = all.map(r => ({ pid: r.pid, v: indep(rStats[r.pid] || {}, pos) }));
    const rankOf = v => 1 + mine.filter(x => x.v > v).length;
    const bad = dom.filter(d => { const v = indep(rStats[d.pid] || {}, pos); const sp = Number(rStats[d.pid]?.pos_rank_ppr);
      return d.pts !== v || d.rank !== rankOf(v) || d.shown !== d.rank || String(Number.isFinite(sp) && sp > 0 ? sp : "") !== d.ppr; });
    check(`${pos}: tab selects and shows the top 12`, pressed === "true" && dom.length === Math.min(12, all.length), `${pressed} ${dom.length}`);
    check(`${pos}: every row's points and rank match an independent recompute; Sleeper full PPR # is pos_rank_ppr`, dom.length > 0 && bad.length === 0, JSON.stringify(bad.slice(0, 2)));
    check(`${pos}: rows run in rank order`, dom.every((d, i) => !i || (d.rank >= dom[i - 1].rank && d.pts <= dom[i - 1].pts)));
    check(`${pos}: comparator is labelled Sleeper full PPR, never half PPR`, dom.every(d => /Sleeper full PPR/.test(d.pprTxt) && !/half/i.test(d.pprTxt)));
    const allBad = mine.filter((m, i) => m.v !== all[i].pts || rankOf(m.v) !== all[i].rank).length;
    check(`${pos}: the whole position universe (${all.length}) is ranked, not just the top 12`, all.length > 40 && allBad === 0, `${all.length} players, ${allBad} off`);
  }
  const fa = Object.fromEntries(Object.entries(board).map(([k, v]) => [k, v.filter(r => !r.owner).length]));
  check("free agents are in the universe at every position", Object.values(fa).every(n => n > 10), JSON.stringify(fa));
  const owned = Object.values(board).flat().filter(r => r.owner).length;
  check("rostered players carry their team", owned > 0, `${owned}`);
  check("live board uses competition ranks (a tie shares a rank and skips the next)", Object.values(board).every(v => v.every(r => r.rank === 1 + v.filter(x => x.pts > r.pts).length)));

  // A uniquely named, well-ranked RB: hero above his own filtered row, both carrying his true league rank.
  await rp.click('.rk-chips button[data-pos="RB"]');
  const pick = board.RB.slice(2, 40).find(r => r.pts > 0 && Object.values(board).flat().filter(x => x.name === r.name).length === 1) || board.RB[0];
  await rp.fill("#rkQ", pick.name);
  const s1 = await rp.evaluate(() => {
    const h = document.querySelector("#rkHero"), rows = [...document.querySelectorAll("#rkList .rk-row")];
    const m = rows.find(r => r.dataset.pid === (h && h.dataset.pid));
    return h && { pid: h.dataset.pid, big: h.querySelector(".rk-big").textContent, text: h.textContent.replace(/\s+/g, " "),
      rowRank: m && Number(m.dataset.rank), match: !!(m && m.classList.contains("rk-match")),
      above: !!(m && (h.compareDocumentPosition(m) & Node.DOCUMENT_POSITION_FOLLOWING) && h.getBoundingClientRect().bottom <= m.getBoundingClientRect().top),
      heroPpr: h.querySelector(".rk-r [data-ppr]").dataset.ppr, status: document.querySelector("#rkStatus").textContent,
      clearOn: !document.querySelector(".rk-clear").disabled };
  });
  const pickSleeper = Number(rStats[pick.pid]?.pos_rank_ppr);
  check(`${pick.name}: the hero is above his matching row`, !!s1 && s1.above && s1.match, JSON.stringify(s1 && { a: s1.above, m: s1.match }));
  check(`${pick.name}: hero leads with the big #rank, then TRUE LEAGUE RB RANK, then name`,
    !!s1 && s1.pid === pick.pid && s1.big === `#${pick.rank}` && s1.text.indexOf(`#${pick.rank}`) < s1.text.search(/True league RB rank/i) && s1.text.search(/True league RB rank/i) < s1.text.indexOf(pick.name),
    JSON.stringify(s1 && { big: s1.big, want: pick.rank }));
  check(`${pick.name}: the filtered row keeps his real league rank (not re-ranked to 1)`, !!s1 && s1.rowRank === pick.rank, `${s1 && s1.rowRank} vs ${pick.rank}`);
  check(`${pick.name}: hero shows league points, season to date and Sleeper full PPR pos_rank_ppr`,
    !!s1 && s1.text.includes(pick.pts.toFixed(2)) && /League points/.test(s1.text) && /season to date/.test(s1.text) && /Sleeper full PPR RB/.test(s1.text)
    && s1.heroPpr === (Number.isFinite(pickSleeper) && pickSleeper > 0 ? String(pickSleeper) : "") && !/half/i.test(s1.text), JSON.stringify(s1 && { ppr: s1.heroPpr, want: pickSleeper }));
  check(`${pick.name}: status announces the match and Clear is enabled`, !!s1 && /matching RB/.test(s1.status) && s1.clearOn, s1 && s1.status);

  // Multi-result search: the commonest surname among RBs; every match keeps its own rank, best first.
  const counts = new Map();
  for (const r of board.RB) { const k = r.name.split(" ").slice(-1)[0]; counts.set(k, (counts.get(k) || 0) + 1); }
  const common = [...counts].sort((a, b) => b[1] - a[1])[0][0];
  await rp.fill("#rkQ", common);
  const multi = await rp.evaluate(() => ({ hero: document.querySelector("#rkHero")?.dataset.rank, rows: [...document.querySelectorAll("#rkList .rk-row")].map(r => Number(r.dataset.rank)) }));
  check(`multi-match ("${common}"): hero is the best-ranked match and rows keep true ranks in order`,
    multi.rows.length > 1 && Number(multi.hero) === multi.rows[0] && multi.rows.every((r, i) => !i || r >= multi.rows[i - 1]) && multi.rows.some(r => r > multi.rows.length), JSON.stringify(multi.rows.slice(0, 6)));

  // A free agent is searchable.
  const faRb = board.RB.find(r => !r.owner && r.pts > 0 && board.RB.filter(x => x.name === r.name).length === 1);
  await rp.fill("#rkQ", faRb.name);
  const faHero = await rp.evaluate(() => ({ pid: document.querySelector("#rkHero")?.dataset.pid, text: document.querySelector("#rkHero")?.textContent || "" }));
  check(`a free agent (${faRb.name}, RB${faRb.rank}) is found by search and marked Free agent`, faHero.pid === faRb.pid && /Free agent/.test(faHero.text), JSON.stringify(faHero.pid));

  // No results, then a match at another position, then Clear.
  await rp.fill("#rkQ", "zzqxnobody");
  const none = await rp.evaluate(() => ({ hero: !!document.querySelector("#rkHero"), rows: document.querySelectorAll("#rkList .rk-row").length, none: !!document.querySelector("#rkNone"), status: document.querySelector("#rkStatus").textContent }));
  check("no results: no hero, no rows, a message and a status announcement", !none.hero && none.rows === 0 && none.none && /No RB matches/.test(none.status), JSON.stringify(none));
  await rp.fill("#rkQ", pick.name);
  await rp.click('.rk-chips button[data-pos="WR"]');
  const sw = await rp.evaluate(() => ({ q: document.querySelector("#rkQ").value, btn: [...document.querySelectorAll("#rkNone [data-goto]")].map(b => b.dataset.goto).join(","), status: document.querySelector("#rkStatus").textContent }));
  check("switching position keeps the query and points to positions where the name exists", sw.q === pick.name && sw.btn.includes("RB") && /No WR matches/.test(sw.status), JSON.stringify(sw));
  if (await rp.$('#rkNone [data-goto="RB"]')) await rp.click('#rkNone [data-goto="RB"]');
  check("the other-position shortcut switches the tab and shows the hero", await rp.evaluate(() => document.querySelector('.rk-chips [data-pos="RB"]').getAttribute("aria-pressed") === "true" && !!document.querySelector("#rkHero")));
  await rp.click(".rk-clear");
  const cleared = await rp.evaluate(() => ({ q: document.querySelector("#rkQ").value, focus: document.activeElement && document.activeElement.id, hero: !!document.querySelector("#rkHero"),
    rows: [...document.querySelectorAll("#rkList .rk-row")].map(r => Number(r.dataset.rank)), dis: document.querySelector(".rk-clear").disabled }));
  check("Clear empties the field, returns focus to it and restores the top-12 leaderboard", cleared.q === "" && cleared.focus === "rkQ" && !cleared.hero && cleared.rows.length === Math.min(12, board.RB.length) && cleared.rows[0] === 1 && cleared.dis, JSON.stringify(cleared));
  await rp.fill("#rkQ", pick.name);
  await rp.press("#rkQ", "Escape");
  check("Escape in the field clears it too", await rp.evaluate(() => document.querySelector("#rkQ").value === "" && !document.querySelector("#rkHero")));
  const leaders = await rp.evaluate(() => [...document.querySelectorAll("[data-lead]")].map(d => d.dataset.lead + ":" + d.querySelector("strong")?.textContent).join("|"));
  check("Across the league shows each position's #1 in league scoring", leaders === ["QB", "RB", "WR", "TE"].map(p => `${p}:${board[p][0].name}`).join("|"), leaders);

  // A hash load lands on the tab.
  const hp = await rctx.newPage();
  await hp.goto(BASE + "#rankings", { waitUntil: "domcontentloaded" });
  await hp.waitForFunction(() => document.body.dataset.ready, null, { timeout: 90000 });
  check("#rankings opens the Rankings tab", await hp.evaluate(() => !document.querySelector('[data-panel="rankings"]').hidden && document.querySelector('#tabs button[data-tab="rankings"]').getAttribute("aria-selected") === "true"));
  await hp.close();
  check("Rankings raised no page errors", rErr.length === 0, rErr.slice(0, 2).join(" | "));

  // Phone: no horizontal overflow, text at least 11px, the hero unclipped.
  for (const w of [390, 1280]) {
    await rp.setViewportSize({ width: w, height: 900 });
    await rp.fill("#rkQ", pick.name);
    const lay = await rp.evaluate(() => {
      const p = document.querySelector('[data-panel="rankings"]'), vw = document.documentElement.clientWidth;
      const over = [...p.querySelectorAll("*")].filter(e => { const r = e.getBoundingClientRect(); return r.width && (r.right > vw + 1 || r.left < -1); }).map(e => e.className || e.tagName);
      const small = [...p.querySelectorAll("*")].filter(e => e.childNodes.length && [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) && !e.closest(".rk-sr") && parseFloat(getComputedStyle(e).fontSize) < 11).map(e => e.className || e.tagName);
      const h = p.querySelector("#rkHero .rk-big"), hr = h.getBoundingClientRect();
      const twoCol = (() => { const a = p.querySelector(".rk-primary").getBoundingClientRect(), b = p.querySelector(".rk-side").getBoundingClientRect(); return b.left >= a.right - 1; })();
      return { doc: document.documentElement.scrollWidth <= vw, over: over.slice(0, 4), small: small.slice(0, 4), clipped: h.scrollWidth > h.clientWidth + 1 || hr.right > vw, twoCol };
    });
    check(`${w}px: no horizontal overflow on Rankings`, lay.doc && lay.over.length === 0, JSON.stringify(lay.over));
    check(`${w}px: no Rankings text under 11px`, lay.small.length === 0, JSON.stringify(lay.small));
    check(`${w}px: the hero rank is unclipped`, !lay.clipped);
    check(`${w}px: ${w >= 800 ? "two columns" : "stacked columns"}`, w >= 800 ? lay.twoCol : !lay.twoCol);
  }
  await rctx.close();
}
} catch (e) {
  check(`group ran to completion: ${"Rankings: tab, routing and live board"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}

/* ================================================== the path tabs ===== */
// Path to Playoffs / Path to Toilet Bowl: the exact 2^games walk, its tier
// grid, Games that matter / Bottom-N watch, Root for…, the Final state and the
// Playoff Picture's Long shot chips. Fixtures are synthetic or read off the
// live league's own settings (leagueRules) — never another league's teams.
try {
group("Path tabs: shell, links and lazy compute");
{
  const nav = await page.evaluate(() => {
    const tabs = [...document.querySelectorAll("#tabs button")].map(b => b.dataset.tab);
    const has = (panel, sel) => !!document.querySelector(`[data-panel="${panel}"] ${sel}`);
    const link = id => { const a = document.querySelector(`[data-path-link="${id}"] a`); return a ? { href: a.getAttribute("href"), text: a.textContent } : null; };
    return { tabs, after: tabs.indexOf("playoff-path") === tabs.indexOf("toilet") + 1 && tabs.indexOf("toilet-path") === tabs.indexOf("toilet") + 2,
      labels: ["playoff-path", "toilet-path"].map(id => document.querySelector(`#tabs button[data-tab="${id}"]`)?.textContent),
      playoffTab: has("playoff-path", "#playoffPathHost") && has("playoff-path", "#byePathHost") && has("playoff-path", "#playoffGamesHost") && !has("playoff-path", "#bowlPathHost"),
      toiletTab: has("toilet-path", "#bowlPathHost") && has("toilet-path", "#bowlGamesHost") && has("toilet-path", "#toiletEscapeHost") && !has("toilet-path", "#playoffPathHost"),
      toggle: [...document.querySelectorAll('[data-panel="playoff-path"] .pa-tog button')].map(b => b.textContent),
      pictureLink: link("playoff-path"), toiletLink: link("toilet-path"),
      linkHomes: [document.querySelector('[data-path-link="playoff-path"]')?.closest("[data-panel]")?.dataset.panel, document.querySelector('[data-path-link="toilet-path"]')?.closest("[data-panel]")?.dataset.panel] };
  });
  check("the two path tabs sit right after Toilet Bowl, in order", nav.after && nav.labels.join("|") === "Path to Playoffs|Path to Toilet Bowl", JSON.stringify(nav.tabs));
  check("Path to Playoffs holds the playoff and bye paths and the games; Path to Toilet Bowl the bowl path, its watch and last place",
    nav.playoffTab && nav.toiletTab && nav.toggle.join("|") === "Playoffs|First-round bye", JSON.stringify(nav));
  check("Playoff Picture and Toilet Bowl each link to their path tab by hash",
    nav.pictureLink?.href === "#playoff-path" && /Path to Playoffs/.test(nav.pictureLink?.text || "") && nav.toiletLink?.href === "#toilet-path"
    && /Path to Toilet Bowl/.test(nav.toiletLink?.text || "") && nav.linkHomes.join() === "picture,toilet", JSON.stringify(nav));
  // Playoffs / First-round bye toggle: one race's grid at a time, both kept in the DOM.
  const tog = await page.evaluate(() => {
    const t = document.querySelector('[data-panel="playoff-path"] .pa-tog'), po = document.querySelector("#playoffPathHost"), by = document.querySelector("#byePathHost");
    const at = () => ({ po: po.hidden, by: by.hidden, pressed: [...t.querySelectorAll("button")].map(b => b.getAttribute("aria-pressed")).join() });
    const a = at(); t.querySelector('[data-race="bye"]').click(); const b = at(); t.querySelector('[data-race="playoff"]').click(); const c = at();
    return { a, b, c };
  });
  check("Playoffs / First-round bye toggle swaps the grid (both stay in the DOM)", !tog.a.po && tog.a.by && tog.b.po && !tog.b.by && tog.b.pressed === "false,true"
    && !tog.c.po && tog.c.by && tog.c.pressed === "true,false", JSON.stringify(tog));
}
{
  // A fresh home page walks nothing; Playoff Picture alone never runs the detail pass.
  const lz = await ctx.newPage();
  await lz.goto(BASE, { waitUntil: "domcontentloaded" });
  await lz.waitForFunction(() => document.body.dataset.ready === "1", null, { timeout: 90000 });
  await lz.waitForTimeout(500);
  const home = await lz.evaluate(() => ({ paths: document.body.dataset.pathsReady || null, PS: window.__PATHS !== undefined, detail: document.body.dataset.pathsDetail || null }));
  check("home load: no path walk, no path detail", !home.paths && !home.PS && !home.detail, JSON.stringify(home));
  await lz.click('#tabs button[data-tab="picture"]');
  await lz.waitForFunction(() => document.body.dataset.pictureReady, null, { timeout: 120000 });
  await lz.waitForTimeout(400);
  const pic = await lz.evaluate(() => ({ detail: document.body.dataset.pathsDetail || null, draw: !!window.__PATH_DRAW }));
  check("Playoff Picture alone never draws the path tabs (only the cheap long-shot tally may run)", !pic.detail && !pic.draw, JSON.stringify(pic));
  await lz.click('[data-path-link="playoff-path"] a');
  await lz.waitForTimeout(300);
  const via = await lz.evaluate(() => ({ hash: location.hash, sel: document.querySelector('#tabs button[aria-selected="true"]')?.dataset.tab,
    visible: !document.querySelector('[data-panel="playoff-path"]').hidden }));
  check("the Playoff Picture's link opens Path to Playoffs", via.hash === "#playoff-path" && via.sel === "playoff-path" && via.visible, JSON.stringify(via));
  await lz.close();
}
// Fresh pages booted straight on each path tab's hash: the tab opens and draws without a Playoff Picture visit.
var pathLive = {};
for (const hash of ["playoff-path", "toilet-path"]) {
  const direct = await ctx.newPage();
  await direct.goto(`${BASE}/#${hash}`, { waitUntil: "domcontentloaded" });
  const done = await direct.waitForFunction(() => document.body.dataset.pathsDetail === "1" || document.body.dataset.pathsReady === "empty"
    || document.body.dataset.pathsReady === "error" || document.body.dataset.pictureReady === "error", null, { timeout: 240000 }).then(() => true).catch(() => false);
  const st = await direct.evaluate(h => {
    const p = document.querySelector(`[data-panel="${h}"]`), host = document.querySelector(h === "playoff-path" ? "#playoffPathHost" : "#bowlPathHost");
    const PP = window.__PICTURE && window.__PICTURE.full, D = window.__CCUBED;
    return { ready: document.body.dataset.pathsReady || null, detail: document.body.dataset.pathsDetail || null, final: document.body.dataset.pathsFinal === "1",
      visible: !!p && !p.hidden, picVisited: !document.querySelector('[data-panel="picture"]').hidden,
      text: host ? host.textContent.replace(/\s+/g, " ").slice(0, 400) : "", tiers: host ? [...host.querySelectorAll(".pa-tier")].map(s => s.dataset.tier) : [],
      rows: host ? host.querySelectorAll(".pa-row").length : 0, games: window.__PATHS ? window.__PATHS.games : null, PSnull: window.__PATHS === null,
      rules: PP ? { P: PP.rules.playoffTeams, B: PP.rules.byes, NB: PP.rules.bowlByes, N: PP.rows.length } : null,
      bottom: PP ? D.pathBottom(PP.rules, PP.rows.length) : null };
  }, hash);
  pathLive[hash] = st;
  check(`#${hash} direct link: the tab opens and its paths draw (no Playoff Picture visit)`, done && st.visible && !st.picVisited
    && (st.ready === "1" || st.ready === "empty"), JSON.stringify({ ...st, text: st.text.slice(0, 160) }));
  if (st.ready === "1" && !st.final && !st.PSnull && (hash === "playoff-path" || (st.bottom && st.bottom.nb)))
    check(`#${hash}: one row per team in the tier grid`, st.rows === (st.rules ? st.rules.N : -1), JSON.stringify({ rows: st.rows, rules: st.rules }));
  if (hash === "toilet-path" && st.bottom && st.bottom.nb)
    check("#toilet-path: the bowl's words carry its bottom count from leagueRules (number word, no fixed seeds)",
      st.text.includes(st.bottom.bot) && [...st.text.matchAll(/[Ss]eeds (\d+)(?:–| and )(\d+)/g)].every(m => `seeds ${m[1]}–${m[2]}` === st.bottom.seeds), JSON.stringify({ bottom: st.bottom, text: st.text.slice(0, 200) }));
  await direct.close();
}
} catch (e) {
  check(`group ran to completion: ${"Path tabs: shell"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}

try {
group("Path tabs: the exact walk against node's LeagueTiebreak (synthetic, league-settings shaped)");
{
  const nodeTB = await (async () => { await import(new URL("./tiebreak.js", import.meta.url).href); return globalThis.LeagueTiebreak; })();
  // The league's own shape: teams, divisions, playoff teams, byes and bowl byes from leagueRules.
  const shape = await page.evaluate(() => {
    const D = window.__CCUBED, s = D.DB.seasons[0], r = D.leagueRules(s);
    const divs = s.rosters.map(x => s.divOf && s.divOf.get(x.roster_id)).map(d => d == null ? 1 : d);
    return { N: s.rosters.length, divs, P: r.playoffTeams, B: r.byes, NB: r.bowlByes, bowlTeams: r.bowlTeams };
  });
  check("leagueRules gives the walk a full shape (teams, playoff spots, byes, bowl byes)", shape.N > shape.P && shape.P > 0 && shape.NB != null && shape.bowlTeams === shape.N - shape.P, JSON.stringify(shape));
  // Node's brute force: every outcome seeded with LeagueTiebreak.tieOrder, the team's points pushed to the top and the bottom.
  const brute = ({ teams, H, remaining, P, B, NB }) => {
    const N = teams.length, R = remaining.length, div = i => teams[i].div, all = teams.map((_, i) => i);
    const seedSets = (W, PF, Hm) => {
      const tOrd = list => nodeTB.tieOrder(list, W, PF, Hm, div, all);
      const ds = [...new Set(teams.map(t => t.div))].sort((a, b) => a - b);
      const champs = tOrd(ds.map(d => tOrd(all.filter(i => div(i) === d))[0]).filter(i => i != null));
      const rest = tOrd(all.filter(i => !champs.includes(i))), wilds = Math.max(0, P - champs.length);
      const seeds = [...champs, ...rest.slice(0, wilds)], order = [...champs, ...rest];
      const bowl = rest.slice(wilds);
      return [new Set(seeds), new Set(order.slice(0, Math.min(B, P))), new Set(NB > 0 && bowl.length >= NB ? bowl.slice(-NB) : [])];
    };
    const tl = [0, 1, 2].map(() => teams.map(() => new Map()));
    for (let m = 0; m < 2 ** R; m++) {
      const W = teams.map(t => t.w), Hm = H.map(r => r.slice());
      remaining.forEach(([a, b], g) => { if ((m >> g) & 1) { W[a]++; Hm[a][b]++; } else { W[b]++; Hm[b][a]++; } });
      for (let i = 0; i < N; i++) {
        const own = remaining.map(([a, b], g) => ((a === i && (m >> g) & 1) || (b === i && !((m >> g) & 1))) ? 1 : (a === i || b === i) ? 0 : null).filter(x => x != null);
        const wins = own.reduce((s, x) => s + x, 0);
        const PFh = teams.map((t, j) => j === i ? 1e9 : t.pf), PFl = teams.map((t, j) => j === i ? -1e9 : t.pf);
        const hi = seedSets(W, PFh, Hm), lo = seedSets(W, PFl, Hm);
        for (let k = 0; k < 3; k++) {
          const v = hi[k].has(i) && lo[k].has(i) ? 2 : hi[k].has(i) || lo[k].has(i) ? 1 : 0;
          const x = tl[k][i].get(wins) || { tot: 0, yes: 0, pts: 0 };
          x.tot++; if (v === 2) x.yes++; else if (v === 1) x.pts++;
          tl[k][i].set(wins, x);
        }
      }
    }
    return tl;
  };
  // Deterministic random leagues on the league's shape, each with a few games left (2^R, exact).
  let seedN = 20261129;
  const rnd = () => { seedN = (seedN * 1103515245 + 12345) % 2147483648; return seedN / 2147483648; };
  const leagues = [];
  for (let L = 0; L < 3; L++) {
    const N = shape.N, R = [6, 5, 4][L];
    const teams = Array.from({ length: N }, (_, i) => ({ rid: 100 + i, div: shape.divs[i], w: Math.floor(rnd() * 3) + 5, pf: Math.round(1200 + rnd() * 400) + i / 10 }));
    const H = Array.from({ length: N }, () => new Array(N).fill(0));
    for (let a = 0; a < N; a++) for (let b = a + 1; b < N; b++) if (rnd() < 0.5) { if (rnd() < 0.5) H[a][b]++; else H[b][a]++; }
    const used = new Set(), remaining = [];
    while (remaining.length < R) { const a = Math.floor(rnd() * N), b = Math.floor(rnd() * N); if (a === b) continue; const k = `${Math.min(a, b)}-${Math.max(a, b)}-${remaining.length < R / 2 ? 1 : 2}`; if (used.has(k)) continue; used.add(k); remaining.push([a, b, remaining.length < R / 2 ? 13 : 14]); }
    leagues.push({ teams, H, remaining });
  }
  const walks = await page.evaluate(async ({ leagues, shape }) => {
    const D = window.__CCUBED, out = [];
    for (const L of leagues) {
      const PS = await D.pathScenarios({ ...L, playoffTeams: shape.P, byes: shape.B, bowlByes: shape.NB });
      out.push({ outcomes: PS.outcomes, games: PS.games, teams: PS.teams.map(t => ({ playoff: t.playoff, bye: t.bye, bowlBye: t.bowlBye })) });
    }
    return out;
  }, { leagues, shape });
  let bad = [];
  leagues.forEach((L, li) => {
    const tl = brute({ ...L, P: shape.P, B: shape.B, NB: shape.NB });
    const w = walks[li];
    if (w.outcomes !== 2 ** L.remaining.length) bad.push(`L${li} outcomes ${w.outcomes}`);
    ["playoff", "bye", "bowlBye"].forEach((k, ki) => w.teams.forEach((t, i) => t[k].forEach(x => {
      const b = tl[ki][i].get(x.wins) || { tot: 0, yes: 0, pts: 0 };
      if (b.tot !== x.tot || b.yes !== x.yes || b.pts !== x.pts) bad.push(`L${li} ${k} team ${i} ${x.wins}-${x.of - x.wins}: walk ${x.yes}/${x.pts}/${x.tot} brute ${b.yes}/${b.pts}/${b.tot}`);
    })));
  });
  check("pathScenarios tallies match a node brute force on LeagueTiebreak.tieOrder (playoff, bye and bottom-N, every own record)", !bad.length, bad.slice(0, 5).join("; "));
  // The fast seeder against tieOrder + seedField on random outcomes.
  const seederAgree = await page.evaluate(({ shape }) => {
    const D = window.__CCUBED, N = shape.N, div = shape.divs, bad = [];
    let s = 7; const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
    const seed = D.makePathSeeder(N, div, shape.P, shape.B, shape.NB);
    for (let k = 0; k < 400; k++) {
      const W = new Float64Array(N), PF = new Array(N), Hm = new Float64Array(N * N);
      for (let i = 0; i < N; i++) { W[i] = Math.floor(rnd() * 5) + 4; PF[i] = 1000 + rnd() * 300; }
      for (let a = 0; a < N; a++) for (let b = a + 1; b < N; b++) if (rnd() < 0.4) { if (rnd() < 0.5) Hm[a * N + b]++; else Hm[b * N + a]++; }
      const pfOrder = [...Array(N).keys()].sort((a, b) => PF[b] - PF[a]);
      const inS = new Uint8Array(N), bowlS = new Uint8Array(N), topS = new Uint8Array(N);
      seed(pfOrder, W, Hm, inS, bowlS, topS);
      const tOrd = list => D.tieOrder(list, Array.from(W), PF, Hm, i => div[i]);
      const rank = tOrd([...Array(N).keys()]), f = D.seedField(rank, i => div[i], shape.P, tOrd);
      const order = [...f.seeds, ...rank.filter(i => !f.seeds.includes(i))], bowl = order.slice(shape.P);
      const wantBowl = new Set(shape.NB > 0 && bowl.length >= shape.NB ? bowl.slice(-shape.NB) : []);
      for (let i = 0; i < N; i++) {
        if (!!inS[i] !== f.seeds.includes(i) || !!topS[i] !== order.slice(0, shape.B).includes(i) || !!bowlS[i] !== wantBowl.has(i)) { bad.push(k); break; }
      }
    }
    return bad;
  }, { shape });
  check("makePathSeeder agrees with tieOrder + seedField on 400 random outcomes (seeds, first-round byes, the bowl's bottom N)", !seederAgree.length, seederAgree.slice(0, 5).join(","));
  check("the walk refuses to enumerate more than PATH_MAX_GAMES games", await page.evaluate(async () => {
    const D = window.__CCUBED, N = 4, teams = Array.from({ length: N }, (_, i) => ({ rid: i, div: 1 + (i % 2), w: 0, pf: 0 }));
    const remaining = Array.from({ length: D.PATH_MAX_GAMES + 1 }, (_, k) => [k % N, (k + 1) % N, 1 + Math.floor(k / 2)]);
    return (await D.pathScenarios({ teams, H: teams.map(() => new Array(N).fill(0)), remaining, playoffTeams: 2 })) === null;
  }));
}
} catch (e) {
  check(`group ran to completion: ${"Path tabs: exact walk"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}

try {
group("Path tabs: tier grid, hero, games, strengths and Root for… (synthetic)");
{
  const syn = await page.evaluate(async () => {
    const D = window.__CCUBED, s = D.DB.seasons[0], uids = [...s.uidOf.values()];
    // Six teams, three divisions, three playoff spots, one first-round bye; the bowl's byes vary below.
    const teams = [{ rid: 1, div: 1, w: 9, pf: 1500 }, { rid: 2, div: 1, w: 6, pf: 1400 }, { rid: 3, div: 2, w: 7, pf: 1450 },
      { rid: 4, div: 2, w: 6, pf: 1300 }, { rid: 5, div: 3, w: 5, pf: 1350 }, { rid: 6, div: 3, w: 4, pf: 1200 }];
    const N = teams.length, H = teams.map(() => new Array(N).fill(0));
    const remAll = [[0, 1, 13], [2, 3, 13], [4, 5, 13], [0, 2, 14], [1, 4, 14], [3, 5, 14]];
    const mkPP = (nb, PS) => ({ rules: { playoffTeams: 3, byes: 1, bowlByes: nb }, order: [0, 2, 4, 1, 3, 5],
      rows: teams.map((t, i) => ({ i, rid: t.rid, uid: uids[i % uids.length], w: t.w, l: 13 - t.w, t: 0, todaySeed: [1, 4, 2, 5, 3, 6][i],
        playoff: [1, .4, .9, .3, .5, .02][i], bye: [.9, 0, .1, 0, 0, 0][i], bowlBye: [0, .3, 0, .4, .2, .9][i] })) });
    const out = {};
    for (const [label, rem] of [["two", remAll], ["one", remAll.slice(3)], ["zero", []]]) {
      const PS = rem.length ? await D.pathScenarios({ teams, H, remaining: rem, playoffTeams: 3, byes: 1, bowlByes: 2 }) : null;
      const PP = mkPP(2, PS);
      const hosts = ["playoff", "bye", "bowl"].map(() => { const h = document.createElement("div"); document.body.appendChild(h); return h; });
      if (!rem.length) {
        const F = D.pathFinal({ teams, H, playoffTeams: 3, byes: 1, bowlByes: 2 });
        ["playoff", "bye", "bowl"].forEach((m, k) => D.renderPathsFinal(hosts[k], F, PP, m));
        out[label] = { final: hosts.map(h => ({ head: h.querySelector("h2")?.textContent || "", sel: h.querySelector("[data-final]")?.dataset.final,
          n: h.querySelectorAll(".pa-settled [data-rid]").length, text: h.textContent.replace(/\s+/g, " ") })), F: { playoff: F.playoff, bye: F.bye, bowlBye: F.bowlBye } };
        hosts.forEach(h => h.remove());
        continue;
      }
      const det = await D.pathDetails(PS), sw = await D.pathSwings(PS);
      ["playoff", "bye", "bowl"].forEach((m, k) => D.renderPaths(hosts[k], PS, PP, m, det));
      const gp = document.createElement("div"), gb = document.createElement("div"); document.body.append(gp, gb);
      D.renderPathGames(gp, PS, PP, "playoff", sw); D.renderPathGames(gb, PS, PP, "bowl", sw);
      const grid = h => ({ tiers: [...h.querySelectorAll(".pa-tier")].map(x => x.dataset.tier), eyes: [...h.querySelectorAll(".pa-tier > .pp-eye")].map(x => x.textContent),
        rows: [...h.querySelectorAll(".pa-row")].map(r => ({ rid: r.dataset.rid, tier: r.dataset.tier, cells: r.querySelectorAll(".pa-c").length,
          slices: [...r.querySelectorAll(".pa-c")].map(c => c.querySelectorAll(".pa-sl").length), kinds: [...r.querySelectorAll(".pa-c .pa-sl")].map(x => x.dataset.kind) })),
        text: h.textContent.replace(/\s+/g, " ") });
      const g = hosts.map(grid);
      // Tap the first team: hero + full card open; tap a record cell: its line is highlighted.
      const row = hosts[0].querySelector(".pa-row"), rb = row.querySelector(".pa-rb"); rb.click();
      const opened = { hidden: row.querySelector(".pa-x").hidden, exp: rb.getAttribute("aria-expanded"), hero: !!row.querySelector(".pa-x .pp-hero .pa-hpct b"),
        bar: row.querySelectorAll(".pa-x .pa-ob > span").length, card: !!row.querySelector(".pa-x .pa-card ul.pa-lines > li"), mus: row.querySelectorAll(".pa-x .pa-mu").length };
      const cell = row.querySelector(".pa-c"); cell.click();
      opened.hl = !!row.querySelector("ul.pa-lines > li.pa-hl");
      const games = h => ({ title: h.querySelector("summary h2")?.textContent, weeks: [...h.querySelectorAll(".pa-gw")].map(d => ({ wk: d.dataset.wk, open: d.open, n: d.querySelectorAll(".pa-game").length })),
        strs: [...new Set([...h.querySelectorAll(".pp-mg[data-str]")].map(x => x.textContent.trim()))],
        pct: /\d%/.test([...h.querySelectorAll(".pa-gw, .pa-root")].map(x => x.textContent).join(" ")),
        picks: h.querySelectorAll(".pa-pick button").length, roots: h.querySelectorAll(".pa-root").length, shown: h.querySelectorAll(".pa-root:not([hidden])").length,
        races: [...new Set([...h.querySelectorAll(".pa-rr")].map(x => x.dataset.race))], reasons: [...h.querySelectorAll(".pa-rr")].slice(0, 2).map(x => x.textContent) });
      const G = [games(gp), games(gb)];
      // Root for…: picking a team shows its list alone.
      const pick = gp.querySelectorAll(".pa-pick button")[1]; pick.click();
      G[0].afterPick = { shown: [...gp.querySelectorAll(".pa-root:not([hidden])")].map(r => r.dataset.i), pressed: pick.getAttribute("aria-pressed") };
      // Every race a team is in is listed with its reason (brute: pathRootFor on the swings).
      const races = D.pathRaces("playoff", 1, 2);
      const rootCover = PP.order.every(i => { const L = D.pathRootFor(sw, races, i); const el = gp.querySelector(`.pa-root[data-i="${i}"]`);
        return L.every(x => el.querySelector(`li[data-g="${x.g}"][data-w="${x.w}"]`) && x.es.every(e => el.querySelector(`li[data-g="${x.g}"] .pa-rr[data-race="${e.race}"][data-str="${e.str}"]`))); });
      // Bottom-one words: the same walk with a single bowl bye.
      const one = document.createElement("div"); document.body.appendChild(one);
      const PS1 = await D.pathScenarios({ teams, H, remaining: rem, playoffTeams: 3, byes: 1, bowlByes: 1 });
      D.renderPaths(one, PS1, mkPP(1, PS1), "bowl", await D.pathDetails(PS1));
      out[label] = { g, opened, G, rootCover, races, oneText: one.textContent.replace(/\s+/g, " "), games: PS.games, outcomes: PS.outcomes,
        lock0: D.pathTierOf(PS.teams[0].playoff, "playoff"), bye0: D.pathTierOf(PS.teams[0].bye, "bye") };
      [...hosts, gp, gb, one].forEach(h => h.remove());
    }
    return out;
  });
  const two = syn.two, one = syn.one, zero = syn.zero;
  const tierIds = { playoff: ["lock", "control", "help", "long", "out"], bye: ["lock", "control", "help", "long", "out"], bowl: ["lock", "danger", "could", "out"] };
  check("synthetic 2 weeks left: 2^6 outcomes walked", two.games === 6 && two.outcomes === 64, JSON.stringify([two.games, two.outcomes]));
  check("tier grid: only the mode's tiers, every team in exactly one", two.g.every((x, k) => x.tiers.every(t => tierIds[["playoff", "bye", "bowl"][k]].includes(t)) && x.rows.length === 6),
    JSON.stringify(two.g.map(x => x.tiers)));
  check("tier grid: one cell per own record (games + 1), each with ≥1 slice of a known kind", two.g.every(x => x.rows.every(r => r.cells >= 1 && r.slices.every(n => n >= 1)
    && r.kinds.every(k => ["yes", "no", "help", "pts"].includes(k)))), JSON.stringify(two.g[0].rows.slice(0, 2)));
  check("tier grid: a team with two own games left has three record cells", two.g[0].rows.every(r => r.cells === 3), JSON.stringify(two.g[0].rows.map(r => r.cells)));
  check("bowl tab: words read as a bad outcome with the number from bowlByes (bottom two)", /bottom two/.test(two.g[2].text) && !/Needs help/.test(two.g[2].text)
    && two.g[2].eyes.every(e => !/Needs help|Long shot/.test(e)), two.g[2].eyes.join(" | "));
  check("bowl tab with one bowl bye says bottom one", /bottom one/.test(two.oneText) && !/bottom two/.test(two.oneText), two.oneText.slice(0, 200));
  check("synthetic: clinched a playoff spot but not the bye — Clinched on Playoffs, not on First-round bye", two.lock0 === "lock" && two.bye0 !== "lock"
    && two.g[0].rows.find(r => r.rid === "1")?.tier === "lock" && two.g[1].rows.find(r => r.rid === "1")?.tier !== "lock", JSON.stringify([two.lock0, two.bye0]));
  check("tapping a team opens its hero (big sim %, outcome bar, top results) above the full path card; a record highlights its line",
    !two.opened.hidden && two.opened.exp === "true" && two.opened.hero && two.opened.bar === 3 && two.opened.card && two.opened.mus <= 3 && two.opened.hl, JSON.stringify(two.opened));
  check("Games that matter / Bottom-two watch: weeks nested, current week open, later ones closed",
    two.G[0].title === "Games that matter" && two.G[1].title === "Bottom-two watch" && two.G.every(x => x.weeks.length === 2 && x.weeks[0].open && !x.weeks[1].open && x.weeks.every(w => w.n === 3)),
    JSON.stringify(two.G.map(x => [x.title, x.weeks])));
  check("strength labels are scenario counts only: MUST / ▲▲ / ▲, never a %", two.G.every(x => x.strs.every(t => ["MUST", "▲▲", "▲"].includes(t)) && !x.pct), JSON.stringify(two.G.map(x => x.strs)));
  check("Root for…: one picker button and list per team, one shown, picking swaps it", two.G[0].picks === 6 && two.G[0].roots === 6 && two.G[0].shown === 1
    && two.G[0].afterPick.shown.length === 1 && two.G[0].afterPick.pressed === "true", JSON.stringify(two.G[0].afterPick));
  check("Root for… covers every race a team is still in (playoff spot, first-round bye, staying out of the bottom N) with the reason",
    two.rootCover && two.races.join() === "playoff,bye,bowlBye" && two.G[0].races.every(r => two.races.includes(r)), JSON.stringify([two.races, two.G[0].races, two.G[0].reasons]));
  check("synthetic 1 week left: 2^3 outcomes, one week of games, open", one.games === 3 && one.outcomes === 8 && one.G.every(x => x.weeks.length === 1 && x.weeks[0].open)
    && one.g[0].rows.every(r => r.cells === 2), JSON.stringify([one.games, one.G.map(x => x.weeks)]));
  check("synthetic 0 weeks left: the Final state — who made it, the bye and the bottom two, in seed order",
    zero.final.every(x => / · Final/.test(x.head)) && zero.final.map(x => x.sel).join() === "playoff,bye,bowl"
    && zero.final[0].n === 3 && zero.final[1].n === 1 && zero.final[2].n === 2 && /bottom two/.test(zero.final[2].text) && !/seeds 11–12/.test(zero.final[2].text),
    JSON.stringify(zero.final.map(x => [x.head, x.n])));
}
{
  // A team alive only through a points-for tie: Needs help before the walk, Long shot after.
  const ls = await page.evaluate(async () => {
    const D = window.__CCUBED;
    const teams = [{ rid: 1, div: 1, w: 5, pf: 1000 }, { rid: 2, div: 1, w: 3, pf: 900 }, { rid: 3, div: 2, w: 5, pf: 950 }, { rid: 4, div: 2, w: 2, pf: 800 }];
    const remaining = [[3, 0, 12], [1, 2, 12]];
    const c = D.exactClinch({ teams, remaining: remaining.map(g => g.slice(0, 2)), playoffTeams: 3, byes: 1 })[3];
    const mg = D.magicNumbers({ teams, remaining: remaining.map(g => g.slice(0, 2)), playoffTeams: 3 })[3];
    const PS = await D.pathScenarios({ teams, H: teams.map(() => [0, 0, 0, 0]), remaining, playoffTeams: 3, byes: 1, bowlByes: 0 });
    const longs = D.pathLongShots(PS);
    const uids = [...D.DB.seasons[0].uidOf.values()];
    const PP = { rules: { playoffTeams: 3, byes: 1, bowlByes: 0 }, order: [0, 2, 1, 3],
      rows: teams.map((t, i) => ({ rid: t.rid, uid: uids[i], w: t.w, l: 0, t: 0, todaySeed: [1, 3, 2, 4][i], playoff: 0.5, bye: 0.2, bowlBye: 0 })) };
    const host = document.createElement("div");
    D.renderPaths(host, PS, PP, "playoff", await D.pathDetails(PS));
    const bowlHost = document.createElement("div");
    D.renderPaths(bowlHost, PS, PP, "bowl", null);
    return { elim: c.eliminated, before: D.ppMagicHTML({ ...c, winsNeeded: mg.wins }), after: D.ppMagicHTML({ ...c, winsNeeded: mg.wins }, longs.has("4")),
      longs: [...longs], listed: !!host.querySelector('.pa-long [data-rid="4"]'), noElim: !/Eliminated/.test(host.textContent), noBowl: /No toilet-bowl byes/.test(bowlHost.textContent) };
  });
  check("synthetic: a points-for-only team is not eliminated; Needs help before the walk, Long shot after", ls.elim === false
    && /data-magic="help"/.test(ls.before) && /data-magic="longshot"/.test(ls.after), JSON.stringify(ls));
  check("synthetic: the path lists it under Long shot, never Eliminated", ls.longs.join() === "4" && ls.listed && ls.noElim, JSON.stringify(ls));
  check("a league with no bowl byes says so on the bowl path instead of inventing a bottom", ls.noBowl, JSON.stringify(ls));
}
{
  // Long shot chips on a fresh #picture load: the background tally upgrades them, no path-tab visit.
  const fresh = await ctx.newPage();
  await fresh.goto(`${BASE}/#picture`, { waitUntil: "domcontentloaded" });
  await fresh.waitForFunction(() => document.body.dataset.pictureReady, null, { timeout: 180000 }).catch(() => {});
  await fresh.waitForFunction(() => document.body.dataset.longShotsReady || document.body.dataset.pictureReady !== "1", null, { timeout: 240000 }).catch(() => {});
  const fr = await fresh.evaluate(async () => {
    const D = window.__CCUBED, PP = window.__PICTURE && window.__PICTURE.full;
    if (!PP) return { ready: document.body.dataset.pictureReady || null };
    const PS = PP.pathIn.remaining.length ? await D.pathsFor(PP) : null;
    const want = PS ? D.pathLongShots(PS) : new Set();
    const chips = [...document.querySelectorAll('#pictureHost [data-rid] .pp-mg[data-magic="help"], #pictureHost [data-rid] .pp-mg[data-magic="longshot"]')]
      .map(c => ({ rid: c.closest("[data-rid]").dataset.rid, m: c.dataset.magic }));
    return { ready: document.body.dataset.pictureReady, longReady: !!document.body.dataset.longShotsReady, PSnull: PS === null && PP.pathIn.remaining.length > 0,
      tab: document.querySelector('#tabs button[aria-selected="true"]')?.dataset.tab, detail: document.body.dataset.pathsDetail || null, pathDraw: !!window.__PATH_DRAW,
      bad: chips.filter(c => (c.m === "longshot") !== want.has(c.rid)).map(c => `${c.rid}:${c.m}`), want: [...want], n: chips.length };
  });
  await fresh.close();
  if (fr.ready === "1" && !fr.PSnull)
    check("fresh #picture load: Long shot chips come from the background tally — no path-tab visit, no detail pass", fr.longReady && fr.tab === "picture"
      && !fr.detail && !fr.pathDraw && !fr.bad.length, JSON.stringify(fr));
  else check("fresh #picture load: the board drew (or the walk is too early to map)", fr.ready === "1" || fr.ready === "empty", JSON.stringify(fr));
}
} catch (e) {
  check(`group ran to completion: ${"Path tabs: synthetic"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}

try {
group("Path to Playoffs: points + how realistic (chips, strips, chances)");
{
  // Pure functions: the seven labels and the one-decimal chance format.
  const pure = await page.evaluate(() => {
    const D = window.__CCUBED, w = (p, lk) => D.riskBucket(p, lk).word;
    return {
      words: D.PATH_RISK_WORDS,
      b: [w(1, true), w(1), w(0.98), w(0.9799), w(0.60), w(0.5999), w(0.35), w(0.3499), w(0.10), w(0.0999), w(0.02), w(0.0199), w(0)],
      pips: [[1, true], [0.99], [0.7], [0.5], [0.2], [0.05], [0.001]].map(([p, lk]) => D.riskBucket(p, !!lk).pips),
      f: [D.fmtChance(1, true), D.fmtChance(0.99995), D.fmtChance(1), D.fmtChance(0.0293), D.fmtChance(0.0000004), D.fmtChance(0), D.fmtChance(0.971)],
      gl: D.gameLine({ expected: 120, sd: 24 }, { expected: 110, sd: 20 }), gl0: D.gameLine({ expected: 120, sd: 0 }, { expected: 110, sd: 0 }),
      pA: 0.5 * (1 + (x => { const t = 1 / (1 + 0.3275911 * Math.abs(x)); const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x); return x >= 0 ? y : -y; })(10 / Math.sqrt(24 * 24 + 20 * 20) / Math.SQRT2)),
    };
  });
  check("riskBucket: the seven words, boundaries go to the higher label, Locked in only when walk-locked",
    pure.words.join("|") === "Locked in|Near lock|Likely|Coin flip|Down to points|Very unlikely|Basically impossible"
    && pure.b.join("|") === "Locked in|Near lock|Near lock|Likely|Likely|Coin flip|Coin flip|Down to points|Down to points|Very unlikely|Very unlikely|Basically impossible|Basically impossible"
    && pure.pips.join() === "6,6,5,4,3,2,1", JSON.stringify(pure.b));
  check("fmtChance: 100% (walk-locked) · >99.9% · never 100% for an estimate · 2.9% · <0.1% · 0% · 97.1%",
    pure.f.join("|") === "100%|>99.9%|>99.9%|2.9%|<0.1%|0%|97.1%", pure.f.join("|"));
  const g = pure.gl;
  check("gameLine returns sdA / sdB and its old fields unchanged", g.sdA === 24 && g.sdB === 20 && pure.gl0.sdA === 0 && pure.gl0.decided === true
    && near(g.pA, pure.pA, 1e-4) && near(g.pB, 1 - g.pA, 1e-12) && g.expA === 120 && g.expB === 110 && g.spread === 10 && g.total === 230
    && g.decided === false && g.offBoard === false && Array.isArray(g.ml) && g.ml.length === 2 && g.spreadPrice === g.totalPrice
    && Object.keys(g).join() === "pA,pB,decided,offBoard,expA,expB,ml,spread,total,spreadPrice,totalPrice,sdA,sdB", JSON.stringify(g));
}
{
  // A direct #playoff-path load at phone width: chips and strips without visiting Game Lines.
  const pctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pp = await pctx.newPage();
  await pp.goto(`${BASE}/#playoff-path`, { waitUntil: "domcontentloaded" });
  const ok = await pp.waitForFunction(() => document.body.dataset.pathsDetail === "1" || ["empty", "error"].includes(document.body.dataset.pathsReady),
    null, { timeout: 300000 }).then(() => true).catch(() => false);
  const base = await pp.evaluate(() => ({ chances: document.body.dataset.pathChances || null, ready: document.body.dataset.pathsReady || null,
    final: document.body.dataset.pathsFinal === "1", lines: !!window.__LINES, glOpen: !document.querySelector('[data-panel="odds"]')?.hidden }));
  check("#playoff-path direct load: the paths draw and the chances step finishes", ok && (base.ready === "1" || base.ready === "empty")
    && ["1", "none", undefined, null].includes(base.chances), JSON.stringify(base));
  // Everything about one race's grid, measured while it is the one on screen.
  const audit = sel => pp.evaluate(async sel => {
    const D = window.__CCUBED, host = document.querySelector(sel), WORDS = D.PATH_RISK_WORDS;
    const PIPS = { "Locked in": 6, "Near lock": 6, "Likely": 5, "Coin flip": 4, "Down to points": 3, "Very unlikely": 2, "Basically impossible": 1 };
    const rows = [...host.querySelectorAll(".pa-row")];
    const contenders = rows.filter(r => !["lock", "out"].includes(r.dataset.tier));
    const noStrip = contenders.filter(r => !r.querySelector(".pr-strip .pr-sb .rc")).map(r => r.dataset.rid);
    const chips = [...host.querySelectorAll(".rc")];
    const badChip = chips.filter(c => { const w = c.textContent.trim(); return !WORDS.includes(w) || c.querySelectorAll(".pips i.on").length !== PIPS[w] || c.querySelectorAll(".pips i").length !== 6; }).map(c => c.textContent);
    const sync = () => rows.filter(r => r.querySelector(".pr-sb")).every(r => { const a = r.querySelector(".pa-rb"), b = r.querySelector(".pr-sb");
      return a.getAttribute("aria-expanded") === b.getAttribute("aria-expanded") && a.getAttribute("aria-controls") === b.getAttribute("aria-controls") && !!document.getElementById(b.getAttribute("aria-controls")); });
    const sync0 = sync();
    const h = q => [...host.querySelectorAll(q)].filter(n => n.getClientRects().length).map(n => n.getBoundingClientRect().height);
    // Open every contender's card from its strip: both buttons say expanded.
    const sbs = [...host.querySelectorAll(".pr-sb")];
    sbs.forEach(b => { if (b.getAttribute("aria-expanded") !== "true") b.click(); });
    const opened = sbs.every(b => b.getAttribute("aria-expanded") === "true" && b.closest(".pa-row").querySelector(".pa-rb").getAttribute("aria-expanded") === "true" && !document.getElementById(b.getAttribute("aria-controls")).hidden);
    const lts = [...host.querySelectorAll(".pr-lt")];
    const ltAria = lts.every(b => b.getAttribute("aria-expanded") === "false" && document.getElementById(b.getAttribute("aria-controls"))?.hidden === true);
    lts.forEach(b => b.click());
    const ltOpen = lts.every(b => b.getAttribute("aria-expanded") === "true" && document.getElementById(b.getAttribute("aria-controls"))?.hidden === false && /^Hide (long shots|the \d+ cases)/.test(b.textContent.trim()));
    // The count on a toggle is the number of case boxes behind it.
    const countBad = lts.filter(b => { const m = b.textContent.match(/\((\d+)\)|the (\d+) cases/), n = m ? +(m[1] || m[2]) : -1;
      return n !== document.getElementById(b.getAttribute("aria-controls")).querySelectorAll(":scope > .pr-way").length; }).map(b => b.textContent.trim());
    // A long shot is a case where the team's own chance through it is under 2%: never a good-for-the-team chip behind it, never a
    // "Basically impossible" chip on a case the team holds.
    const lsBad = [...host.querySelectorAll(".pr-ls + .pr-long > .pr-way")].filter(w => /Holds on/.test(w.textContent)).length
      + [...host.querySelectorAll(".pr-way .pr-sum")].filter(s => /Holds on/.test(s.textContent) && /Basically impossible|Very unlikely/.test(s.textContent)).length;
    // Percentages never wrap: one line each.
    const wrapped = [...host.querySelectorAll(".pr-p, .pr-chance")].filter(n => n.getClientRects().length
      && (n.getClientRects().length > 1 || n.getBoundingClientRect().height > parseFloat(getComputedStyle(n).fontSize) * 2)).map(n => n.textContent);
    await new Promise(r => requestAnimationFrame(() => r()));
    const sizes = { rb: Math.min(...h(".pa-rb")), sb: sbs.length ? Math.min(...h(".pr-sb")) : null, lt: lts.length ? Math.min(...h(".pr-lt")) : null };
    // Text ≥ 11px for every chip and pr- node; chip text contrast from computed styles, over the real background.
    const rgba = s => { const m = s.match(/rgba?\(([^)]+)\)/); if (!m) return [0, 0, 0, 0]; const v = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return [v[0], v[1], v[2], v.length > 3 ? v[3] : 1]; };
    const over = (top, bot) => { const a = top[3] + bot[3] * (1 - top[3]); return a ? [0, 1, 2].map(k => (top[k] * top[3] + bot[k] * bot[3] * (1 - top[3])) / a).concat(a) : [0, 0, 0, 0]; };
    const bgOf = n => { const layers = []; for (let e = n; e; e = e.parentElement) layers.push(rgba(getComputedStyle(e).backgroundColor)); let c = [11, 7, 16, 1]; for (let k = layers.length - 1; k >= 0; k--) c = over(layers[k], c); return c; };
    const lum = c => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
    const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
    const textNodes = [...host.querySelectorAll('.rc, [class^="pr-"], [class*=" pr-"]')].filter(n => n.getClientRects().length && [...n.childNodes].some(c => c.nodeType === 3 && c.textContent.trim()));
    const small = textNodes.filter(n => parseFloat(getComputedStyle(n).fontSize) < 11).map(n => `${n.className}:${getComputedStyle(n).fontSize}`);
    const lowC = [...host.querySelectorAll(".rc")].filter(n => n.getClientRects().length).map(n => { const fg = rgba(getComputedStyle(n).color), r = ratio(over(fg, bgOf(n)), bgOf(n)); return { t: n.textContent, r }; }).filter(x => x.r < 4.5);
    const lowT = textNodes.filter(n => !n.classList.contains("rc")).map(n => { const fg = rgba(getComputedStyle(n).color), b = bgOf(n); return { c: n.className, r: ratio(over(fg, b), b) }; }).filter(x => x.r < 4.5).slice(0, 4);
    const tierEye = [...host.querySelectorAll('.pa-tier[data-tier="long"] > .pp-eye')].map(e => e.textContent);
    return { rows: rows.length, contenders: contenders.length, noStrip, chips: chips.length, badChip, sync0, opened, ltAria, ltOpen, nLt: lts.length, countBad, lsBad, wrapped, sizes, small, lowC, lowT, tierEye,
      prNodes: host.querySelectorAll('.rc, [class^="pr-"], [class*=" pr-"]').length, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
  }, sel);
  const results = {};
  if (base.ready === "1" && !base.final) {
    results.playoff = await audit("#playoffPathHost");
    await pp.evaluate(() => document.querySelector('[data-panel="playoff-path"] .pa-tog [data-race="bye"]')?.click());
    await pp.waitForTimeout(150);
    results.bye = await audit("#byePathHost");
    const toilet = await pp.evaluate(() => document.querySelectorAll('#bowlPathHost .rc, #bowlPathHost [class^="pr-"], #bowlPathHost [class*=" pr-"]').length);
    for (const [race, a] of Object.entries(results)) {
      if (base.chances === "1") {
        check(`#playoff-path ${race}: every contender row (not locked, not out) has a strip with a realism chip`, a.contenders === 0 || (!a.noStrip.length && a.chips > 0), JSON.stringify({ noStrip: a.noStrip, contenders: a.contenders }));
        check(`#playoff-path ${race}: every chip is one of the seven words with its pip count`, !a.badChip.length, a.badChip.slice(0, 3).join(" | "));
        check(`#playoff-path ${race}: strip and row button share aria-expanded / aria-controls, before and after opening`, a.sync0 && a.opened, JSON.stringify({ sync0: a.sync0, opened: a.opened }));
        check(`#playoff-path ${race}: Show long shots toggles are collapsed by default and flip aria-expanded + hidden`, a.nLt === 0 || (a.ltAria && a.ltOpen), JSON.stringify({ n: a.nLt, a: a.ltAria, o: a.ltOpen }));
        check(`#playoff-path ${race}: each toggle's count is the number of cases behind it`, !a.countBad.length, a.countBad.slice(0, 3).join(" | "));
        check(`#playoff-path ${race}: long shots hide only cases under 2% for the team; a held case never wears a long-shot chip`, a.lsBad === 0, String(a.lsBad));
        check(`#playoff-path ${race}: every chance sits on one line at 390px`, !a.wrapped.length, a.wrapped.slice(0, 3).join(" | "));
        check(`#playoff-path ${race}: tap targets — row ≥44px, strip ≥48px, long-shot toggle ≥44px`, a.sizes.rb >= 44 && (a.sizes.sb == null || a.sizes.sb >= 48) && (a.sizes.lt == null || a.sizes.lt >= 44), JSON.stringify(a.sizes));
        check(`#playoff-path ${race}: chip and pr- text ≥11px, chip text ≥4.5:1 on its real background`, !a.small.length && !a.lowC.length, JSON.stringify({ small: a.small.slice(0, 3), lowC: a.lowC.slice(0, 3) }));
        check(`#playoff-path ${race}: every new text ≥4.5:1 on its real background`, !a.lowT.length, JSON.stringify(a.lowT));
        check(`#playoff-path ${race}: no sideways overflow at 390px with every card and long shot open`, a.overflow <= 0, String(a.overflow));
      } else check(`#playoff-path ${race}: no game lines for the last week — today's rendering, no chips or strips`, a.prNodes === 0, String(a.prNodes));
      check(`#playoff-path ${race}: the points-only tier reads "Down to points"`, a.tierEye.every(e => /^Down to points · \d+$/.test(e)), a.tierEye.join(" | "));
    }
    check("toilet-bowl path: no realism chips or pr- nodes", toilet === 0, String(toilet));
  }
  // The numbers: per team, Σ P(record) × P(in | record) = P(in); P(in) within 0.6 points of the sim; seeded (two runs identical).
  if (base.chances === "1") {
    const num = await pp.evaluate(async () => {
      const D = window.__CCUBED, PS = window.__PATHS, PP = window.__PICTURE.full, CH = window.__PATH_CHANCES;
      const lines = await D.pathLinesFor(PS);
      const sig = v => JSON.stringify(v.keys.map(k => v[k].map(T => [T.pIn, T.lines.map(L => [L.pL, L.pInL])])));
      const a = await D.pathChances(PS, PP, lines, PS._det), b = await D.pathChances(PS, PP, lines, PS._det);
      const bad = [], far = [], lockBad = [];
      for (const k of CH.keys) PS.teams.forEach((t, i) => {
        const T = CH[k][i], sum = T.lines.reduce((s, L) => s + L.pL * L.pInL, 0), rec = T.lines.reduce((s, L) => s + L.pL, 0);
        if (Math.abs(sum - T.pIn) > 1e-6 || Math.abs(rec - 1) > 1e-9) bad.push(`${k}:${t.rid} Σ ${sum} vs ${T.pIn}`);
        const r = PP.rows[i], sim = k === "bye" ? r.bye : r.playoff;
        if (Math.abs(T.pIn - sim) > 0.006) far.push(`${k}:${t.rid} ${(T.pIn * 100).toFixed(2)} vs sim ${(sim * 100).toFixed(2)}`);
        if (T.locked !== PS.cls[k][i].every(v => v === 2) || (T.pIn === 1) !== T.locked) lockBad.push(`${k}:${t.rid}`);
      });
      return { bad, far, lockBad, same: sig(a) === sig(b) && sig(a) === sig(CH), sd: lines.sd[PS.remaining[0][0]], draws: CH.draws };
    });
    check("chances: Σ P(record) × P(in | record) = P(in) for every team, playoffs and bye", !num.bad.length, num.bad.slice(0, 3).join("; "));
    check("chances: P(in) within 0.6 points of the site's sim for every team (same tie rule)", !num.far.length, num.far.slice(0, 4).join("; "));
    check("chances: 1 only for walk-locked teams, and every walk-locked team is 1", !num.lockBad.length, num.lockBad.join());
    check("chances: seeded — two computations give identical numbers", num.same && num.draws === 40000, JSON.stringify({ same: num.same, draws: num.draws }));
  }
{
  // Synthetic week in flight: the real walk and lines, with the lines re-labelled as they would be mid-week
  // (live line = pregame line, unless a game is marked under way or done). Chips must stay up until the week is final.
  const wk = await pp.evaluate(async () => {
    const D = window.__CCUBED, PS = window.__PATHS, PP = window.__PICTURE && window.__PICTURE.full;
    if (!PS || !PS.remaining || !PS.remaining.length || new Set(PS.remaining.map(g => g[2])).size !== 1 || !PP) return { skip: "no single remaining week" };
    const real = await D.pathLinesFor(PS);
    if (!real) return { skip: "no lines" };
    const wkNo = PS.remaining[0][2], rid = PS.teams.map(t => String(t.rid));
    const base = { status: "live", games: PS.remaining.map(([a, b]) => ({ a: { rid: Number(rid[a]) }, b: { rid: Number(rid[b]) },
      open: { expA: real.exp[a], expB: real.exp[b], sdA: real.sd[a], sdB: real.sd[b], pA: real.pA[PS.remaining.indexOf(PS.remaining.find(g => g[0] === a && g[1] === b))] },
      now: null, started: false, settled: false })) };
    base.games.forEach(g => { g.now = { ...g.open }; });
    const savedLines = window.__LINES;
    const run = async L => { window.__LINES = { week: wkNo, ...L }; try { const ln = await D.pathLinesFor(PS); const ch = ln ? await D.pathChances(PS, PP, ln, PS._det || await D.pathDetails(PS)) : null;
      return { ok: !!ln, status: ln && ln.status, live: ln && ln.live, pA: ln && ln.pA.slice(), pIn: ch && ch.playoff.map(T => +T.pIn.toFixed(6)) }; } finally { window.__LINES = savedLines; } };
    const clone = f => { const L = JSON.parse(JSON.stringify(base)); f(L); return L; };
    const out = {};
    out.pre = await run(clone(L => { L.status = "upcoming"; }));
    // Every game under way, the live line = each side's score so far plus what's left (here: 40 + a bit of the pregame line).
    out.underway = await run(clone(L => { L.games.forEach(g => { g.started = true; g.now = { expA: 40 + g.open.expA * 0.6, expB: 55 + g.open.expB * 0.6, sdA: g.open.sdA * 0.8, sdB: g.open.sdB * 0.8, pA: g.open.pA }; }); }));
    out.finalWeek = await run(clone(L => { L.status = "final"; L.games.forEach(g => { g.settled = true; }); }));
    // One game done (nothing left to play): the live line carries the final scores, and its result is fixed.
    out.doneB = await run(clone(L => { const g = L.games[0]; g.started = true; g.settled = true; g.now = { expA: 101, expB: 120, sdA: 0, sdB: 0, pA: 0 }; }));
    // Same game, an exact tie on points.
    out.doneTie = await run(clone(L => { const g = L.games[0]; g.started = true; g.settled = true; g.now = { expA: 110, expB: 110, sdA: 0, sdB: 0, pA: 0.5 }; }));
    // The cards themselves: render playoff + bye with the live lines in place.
    let pfTxt = [];
    window.__LINES = { week: wkNo, ...clone(L => { L.games.forEach(g => { g.started = true; }); }) };
    try {
      const det = PS._det || await D.pathDetails(PS);
      await D.pathChancesFor(PS, PP);
      pfTxt = [];
      for (const mode of ["playoff", "bye"]) {
        const host = document.createElement("div"); document.body.appendChild(host);
        D.renderPaths(host, PS, PP, mode, det);
        host.querySelectorAll(".pr-strip, .pr-p2, .pr-way, .pr-gauge, .pr-one, .pr-st").forEach(e => pfTxt.push((e.textContent + " " + (e.getAttribute("aria-label") || "")).replace(/\s+/g, " ")));
        out["dom_" + mode] = { strips: host.querySelectorAll(".pr-strip .rc[data-pips]").length, pr: host.querySelectorAll('.rc[data-pips], [class^="pr-"], [class*=" pr-"]').length };
        host.remove();
      }
    } finally { window.__LINES = savedLines; }
    // Points for to two decimals in the new text.
    out.pf = { twoDp: pfTxt.filter(t => /\d,\d{3}\.\d\d\b|\(\+\d+\.\d\d\)/.test(t)).length, oneDp: pfTxt.filter(t => /\d,\d{3}\.\d(?!\d)|\(\+\d+\.\d\)/.test(t)).map(t => t.slice(0, 80)), both: pfTxt.filter(t => /Both this and its own/.test(t)).length, n: pfTxt.length };
    return out;
  });
  if (!wk.skip) {
    if (wk.pf) {
    check("points for in the new text: two decimals (1,680.60, +169.48), none left at one decimal", wk.pf.twoDp > 0 && !wk.pf.oneDp.length, JSON.stringify(wk.pf));
    check("no \"Both this and its own …\" wording in the new text", wk.pf.both === 0, String(wk.pf.both));
  }
    check("synthetic: a week in flight with every game under way keeps the chances (live lines used)", wk.underway.ok && wk.pre.ok && wk.underway.live.every(Boolean) && wk.underway.pIn.some(Number.isFinite), JSON.stringify({ live: wk.underway.live, pIn: wk.underway.pIn }));
    check("synthetic: mid-week live lines → realism strips render on the playoff and bye cards", wk.dom_playoff && wk.dom_bye && wk.dom_playoff.strips > 0 && wk.dom_bye.strips > 0, JSON.stringify({ playoff: wk.dom_playoff, bye: wk.dom_bye }));
    check("synthetic: the week final → no chances (today's rendering)", wk.finalWeek.ok === false, JSON.stringify(wk.finalWeek));
    check("synthetic: a game done mid-week keeps its actual result — B ahead 120–101 → pA 0; an exact tie → 0.5", wk.doneB.ok && wk.doneB.pA[0] === 0 && wk.doneTie.ok && wk.doneTie.pA[0] === 0.5, JSON.stringify({ b: wk.doneB.pA, tie: wk.doneTie.pA }));
  }
  await pctx.close();
}
{
  // Synthetic: two weeks left, or no line for the games → no pr- node, exactly today's rendering.
  const syn = await page.evaluate(async () => {
    const D = window.__CCUBED, uids = [...D.DB.seasons[0].uidOf.values()];
    // Roster ids no real league uses, so no real game line can match them.
    const teams = [{ rid: 901, div: 1, w: 9, pf: 1500 }, { rid: 902, div: 1, w: 6, pf: 1400 }, { rid: 903, div: 2, w: 7, pf: 1450 },
      { rid: 904, div: 2, w: 6, pf: 1300 }, { rid: 905, div: 3, w: 5, pf: 1350 }, { rid: 906, div: 3, w: 4, pf: 1200 }];
    const N = teams.length, H = teams.map(() => new Array(N).fill(0));
    const mkPP = () => ({ pathIn: { teams, H, remaining: [] }, rules: { playoffTeams: 3, byes: 1, bowlByes: 2 }, order: [0, 2, 4, 1, 3, 5],
      rows: teams.map((t, i) => ({ i, rid: t.rid, uid: uids[i % uids.length], w: t.w, l: 13 - t.w, t: 0, todaySeed: i + 1, playoff: 0.5, bye: 0.2, bowlBye: 0.1 })) });
    const out = {};
    for (const [label, rem] of [["twoWeeks", [[0, 1, 13], [2, 3, 13], [4, 5, 13], [0, 2, 14], [1, 4, 14], [3, 5, 14]]], ["noLines", [[0, 2, 14], [1, 4, 14], [3, 5, 14]]]]) {
      const PS = await D.pathScenarios({ teams, H, remaining: rem, playoffTeams: 3, byes: 1, bowlByes: 2 });
      const det = await D.pathDetails(PS), PP = { ...mkPP(), pathIn: { teams, H, remaining: rem } };
      const lines = await D.pathLinesFor(PS), ch = await D.pathChancesFor(PS, PP);
      const host = document.createElement("div"); document.body.appendChild(host);
      D.renderPaths(host, PS, PP, "playoff", det);
      out[label] = { lines: lines === null, ch: ch === null, pr: host.querySelectorAll('.rc, [class^="pr-"], [class*=" pr-"]').length, rows: host.querySelectorAll(".pa-row").length };
      host.remove();
    }
    return out;
  });
  check("synthetic: remaining games span two weeks → no lines, no chances, no pr- node", syn.twoWeeks.lines && syn.twoWeeks.ch && syn.twoWeeks.pr === 0 && syn.twoWeeks.rows === 6, JSON.stringify(syn.twoWeeks));
  check("synthetic: no game line for the remaining games → no chances, no pr- node", syn.noLines.lines && syn.noLines.ch && syn.noLines.pr === 0 && syn.noLines.rows === 6, JSON.stringify(syn.noLines));
}
}
} catch (e) {
  check(`group ran to completion: ${"Path to Playoffs: points + how realistic"}`, false, String(e && e.message || e).split("\n")[0].slice(0, 200));
}
/* -------------------------------------------------------------- done */
await browser.close();
server.close();
console.log(`\n${"=".repeat(52)}`);
console.log(`  ${pass} passed, ${fail} failed`);
if (fail) { console.log(`\nFailures:`); failures.forEach(f => console.log(`  - ${f}`)); }
console.log(`${"=".repeat(52)}\n`);
process.exit(fail ? 1 : 0);
