# Pitch Exchange frontend

Round 3 views live here. The shared event entry point, navigation, styles, and Vite configuration live at the repository root.

From the root, start FastAPI on port 8000, then run `npm run dev:event` for frontend hot reload. Vite proxies relative `/api` requests to FastAPI. For a single-server build, run `npm run build:event` and start FastAPI to serve the generated files.

For browser-only demos, run `npm run dev:event:mock`. See the [Round 3 guide](../README.md) for the complete rehearsal and test setup.
