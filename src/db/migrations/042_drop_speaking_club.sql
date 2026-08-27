-- Speaking Club nihoyat sxemadan ham olib tashlandi.
--
-- 030_premium_paywall.sql bu jadvallarni o'chirgan edi, lekin ular
-- prisma/schema.prisma da model bo'lib qolgani uchun har deploydagi
-- `prisma db push` ularni qayta yaratib turardi. Modellar endi o'chirildi;
-- bu DROP'lar esa o'sha qayta yaratilgan bo'sh jadvallarni tozalaydi.
--
-- Funksiya hech qachon qurilmagan: route ham, service ham, UI ham yo'q edi.
-- Avval bog'liq jadval (attendance), keyin asosiysi.
DROP TABLE IF EXISTS club_attendance;
DROP TABLE IF EXISTS club_sessions;
