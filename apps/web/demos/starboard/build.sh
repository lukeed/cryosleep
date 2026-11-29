#!/bin/sh
set -e
mkdir -p dist
sed "s/{{built}}/$(date -u +%Y-%m-%dT%H:%MZ)/" src/index.html > dist/index.html
echo "built dist/index.html"
