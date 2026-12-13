# Host Deployment Templates (laptop worker)

Templates for running the content-pipeline API worker on a host/laptop outside a
full repo deployment. Copied verbatim from a working laptop deployment
(2026-12-08). They contain **no credentials**: gateway base URL and auth token
are read at runtime from the machine's existing Claude Code user config
(`~/.claude/settings.json` env block), never written to these files.

- `claude-cli-wrapper.sh` — wrapper around the local `claude` CLI used by
  `api/src/providers/claudeCliLlm.ts`. Pins the target gateway (bella) and the
  allowed models (`glm-5.3-flash`; `deepseek-v4.1-flash` only for archive-batch
  429/529 downgrade via `api/src/lib/archiveBatch.ts`), normalizes
  `--output-format json` results to the final `type=result` object, and emits a
  structured `gw_status=429|529` marker on the error control plane only
  (never scans successful meeting content). Audit log contains timestamps,
  gateway host, model, exit code and gw_status only — no content, no secrets.
- `run-worker.sh` — launchd entrypoint: runs the API worker under
  `caffeinate -i` so the worker is not suspended by system idle sleep.

Install: copy both to the host worker dir, `chmod +x`, and point the launchd
agent at `run-worker.sh`. Keep the host copies as the source of truth; these
templates exist so the deployment scripts are versioned with the repo.

See [时光小笺](source-moments.md) for the optional, host-bound job on the primary laptop worker.
