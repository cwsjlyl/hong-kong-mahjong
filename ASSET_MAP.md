# 美術檔案對照（已放喺本目錄，請直接引用相對路徑）

## 牌面 assets/tiles/（每張 256×352 PNG，透明底）
- 1w–9w → assets/tiles/man_1.png … man_9.png
- 1t–9t → assets/tiles/pin_1.png … pin_9.png
- 1s–9s → assets/tiles/sou_1.png … sou_9.png
- E S W N → assets/tiles/wind_e.png, wind_s.png, wind_w.png, wind_n.png
- Z 中 → assets/tiles/dragon_c.png
- F 發 → assets/tiles/dragon_f.png
- B 白 → assets/tiles/dragon_p.png
- 牌背（concealed）→ assets/tiles/back.png
- H1–H8 春夏秋冬梅蘭菊竹 → flower_spring.png, flower_summer.png, flower_autumn.png, flower_winter.png, flower_plum.png, flower_orchid.png, flower_chrys.png, flower_bamboo.png

萬子已係深藍數字、紅色「萬」。筒索字牌花牌都係真正圖案，唔好再用純文字代替牌面。

## 頭像 assets/avatars/avatar_01.png … avatar_12.png（日式漫畫風，256×256）
請用呢 12 張做預設頭像，保留玩家自行上傳（壓縮 data:image）功能。

## 畫面
- 大廳／標題背景：assets/ui/lobby-manga.png
- 對局氣氛桌布：assets/ui/table-overhead.png（略斜俯視，只做背景；牌要喺較平坦嘅 CSS 牌區擺，唔好強行透視變形每隻牌）
- 出牌提示橫額：assets/ui/discard-prompt.png（t172「到你出牌了！」，去咗米色底、帶 alpha；只喺輪到本機玩家出牌時顯示喺場中央）

參考圖（唔好喺遊戲入面引用）：assets/ui/ref-tiles/
