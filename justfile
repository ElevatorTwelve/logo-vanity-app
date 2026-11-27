# Vertice-3D tasks. Run `just` to list them. Set PORT to use another port (default 4173).

port := env_var_or_default("PORT", "4173")

default: list

# List the recipes
list:
    @just --list

# Install the dependencies
install:
    npm install

# Start the server in the background (PID in .run/server.pid, log in .run/server.log)
start:
    #!/usr/bin/env bash
    set -eu
    mkdir -p .run
    # Only a live process that really is our node server.js counts (a stale PID file may name a reused PID).
    if [ -f .run/server.pid ] && kill -0 "$(cat .run/server.pid)" 2>/dev/null && ps -p "$(cat .run/server.pid)" -o command= | grep -q "server.js"; then
      echo "Already running (PID $(cat .run/server.pid)) at http://127.0.0.1:{{port}}. Use 'just stop' first."
      exit 0
    fi
    rm -f .run/server.pid
    PORT={{port}} nohup node server.js >> .run/server.log 2>&1 &
    echo $! > .run/server.pid
    sleep 1
    if kill -0 "$(cat .run/server.pid)" 2>/dev/null; then
      echo "Started (PID $(cat .run/server.pid)): http://127.0.0.1:{{port}}"
    else
      rm -f .run/server.pid
      echo "The server did not start. See .run/server.log:"
      tail -n 5 .run/server.log
      exit 1
    fi

# Open the app in the default browser
open:
    #!/usr/bin/env bash
    set -eu
    url="http://127.0.0.1:{{port}}"
    if command -v open >/dev/null 2>&1; then open "$url"; else xdg-open "$url"; fi

# Stop the server started by `just start`
stop:
    #!/usr/bin/env bash
    set -u
    if [ ! -f .run/server.pid ]; then echo "Not running."; exit 0; fi
    pid="$(cat .run/server.pid)"
    rm -f .run/server.pid
    # Only stop the process if it is still our node server (the PID may have been reused).
    if kill -0 "$pid" 2>/dev/null && ps -p "$pid" -o command= | grep -q "server.js"; then
      kill "$pid"
      for _ in $(seq 1 50); do kill -0 "$pid" 2>/dev/null || break; sleep 0.1; done
      if kill -0 "$pid" 2>/dev/null; then echo "PID $pid is still running after 5 s."; exit 1; fi
      echo "Stopped (PID $pid)."
    else
      echo "Not running (removed a stale PID file)."
    fi

# Run all test suites in order
test:
    #!/usr/bin/env bash
    set -eu
    node tests/ingest.test.mjs
    node tests/server.test.mjs
    node tests/scene-graph.test.mjs
    SAMPLES=16 node tests/render.test.mjs
    node tests/presets.test.mjs
    node tests/ui.test.mjs
    PORT=4301 node tests/v2-geometry.test.mjs
    PORT=4322 node tests/v2-scene.test.mjs
    PORT=4303 node tests/v2-animation.test.mjs
    PORT=4304 node tests/v2-lighting.test.mjs
    PORT=4305 node tests/v2-presets.test.mjs
    PORT=4311 node tests/r2-viewport.test.mjs
    PORT=4312 node tests/r2-scene.test.mjs
    PORT=4313 node tests/r2-lighting.test.mjs
    for f in tests/r3-*.test.mjs; do
      [ -e "$f" ] || continue
      node "$f"
    done
    PORT=4401 node tests/r4-area-light.test.mjs
    PORT=4402 node tests/r4-camera.test.mjs

# Render the preset rollover loops again (public/preset-loops)
loops:
    npm run loops
