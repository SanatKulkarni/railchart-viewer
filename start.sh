#!/usr/bin/env sh
set -e
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo ""
  echo "Node.js is not installed yet."
  echo "  • macOS:   brew install node"
  echo "  • Android: pkg install nodejs   (in Termux)"
  echo "  • Linux:   sudo apt install nodejs"
  echo ""
  exit 1
fi

echo "Starting RailChart on http://localhost:3000 ..."
echo "Keep this terminal open while using the app. Press Ctrl+C to stop."
echo ""

(
  sleep 1
  if command -v open >/dev/null 2>&1; then
    open "http://localhost:3000" >/dev/null 2>&1 || true
  elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open "http://localhost:3000" >/dev/null 2>&1 || true
  fi
) &

exec node server.js
