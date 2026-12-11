#!/usr/bin/env bash
#
# Kunlik backup'ni serverda o'rnatadi. deploy.yml har deploy'da chaqiradi, shuning uchun
# idempotent: qayta ishga tushirish hech narsani buzmaydi.
#
#   - pg_dump yo'q bo'lsa postgresql-client o'rnatadi;
#   - /etc/tiloch-backup.env ni yozadi (BACKUP_* env o'zgaruvchilari berilgan bo'lsa, GitHub
#     secret'laridan; bo'sh kelsa eski fayl saqlanadi, shunda secret o'chirilsa backup to'xtamaydi);
#   - systemd timer: har kuni 03:00 Toshkent vaqtida scripts/backup.sh daily.
#     Persistent=true: server o'sha paytda o'chiq bo'lsa, yoqilganda o'tkazib yuborilgan backup bajariladi.

set -Eeuo pipefail

APP_DIR="${APP_DIR:-/var/www/tilochai-backend}"
CONFIG_FILE=/etc/tiloch-backup.env

if ! command -v pg_dump >/dev/null 2>&1; then
  echo "[install-backup] pg_dump yo'q, postgresql-client o'rnatilmoqda"
  DEBIAN_FRONTEND=noninteractive apt-get update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq postgresql-client
fi

if [[ -n "${BACKUP_BOT_TOKEN:-}" || -n "${BACKUP_CHAT_ID:-}" || -n "${BACKUP_PASSPHRASE:-}" ]]; then
  umask 077
  {
    echo "# deploy.yml yozadi (GitHub secrets). Qo'lda o'zgartirsangiz, keyingi deploy ustidan yozadi."
    [[ -n "${BACKUP_BOT_TOKEN:-}" ]] && echo "BACKUP_BOT_TOKEN=$BACKUP_BOT_TOKEN"
    [[ -n "${BACKUP_CHAT_ID:-}" ]] && echo "BACKUP_CHAT_ID=$BACKUP_CHAT_ID"
    [[ -n "${BACKUP_PASSPHRASE:-}" ]] && echo "BACKUP_PASSPHRASE=$BACKUP_PASSPHRASE"
    true
  } > "$CONFIG_FILE.tmp"
  mv "$CONFIG_FILE.tmp" "$CONFIG_FILE"
  chmod 600 "$CONFIG_FILE"
  echo "[install-backup] $CONFIG_FILE yangilandi"
fi

cat > /etc/systemd/system/tiloch-backup.service <<EOF
[Unit]
Description=Tiloch database backup
After=network-online.target postgresql.service
Wants=network-online.target

[Service]
Type=oneshot
WorkingDirectory=$APP_DIR
ExecStart=/usr/bin/env bash $APP_DIR/scripts/backup.sh daily
Nice=10
EOF

cat > /etc/systemd/system/tiloch-backup.timer <<'EOF'
[Unit]
Description=Daily Tiloch database backup (03:00 Asia/Tashkent)

[Timer]
OnCalendar=*-*-* 03:00:00 Asia/Tashkent
Persistent=true
RandomizedDelaySec=300

[Install]
WantedBy=timers.target
EOF

systemctl daemon-reload
systemctl enable --now tiloch-backup.timer >/dev/null
echo "[install-backup] timer: $(systemctl show tiloch-backup.timer -p NextElapseUSecRealtime --value 2>/dev/null || echo '?')"
