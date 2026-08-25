-- Telegram Stars to'lovlari uchun yozuv.
--
-- Nega kerak:
--   1. Idempotentlik — charge_id UNIQUE. Telegram bir xil successful_payment
--      ni qayta yuborsa (bu normal xatti-harakat), premium ikki marta
--      berilmaydi.
--   2. Audit izi — kim, qachon, qancha to'lagani saqlanadi. Bulargacha
--      to'lov hech qayerda qayd etilmasdi: nizo chiqsa yoki premium berish
--      xato bersa, tekshiradigan hech narsa yo'q edi.
--
-- telegram_id alohida saqlanadi: user_id o'chirilsa ham (ON DELETE SET NULL)
-- to'lovchini topish imkoni qoladi.

CREATE TABLE IF NOT EXISTS payments (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Telegram beradigan yagona to'lov identifikatori — takrorlanishdan himoya
  charge_id     TEXT UNIQUE NOT NULL,
  user_id       UUID REFERENCES users(id) ON DELETE SET NULL,
  telegram_id   BIGINT,
  months        SMALLINT NOT NULL,
  stars         INTEGER  NOT NULL,
  payload       TEXT,
  created_at    TIMESTAMP DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_payments_user    ON payments(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payments_created ON payments(created_at DESC);
