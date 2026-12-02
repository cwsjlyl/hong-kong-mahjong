import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { readFileSync } from "fs";
import { AI_DISCARD_REVEAL_MS } from "../js/ai_discard_reveal.js";

const results = [];
function ok(name, cond, info) {
  results.push({ name, ok: !!cond, info: info || "" });
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${info ? " — " + JSON.stringify(info) : ""}`);
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const app = readFileSync(`${root}/js/app.js`, "utf8");
const engine = readFileSync(`${root}/js/mahjong_engine.js`, "utf8");
const readme = readFileSync(`${root}/README.md`, "utf8");
const sqlFiles = [
  "schema.sql",
  "t124_defer_claims_and_ai.sql",
  "t194_chong_mode.sql",
].map((name) => readFileSync(`${root}/sql/${name}`, "utf8")).join("\n");

ok("CLAIM_WAIT_MS is 20000", /const CLAIM_WAIT_MS = 20000;/.test(app));
ok("冇舊嘅 8000／6000 考慮窗常量", !/CLAIM_WAIT_MS = 8000/.test(app) && !/CLAIM_WAIT_MS = 6000/.test(app));
ok("CLAIM_THINK_MS 仍係 5000", /const CLAIM_THINK_MS = 5000;/.test(app));
ok("AI_DISCARD_REVEAL_MS 仍係 2000（無人可食時沿用短揭示）", AI_DISCARD_REVEAL_MS === 2000);
ok("startClaimWindow 用 CLAIM_WAIT_MS", /ui\.claimDeadline = Date\.now\(\) \+ CLAIM_WAIT_MS;/.test(app));
ok("claimTiming 暴露 waitMs", /claimTiming\(\)\s*\{[\s\S]*waitMs:\s*CLAIM_WAIT_MS/.test(app));
ok("註釋同示範說明改為 20 秒",
  /先等 20 秒/.test(app) && /睇 20 秒考慮窗/.test(app) && /20 秒（再想一想後 25 秒）/.test(app)
  && /睇 20 秒倒數/.test(readme));
ok("註釋不再寫 8 秒考慮窗", !/考慮窗：8 秒/.test(app) && !/睇 8 秒考慮窗/.test(app) && !/睇 8 秒倒數/.test(readme));
ok("engine defer 註釋改為 20 秒", /等晒 20 秒考慮窗/.test(engine) && !/等晒 8 秒考慮窗/.test(engine));
ok("單機同連線都經同一 CLAIM_WAIT_MS／startClaimWindow（唔分跑馬仔第二套時限）",
  /function startClaimWindow/.test(app) && (app.match(/startClaimWindow\(/g) || []).length >= 3
  && !/CLAIM_WAIT_MS_PAO/.test(app) && !/PAOMAZI_CLAIM_WAIT/.test(app));
ok("本機 SQL／schema 冇獨立 8 秒食牌時限要改（逾時由前端 pass_claim）",
  !/interval '8 seconds'/.test(sqlFiles) && !/CLAIM_WAIT/.test(sqlFiles)
  && /pass_claim/.test(sqlFiles));
ok("用正確字眼：槓、食糊、上、碰",
  /開槓/.test(app) && /食糊/.test(app) && !/開樇/.test(app));

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} passed`);
if (failed.length) process.exitCode = 1;
