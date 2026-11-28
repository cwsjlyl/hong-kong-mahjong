# 明星三缺一 ‧ 港式麻雀全統連線版

四個人嘅香港麻雀，靜態網頁，唔使安裝 Node，亦唔使後端伺服器。可以單機打三個電腦，或者用 Supabase 即時連線。計分係全統：有人食糊，其餘三家付同一個數。

## 喺自己部機打開

瀏覽器會擋住 `file://` 下面嘅 ES module，所以要用一個靜態伺服器，而唔係直接雙擊 `index.html`。

```bash
python3 -m http.server 8080
```

然後開 <http://localhost:8080/> 。撳「單機對三個電腦」就可以打，唔使資料庫。

## GitHub Pages

個 repo 用 `main` 分支嘅根目錄發佈，網站係 <https://cwsjlyl.github.io/hong-kong-mahjong/> 。頁面、CSS、JS 都係相對路徑，唔使 build，亦唔使加 bundler workflow。合併到 `main` 之後，Pages 會自己更新。

## 點樣接 Supabase

前端只會保存 **Project URL** 同 **anon／publishable key**，寫入呢部瀏覽器嘅 `localStorage`。程式庫入面冇真金鑰。

**唔好**把 `service_role`（或者任何 secret key）貼入遊戲、放進前端，或者 commit 上嚟。遊戲設定頁如果偵測到 `service_role` 會拒絕儲存。

1. 喺 [Supabase](https://supabase.com/) 開一個新專案。
2. **Authentication → Sign In / Providers**，開啟 **Anonymous sign-ins**。玩家會用 `signInAnonymously()`，之後先有 `auth.uid()` 做 RLS。
3. 打開 **SQL Editor**，將本 repo 嘅 [`sql/schema.sql`](sql/schema.sql) 成份貼上並執行。呢個檔先至係資料庫設定嘅依據。
4. **Database → Publications** 入面，確認 `supabase_realtime` 有 `rooms`、`room_players`、`game_public`。腳本會嘗試加入；如果已經存在就唔會重複加。
5. 喺 **Project Settings → API** 抄 **Project URL** 同 **anon public**（或者新嘅 publishable key）。
6. 打開遊戲右上角「設定」，貼上呢兩樣，撳「儲存並連線」。

未填金鑰，或者匿名登入未開，遊戲會留喺單機模式，仍然可以打電腦。

### 資料點樣分

| 位置 | 內容 |
| --- | --- |
| `public.rooms`、`public.room_players`、`public.game_public` | 房規、座位、公開階段。Realtime 只聽呢三張表。 |
| `mj_private.game_states` | 牌牆同四家手牌。`anon`／`authenticated` 冇表權限，RLS 亦唔畀直接讀。 |

PostgREST 預設只暴露 `public`。公開函數係 `SECURITY INVOKER` 薄包裝；真正摸牌、出牌、食糊嘅函數喺 `mj_private`，用 `SECURITY DEFINER`，並且每個都檢查 `auth.uid()`。唔好將 `mj_private` 加去 Data API 嘅 Exposed schemas。

`get_game_view` 只會交還你自己嘅手牌、人人可見嘅牌河／副露，同埋牌牆剩低幾多隻。暗槓對其他座位唔會送出牌面。

## 全統計分

公式寫喺 `js/mahjong_engine.js` 嘅 `calculateScore(fan, isSelfDraw, isDealer, rules)`，資料庫有同一套 `mj_private.calculate_score`。

- 番數低過起糊：唔准食糊，按鈕顯示「未夠番」，唔會偷偷把番數抬高。
- 番數高過封頂：用封頂番數計分，結算會寫明已封頂。
- 基數 = `10 × 2^計分番數`（0 番 = 10 分）。
- 全統：三家各付呢個基數，勝家收三倍。出銃嗰位唔會額外多付。
- 自摸同莊家預設已經各算 1 番，所以付分倍數預設係 1。想改成「自摸再加倍」或者「莊家贏就每家加倍」，只改 `SCORE_TUNING`，三家仍然付同樣金額。

番數表（平糊、混一色、清一色、對對糊、三元四喜、十三幺、十八羅漢、門前清、槓上自摸、搶槓等）同每項註釋都喺 `calculateFan`。平糊未逐副核實兩頭聽，註釋寫明係近似。花牌預設關閉；關閉時唔會白送「無花」一番。

## 檔案

- `index.html` — 畫面
- `css/style.css` — 麻雀枱、手機同 iPad
- `js/mahjong_engine.js` — 牌、食糊、計番、全統、單機牌局
- `js/ai.js` — 電腦出牌同吃碰
- `js/sound.js` — Web Audio 骰子、出牌、食糊，同埋粵語語音（冇外部音檔）
- `js/supabase_sync.js` — 連線同 RPC
- `js/app.js` — 大廳、等待室、牌枱、結算
- `sql/schema.sql` — 資料庫
