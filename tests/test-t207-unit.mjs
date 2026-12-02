import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import {
  createDeck, dealHands, createTable, beginRound, finishDice, viewFor,
  DEAD_WALL, liveCount, drawLive, drawReplacement, discardById, declareDraw, resolveClaims,
  isPaoMaZai, normalizeRules,
} from "../js/mahjong_engine.js";

const results = [];
function ok(name, cond, info) {
  results.push({ name, ok: !!cond, info: info || "" });
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${info ? " — " + JSON.stringify(info) : ""}`);
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const engine = readFileSync(join(root, "js/mahjong_engine.js"), "utf8");
const sql = readFileSync(join(root, "sql/t207_wall_exhaustive.sql"), "utf8");
const schema = readFileSync(join(root, "sql/schema.sql"), "utf8");
const app = readFileSync(join(root, "js/app.js"), "utf8");

ok("無花牌牆總數 136，有花 144", createDeck(false).length === 136 && createDeck(true).length === 144);
ok("DEAD_WALL 唔再預留 14 隻", DEAD_WALL === 0);
ok("liveCount 喺唔預留死牆時等於實際牆長", liveCount(new Array(83), 0) === 83 && liveCount([], 0) === 0);

{
  const dealt = dealHands(createDeck(false));
  ok("發完 13×4 之後無花剩 84", dealt.hands.every((h) => h.length === 13) && dealt.wall.length === 84, {
    hands: dealt.hands.map((h) => h.length), wall: dealt.wall.length,
  });
}

function start(rules, rng = () => 0.5) {
  const state = createTable(rules);
  beginRound(state, rng);
  finishDice(state);
  return state;
}

function discardAndForcePass(state) {
  const seat = state.currentTurn;
  const tile = state.hands[seat][0];
  const result = discardById(state, seat, tile.id, { defer: true });
  if (state.phase === "claim" || state.phase === "rob") resolveClaims(state, { forcePass: true });
  return result;
}

{
  const state = start({ variant: "hk", includeFlowers: false, minFan: 2, maxFan: 8 });
  const view = viewFor(state, 0);
  const hands = state.hands.reduce((n, h) => n + h.length, 0);
  ok("無花香港牌：開局（莊家已摸第 14 隻）手牌 53，牌牆 83",
    hands === 53 && state.wall.length === 83 && view.tilesLeft === 83 && state.phase === "discard",
    { hands, wall: state.wall.length, tilesLeft: view.tilesLeft, phase: state.phase });
}

{
  const state = start({ variant: "hk", includeFlowers: true, minFan: 2, maxFan: 8 });
  const view = viewFor(state, 0);
  const hands = state.hands.reduce((n, h) => n + h.length, 0);
  const flowers = state.flowers.reduce((n, f) => n + f.length, 0);
  const used = hands + flowers;
  ok("有花香港牌：總 144，開局牌牆 = 144 - 已發 - 已補花，同 tilesLeft",
    createDeck(true).length === 144
    && hands === 53
    && state.wall.length + used === 144
    && view.tilesLeft === state.wall.length
    && view.tilesLeft === 144 - used,
    { hands, flowers, wall: state.wall.length, tilesLeft: view.tilesLeft, used });
}

{
  const state = start({ variant: "paomazi", winMode: "both" });
  const view = viewFor(state, 0);
  ok("跑馬仔強制無花：總 136，開局牌牆 83",
    isPaoMaZai(state.rules) && !normalizeRules(state.rules).includeFlowers
    && view.tilesLeft === 83 && state.wall.length === 83 && state.hands.reduce((n, h) => n + h.length, 0) === 53,
    { tilesLeft: view.tilesLeft, flowers: state.rules.includeFlowers });
}

{
  let wall = Array.from({ length: 14 }, (_, i) => ({ id: i + 1, suit: "w", value: 1 }));
  let left = 0;
  let drew = 0;
  for (;;) {
    const d = drawLive(wall, 0);
    if (d.exhausted) break;
    wall = d.wall;
    drew += 1;
  }
  ok("原先預留嘅尾 14 隻都可以普通摸完", drew === 14 && wall.length === 0, { drew });
}

{
  let wall = [{ id: 1, suit: "w", value: 1 }];
  const d = drawReplacement(wall, 0);
  ok("開槓／補花由剩餘牌牆尾摸，唔靠死牌堆", d.tile && d.tile.id === 1 && d.wall.length === 0 && !d.exhausted);
}

{
  const state = start({ variant: "hk", includeFlowers: false });
  const before = viewFor(state, 0).tilesLeft;
  ok("牌牆仲有牌時唔會流局", before > 0 && state.phase !== "settlement");
  state.wall = [];
  const result = discardAndForcePass(state);
  ok("摸完最後可摸之後（牆 0、無人食糊）先流局",
    result.ok && state.phase === "settlement" && state.settlement && state.settlement.kind === "draw"
    && liveCount(state.wall, 0) === 0,
    { ok: result.ok, phase: state.phase, kind: state.settlement && state.settlement.kind, tilesLeft: liveCount(state.wall, 0) });
}

{
  const state = start({ variant: "hk", includeFlowers: true });
  state.wall = state.wall.slice(0, 2);
  ok("有花時牆仍有牌唔流局", state.phase === "discard" && state.wall.length === 2);
  discardAndForcePass(state);
  ok("有花：摸走剩餘之後下一家仍可摸，未流局", state.phase === "discard" && state.wall.length === 1, {
    phase: state.phase, wall: state.wall.length,
  });
  discardAndForcePass(state);
  discardAndForcePass(state);
  ok("有花：摸完先流局", state.phase === "settlement" && state.settlement.kind === "draw", {
    phase: state.phase, kind: state.settlement && state.settlement.kind,
  });
}

{
  const state = start({ variant: "paomazi" });
  state.wall = [];
  discardAndForcePass(state);
  ok("跑馬仔同樣要摸完先流局", state.phase === "settlement" && state.settlement.kind === "draw");
}

ok("畫面用 view.tilesLeft 寫「牌牆 N 隻」",
  /牌牆 \$\{view\.tilesLeft\} 隻/.test(app));
ok("本機 SQL t207 將 live_count 改為只計牆長，deal 唔再寫死牆 14",
  /cardinality\(st\.wall\), 0\)/.test(sql) && /st\.dead_reserve := 0;/.test(sql)
  && !/dead_reserve := 14/.test(sql));
ok("schema.sql 本機亦已對齊：live_count 唔扣死牆",
  /cardinality\(st\.wall\), 0\);/.test(schema)
  && !/cardinality\(st\.wall\), 0\) - st\.dead_reserve/.test(schema));
ok("註釋講明要摸完先流局，唔預留死牆",
  /流局要等牌牆全部摸完/.test(engine) && /DEAD_WALL = 0/.test(engine));

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} passed`);
if (failed.length) process.exitCode = 1;
