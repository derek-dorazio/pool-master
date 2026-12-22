#!/bin/bash
# dev-start.sh — starts all Docker infrastructure, runs migrations, and launches services.
# Usage: npm run dev:start  (or ./scripts/dev-start.sh)

set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
COMPOSE_FILE="$PROJECT_ROOT/infrastructure/docker/docker-compose.dev.yml"

BOLD="\033[1m"
DIM="\033[2m"
GREEN="\033[32m"
CYAN="\033[36m"
YELLOW="\033[33m"
RESET="\033[0m"

echo ""
echo -e "${BOLD}╔══════════════════════════════════════════════════════════════╗${RESET}"
echo -e "${BOLD}║              PoolMaster — Dev Environment                   ║${RESET}"
echo -e "${BOLD}╚══════════════════════════════════════════════════════════════╝${RESET}"
echo ""

# --- 1. Copy .env if not present ---
if [ ! -f "$PROJECT_ROOT/.env" ]; then
  echo -e "${CYAN}[1/4]${RESET} Creating .env from .env.example..."
  cp "$PROJECT_ROOT/.env.example" "$PROJECT_ROOT/.env"
  # JWT_SECRET ships blank: .env.example is committed and a signing key must
  # never be. Blank is not a usable default either — the auth guard calls
  # readJwtSecret() at plugin registration, so core-api refuses to boot until
  # the copy carries a real value. Generate one here, which is the only point
  # where the file is created. .env is gitignored (see .gitignore "Environment"),
  # so the value stays on this machine.
  generated_jwt_secret="$(node -e "console.log(require('crypto').randomBytes(48).toString('base64'))")"
  # Base64 never contains | or &, so neither the sed delimiter nor the
  # replacement needs escaping. -i.bak then rm is portable across GNU and BSD
  # sed, which disagree about -i with no argument.
  sed -i.bak "s|^JWT_SECRET=$|JWT_SECRET=${generated_jwt_secret}|" "$PROJECT_ROOT/.env"
  rm -f "$PROJECT_ROOT/.env.bak"
  echo -e "       Generated a local JWT_SECRET ${DIM}(48 random bytes)${RESET}"
  # The root admin the API makes on the empty database (#3293): its password, in .env only.
  generated_admin_password="$(node -e "console.log(require('crypto').randomBytes(12).toString('hex'))")"
  sed -i.bak "s|^FIRST_ROOT_ADMIN_PASSWORD=$|FIRST_ROOT_ADMIN_PASSWORD=${generated_admin_password}|" "$PROJECT_ROOT/.env"
  rm -f "$PROJECT_ROOT/.env.bak"
  echo -e "       Generated the first root admin's password ${DIM}(FIRST_ROOT_ADMIN_PASSWORD in .env)${RESET}"
else
  echo -e "${CYAN}[1/4]${RESET} .env exists ${DIM}(skipping)${RESET}"
fi

# --- 2. Start Docker containers ---
echo -e "${CYAN}[2/4]${RESET} Starting Docker containers..."
docker compose -f "$COMPOSE_FILE" up -d postgres mailpit 2>&1 | tail -3
echo -n "       Waiting for PostgreSQL..."
until docker exec docker-postgres-1 pg_isready -U postgres -q 2>/dev/null; do
  sleep 1
done
echo -e " ${GREEN}ready${RESET}"

# --- 3. Generate Prisma client + run migrations ---
echo -e "${CYAN}[3/4]${RESET} Running Prisma migrations..."
cd "$PROJECT_ROOT/packages/core-api"
npx prisma generate --schema=prisma/schema.prisma 2>/dev/null
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/poolmaster npx prisma migrate dev --skip-generate 2>&1 | grep -E "applied|already in sync|Your database" | head -1
cd "$PROJECT_ROOT"

# --- 4. Print endpoints and start services ---
echo -e "${CYAN}[4/4]${RESET} Launching services..."
echo ""
echo -e "${BOLD}╔══════════════════════════════════════════════════════════════╗${RESET}"
echo -e "${BOLD}║  SERVICES                                                   ║${RESET}"
echo -e "${BOLD}╟──────────────────────────────────────────────────────────────╢${RESET}"
echo -e "${BOLD}║${RESET}  ${GREEN}Webapp${RESET}            ${BOLD}http://localhost:5173${RESET}                    ${BOLD}║${RESET}"
echo -e "${BOLD}║${RESET}  ${GREEN}Core API${RESET}          ${BOLD}http://localhost:3000${RESET}  ${DIM}(monolith)${RESET}        ${BOLD}║${RESET}"
echo -e "${BOLD}╟──────────────────────────────────────────────────────────────╢${RESET}"
echo -e "${BOLD}║  INFRASTRUCTURE                                             ║${RESET}"
echo -e "${BOLD}╟──────────────────────────────────────────────────────────────╢${RESET}"
echo -e "${BOLD}║${RESET}  ${YELLOW}PostgreSQL${RESET}        localhost:${BOLD}5432${RESET}  ${DIM}poolmaster/postgres${RESET}    ${BOLD}║${RESET}"
echo -e "${BOLD}╟──────────────────────────────────────────────────────────────╢${RESET}"
echo -e "${BOLD}║  DEV TOOLS — open in browser                                ║${RESET}"
echo -e "${BOLD}╟──────────────────────────────────────────────────────────────╢${RESET}"
echo -e "${BOLD}║${RESET}  ${GREEN}Mailpit (Email)${RESET}   ${BOLD}http://localhost:8025${RESET}  ${DIM}View sent emails${RESET}  ${BOLD}║${RESET}"
echo -e "${BOLD}║${RESET}  ${DIM}Prisma Studio${RESET}      ${DIM}npm run db:studio${RESET}      ${DIM}Browse database${RESET}  ${BOLD}║${RESET}"
echo -e "${BOLD}╟──────────────────────────────────────────────────────────────╢${RESET}"
echo -e "${BOLD}║  CLI ACCESS                                                 ║${RESET}"
echo -e "${BOLD}╟──────────────────────────────────────────────────────────────╢${RESET}"
echo -e "${BOLD}║${RESET}  ${DIM}PostgreSQL CLI${RESET}    ${DIM}docker exec -it docker-postgres-1 psql -U postgres -d poolmaster${RESET}${BOLD}║${RESET}"
echo -e "${BOLD}║${RESET}  ${DIM}LocalStack${RESET}        ${DIM}localhost:4566  (npm run dev:infra:all)${RESET} ${BOLD}║${RESET}"
echo -e "${BOLD}╚══════════════════════════════════════════════════════════════╝${RESET}"
echo ""
echo -e "${DIM}Press Ctrl+C to stop all services${RESET}"
echo ""

npm run dev
