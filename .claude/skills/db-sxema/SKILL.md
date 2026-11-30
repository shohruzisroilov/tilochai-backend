---
name: db-sxema
description: Tiloch ma'lumotlar bazasi sxemasini xavfsiz o'zgartirish — Prisma schema, indekslar, yangi ustun yoki jadval, ma'lumot o'chirish. prisma/schema.prisma, src/db/prisma.ts yoki src/db/migrations ga tegishdan oldin, yoki "jadval", "ustun", "indeks", "migratsiya", "schema" so'zlari chiqqanda ishlat.
---

# DB sxemasini o'zgartirish

Deploy har safar `npx prisma db push` qiladi (`.github/workflows/deploy.yml`). Migratsiya tizimi yo'q.
Shuning uchun quyidagilar muhim:

1. **Sxema yagona manba: `prisma/schema.prisma`.** `db push` sxemada yo'q indeks va ustunlarni o'chiradi.
   Qo'lda SQL bilan qo'shilgan indeks sxemaga ham yozilmasa, keyingi deploy'da yo'qoladi.
2. **`src/db/migrations/*.sql` — faqat hujjat.** Ularni hech narsa avtomatik bajarmaydi. Yangi o'zgarish uchun
   keyingi raqamli fayl yoz (nima va nega), lekin u faqat hujjat bo'lib qoladi.
3. **Prisma ifodalay olmaydigan narsalar** (qisman indeks, `ADD COLUMN IF NOT EXISTS`, default qiymatni bir
   marta to'g'rilash) `src/db/prisma.ts` dagi boot `runScript(...)` ga yoziladi. Har biri idempotent bo'lsin:
   `IF NOT EXISTS`, `ON CONFLICT DO NOTHING`. Har server restartida qayta ishlaydi.
4. **Ma'lumot o'chirish** (`DROP TABLE`, `DROP COLUMN`, `DELETE`) — avval egasidan so'ra (`../frontend/CLAUDE.md`
   Avtonomiya). Tasdiqdan keyin: `src/db/migrations/0NN_drop_x.sql` yoziladi va `deploy.yml` ga
   `prisma db execute ... || true` qatori `db push` dan **oldin** qo'shiladi (042, 048, 049 kabi).
   Aks holda `db push` jadvalni o'chirishni so'rab deploy'ni to'xtatadi.
5. Raw SQL (`prisma.$queryRaw`) ko'p ishlatiladi: jadval va ustun nomlari snake_case (`@@map`/`@map`),
   Prisma modeli esa camelCase. Yangi ustunni ikkala joyda ham tekshir.

## Tekshiruv
- `npx prisma validate` va `npx prisma generate`, keyin `node .claude/skills/tekshir/tekshir.mjs`.
- Lokal DB bo'lsa: `npx prisma db push` (prod'ga emas). Prod'ga faqat push → deploy orqali.
- `qarorlar.md` ga ma'lumot o'chirish qarorini yoz (`../frontend/docs/qarorlar.md`).
