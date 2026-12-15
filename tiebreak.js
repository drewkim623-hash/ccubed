/*
 * The league's tiebreak rule, in one place. Loaded two ways:
 *   - the browser: <script src="tiebreak.js"></script> before the page's own script
 *   - Node ESM:    import "./tiebreak.js"; const { rankStandings } = globalThis.LeagueTiebreak;
 * so it has no import/export statements; it hangs everything off globalThis.
 *
 * This is C Cubed's own tiebreak rule, set by the commissioner (Drew):
 * "when 3 or more teams are tied, there is no combined head to head. Once a
 * tie moves to a later step, it stays there for every remaining spot. It
 * never restarts and never drops back to head to head for the teams still
 * level." THIS FILE is the single place to change it (the page, the season
 * simulation, the Standings/Tiebreakers tabs and the data writers all rank
 * through it, and RULE_TEXT is what the page prints).
 *
 * The rule (every ranking on the site: division winners, seeds, wild cards,
 * the standings table, the toilet-bowl order, last place):
 *   1. Wins. A tied game counts half.
 *   2. Exactly TWO teams level: head to head (their games against each
 *      other, ties half); then, ONLY if the two share a division, division
 *      record (as in 3 below); then points for. Two teams in different
 *      divisions go from head to head straight to points for.
 *   3. THREE OR MORE level, ALL in one division: division record (win % in
 *      every division game of the season, ties half; none played = .500)
 *      orders the whole group; any teams still level after it go to points
 *      for. Never head to head.
 *      THREE OR MORE level, NOT all in one division: points for orders the
 *      whole group. Never head to head.
 *   4. No restart. The group is sized ONCE, when it is level on wins. A step
 *      that separates some but not all places the pieces in order, and the
 *      pieces still level fall to the NEXT step of the SAME list (for 3+:
 *      points for; for a same-division pair still level after head to head:
 *      division record, then points for). They never go back to head to head
 *      and never re-ask the division question. Points for separating nobody
 *      keeps the incoming order.
 * A tie is sized inside the list being ranked (a division, the division
 * winners, the wild-card pool, the whole league).
 *
 * tieOrder is written self-contained (no outside references) so the page can
 * paste its source into a Web Worker with .toString().
 */
