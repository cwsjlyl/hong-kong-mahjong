import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { readFileSync } from "fs";

const results = [];
function ok(name, cond, info) {
  results.push({ name, ok: !!cond, info: info || "" });
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${info ? " — " + JSON.stringify(info) : ""}`);
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const css = readFileSync(`${root}/css/style.css`, "utf8");
const app = readFileSync(`${root}/js/app.js`, "utf8");
const html = readFileSync(`${root}/index.html`, "utf8");

function block(re) {
  const m = css.match(re);
  return m ? m[0] : "";
}

const lastDiscard = block(/\.tile\.last-discard\s*\{[^}]*\}/);
const lastAndMatch = block(/\.tile\.last-discard\.is-river-match\s*\{[^}]*\}/);
const riverMatch = block(/\.tile\.is-river-match:not\(\.last-discard\)\s*\{[^}]*\}/);
const selected = block(/\.my-hand \.tile\.selected\s*\{[^}]*outline:[^}]*\}/);
const frame = block(/\.latest-discard-frame\s*\{[^}]*\}/);
const pulse = block(/@keyframes ai-discard-reveal-pulse\s*\{[\s\S]*?\n\}/);

ok("河牌 last-discard 用紅框 #ff5252", /#ff5252/.test(lastDiscard) && !/#ffd54f/.test(lastDiscard), lastDiscard);
ok("同款且剛打出：紅框優先", /#ff5252/.test(lastAndMatch) && !/#ffd54f/.test(lastAndMatch));
ok("同款舊河牌 is-river-match 用黃框 #ffd54f", /#ffd54f/.test(riverMatch) && !/#ff5252/.test(riverMatch), riverMatch);
ok("選手牌用黃框", /#ffd54f/.test(selected));
ok("中央 latest-discard-frame 用紅框，光暈亦係紅",
  /border:\s*4px solid #ff5252/.test(frame) && /255,\s*82,\s*82/.test(frame) && !/#ffd54f/.test(frame), frame);
ok("中央放大尺寸仍係 68×94",
  /\.latest-discard-frame \.tile,\s*\n\s*\.latest-discard-frame \.tile\.small \{[^}]*width:\s*68px/.test(css));
ok("AI 脈衝光暈改紅，唔再用黃",
  /255,\s*82,\s*82/.test(pulse) && !/255,\s*193,\s*7/.test(pulse) && !/255,\s*213,\s*79/.test(pulse));
ok("提示改為睇清楚紅框", /睇清楚紅框/.test(app) && !/睇清楚黃框/.test(app));
ok("橫額闊度仍然 min(160px, 40%)", /min\(160px, 40%\)/.test(css));

function riverWidths() {
  const re = /(?:@media[^{]+\{[\s\S]*?)?\.river-pos \.tile\.small \{[^}]*width:\s*(\d+)px/g;
  const found = [];
  let m;
  while ((m = re.exec(css))) found.push(Number(m[1]));
  return found;
}
const rivers = riverWidths();
ok("河牌再縮：預設 32、大螢幕 33、900 為 28、640 為 22、橫屏 20",
  rivers.includes(32) && rivers.includes(33) && rivers.includes(28) && rivers.includes(22) && rivers.includes(20)
  && !rivers.includes(34) && !rivers.includes(36) && !rivers.includes(30) && !rivers.includes(24),
  rivers);
ok("副露冇跟河牌縮到呢批新尺寸（大螢幕副露仍 38）",
  /@media \(min-width: 901px\) and \(min-height: 700px\) \{[^}]*\.melds \.tile\.small,[\s\S]*?width:\s*38px/.test(css));
ok("HTML 仍然有最新出牌紅框容器", html.includes('id="latest-discard-wrap"') && html.includes("latest-discard-frame"));

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} passed`);
if (failed.length) process.exitCode = 1;
