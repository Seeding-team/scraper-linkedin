#!/usr/bin/env bash
# =============================================================================
# Deploy AN TOAN CHI DANH CHO DEV CA NHAN — dev.seeding.markeeai.com (Host DEV 10.30.50.29).
# Nhanh bat buoc: dev | Database: Dev Supabase rieng (10.30.195.32:5462)
# TUYET DOI KHONG dung script nay cho nhanh main hoac DB Production.
#
# Dung:
#   bash deploy-dev.sh frontend     # chi cap nhat giao dien Dev
#   bash deploy-dev.sh backend      # chi cap nhat API Dev
#   bash deploy-dev.sh all          # backend roi frontend Dev
# =============================================================================
set -uo pipefail
cd /opt/apps/seeding_markeeai/scraper-linkedin || { echo "Sai thu muc du an"; exit 1; }

# Guard 1: Khoa cung nhanh dev (chong deploy nham nhanh main len host DEV)
CURRENT_BRANCH=$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo "unknown")
if [ "$CURRENT_BRANCH" != "dev" ] && [ "${ALLOW_NON_DEV_DEPLOY:-0}" != "1" ]; then
  echo "!! TU CHOI DEPLOY DEV: Dang o nhanh '$CURRENT_BRANCH' (bat buoc nhanh 'dev')."
  exit 1
fi

# Guard 2: Xac thuc DB Dev rieng (seeding-dev-test / 10.30.195.32)
if [ -f linkedin_group_crawler/.env ] && ! grep -Eq "seeding-dev-test\.db\.markeeai\.com|10\.30\.195\.32" linkedin_group_crawler/.env; then
  echo "!! TU CHOI DEPLOY DEV: linkedin_group_crawler/.env khong tro dung DB Dev (seeding-dev-test / 10.30.195.32)."
  exit 1
fi

SVC="${1:-all}"
COMPOSE_DEV="docker compose -f docker-compose.dev.yml"
COMPOSE_8080="docker compose -f docker-compose.yml"

deploy_dev_pair() {
  local svc="$1" dev_svc="$1-dev"
  echo "==> [DEV/$dev_svc] Build & recreate stack dev.seeding.markeeai.com..."
  $COMPOSE_DEV build "$dev_svc" || return 1
  $COMPOSE_DEV up -d --no-deps --force-recreate "$dev_svc" || return 1

  echo "==> [DEV/$svc] Build & recreate stack router 8080 (Dev-only)..."
  $COMPOSE_8080 build "$svc" || true
  $COMPOSE_8080 up -d --no-deps --force-recreate "$svc" || true
  docker exec seeding-router nginx -s reload 2>/dev/null || true
}

case "$SVC" in
  frontend) deploy_dev_pair frontend ;;
  backend)  deploy_dev_pair backend ;;
  all)      deploy_dev_pair backend && deploy_dev_pair frontend ;;
  *) echo "Dung: bash deploy-dev.sh [frontend|backend|all]"; exit 1 ;;
esac
echo "HOAN TAT DEPLOY DEV ($SVC)."
