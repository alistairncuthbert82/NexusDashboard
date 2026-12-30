NEXUS COMMAND CENTRE - Docker Compose overlay

1. Back up F:\AI-Projects\NexusDashboard first.
2. Extract these files into F:\AI-Projects\NexusDashboard, merging with your existing React project.
   The supplied server/index.mjs REPLACES the existing proxy; back it up first.
3. Keep your existing .env with OPEN_WEBUI_API_KEY=<your ROTATED key>.
   .env is deliberately excluded from the Docker image; Compose passes it only to the API container.
4. Check Docker Desktop is running, and ai-agents network and open-webui container exist.
5. In PowerShell:
   cd F:\AI-Projects\NexusDashboard
   docker network inspect ai-agents
   docker compose config --quiet
   docker compose up -d --build
   docker compose ps
6. Open http://localhost:5180
7. Test: Invoke-RestMethod http://localhost:5180/api/health
8. Troubleshooting: docker compose logs --tail 100 nexus-api nexus-dashboard
9. Updates: docker compose up -d --build
10. Stop only these two containers: docker compose stop

IMPORTANT:
- No existing Open WebUI / Open Terminal containers are recreated.
- The web UI is bound to localhost:5180, not the old Vite dev port.
- GPU metrics endpoint deliberately returns HTTP 503 until a safe Docker-compatible GPU collector is configured.
- Existing frontend /api/chat calls work through nginx to the API container.
- Backend proxy supports text chat, not terminal tools, image generation, or automatic web-search features.
- If your project has additional build-time assets or files outside src/public, adapt Dockerfile.web COPY instructions.
- Keep .env out of Git and do not share it.
