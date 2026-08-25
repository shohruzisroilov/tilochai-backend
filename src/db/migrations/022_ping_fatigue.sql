-- Bildirishnoma charchoqini o'lchash — botni bloklashning oldini olish uchun.
--
-- Muammo: 155 foydalanuvchidan 73 tasi (47%) botni bloklagan. Bloklagan odam
-- abadiy yo'qoladi — unga hech qanday kelajakdagi xabar yetmaydi. Mavjud
-- himoyalar (5 daqiqalik cooldown, kunlik 3 ta limit) faqat TEZLIKNI cheklardi,
-- SAMARASIZLIKNI emas: hech qachon javob bermaydigan odam ham kunlar davomida
-- ping olishda davom etardi, to bloklaguncha.
--
-- unanswered_pings — oxirgi suhbatdan beri yuborilgan bot xabarlari soni.
-- Har muvaffaqiyatli yetkazishda oshadi, foydalanuvchi suhbatga kirganda
-- nolga tushadi. Chegaradan oshsa — bu odam qiziqmayotgani aniq, xabar
-- yuborishni to'xtatamiz. U o'zi qaytib suhbat qilsa, hisoblagich tozalanadi
-- va u yana ping olishga haqli bo'ladi.
--
-- Nega match_pings_enabled ni false qilmaymiz: u foydalanuvchining O'Z
-- tanlovi. Tizim uni o'zgartirsa, Settings'da odam o'zi o'chirmagan
-- toggle o'chgan holda ko'rinadi — bu chalg'itadi. Shu sababli alohida ustun.

ALTER TABLE users ADD COLUMN IF NOT EXISTS unanswered_pings INT NOT NULL DEFAULT 0;

-- Mavjud bloklamagan foydalanuvchilar toza varaqdan boshlansin: eski ping
-- tarixi hisoblanmagan, ularni o'tmish uchun jazolash noto'g'ri bo'lardi.
UPDATE users SET unanswered_pings = 0 WHERE bot_blocked = false;

-- Nomzod tanlash so'rovi shu ustun bo'yicha filtrlaydi.
CREATE INDEX IF NOT EXISTS idx_users_ping_candidates
  ON users (bot_blocked, match_pings_enabled, unanswered_pings);