(function () {
  /**
   * Order `list` (team indices) best first.
   *   W[i]   wins (ties as half), PF[i] points for — both indexed by team, length N
   *   H      head-to-head wins: N×N rows (H[a][b]), a flat N*N array (H[a*N+b]),
   *          or a function (a, b) => a's wins over b; null = no games
   *   divOf  i => division, or null to skip the division step
   *   all    every team index (whose games make up a division record);
   *          defaults to 0..W.length-1
   *   trace  optional array: gets { teams, step: "h2h"|"div"|"pf", vals, parts, level }
   *          for every step applied to a tied group (for explanations)
   */
  function tieOrder(list, W, PF, H, divOf, all, trace) {
    const N = W.length;
    let h;
    if (typeof H === "function") h = H;
    else if (!H) h = () => 0;
    else if (H.length === N * N && N > 1 && typeof H[0] === "number") h = (a, b) => H[a * N + b] || 0;
    else h = (a, b) => (H[a] && H[a][b]) || 0;
    const everyone = all || Array.from({ length: N }, (_, i) => i);
    const dOf = x => (divOf ? divOf(x) : null);
    const dp = new Map();
    // Division record: win % in every division game of the season (against
    // every other team in the division, ties half); no division games = .500.
    const divPct = x => {
      if (dp.has(x)) return dp.get(x);
      const d = dOf(x);
      let w = 0, g = 0;
      for (const y of everyone) if (y !== x && dOf(y) === d) { const a = h(x, y), b = h(y, x); w += a; g += a + b; }
      const v = g ? w / g : 0.5;
      dp.set(x, v);
      return v;
    };
    // HEAD TO HEAD (two teams only): team x's win percentage in its games
    // against y, the other team of the tied pair (a tied game is half a win;
    // never played = .500).
    const h2hPct = (x, y) => {
      const a = h(x, y), b = h(y, x);
      return a + b ? a / (a + b) : 0.5;
    };
    const sameDiv = g => g.every(x => dOf(x) != null && dOf(x) === dOf(g[0]));
    // Order one group level on wins (g arrives in points-for order). The
    // steps are picked ONCE, from the size of g:
    //   exactly two teams, same division: head to head, division record, points for;
    //   exactly two teams, different divisions: head to head, points for;
    //   3+ teams, all in one division: division record, points for;
    //   3+ teams, not all in one division: points for only.
    // Each step orders every still-level piece in one pass; the pieces it
    // leaves level go to the NEXT step of the same list. No restart: a pair
    // never goes back to head to head after division record, and a piece
    // left by a 3+ group never uses head to head and never re-asks the
    // division question. Points for separating nobody keeps the incoming
    // order. `trace`, if given, gets one entry per step applied to a piece
    // of 2+ teams.
    const resolve = g => {
      if (g.length < 2) return g.slice();
      const steps = g.length === 2 ? (sameDiv(g) ? ["h2h", "div", "pf"] : ["h2h", "pf"]) : (sameDiv(g) ? ["div", "pf"] : ["pf"]);
      let groups = [g.slice()];
      for (const step of steps) {
        const next = [];
        for (const p of groups) {
          if (p.length < 2) { next.push(p); continue; }
          const val = step === "h2h" ? (x => h2hPct(x, p[0] === x ? p[1] : p[0])) : step === "div" ? divPct : (x => PF[x]);
          const v = new Map(p.map(x => [x, val(x)]));
          const keys = [...new Set(v.values())].sort((a, b) => b - a);
          const parts = keys.map(k => p.filter(x => v.get(x) === k));
          if (trace) trace.push({ teams: p.slice(), step, vals: v, parts: parts.map(q => q.slice()), level: keys.length === 1 });
          for (const q of parts) next.push(q);
        }
        groups = next;
        if (groups.every(q => q.length < 2)) break;
      }
      return groups.flat();
    };
    const s = list.slice().sort((a, b) => W[b] - W[a] || PF[b] - PF[a]);
    const out = [];
    for (let k = 0; k < s.length;) {
      let e = k + 1;
      while (e < s.length && W[s[e]] === W[s[k]]) e++;
      if (e - k === 1) out.push(s[k]);
      else for (const x of resolve(s.slice(k, e))) out.push(x);
      k = e;
    }
    return out;
  }

  /** Division record of team x: { w, g, pct } over its games against same-division teams. */
  function divisionRecord(x, H, divOf, all) {
    const N = all ? Math.max(...all) + 1 : (H.length && Array.isArray(H[0]) ? H.length : Math.round(Math.sqrt(H.length)));
    const h = typeof H === "function" ? H : Array.isArray(H[0]) ? (a, b) => H[a][b] || 0 : (a, b) => H[a * N + b] || 0;
    const everyone = all || Array.from({ length: N }, (_, i) => i);
    let w = 0, g = 0;
    for (const y of everyone) if (y !== x && divOf(y) === divOf(x)) { w += h(x, y); g += h(x, y) + h(y, x); }
    return { w, g, pct: g ? w / g : 0.5 };
  }

  /**
   * Head-to-head matrix (rows) from decided games {a, b, a_pts, b_pts}, a and b
   * being keys idxOf maps to 0..N-1 (games with an unknown side are skipped).
   * A tied game is half a win to each.
   */
  function h2hFromGames(games, idxOf, N) {
    const H = Array.from({ length: N }, () => new Array(N).fill(0));
    for (const g of games || []) {
      const a = idxOf(g.a), b = idxOf(g.b);
      if (a == null || b == null || a === b) continue;
      const pa = Number(g.a_pts), pb = Number(g.b_pts);
      if (pa > pb) H[a][b]++;
      else if (pb > pa) H[b][a]++;
      else { H[a][b] += 0.5; H[b][a] += 0.5; }
    }
    return H;
  }

  /**
   * Standings rows in league order, for the data writers.
   *   rows:  [{ roster_id, wins, losses, ties, points_for, division? }] — any
   *          extra fields are kept; `fpts`/`fpts_decimal` style rows should pass
   *          points_for already combined. Not mutated.
   *   games: decided regular-season games [{ a: roster_id, b: roster_id, a_pts, b_pts }].
   *          Missing/empty = no head to head (wins, then points for).
   *   opts.division: roster_id => division, overriding row.division.
   * Division record (3+ level, all one division; or a same-division pair
   * after head to head) runs only when every row has a division; otherwise a
   * 3+ tie goes straight to points for and a two-way tie is head to head,
   * then points for.
   * Returns a new array of the same row objects, best first.
   */
  function rankStandings(rows, games, opts) {
    const o = opts || {};
    const list = rows || [];
    const N = list.length;
    const idx = new Map(list.map((r, i) => [String(r.roster_id), i]));
    const W = list.map(r => (Number(r.wins) || 0) + (Number(r.ties) || 0) / 2);
    const PF = list.map(r => Number(r.points_for) || 0);
    const H = h2hFromGames(games || [], k => idx.get(String(k)), N);
    const divs = list.map(r => (o.division ? o.division(r.roster_id) : r.division));
    const haveDiv = N > 0 && divs.every(d => d != null && d !== "");
    const ids = list.map((_, i) => i);
    return tieOrder(ids, W, PF, H, haveDiv ? (i => divs[i]) : null, ids).map(i => list[i]);
  }

  /**
   * Decided games from Sleeper matchup arrays: weeks = [[{ roster_id, matchup_id, points }], ...].
   * A pairing where both sides scored 0 is treated as not played.
   */
  function gamesFromMatchups(weeks) {
    const out = [];
    for (const ms of weeks || []) {
      const by = new Map();
      for (const m of ms || []) {
        if (m.matchup_id == null) continue;
        if (!by.has(m.matchup_id)) by.set(m.matchup_id, []);
        by.get(m.matchup_id).push(m);
      }
      for (const pair of by.values()) {
        if (pair.length !== 2) continue;
        const [x, y] = pair, px = Number(x.points) || 0, py = Number(y.points) || 0;
        if (!px && !py) continue;
        out.push({ a: x.roster_id, b: y.roster_id, a_pts: px, b_pts: py });
      }
    }
    return out;
  }

  const RULE_TEXT = "wins (a tie counts half); two teams level: head to head, then division record if they share a division, then points for; three or more level, all in one division: division record (win % in every division game of the season; none played = .500), then points for for anyone still level; three or more level, not all in one division: points for; head to head is only for a two-team tie, and once a tie moves to a later step it stays there for every remaining spot (never back to head to head)";

  globalThis.LeagueTiebreak = { tieOrder, divisionRecord, h2hFromGames, rankStandings, gamesFromMatchups, RULE_TEXT };
})();
