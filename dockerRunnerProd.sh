#!/bin/sh

(cd frontend && exec node --run start) &
frontend_pid=$!

node --run start &
backend_pid=$!

wait "$frontend_pid" "$backend_pid"
echo "application exited with exit code $?..."
