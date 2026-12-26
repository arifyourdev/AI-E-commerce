#!/bin/sh
# Runs once, when the postgres volume is first created.
# Creates <POSTGRES_DB>_test for integration tests, so tests never touch dev data.
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -c "CREATE DATABASE \"${POSTGRES_DB}_test\" OWNER \"${POSTGRES_USER}\";"
