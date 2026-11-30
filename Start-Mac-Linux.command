#!/bin/bash
cd "$(dirname "$0")"
if ! command -v node >/dev/null; then
  echo "Node.js is not installed. Get the LTS version from https://nodejs.org"
  read -p "Press Enter to exit"; exit 1
fi
[ -d node_modules ] || { echo "First run: installing..."; npm install || exit 1; }
( sleep 3; (open http://localhost:3000 || xdg-open http://localhost:3000) >/dev/null 2>&1 ) &
echo "Sticker Studio running at http://localhost:3000 (Ctrl+C to stop)"
node server.js
