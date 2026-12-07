#!/usr/bin/env bash
# =============================================================================
# Deploy AN TOAN CHI DANH CHO PRODUCTION — seeding.markeeai.com (Host APP 10.120.60.26).
# Nhanh bat buoc: main | Database: Production (10.30.194.82)
# TUYET DOI KHONG dung script nay cho ban Dev ca nhan (dev.seeding.markeeai.com).
#   - BUILD image moi TRUOC khi dung container dang chay -> khong downtime khi build.
#   - Build LOI -> dung luon, khong dung container dang chay.
#   - Tu VERIFY sau khi doi; neu ban moi khong len -> TU ROLLBACK ve ban cu.
#
# Dung:
#   bash deploy.sh frontend     # chi cap nhat giao dien Production
#   bash deploy.sh backend      # chi cap nhat API Production
#   bash deploy.sh all          # backend roi frontend Production
# =============================================================================
set -uo pipefail
cd /opt/apps/seeding_markeeai/scraper-linkedin || { echo "Sai thu muc du an"; exit 1; }

# Guard 1: Khoa cung nhanh main (chong deploy nham nhanh dev len host APP)
CURRENT_BRANCH=$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo "unknown")
if [ "$CURRENT_BRANCH" != "main" ] && [ "${ALLOW_NON_MAIN_DEPLOY:-0}" != "1" ]; then
  echo "!! TU CHOI DEPLOY PRODUCTION: Dang o nhanh '$CURRENT_BRANCH' (bat buoc nhanh 'main')."
  exit 1
fi

# Guard 2: Xac thuc DB Production & chan tuyet doi cau hinh DB dev tren host Production
for env_file in linkedin_group_crawler/.env linkedin_group_crawler/.env.local; do
  if [ -f "$env_file" ] && grep -Eq "^(SUPABASE_URL|DATABASE_URL|DIRECT_DATABASE_URL)=.*(-dev|dev-|dev\.)" "$env_file"; then
    echo "!! TU CHOI DEPLOY PRODUCTION: Phat hien cau hinh DB dev trong $env_file."
    exit 1
  fi
done
if [ -f linkedin_group_crawler/.env ] && ! grep -Eq "seeding\.db\.markeeai\.com|10\.30\.194\.82" linkedin_group_crawler/.env; then
  echo "!! TU CHOI DEPLOY PRODUCTION: linkedin_group_crawler/.env khong tro dung Production DB."
  exit 1
fi

SVC="${1:-frontend}"
ROUTER=seeding-router
COMPOSE="docker compose -f docker-compose.yml"

verify() { # $1=path  $2=nhan ; coi 200 hoac 401 (can auth) la "song"
  local code
  code=$(curl -s -m 10 -o /dev/null -w '%{http_code}' "http://localhost:8080$1" 2>/dev/null || echo 000)
  echo "    verify $2 -> HTTP $code"
  [ "$code" = "200" ] || [ "$code" = "401" ]
}

deploy_one() { # $1=service  $2=path verify
  local svc="$1" check="$2" img="seeding-app-$1:latest"
  echo "==> [PROD/$svc] Danh dau ban rollback + BUILD ban moi (web cu van chay)..."
  docker tag "$img" "seeding-app-$svc:rollback" 2>/dev/null || true
  if ! $COMPOSE build "$svc"; then
    echo "!! [PROD/$svc] BUILD LOI — KHONG dung container dang chay, web van song. Dung."
    return 1
  fi
  echo "==> [PROD/$svc] Doi sang container moi + reload router..."
  $COMPOSE up -d --no-deps "$svc"
  docker exec "$ROUTER" nginx -s reload 2>/dev/null || true
  local ok=0 i
  for i in $(seq 1 30); do
    if verify "$check" "$svc"; then ok=1; break; fi
    sleep 1
  done
  if [ "$ok" != "1" ]; then
    echo "!! [PROD/$svc] Ban moi KHONG len — ROLLBACK ve ban cu..."
    docker tag "seeding-app-$svc:rollback" "$img"
    $COMPOSE up -d --no-deps "$svc"
    docker exec "$ROUTER" nginx -s reload 2>/dev/null || true
    verify "$check" "$svc(rollback)"
    return 1
  fi
  echo "==> [PROD/$svc] OK."
}

case "$SVC" in
  frontend) deploy_one frontend /all-platform/inbox ;;
  backend)  deploy_one backend  /api/all-platform/fb/sessions ;;
  all)      deploy_one backend /api/all-platform/fb/sessions && deploy_one frontend /all-platform/inbox ;;
  *) echo "Dung: bash deploy.sh [frontend|backend|all]"; exit 1 ;;
esac
echo "HOAN TAT DEPLOY PRODUCTION ($SVC)."
