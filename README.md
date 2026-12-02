# 放左工，開枱啦！

四個人嘅香港麻雀，靜態網頁，唔使安裝 Node，亦唔使後端伺服器。可以單機打三個電腦，或者用 Supabase 即時連線。香港麻雀計分係二五雞辣辣上，可選全銃制或半銃制（1 元 = 10 分）。跑馬仔仍然用底分 10，唔用銃制。

## 喺自己部機打開

瀏覽器會擋住 `file://` 下面嘅 ES module，所以要用一個靜態伺服器，而唔係直接雙擊 `index.html`。

```bash
python3 -m http.server 8080
```

然後開 <http://localhost:8080/> 。撳「單機對三個電腦」就可以打，唔使資料庫。

## GitHub Pages

個 repo 用 `main` 分支嘅根目錄發佈，網站係 <https://cwsjlyl.github.io/hong-kong-mahjong/> 。頁面、CSS、JS 都係相對路徑，唔使 build，亦唔使加 bundler workflow。合併到 `main` 之後，Pages 會自己更新。

## 課堂連線

打開網頁就可以「建立房間」或者「加入房間」，唔使喺設定度貼 Project URL 或者 key。頁面載入時會自動連去課堂專案 `https://cqpmpkhxcmwxdghyjgft.supabase.co`，用內置嘅 publishable key 做匿名登入。如果而家呢個 `@supabase/supabase-js` CDN 客戶端用 publishable key 登入失敗，先會改用內置嘅 anon key。兩條都係可以放喺前端嘅公開 key。

`單機對三個電腦` 唔使連線。就算課堂伺服器連唔上，單機都打得。

右上角「設定」可以選填另一個 Supabase 專案，寫入呢部瀏覽器嘅 `localStorage`（`mj_sb_url`／`mj_sb_key`）。清除自訂之後會返去課堂連線，唔會卡住開房或者入房。

**唔好**把 `service_role`（或者任何 secret key）貼入遊戲、放進前端，或者 commit 上嚟。設定頁如果偵測到 `service_role` 會拒絕儲存。

### 自訂自己嘅 Supabase（可選）

平常上課唔使做。課堂專案已經開咗 Anonymous sign-ins，亦已經執行 [`sql/schema.sql`](sql/schema.sql)。只有想改用另一個專案先至需要：

1. 喺 [Supabase](https://supabase.com/) 開一個新專案。
2. **Authentication → Sign In / Providers**，開啟 **Anonymous sign-ins**。玩家會用 `signInAnonymously()`，之後先有 `auth.uid()` 做 RLS。
3. 打開 **SQL Editor**，將本 repo 嘅 [`sql/schema.sql`](sql/schema.sql) 成份貼上並執行。呢個檔先至係資料庫設定嘅依據。
4. **Database → Publications** 入面，確認 `supabase_realtime` 有 `rooms`、`room_players`、`game_public`。腳本會嘗試加入；如果已經存在就唔會重複加。
5. 喺 **Project Settings → API** 抄 **Project URL** 同 **publishable**（或者 anon）key。
6. 打開遊戲右上角「設定」，貼上呢兩樣，撳「儲存並連線」。

連唔上課堂伺服器，又冇成功嘅自訂連線，遊戲會留喺單機模式，仍然可以打電腦。

### 資料點樣分

| 位置 | 內容 |
| --- | --- |
| `public.rooms`、`public.room_players`、`public.game_public` | 房規、座位、公開階段。Realtime 只聽呢三張表。 |
| `mj_private.game_states` | 牌牆同四家手牌。`anon`／`authenticated` 冇表權限，RLS 亦唔畀直接讀。 |

PostgREST 預設只暴露 `public`。公開函數係 `SECURITY INVOKER` 薄包裝；真正摸牌、出牌、食糊嘅函數喺 `mj_private`，用 `SECURITY DEFINER`，並且每個都檢查 `auth.uid()`。唔好將 `mj_private` 加去 Data API 嘅 Exposed schemas。

`get_game_view` 只會交還你自己嘅手牌、人人可見嘅牌河／副露，同埋牌牆剩低幾多隻。暗槓對其他座位唔會送出牌面。

## 二五雞同銃制

公式寫喺 `js/mahjong_engine.js` 嘅 `calculateScore`、`fanUnit` 同 `scoreDeltas`。連線同一套喺 `sql/t194_chong_mode.sql`（檔案已放入 repo，尚未部署）。跑馬仔唔用呢套。

- 番數低過起糊：唔准食糊，按鈕顯示「未夠番」，唔會偷偷把番數抬高。
- 番數高過封頂：用封頂番數計分，結算會寫明已封頂。
- 單份 U：0 番 2.5 分，之後每番 ×2。4 番起辣辣上。畫面 1 元 = 10 分；整數唔加小數，2.5 保留一位。
- 半銃出銃：出銃者付 2U，其餘兩家各付 1U，贏家收 4U。
- 全銃出銃：出銃者付 4U，其餘 0，贏家仍然收 4U。大廳預設全銃制。
- 自摸（兩種銃制一樣）：其餘三家各付 2U，贏家收 6U。
- 搶槓：開槓嗰家包三家，付自摸總額 6U。
- 自摸已算 1 番，唔好再乘付分倍數。莊閒一樣計番，唔加莊家番。

番數表（平糊、混一色、清一色、對對糊、三元四喜、十三幺、十八羅漢、門前清、槓上自摸、搶槓等）同每項註釋都喺 `calculateFan`。平糊未逐副核實兩頭聽，註釋寫明係近似。花牌預設關閉；關閉時唔會白送「無花」一番。

## 檔案

- `index.html` — 畫面
- `css/style.css` — 麻雀枱、手機同 iPad
- `js/mahjong_engine.js` — 牌、食糊、計番、二五雞、全銃／半銃、單機牌局
- `js/ai.js` — 電腦出牌同吃碰
- `js/sound.js` — Web Audio 骰子、出牌、食糊，同埋粵語語音（冇外部音檔）
- `js/supabase_sync.js` — 連線同 RPC
- `js/app.js` — 大廳、等待室、牌枱、結算
- `sql/schema.sql` — 資料庫


## 開發用：示範出牌考慮窗

瀏覽器打開 `?demoClaim=1`（例如 `http://127.0.0.1:8765/?demoClaim=1`），再撳單機開枱。骰仔完結後，上家會打出三筒，令你可以食糊或者碰，方便睇 20 秒倒數、「甚麼都不做」同「再想一想」。大廳唔會出現呢個掣。
