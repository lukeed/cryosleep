#!/bin/sh
# Serves dist/ on port 8080, and prints each request it answers.
chmod +x respond.sh
echo "serving dist/ on http://localhost:8080"
exec nc -lk -p 8080 -e "$PWD/respond.sh"
