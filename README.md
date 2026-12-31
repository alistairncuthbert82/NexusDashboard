# Nexus Dashboard

Nexus Dashboard is a terminal/hacker-themed command center application with multiple AI agents (NEXUS, ARCHITECT, FORGE, SENTINEL, PIXEL).

## Getting Started

### Prerequisites
- Node.js 22+
- npm (usually included with Node.js)

### Running the Application

1. **Start the backend API server:**
   ```bash
   cd F:\AI-Projects\NexusDashboard
   node server/index.mjs
   ```
   This will start the API server on `http://localhost:3001`

2. **Start the frontend development server:**
   ```bash
   cd F:\AI-Projects\NexusDashboard
   npm run dev
   ```
   This will start the Vite development server on `http://localhost:5173`

3. **Access the application:**
   Open your browser and navigate to `http://localhost:5173`

### Environment Configuration

Make sure you have a `.env` file in the project root with:
```
OPEN_WEBUI_URL=http://127.0.0.1:3000
OPEN_WEBUI_API_KEY=<your-rotated-api-key>
PORT=3001
```

### Troubleshooting

If you see a blank screen with colored background:
1. Ensure both frontend and backend servers are running
2. Check browser console for errors (F12 developer tools)
3. Verify the API endpoints are accessible at `http://localhost:3001/health`
4. Make sure Open WebUI is running at `http://127.0.0.1:3000` if using AI features

### Proxy Configuration Fix

If you encounter connection issues between frontend and backend, ensure the Vite proxy configuration in `vite.config.ts` is set up correctly:

```typescript
export default defineConfig({
  plugins: [react()],
  
  server: {
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3001',
        changeOrigin: true,
      },
    },
  },
})
```

The proxy forwards requests from `http://localhost:5173/api` to `http://localhost:3001/api`, enabling communication between frontend and backend.

## Project Structure
- `server/index.mjs` - Express backend API server
- `src/` - React frontend source code
- `public/` - Static assets
- `dist/` - Built production files
- `forge-workspace/` - FORGE Development Studio workspace directory

## Features
- Terminal/hacker-themed UI with phosphor-glow effects
- Multi-agent chat interface (NEXUS, ARCHITECT, FORGE, SENTINEL, PIXEL)
- FORGE Development Studio for code editing
- Pixel image generation and editing
- Real-time AI chat integration

## Quick Test Script

Run `node troubleshoot.js` to verify your setup.
