#!/usr/bin/env bash
#
# Tiloch ma'lumotlar bazasining zaxira nusxasi (backup).
#
#   bash scripts/backup.sh [sabab]      # sabab: daily (default) | deploy | manual
#
# Nima qiladi:
#   1. Backend .env dagi DATABASE_URL bo'yicha `pg_dump -Fc` (siqilgan, pg_restore bilan tiklanadi).
#   2. BACKUP_PASSPHRASE berilgan bo'lsa faylni AES-256 bilan shifrlaydi (.enc).
#   3. Nusxani serverda /var/backups/tiloch ga qo'yadi, 14 kundan eskilarini o'chiradi.
#   4. BACKUP_BOT_TOKEN va BACKUP_CHAT_ID berilgan bo'lsa faylni Telegram guruhiga yuboradi,
#      xato bo'lsa guruhga xabar yozadi.
#
# Nega: 2026-12 gacha backup umuman yo'q edi, deploy esa har safar `prisma db push` qiladi
# (sxemada yo'q indeks yoki ustunni o'chirishi mumkin). Serverdagi nusxa yomon deploy'dan,
# Telegram'dagi nusxa esa server yo'qolishidan himoya qiladi.
#
# Sozlamalar /etc/tiloch-backup.env da (deploy.yml GitHub secret'laridan yozadi, chmod 600):
#   BACKUP_BOT_TOKEN, BACKUP_CHAT_ID, BACKUP_PASSPHRASE (ixtiyoriy).
#
# Tiklash (restore):
#   shifrlangan bo'lsa:  openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -in F.dump.enc -out F.dump
#                        (parolni so'raydi)
#   keyin:               pg_restore --clean --if-exists --no-owner -d "$DATABASE_URL" F.dump
#   Avval bo'sh, sinov bazasiga tiklab ko'ring; prod bazaga faqat zarur bo'lganda.

set -Eeuo pipefail

REASON="${1:-daily}"
APP_DIR="${APP_DIR:-/var/www/tilochai-backend}"
ENV_FILE="${ENV_FILE:-$APP_DIR/.env}"
CONFIG_FILE="${BACKUP_CONFIG_FILE:-/etc/tiloch-backup.env}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/tiloch}"
KEEP_DAYS="${KEEP_DAYS:-14}"
# Bot API orqali yuboriladigan fayl chegarasi 50 MB; ozgina zaxira qoldiramiz.
TG_MAX_BYTES=$((49 * 1024 * 1024))

if [[ -f "$CONFIG_FILE" ]]; then
  # Faqat KALIT=qiymat qatorlari; source qilinmaydi, shunda faylda buyruq bo'lsa ham bajarilmaydi.
  while IFS='=' read -r key value; do
    [[ "$key" =~ ^(BACKUP_BOT_TOKEN|BACKUP_CHAT_ID|BACKUP_PASSPHRASE)$ ]] || continue
    value="${value%$'\r'}"; value="${value#\"}"; value="${value%\"}"
    [[ -n "${!key:-}" ]] || export "$key=$value"
  done < "$CONFIG_FILE"
fi

TG_ENABLED=0
[[ -n "${BACKUP_BOT_TOKEN:-}" && -n "${BACKUP_CHAT_ID:-}" ]] && TG_ENABLED=1

tg_message() {
  [[ $TG_ENABLED -eq 1 ]] || return 0
  curl -sS -m 30 -o /dev/null \
    --form-string "chat_id=$BACKUP_CHAT_ID" \
    --form-string "text=$1" \
    "https://api.telegram.org/bot${BACKUP_BOT_TOKEN}/sendMessage" || true
}

STEP="boshlanish"
PARTIAL=""
on_error() {
  local code=$?
  # Yarim yozilgan fayl "backup bor" degan yolg'on taassurot bermasin.
  [[ -n "$PARTIAL" ]] && rm -f "$PARTIAL"
  echo "[backup] XATO: '$STEP' bosqichida (kod $code)" >&2
  tg_message "❌ Tiloch backup xatosi
Bosqich: $STEP
Sabab: $REASON
Server: $(hostname)
Vaqt: $(TZ=Asia/Tashkent date '+%Y-%m-%d %H:%M') (Toshkent)"
  exit "$code"
}
trap on_error ERR

# Bir vaqtda ikkita backup (cron + deploy) bir-birini buzmasin.
exec 9>/var/lock/tiloch-backup.lock
flock -w 600 9

STEP="DATABASE_URL ni o'qish"
[[ -f "$ENV_FILE" ]] || { echo "[backup] $ENV_FILE topilmadi" >&2; false; }
DB_URL="$(grep -E '^[[:space:]]*DATABASE_URL[[:space:]]*=' "$ENV_FILE" | tail -1 \
  | sed -E 's/^[[:space:]]*DATABASE_URL[[:space:]]*=[[:space:]]*//; s/[[:space:]]+$//; s/\r$//')"
