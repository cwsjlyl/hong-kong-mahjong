// t172：出牌提示橫額單位測試（唔依賴未核准項目）。
import { isLocalDiscardTurn, syncDiscardPrompt, DISCARD_PROMPT_SRC } from "../js/discard_prompt.js";
import { readFileSync } from "fs";
import { createHash } from "crypto";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const results = [];
function ok(name, cond, info) {
  results.push({ name, ok: !!cond, info: info || "" });
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${info ? " — " + JSON.stringify(info) : ""}`);
}

const png = readFileSync(join(root, "assets/ui/discard-prompt.png"));
ok("asset exists", png.length > 1000, { bytes: png.length, md5: createHash("md5").update(png).digest("hex") });
ok("png signature", png[0] === 0x89 && png.slice(1, 4).toString() === "PNG");
ok("src path", DISCARD_PROMPT_SRC === "assets/ui/discard-prompt.png");

ok("hide when no view", isLocalDiscardTurn(null, { mySeat: 0 }) === false);
ok("hide when dealing", isLocalDiscardTurn({ phase: "discard", currentTurn: 0 }, { mySeat: 0, dealing: true }) === false);
ok("hide when claim phase", isLocalDiscardTurn({ phase: "claim", currentTurn: 0, selfActions: { canDiscard: true } }, { mySeat: 0 }) === false);
ok("hide when other seat", isLocalDiscardTurn({ phase: "discard", currentTurn: 1, selfActions: { canDiscard: true } }, { mySeat: 0 }) === false);
ok("hide when cannot discard", isLocalDiscardTurn({ phase: "discard", currentTurn: 0, selfActions: { canDiscard: false } }, { mySeat: 0 }) === false);
ok("show on own discard turn", isLocalDiscardTurn({ phase: "discard", currentTurn: 0, selfActions: { canDiscard: true } }, { mySeat: 0 }) === true);
ok("show when canDiscard omitted", isLocalDiscardTurn({ phase: "discard", currentTurn: 2 }, { mySeat: 2 }) === true);

const el = { hidden: true, className: "", classList: { toggle(name, on) { this[name] = !!on; } }, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } };
const prev = globalThis.document;
globalThis.document = { getElementById: (id) => (id === "discard-prompt" ? el : null) };
try {
  const shown = syncDiscardPrompt({ phase: "discard", currentTurn: 0, selfActions: { canDiscard: true } }, { mySeat: 0 });
  ok("sync shows", shown === true && el.hidden === false && el.attrs["aria-hidden"] === "false");
  const withTile = syncDiscardPrompt({ phase: "discard", currentTurn: 0, selfActions: { canDiscard: true } }, { mySeat: 0, latestDiscardVisible: true });
  ok("sync above tile class", withTile === true && el.classList["is-above-tile"] === true);
  const hidden = syncDiscardPrompt({ phase: "claim", currentTurn: 0 }, { mySeat: 0 });
  ok("sync hides on claim", hidden === false && el.hidden === true && el.attrs["aria-hidden"] === "true");
} finally {
  globalThis.document = prev;
}

const failed = results.filter((r) => !r.ok);
console.log(`${results.length - failed.length}/${results.length} passed`);
if (failed.length) process.exit(1);
