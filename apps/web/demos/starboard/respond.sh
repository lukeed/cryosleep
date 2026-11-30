#!/bin/sh
# Answers one HTTP request from dist/; nc runs it once for each connection.
read -r method path _
echo "$method $path" >&2
file="dist${path%%\?*}"
case "$file" in */) file="${file}index.html" ;; esac
if [ -f "$file" ]; then
	printf 'HTTP/1.0 200 OK\r\nContent-Type: text/html\r\n\r\n'
	cat "$file"
else
	printf 'HTTP/1.0 404 Not Found\r\nContent-Type: text/plain\r\n\r\nnot found\n'
fi