DB_URL="${DB_URL#\"}"; DB_URL="${DB_URL%\"}"; DB_URL="${DB_URL#\'}"; DB_URL="${DB_URL%\'}"
[[ -n "$DB_URL" ]] || { echo "[backup] DATABASE_URL bo'sh" >&2; false; }

# Prisma URL'idagi ?schema=public, connection_limit va h.k. ni libpq (pg_dump) tanimaydi va
# "invalid URI query parameter" bilan yiqiladi. Faqat sslmode qoldiriladi.
PG_URL="${DB_URL%%\?*}"
if [[ "$DB_URL" == *\?* ]]; then
  SSL_PARAM="$(tr '&' '\n' <<<"${DB_URL#*\?}" | grep -E '^sslmode=' | head -1 || true)"
  [[ -n "$SSL_PARAM" ]] && PG_URL="$PG_URL?$SSL_PARAM"
fi

STEP="papkani tayyorlash"
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
umask 077

STAMP="$(TZ=Asia/Tashkent date '+%Y%m%d-%H%M')"
FILE="$BACKUP_DIR/tiloch-$STAMP-$REASON.dump"

STEP="pg_dump"
PARTIAL="$FILE.partial"
pg_dump --format=custom --compress=9 --no-owner --no-acl --dbname="$PG_URL" --file="$PARTIAL"
# Bo'sh yoki buzilgan fayl "muvaffaqiyatli" ko'rinmasin: arxiv ro'yxatini o'qib ko'ramiz.
pg_restore --list "$PARTIAL" > /dev/null
mv "$PARTIAL" "$FILE"

ENCRYPTED="yo'q"
if [[ -n "${BACKUP_PASSPHRASE:-}" ]]; then
  STEP="shifrlash"
  PARTIAL="$FILE.enc"
  openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -in "$FILE" -out "$FILE.enc" -pass env:BACKUP_PASSPHRASE
  PARTIAL=""
  rm -f "$FILE"
  FILE="$FILE.enc"
  ENCRYPTED="ha"
fi

SIZE_BYTES="$(stat -c %s "$FILE")"
SIZE_HUMAN="$(numfmt --to=iec --suffix=B "$SIZE_BYTES" 2>/dev/null || echo "${SIZE_BYTES}B")"

STEP="eski nusxalarni tozalash"
find "$BACKUP_DIR" -maxdepth 1 -type f -name 'tiloch-*.dump*' ! -name '*.partial' -mtime "+$KEEP_DAYS" -delete

# Qo'shimcha ma'lumot (xato bo'lsa backup to'xtamaydi).
USERS="$(psql "$PG_URL" -Atqc "select count(*) from users" 2>/dev/null || echo '?')"
if grep -qE '^[[:space:]]*SENTRY_DSN[[:space:]]*=[[:space:]]*["'"'"']?[^"'"'"'[:space:]]+' "$ENV_FILE"; then
  SENTRY="yoqilgan"
else
  SENTRY="O'CHIQ (SENTRY_DSN bo'sh)"
fi

echo "[backup] tayyor: $FILE ($SIZE_HUMAN), users=$USERS, sentry=$SENTRY"

if [[ $TG_ENABLED -eq 1 ]]; then
  STEP="Telegram'ga yuborish"
  CAPTION="✅ Tiloch backup
Sabab: $REASON
Vaqt: $(TZ=Asia/Tashkent date '+%Y-%m-%d %H:%M') (Toshkent)
Hajm: $SIZE_HUMAN · Foydalanuvchilar: $USERS
Shifrlangan: $ENCRYPTED · Sentry: $SENTRY"
  if (( SIZE_BYTES > TG_MAX_BYTES )); then
    tg_message "⚠️ Tiloch backup $SIZE_HUMAN — Telegram chegarasidan katta, faqat serverda saqlandi: $FILE
$CAPTION"
  else
    RESP="$(curl -sS -m 300 \
      --form-string "chat_id=$BACKUP_CHAT_ID" \
      --form-string "caption=$CAPTION" \
      -F "document=@$FILE" \
      "https://api.telegram.org/bot${BACKUP_BOT_TOKEN}/sendDocument")"
    if ! grep -q '"ok":true' <<<"$RESP"; then
      echo "[backup] Telegram javobi: $RESP" >&2
      # Deploy oldidagi backup'da nusxa serverda bor; Telegram xatosi deploy'ni to'xtatmasin.
      if [[ "${BACKUP_TG_OPTIONAL:-0}" == "1" ]]; then
        echo "[backup] OGOHLANTIRISH: Telegram'ga yuborilmadi, nusxa serverda: $FILE" >&2
      else
        false
      fi
    fi
  fi
else
  echo "[backup] Telegram sozlanmagan ($CONFIG_FILE): nusxa faqat serverda saqlandi."
fi
