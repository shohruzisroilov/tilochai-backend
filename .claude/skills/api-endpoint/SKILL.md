---
name: api-endpoint
description: Tiloch backend'iga yangi HTTP endpoint qo'shish yoki mavjudini o'zgartirish — Express router, zod validatsiya, JWT auth, rate limit, admin route'lar, Swagger. src/routes/ ichida ishlaganda, yoki "endpoint", "route", "API qo'sh" so'ralganda ishlat.
---

# API endpoint

Namuna: `src/routes/reviewRoutes.ts` (kichik va hamma naqsh bor).

## Shablon
```ts
import { Router, Request, Response } from 'express';
import z from 'zod';
import { authenticate } from '../middleware/auth.js';      // JWT; req.user!.userId beradi
import { validateBody, validateQuery, asyncHandler } from '../middleware/validate.js';
import { writeLimiter } from '../middleware/rateLimit.js'; // yozuvchi endpoint'lar uchun

const router = Router();
const bodySchema = z.object({ text: z.string().trim().min(1).max(500) });

router.post('/things', authenticate, writeLimiter, validateBody(bodySchema),
  asyncHandler(async (req: Request, res: Response) => {
    const userId = req.user!.userId;
    // ...
    return res.json({ ok: true });
  }));

export { router as thingRoutes };
```

## Qoidalar
- Importlar `.js` bilan tugaydi (ESM, NodeNext).
- Har async handler `asyncHandler` ichida: xato global error handler'ga boradi, server yiqilmaydi.
- Kiruvchi hamma narsa zod bilan (`validateBody` / `validateQuery` / `validateParams`). Uzunlikka chegara qo'y.
- Foydalanuvchini qaytarishda `authRoutes.ts` dagi `sanitizeUser` dan o'tkaz: maxfiy maydonlar chiqmasin.
- Yangi router'ni `src/server.ts` da `app.use(...)` bilan ula. Admin uchun: `src/routes/admin/` da yoz va
  `src/routes/adminRoutes.ts` ga `adminAuthHook` dan **keyin** qo'sh.
- Sana va "bugun" — `src/utils/timezone.ts` (Toshkent vaqti).
- Limitlar va sozlamalar qattiq yozilmaydi: `settingsService` (`getSettingInt`, admin paneldan o'zgaradi).
- Ommaviy hujjat: `src/docs/swagger.ts` ga yo'lni qo'sh.
- Sof mantiqni alohida funksiyaga chiqarib, `tests/` da `tsx --test` bilan test yoz (DB'siz).
- Oxirida: `node .claude/skills/tekshir/tekshir.mjs`.
