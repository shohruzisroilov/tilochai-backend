-- Kunlik bepul daqiqa limiti — endi kodda emas, sozlamada.
--
-- Nega 0 (cheksiz) qilinyapti: 155 foydalanuvchi, 2 premium, 0 to'lov. Kunlik
-- 10 daqiqalik limit hech qanday daromad keltirmayapti, lekin odam hali odat
-- orttirmasidan uni to'xtatyapti. Retention nolga yaqin bo'lganda monetizatsiya
-- to'sig'i faqat zarar qiladi — avval odamlar qaytadigan bo'lsin, keyin pul.
--
-- Nega o'chirib tashlamadik: limit mantig'i (hisoblash, premium tekshiruvi)
-- ishlaydigan holda qoladi. Qachondir qaytarish kerak bo'lsa — admin panelida
-- sonni o'zgartirish yetadi, deploy shart emas.
--
-- 0 = cheksiz. Musbat son = kuniga shuncha bepul daqiqa (premium'siz uchun).

INSERT INTO app_settings (key, value) VALUES ('daily_free_minutes', '0')
ON CONFLICT (key) DO NOTHING;
