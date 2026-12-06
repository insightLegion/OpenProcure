#!/usr/bin/env bash
# Publish the A/B/C designs with a fresh sample to GitHub Pages (branch gh-pages). Run from the repo root on the box.
set -euo pipefail
site=$(mktemp -d)
cp -r app/static/. "$site"/
"${PYTHON:-python3}" etl/sample.py "$site"
touch "$site/.nojekyll"
url=$(git remote get-url origin)
cd "$site"
git init -q -b gh-pages && git add -A
git -c user.name="$(git -C "$OLDPWD" config user.name)" -c user.email="$(git -C "$OLDPWD" config user.email)" commit -qm "Pages: designs A, B, C with a sample of $(date -u +%F)"
git push -qf "$url" gh-pages   # gh-pages holds only the built site; it is replaced on every publish
rm -rf "$site"
