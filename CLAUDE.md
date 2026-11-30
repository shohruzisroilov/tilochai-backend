# Tiloch (backend)

**Tiloch** loyihasining serveri. Loyiha, biznes, vazifalar va qarorlar markaziy repoda:
`../frontend/CLAUDE.md` va `../frontend/docs/`. Bu fayl faqat backend kodi haqida.

## Stack
Express + Prisma (Postgres) + Socket.io + Telegraf bot + LiveKit. Node 20, ESM (`.js` bilan import).
Hetzner VPS'da PM2 (`ecosystem.config.cjs`, ilova nomi `tilochai-backend`).

## Buyruqlar
- `npm run dev` (tsx watch), `npm run typecheck`, `npm run build`, `npm test` (`tsx --test`).
- Test va typecheck'dan oldin bir marta: `npx prisma generate`.
- Testlar DB'siz ishlaydi, lekin env kerak:
  `DATABASE_URL=postgresql://dummy:dummy@localhost:5432/dummy JWT_SECRET=ci-test-jwt-secret-key-min-16-chars ADMIN_SECRET=ci-test-admin-secret-key-min-16-chars npm test`
- `tsconfig`'da `noUnusedLocals` yoqilgan: ishlatilmagan import yoki o'zgaruvchi typecheck'ni yiqitadi.

## Deploy
`main`ga push → `.github/workflows/deploy.yml`: typecheck + test o'tsa VPS'da `git pull`, `npm ci`,
`prisma generate`, uchta `DROP` SQL (042, 048, 049), `prisma db push`, `build`, `pm2 reload`, `/health`.
Test qizil bo'lsa deploy bo'lmaydi. Uchala repoda faqat `main` branch bor.

## Kod xaritasi
- `src/server.ts` — kirish nuqtasi: middleware, route'lar, Socket.io, bot. Birinchi import `instrument.ts` (Sentry).
- `src/config/` — `env.ts` (env tekshiruvi, prod'da sirlarsiz ishga tushmaydi), `cors.ts` (ruxsat etilgan originlar).
- `src/middleware/` — `auth.ts` (JWT), `telegram.ts` (initData HMAC), `rateLimit.ts`, `validate.ts` (zod), `compress.ts`.
- `src/routes/` — HTTP API. `/auth` (Telegram kirish, `sanitizeUser`), `/admin/*` (`routes/admin/`, `ADMIN_SECRET`
  token), `/listings`, qolganlari ildizda: user, session, review, leaderboard, video, friend, lobby, public, aiPartner.
- `src/services/` — biznes mantiq:
  - `socketService.ts` — juftlashtirish navbati, chat, qo'ng'iroq, sweeper'lar (eng katta fayl, avval izohlarni o'qi).
  - `matchingService.ts` (kim kim bilan juftlashadi), `sessionAccounting.ts` + `sessionDuration.ts` (daqiqa hisobi).
  - `settingsService.ts` — `app_settings` (admin paneldan o'zgaradigan limitlar), sinxron kesh. Faqat
    `SETTING_DEFAULTS` dagi kalitlar admin panelga qaytadi.
  - `notificationService.ts`, `engagementService.ts`, `broadcastService.ts` — bot xabarlari (Toshkent vaqti).
  - `referralService.ts`, `acquisition.ts` (`src_<kanal>` reklama manbasi), `premiumExpiry.ts`, `banCache.ts`,
    `livekitService.ts`, `leaderboardService.ts`, `partnerListingService.ts`, `videoFeedService.ts`.
- `src/bot.ts` — Telegraf bot (`/start`, buyruqlar, referal).
- `src/db/prisma.ts` — Prisma klient va boot'dagi qo'lda SQL (indekslar, `db push` bilmaydigan narsalar).
- `src/db/migrations/*.sql` — **hujjat**, avtomatik ishlamaydi. Faqat deploy.yml'dagi DROP fayllari bajariladi.
- `src/utils/timezone.ts` — "bugun" Toshkent vaqti bo'yicha. Sana bilan ishlaganda shundan foydalan.
- `prisma/schema.prisma` — sxema. `db push` unda yo'q indeksni o'chiradi: indeks qo'shsang sxemaga ham yoz.
- `tests/` — sof funksiyalar testlari (DB'ga ulanmaydi).

## Qoidalar
- Izohlar "nima uchun"ni tushuntiradi; ko'pincha avvalgi xatoning sababi yozilgan. O'qimasdan tegma.
- Ma'lumot o'chiradigan migratsiya, narx yoki to'lovga oid o'zgarish — avval egasidan so'ra.
- Sana va kunlik limitlar Toshkent vaqti bo'yicha (`utils/timezone.ts`), UTC emas.
- AI suhbatdosh 2026-12-01 da olib tashlangan. `sessions.kind = 'ai'` qatorlari, `ai_conversations`, `ai_messages`,
  `user_vocabulary_bank` jadvallari va Prisma modellari tarix uchun qoldi: `kind <> 'ai'` filtrlarini olib tashlamang.
  Sxemadan modelni o'chirish `db push` da jadvalni o'chiradi — avval egasidan so'ra (`db-sxema` skill).

## Vositalar
- Skilllar (`.claude/skills/`): `tekshir` (typecheck/test/build, faqat xatolar), `db-sxema`, `api-endpoint`,
  `caveman` (`/caveman` — qisqa javob rejimi).
- Plugin'lar (`.claude/settings.json`): superpowers, typescript-lsp, security-guidance, context7.
  Ro'yxat va sabablari: `../frontend/docs/vositalar.md`.
