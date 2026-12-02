# Oddsplug Server (`oddsplug_server`) — Claude Code Guidelines

## Project Overview
This repository is the backend server for **Oddsplug**, built with TypeScript and Node.js (`src/app.ts`), organized into `controllers`, `routes`, `services`, `consumers`, `infrastructure`, `middlewares`, `types`, and `utils`, along with `protos/oddsplug.proto` and reference data in `assets/`.
- **Integration Boundary:** This service exposes HTTP/API endpoints consumed by `oddsplug_website` and may interact with messaging/gRPC/data layers defined in `src/` and `protos/`. Keep edits scoped to `oddsplug_server` unless an API contract or proto/payload schema explicitly requires coordination with `oddsplug_website`.

## Architecture & Editing Rules
1. **Follow Existing Layering:** Place changes in the matching layer under `src/` (`routes` -> `controllers` -> `services` / `consumers` / `infrastructure` / `middlewares` / `types` / `utils`). Avoid introducing new frameworks or altering unrelated modules.
2. **Respect Contracts & Assets:** Keep `protos/oddsplug.proto`, request/response shapes, and `assets/` definitions (`markets.json`, `countries.json`, `bookmakers/`, etc.) consistent when modifying endpoints or consumers.
3. **Tests:** Check `src/tests` and `jest.config.js` when modifying business logic or API handlers.

## Token & Context Hygiene
- Do not inspect `node_modules/`, `build/`, `logs/`, `tmp/`, `yarn-error.log`, or `*.zip` archives (`_deploy.zip`, `build_deploy.zip`) unless explicitly asked.
- Never read, display, or modify secrets inside `.env`.

## Workflow & Safety
- Make targeted, minimal edits for the requested task.
- Summarize modified files and any API, consumer, or schema impacts after making changes.
- Do not run destructive git commands or edit deployment scripts (`deploy_all.sh`, `deploy_to_namecheap.sh`, `deploy_to_vps.sh`, `push_to_ghcr.sh`, `Dockerfile*`, `docker-compose.yml`) unless explicitly requested.
