-- 跑馬仔（大陸麻雀）連線草稿
-- 本檔只係本機草稿，按照今次指示 **不要** 對活躍 Supabase 專案執行 apply_migration。
-- 未部署之前，網上開房仍然只用現有 public.create_room（香港麻雀參數不變）。
-- 前端若揀跑馬仔，會另行呼叫 public.create_room_paomazi；函數未部署就改為本機開房。

-- 1. 房桌加玩法欄（預設香港麻雀，唔影響舊房）
alter table public.rooms
  add column if not exists variant text not null default 'hk';

alter table public.rooms
  add column if not exists win_mode text not null default 'both';

alter table public.rooms drop constraint if exists rooms_variant_chk;
alter table public.rooms
  add constraint rooms_variant_chk check (variant in ('hk', 'paomazi'));

alter table public.rooms drop constraint if exists rooms_win_mode_chk;
alter table public.rooms
  add constraint rooms_win_mode_chk check (win_mode in ('both', 'selfdraw'));

-- 2. 專用開房函數。唔改現有 public.create_room 嘅簽名，避免舊客戶端壞咗。
-- 實作時應：
--   * 建立 rooms 列：variant='paomazi'、win_mode=p_win_mode、min_fan=0、
--     include_flowers=false、max_fan 可留 13
--   * 牌牆用 136 隻（無花牌）
--   * 考慮窗只有碰／槓／食糊，嚴禁上牌
--   * 推倒胡即雞糊可食；只能自摸時唔接受點炮，搶槓胡仍然可食
--   * 食糊後喺牌牆尾翻 1 隻獎馬；中馬以莊家為 1 逆時針計算，只計食糊者自己嘅馬
--   * 底分 10；不中馬自摸三家各畀 10（共收 30），點炮出銃者畀 10；
--     中馬每份 20（自摸共收 60，點炮 20）
--   * 搶槓胡由開槓者包三家（連獎馬）
--   * 開槓即時計分：明槓打出者畀 20；補槓三家各畀 10；暗槓三家各畀 20
--   * 所有結算畫面同記錄只用「分」，唔好出現籌碼或現金字眼
--
-- create or replace function public.create_room_paomazi(p_win_mode text, p_name text, p_avatar text)
-- returns jsonb
-- language plpgsql
-- security definer
-- as $$
-- begin
--   -- 呼叫與 mj_private.create_room 類似嘅內部流程，並寫入 variant / win_mode。
--   -- 完整函數喺真正部署時先寫入 schema.sql，今次只留介面。
-- end;
-- $$;

-- 3. 之後更新 get_game_view / start_round 傳出 rules.variant 同 rules.winMode，
--    並喺 mj_private 加跑馬仔計分、獎馬、開槓即時分、禁止上牌。
--    香港麻雀現有函數同計糊保持不變。

comment on column public.rooms.variant is 'hk = 香港麻雀（預設）；paomazi = 大陸麻雀（跑馬仔）';
comment on column public.rooms.win_mode is 'both = 點炮／自摸皆可；selfdraw = 只能自摸。香港麻雀房忽略此欄。';
