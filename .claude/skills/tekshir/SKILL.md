---
name: tekshir
description: Typecheck, test va build'ni bitta buyruq bilan ishga tushiradi va faqat natija hamda xatolarni chiqaradi (token tejaydi). Har kod o'zgarishidan keyin, commit yoki push'dan oldin, yoki "tekshir", "test", "build", "typecheck" so'ralganda ishlat.
---

# Tekshir

`npm run typecheck`, `npm test`, `npm run build` ni alohida ishga tushirib, uzun logni o'qima. Buning o'rniga:

```sh
node .claude/skills/tekshir/tekshir.mjs            # hammasi
node .claude/skills/tekshir/tekshir.mjs typecheck  # yoki: test, build
```

- Hammasi o'tsa, har qadam uchun bitta `✓` qatori chiqadi.
- Biror qadam yiqilsa, faqat xato qatorlari chiqadi (40 tagacha). To'liq log kerak bo'lsa, o'sha bitta
  `npm run <qadam>` ni alohida ishga tushir.
- CI'dagi soxta env qiymatlari avtomatik qo'yiladi (`VITE_API_URL`, backend'da `DATABASE_URL`, `JWT_SECRET`,
  `ADMIN_SECRET`). Backend'da Prisma klient yo'q bo'lsa, avval `prisma generate` qilinadi.
- Push = deploy. Uchala qadam `✓` bo'lmaguncha push qilma.
