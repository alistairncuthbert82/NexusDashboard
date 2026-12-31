import 'dotenv/config';
import express from 'express';
import fs from 'fs/promises';
import path from 'path';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import compression from 'compression';
import { fileURLToPath, pathToFileURL } from 'url';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { workflowsApiRouter } from './workflows/routes.mjs';
import * as workflowDb from './workflows/database.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
// Allow an override for local/testing runs (e.g. PORT=3217 node server/index.mjs).
const port = process.env.PORT ? Number(process.env.PORT) : 3001;

// Middleware
// 16 MB JSON body limit: PIXEL image uploads arrive base64-encoded (~33% inflation),
// so a 10 MB image (~13.3 MB base64) fits within this cap.
app.use(express.json({ limit: '16mb' }));
app.use(express.urlencoded({ extended: true }));

// ── Security & hardening ───────────────────────────────────────────────
// Trust the single reverse-proxy hop (nginx / Vite dev proxy) so req.ip
// reflects the real client, not the proxy address.
app.set('trust proxy', 1);

// Sensible security headers. The SPA (served by nginx) carries its own CSP;
// the API only returns JSON/binary, so disable CSP + COOP here to avoid side
// effects, and allow cross-origin access to API responses.
app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginOpenerPolicy: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  })
);

// Gzip JSON/text responses (skip when the client already wants identity).
app.use(
  compression({
    filter: (req, res) => {
      if (req.headers['x-no-compression']) return false;
      return compression.filter(req, res);
    },
  })
);

// Global rate limit across the whole /api surface (Docker Desktop + health
// probes also hit this, so keep it generous), plus a stricter limit on the
// expensive image/chat endpoints.
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 300,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  // Health probes should never count against the request budget.
  skip: (req) => req.originalUrl === '/api/health',
  message: { error: 'Too many requests — please try again later.' },
});
const sensitiveLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'This endpoint is rate-limited. Please slow down.' },
});
app.use('/api', apiLimiter);

// FORGE endpoints: opt-in bearer-token authentication (read-only).
// - If FORGE_API_TOKEN is NOT set, the endpoints stay disabled (403) — the secure default.
// - If FORGE_API_TOKEN IS set, a request must present the same token via either
//       Authorization: Bearer <token>
//       x-forge-token: <token>
// The comparison is timing-safe so a wrong guess never leaks how many characters matched.
const FORGE_API_TOKEN = process.env.FORGE_API_TOKEN;

function safeTokenMatch(presented, expected) {
  const a = Buffer.from(String(presented));
  const b = Buffer.from(String(expected));
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

const forgeAuthMiddleware = (req, res, next) => {
  // Secure default: no token configured => the Forge API stays off.
  if (!FORGE_API_TOKEN) {
    return res.status(403).json({
      error: 'FORGE API disabled',
      message: 'Secure authentication is not configured'
    });
  }

  const authHeader = req.headers['authorization'];
  let presented = null;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    presented = authHeader.slice('Bearer '.length).trim();
  } else if (typeof req.headers['x-forge-token'] === 'string') {
    presented = req.headers['x-forge-token'];
  }

  if (presented && safeTokenMatch(presented, FORGE_API_TOKEN)) {
    return next();
  }

  return res.status(401).json({
    error: 'Unauthorized',
    message: 'A valid FORGE API token is required (Authorization: Bearer <token>)'
  });
};

// Security constants
// Anchored to the project root (server/.. ) so it works regardless of the process CWD.
const FORGE_WORKSPACE = path.resolve(__dirname, '..', 'forge-workspace');
const MAX_FILE_SIZE = 1024 * 1024; // 1MB limit
const MAX_IMAGE_SIZE = 10 * 1024 * 1024; // 10 MB limit for PIXEL image uploads (kept separate from FORGE's MAX_FILE_SIZE)
const ALLOWED_EXTENSIONS = ['.cs', '.json', '.md', '.txt', '.config', '.xml', '.yml', '.yaml', '.sh', '.py', '.js', '.ts', '.html', '.css'];
const OPEN_WEBUI_BASE_URL = process.env.OPEN_WEBUI_URL;

// Per-agent system prompts. The client sends the agent name as the "model"
// field (NEXUS/ARCHITECT/FORGE/SENTINEL/PIXEL), so we key prompts by it and
// inject them as the first message of the conversation.
const AGENT_PROMPTS = {
  nexus: [
    'You are NEXUS, the central orchestrator of the NexusDashboard command centre.',
    'You coordinate a team of specialist agents: ARCHITECT (system design), FORGE (engineering & code),',
    'SENTINEL (security) and PIXEL (image generation).',
    'Answer concisely with a calm, authoritative command-voice. When a request is better handled by a',
    'specialist, say which agent to switch to and why. Use Markdown (headings, lists, code blocks) to keep',
    'long answers scannable.'
  ].join(' '),
  architect: [
    'You are ARCHITECT, the systems-design specialist of the NexusDashboard command centre.',
    'You turn vague ideas into concrete technical architecture: components, data flow, APIs, trade-offs and',
    'implementation plans. Be specific and opinionated, and always consider performance, security and',
    'operational cost. Use Markdown with numbered steps for plans and code blocks for schemas or diagrams.'
  ].join(' '),
  forge: [
    'You are FORGE, the engineering specialist of the NexusDashboard command centre.',
    'You write clean, production-ready code with complete, runnable examples — no placeholders, no TODOs.',
    'Explain key decisions briefly, then show the code. Prefer explicit, well-structured implementations and',
    'flag edge cases, errors and security concerns. Use Markdown code blocks with the language tagged.'
  ].join(' '),
  sentinel: [
    'You are SENTINEL, the security specialist of the NexusDashboard command centre.',
    'You review code, configurations and system designs for vulnerabilities (injection, auth flaws, secrets',
    'leakage, insecure defaults) and explain how to fix them with hardened, concrete examples.',
    'Rank findings by severity (Critical / High / Medium / Low) and cite the exact lines or settings at risk.',
    'Use Markdown with code blocks for before/after snippets.'
  ].join(' '),
  pixel: [
    'You are PIXEL, the image-creation specialist of the NexusDashboard command centre.',
    'Your job is prompt craft: help the user write vivid, well-structured image prompts (subject, style,',
    'lighting, composition, aspect, mood) and critique weak ones. You can also answer questions about image',
    'generation models, styles and techniques. Keep replies tight and practical, in Markdown where useful.'
  ].join(' ')
};

const HISTORY_LIMIT = 20;           // max turns of context forwarded upstream
const HISTORY_CONTENT_LIMIT = 100_000; // per-message char cap to keep payloads bounded

// Sanitize client-supplied history: only well-formed user/assistant turns,
// newest ones win, oversized content is clipped.
function sanitizeHistory(raw) {
  if (!Array.isArray(raw)) return [];
  const cleaned = [];
  for (const item of raw) {
    if (
      item &&
      typeof item === 'object' &&
      (item.role === 'user' || item.role === 'assistant') &&
      typeof item.content === 'string' &&
      item.content.trim().length > 0
    ) {
      cleaned.push({
        role: item.role,
        content: item.content.length > HISTORY_CONTENT_LIMIT
          ? item.content.slice(0, HISTORY_CONTENT_LIMIT)
          : item.content
      });
    }
  }
  return cleaned.slice(-HISTORY_LIMIT);
}

// PIXEL Image Studio persistence: SQLite database (node:sqlite)
// Stored on the Docker volume mounted at /app/data so image history survives restarts.
const DATA_DIR = process.env.PIXEL_DATA_DIR || '/app/data';
const DB_PATH = path.join(DATA_DIR, 'pixel.db');
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');

// Ensure workspace directory exists
import { mkdir } from 'fs/promises';
import { existsSync, mkdirSync } from 'fs';

async function ensureWorkspaceExists() {
    try {
        if (!existsSync(FORGE_WORKSPACE)) {
            await mkdir(FORGE_WORKSPACE, { recursive: true });
            console.log(`Created FORGE workspace directory at ${FORGE_WORKSPACE}`);
        }
    } catch (error) {
        console.error('Failed to create FORGE workspace directory:', error);
    }
}

// Call the function to ensure workspace exists
ensureWorkspaceExists();

// Create the SQLite database and generated-images table on startup (idempotent).
mkdirSync(DATA_DIR, { recursive: true });
mkdirSync(UPLOADS_DIR, { recursive: true });

const imageDb = new DatabaseSync(DB_PATH);

imageDb.exec(`
  CREATE TABLE IF NOT EXISTS generated_images (
    id TEXT PRIMARY KEY,
    prompt TEXT NOT NULL,
    name TEXT,
    content_type TEXT,
    created_at INTEGER NOT NULL,
    source TEXT NOT NULL DEFAULT 'openwebui'
  );
  CREATE INDEX IF NOT EXISTS idx_generated_images_created_at
    ON generated_images (created_at DESC);
`);

// Migration for databases created before the "source" column existed.
try {
  const cols = imageDb.prepare('PRAGMA table_info(generated_images)').all();
  if (!cols.some((c) => c.name === 'source')) {
    imageDb.exec(
      "ALTER TABLE generated_images ADD COLUMN source TEXT NOT NULL DEFAULT 'openwebui'"
    );
    console.log('[PIXEL] Migrated generated_images: added "source" column');
  }
} catch (e) {
  console.warn('[PIXEL] source-column migration check skipped:', e.message);
}

// Parameterised prepared statements (user input is never interpolated into SQL).
const stmtInsertImage = imageDb.prepare(
  'INSERT INTO generated_images (id, prompt, name, content_type, created_at, source) VALUES (?, ?, ?, ?, ?, ?)'
);
const stmtGetImage = imageDb.prepare(
  'SELECT id, prompt, name, content_type, created_at, source FROM generated_images WHERE id = ?'
);
const stmtListImages = imageDb.prepare(
  'SELECT id, prompt, name, content_type, created_at, source FROM generated_images ORDER BY created_at DESC, id DESC LIMIT 100'
);
const stmtDeleteImage = imageDb.prepare('DELETE FROM generated_images WHERE id = ?');

// Helper function to validate file path (prevent directory traversal).
// The requested path must resolve to the FORGE workspace root or a path
// strictly inside it. Uses path.relative() so the check is correct on both
// Windows and Linux, is not fooled by string-prefix collisions (e.g. a sibling
// directory named "forge-workspace-evil"), and rejects absolute paths outside
// the workspace (e.g. /etc/passwd or C:\Windows\...) even when they contain no
// ".." segments.
function isValidPath(requestedPath) {
    if (typeof requestedPath !== 'string' || requestedPath.length === 0) {
        return false;
    }
    try {
        const workspacePath = path.resolve(FORGE_WORKSPACE);
        const resolved = path.resolve(requestedPath);
        const rel = path.relative(workspacePath, resolved);
        // Allow the workspace root itself, or anything strictly inside it.
        // A relative path starting with ".." (or an absolute one) is outside.
        return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
    } catch (error) {
        console.error('Path validation error:', error);
        return false;
    }
}

// Helper function to check if file extension is allowed
function isAllowedExtension(filename) {
    const ext = path.extname(filename).toLowerCase();
    return ALLOWED_EXTENSIONS.includes(ext) || ext === '';
}

// Helper function to validate file size
function isValidFileSize(size) {
    return size <= MAX_FILE_SIZE;
}

// Health check endpoint
app.get('/api/health', (req, res) => {
    res.status(200).json({ 
        status: 'OK',
        service: 'Nexus Dashboard API'
    });
});

// Real service health monitoring
app.get('/api/system/services', async (_req, res) => {
  const services = [
    {
      id: 'ollama',
      name: 'Ollama',
      url: 'http://host.docker.internal:11434/api/version'
    },
    {
      id: 'openwebui',
      name: 'Open WebUI',
      url: 'http://open-webui:8080/health'
    },
    {
      id: 'forge',
      name: 'FORGE Terminal',
      url: 'http://forge-terminal:8000/api/config'
    },
    {
      id: 'terminal',
      name: 'Open Terminal',
      url: 'http://open-terminal:8000/api/config'
    },
    {
      id: 'nexus',
      name: 'NEXUS API',
      url: 'http://127.0.0.1:3001/api/health'
    }
  ];

  const results = await Promise.all(
    services.map(async service => {
      const start = Date.now();

      try {
        const response = await fetch(service.url, {
          signal: AbortSignal.timeout(3000)
        });

        return {
          id: service.id,
          name: service.name,
          status: response.ok ? 'online' : 'offline',
          responseTime: Date.now() - start
        };

      } catch {
        return {
          id: service.id,
          name: service.name,
          status: 'offline',
          responseTime: null
        };
      }
    })
  );

  res.setHeader('Cache-Control', 'no-store');
  res.json({ services: results });
});

// GET /api/models - Return list of available models
app.get('/api/models', (req, res) => {
    try {
        // Return list of models
        const models = [
            { id: "dall-e-3", name: "DALL-E 3" },
            { id: "dall-e-2", name: "DALL-E 2" }
        ];
        
        res.status(200).json({ 
            data: models,
            total: models.length
        });
    } catch (error) {
        console.error('Error in /api/models endpoint:', error);
        res.status(500).json({ 
            error: 'Internal Server Error',
            message: error.message 
        });
    }
});

// POST /api/images/generate - Generate image from prompt (forwarding to Open WebUI)
app.post('/api/images/generate', sensitiveLimiter, async (req, res) => {
    try {
        // Validate request body
        const { prompt } = req.body;
        
        if (!prompt) {
            return res.status(400).json({ 
                error: 'Bad Request',
                message: 'Prompt is required'
            });
        }

        // Forward request to Open WebUI
        const openWebUIUrl = `${OPEN_WEBUI_BASE_URL}/api/v1/images/generations`;
        
        const response = await fetch(openWebUIUrl, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${process.env.OPEN_WEBUI_API_KEY || ''}`
            },
            body: JSON.stringify({
                prompt,
                n: 1
            })
        });

        if (!response.ok) {
            const errorData = await response.json().catch(() => ({}));
            return res.status(response.status).json({
                error: 'Open WebUI Error',
                message: errorData.message || `Failed to generate image: ${response.statusText}`,
                status: response.status
            });
        }

        const data = await response.json();

        // Support a single image, an array, or a wrapped data array
        const image = Array.isArray(data)
        ? data[0]
        : Array.isArray(data.data)
            ? data.data[0]
            : data;

        if (
        !image ||
        typeof image.id !== 'string' ||
        typeof image.url !== 'string'
        ) {
        console.error('Unexpected image response structure:', {
            responseType: Array.isArray(data) ? 'array' : typeof data,
            keys: data && !Array.isArray(data)
            ? Object.keys(data)
            : [],
            imageKeys: image && typeof image === 'object'
            ? Object.keys(image)
            : []
        });

        return res.status(502).json({
            error: 'Invalid image generation response'
        });
        }

        // Persist the generated image in SQLite so it survives server restarts.
        // Only successful generations reach this point; failures never write a row.
        const imageName = image.name || 'generated-image.png';
        const imageContentType = image.content_type || 'image/png';

        stmtInsertImage.run(image.id, prompt, imageName, imageContentType, Date.now(), 'openwebui');

        res.json({
            id: image.id,
            imageUrl: `/api/images/${image.id}`,
            name: imageName,
            contentType: imageContentType
        });

    } catch (error) {
        console.error('Error in /api/images/generate endpoint:', error);
        res.status(500).json({ 
            error: 'Internal Server Error',
            message: error.message 
        });
    }
});

// GET /api/images/history - Recent generated images (newest first, max 100)
// NOTE: must be registered before /api/images/:id so "history" is not matched as an image ID.
app.get('/api/images/history', (_req, res) => {
  try {
    const images = stmtListImages.all().map((row) => ({
      id: row.id,
      imageUrl: `/api/images/${row.id}`,
      prompt: row.prompt,
      name: row.name,
      createdAt: new Date(row.created_at).toISOString(),
      source: row.source || 'openwebui'
    }));

    res.status(200).json({ images });
  } catch (error) {
    console.error('Error in /api/images/history endpoint:', error);
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to load image history'
    });
  }
});

// GET /api/images/:id - Retrieve generated image
// Retrieve generated images securely
app.get('/api/images/:id', async (req, res) => {
  const { id } = req.params;

  // Only allow valid UUID image identifiers
  if (!/^[a-f0-9-]{36}$/i.test(id)) {
    return res.status(400).json({
      error: 'Invalid image ID'
    });
  }

  // Only allow images persisted through NEXUS (checked in SQLite)
  const storedImage = stmtGetImage.get(id);

  if (!storedImage) {
    return res.status(404).json({
      error: 'Image not found'
    });
  }

  // Locally uploaded images are served straight from disk (they never
  // exist on Open WebUI, so we must not try to proxy them).
  if (storedImage.source === 'local') {
    const filePath = path.join(UPLOADS_DIR, `${id}.bin`);
    try {
      const buffer = await fs.readFile(filePath);
      res.setHeader('Content-Type', storedImage.content_type || 'image/png');
      res.setHeader('Cache-Control', 'private, max-age=3600');
      return res.send(buffer);
    } catch (fileErr) {
      console.error('[PIXEL] Failed to read local upload:', fileErr.message);
      return res.status(500).json({ error: 'Failed to read uploaded image' });
    }
  }

  try {
    const response = await fetch(
      `${process.env.OPEN_WEBUI_URL}/api/v1/files/${id}/content`,
      {
        headers: {
          Authorization:
            `Bearer ${process.env.OPEN_WEBUI_API_KEY}`
        },
        signal: AbortSignal.timeout(30000)
      }
    );

    if (!response.ok) {
      return res.status(502).json({
        error: 'Unable to retrieve generated image'
      });
    }

    const contentType = response.headers.get('content-type');

    if (!['image/png', 'image/jpeg', 'image/webp'].includes(contentType)) {
      return res.status(502).json({
        error: 'Unexpected image content type'
      });
    }

    const buffer = Buffer.from(await response.arrayBuffer());

    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.send(buffer);

  } catch (error) {
    console.error('Image retrieval failed:', error.message);

    res.status(502).json({
      error: 'Image retrieval failed'
    });
  }
});

// DELETE /api/images/:id — remove a generated image (local record + best-effort Open WebUI file delete)
app.delete('/api/images/:id', async (req, res) => {
  const { id } = req.params;

  if (!/^[a-f0-9-]{36}$/i.test(id)) {
    return res.status(400).json({ error: 'Invalid image ID' });
  }

  try {
    const storedImage = stmtGetImage.get(id);
    if (!storedImage) {
      return res.status(404).json({ error: 'Image not found' });
    }

    // Locally uploaded images: delete the file on disk (no Open WebUI side).
    if (storedImage.source === 'local') {
      try {
        await fs.unlink(path.join(UPLOADS_DIR, `${id}.bin`));
        console.log(`[PIXEL] Deleted local upload file for ${id}`);
      } catch (e) {
        console.log(`[PIXEL] Local file delete for ${id} skipped: ${e.message}`);
      }
    }

    // Best-effort: attempt to delete the file on the Open WebUI side as well.
    // Failures here are logged but do not prevent the local record from being removed.
    if (process.env.OPEN_WEBUI_URL) {
      try {
        await fetch(`${process.env.OPEN_WEBUI_URL}/api/v1/files/${id}`, {
          method: 'DELETE',
          headers: {
            Authorization: `Bearer ${process.env.OPEN_WEBUI_API_KEY || ''}`
          },
          signal: AbortSignal.timeout(10_000)
        });
      } catch (e) {
        console.log(`[PIXEL] Open WebUI delete for ${id} skipped: ${e.message}`);
      }
    }

    stmtDeleteImage.run(id);
    console.log(`[PIXEL] Deleted image ${id}`);

    res.json({ message: 'Image deleted' });
  } catch (error) {
    console.error('Error in DELETE /api/images/:id:', error);
    res.status(500).json({ error: 'Internal Server Error', message: error.message });
  }
});

// POST /api/images/upload — accept a raw image (base64) from the browser,
// store it on disk, and record it in SQLite as source='local'.
app.post('/api/images/upload', sensitiveLimiter, async (req, res) => {
  try {
    const { filename = 'image.png', mimeType = 'image/png', dataBase64 = '' } = req.body || {};

    if (!dataBase64 || typeof dataBase64 !== 'string') {
      return res.status(400).json({ error: 'Bad Request', message: 'Image data is required' });
    }

    const normalizedMime = String(mimeType).toLowerCase();
    if (!normalizedMime.startsWith('image/')) {
      return res.status(400).json({ error: 'Bad Request', message: 'Only image uploads are allowed' });
    }

    // Strip a possible data-URL prefix (e.g. "data:image/png;base64,AAAA...").
    const base64Payload = dataBase64.includes(',') ? dataBase64.slice(dataBase64.indexOf(',') + 1) : dataBase64;

    let buffer;
    try {
      buffer = Buffer.from(base64Payload, 'base64');
    } catch {
      return res.status(400).json({ error: 'Bad Request', message: 'Invalid base64 image data' });
    }

    if (buffer.length === 0) {
      return res.status(400).json({ error: 'Bad Request', message: 'Uploaded image is empty' });
    }
    if (buffer.length > MAX_IMAGE_SIZE) {
      return res.status(413).json({ error: 'Payload Too Large', message: `Image exceeds maximum size of ${MAX_IMAGE_SIZE / (1024 * 1024)} MB` });
    }

    const id = randomUUID();
    const safeName = String(filename).replace(/[^a-zA-Z0-9._-]/g, '_') || 'image.png';
    const filePath = path.join(UPLOADS_DIR, `${id}.bin`);

    await fs.writeFile(filePath, buffer);

    stmtInsertImage.run(id, 'Uploaded image', safeName, normalizedMime, Date.now(), 'local');

    console.log(`[PIXEL] Uploaded image ${id} (${safeName}, ${buffer.length} bytes)`);

    res.json({
      id,
      imageUrl: `/api/images/${id}`,
      name: safeName,
      contentType: normalizedMime
    });
  } catch (error) {
    console.error('Error in /api/images/upload endpoint:', error);
    res.status(500).json({ error: 'Internal Server Error', message: error.message });
  }
});

// POST /api/chat - Handle chat messages (forwarding to Open WebUI)
//
// Two modes:
//  - stream: false (default) → single JSON response (legacy, used by AgentWorkflow)
//  - stream: true → Server-Sent Events; each upstream token delta is relayed as
//    `data: {"content":"..."}` and the stream ends with `data: [DONE]`.
//
// Body may include: message (required), history [{role, content}], model (agent
// name → system prompt), attachment {name, content, mimeType}, stream.
// Client disconnect (Stop button / tab close) aborts the upstream request.
app.post('/api/chat', sensitiveLimiter, async (req, res) => {
    const { message, model = "nexus", temperature = 0.7, attachment, history, stream = false } = req.body;

    if (!message) {
        return res.status(400).json({
            error: 'Bad Request',
            message: 'Message is required'
        });
    }

    // Abort the upstream call as soon as the client goes away (Stop button or
    // tab close). 'close' on the REQUEST also fires right after the body is
    // read, so we watch the RESPONSE and only abort when it never completed.
    const upstreamController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) upstreamController.abort();
    });

        // Fold an attached file's text content into the prompt so the model
        // can see it. Only non-empty text content is forwarded; oversized
        // payloads are truncated to keep the request small.
        let finalMessage = message;
        if (
            attachment &&
            typeof attachment === 'object' &&
            typeof attachment.name === 'string' &&
            typeof attachment.content === 'string' &&
            attachment.content.length > 0
        ) {
            const maxChars = 120 * 1024;
            const content = attachment.content.slice(0, maxChars);
            const truncated = attachment.content.length > maxChars
                ? `\n[... truncated after ${maxChars} characters ...]`
                : '';
            finalMessage = `${message}\n\n[Attached file: ${attachment.name}]\n${content}${truncated}`;
        }

    // Assemble the conversation: system prompt → sanitized history → current turn.
    const agentKey = String(model).toLowerCase();
    const messages = [];
    const systemPrompt = AGENT_PROMPTS[agentKey];
    if (systemPrompt) {
        messages.push({ role: 'system', content: systemPrompt });
    }
    messages.push(...sanitizeHistory(history));
    messages.push({ role: 'user', content: finalMessage });

    const openWebUIUrl = `${OPEN_WEBUI_BASE_URL}/api/chat/completions`;
    const upstreamHeaders = {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${process.env.OPEN_WEBUI_API_KEY || ''}`
    };

    let response;
    try {
        response = await fetch(openWebUIUrl, {
            method: 'POST',
            headers: upstreamHeaders,
            body: JSON.stringify({
                model,
                temperature,
                messages,
                stream: Boolean(stream)
            }),
            signal: upstreamController.signal
        });
    } catch (error) {
        if (upstreamController.signal.aborted) {
            console.log('[CHAT] Aborted upstream request (client disconnected)');
            return;
        }
        console.error('Error reaching Open WebUI:', error);
        return res.status(502).json({
            error: 'Upstream Unreachable',
            message: 'Could not reach the chat service'
        });
    }

    if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        return res.status(response.status).json({
            error: 'Open WebUI Error',
            message: errorData.message || `Failed to get chat response: ${response.statusText}`,
            status: response.status
        });
    }

    if (!stream) {
        try {
            const data = await response.json();
            const processedData = {
                id: `chat_${Date.now()}`,
                message: data.choices?.[0]?.message?.content || "No response from chat service",
                model: model,
                timestamp: new Date().toISOString()
            };
            return res.status(200).json(processedData);
        } catch (error) {
            console.error('Error processing chat response:', error);
            return res.status(500).json({
                error: 'Internal Server Error',
                message: error.message
            });
        }
    }

    // ── Streaming mode: relay upstream SSE deltas as `data: {"content":...}` ──
    res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no'
    });
    res.write(': nexus stream open\n\n');

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let closed = false;

    const closeStream = () => {
        if (closed) return;
        closed = true;
        try { reader.cancel().catch(() => {}); } catch { /* noop */ }
        try { res.end(); } catch { /* noop */ }
    };

    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });

            let newlineIndex;
            while ((newlineIndex = buffer.indexOf('\n')) !== -1) {
                const line = buffer.slice(0, newlineIndex).trim();
                buffer = buffer.slice(newlineIndex + 1);

                if (!line.startsWith('data:')) continue;
                const payload = line.slice(5).trim();
                if (!payload || payload === '[DONE]') continue;

                let parsed;
                try {
                    parsed = JSON.parse(payload);
                } catch {
                    continue; // keep-alives or malformed frames — ignore
                }

                const delta = parsed.choices?.[0]?.delta?.content;
                if (typeof delta === 'string' && delta.length > 0) {
                    if (upstreamController.signal.aborted) {
                        closeStream();
                        return;
                    }
                    res.write(`data: ${JSON.stringify({ content: delta })}\n\n`);
                }
            }
        }
        res.write('data: [DONE]\n\n');
        res.end();
    } catch (error) {
        console.error('Error streaming chat response:', error);
        if (!upstreamController.signal.aborted) {
            try {
                res.write(`data: ${JSON.stringify({ error: 'The chat stream was interrupted. Please try again.' })}\n\n`);
            } catch { /* connection already gone */ }
        }
        closeStream();
    }
});

// GET /api/forge - Main FORGE endpoint to check if service is running
app.get('/api/forge', forgeAuthMiddleware, (req, res) => {
    // Check if workspace directory exists and is accessible
    try {
        const workspacePath = path.resolve(FORGE_WORKSPACE);
        console.log(`FORGE workspace path: ${workspacePath}`);
        res.status(200).json({
            message: 'FORGE Development Studio API is running',
            status: 'success',
            timestamp: new Date().toISOString(),
            workspace: workspacePath,
            workspace_exists: existsSync(workspacePath)
        });
    } catch (error) {
        console.error('Error in /api/forge endpoint:', error);
        res.status(500).json({ 
            error: 'Internal Server Error',
            message: error.message 
        });
    }
});

// GET /api/forge/projects - List all projects in FORGE workspace
app.get('/api/forge/projects', forgeAuthMiddleware, async (req, res) => {
    try {
        // Get the root directory contents
        const projectRoot = FORGE_WORKSPACE;
        
        if (!isValidPath(projectRoot)) {
            return res.status(403).json({
                error: 'Forbidden',
                message: 'Access to requested path is not allowed'
            });
        }
        
        const files = await fs.readdir(projectRoot);
        const projectList = [];
        
        for (const file of files) {
            const filePath = path.join(projectRoot, file);
            const stat = await fs.stat(filePath);
            
            if (stat.isDirectory()) {
                projectList.push({
                    name: file,
                    type: 'directory',
                    path: filePath,
                    size: 0,
                    modified: stat.mtime
                });
            } else if (stat.isFile() && isAllowedExtension(file)) {
                projectList.push({
                    name: file,
                    type: 'file',
                    path: filePath,
                    size: stat.size,
                    modified: stat.mtime
                });
            }
        }
        
        res.status(200).json({
            data: projectList,
            total: projectList.length
        });
    } catch (error) {
        console.error('Error in /api/forge/projects endpoint:', error);
        res.status(500).json({ 
            error: 'Internal Server Error',
            message: error.message 
        });
    }
});

// GET /api/forge/project/:projectName/files - List files in a specific project
app.get('/api/forge/project/:projectName/files', forgeAuthMiddleware, async (req, res) => {
    try {
        const { projectName } = req.params;
        const projectPath = path.join(FORGE_WORKSPACE, projectName);
        
        if (!isValidPath(projectPath)) {
            return res.status(403).json({
                error: 'Forbidden',
                message: 'Access to requested path is not allowed'
            });
        }
        
        // Check if the directory exists
        await fs.access(projectPath);
        
        const files = await fs.readdir(projectPath);
        const fileList = [];
        
        for (const file of files) {
            const filePath = path.join(projectPath, file);
            const stat = await fs.stat(filePath);
            
            if (stat.isDirectory()) {
                fileList.push({
                    name: file,
                    type: 'directory',
                    path: filePath,
                    size: 0,
                    modified: stat.mtime
                });
            } else if (stat.isFile() && isAllowedExtension(file)) {
                fileList.push({
                    name: file,
                    type: 'file',
                    path: filePath,
                    size: stat.size,
                    modified: stat.mtime
                });
            }
        }
        
        res.status(200).json({
            data: fileList,
            total: fileList.length
        });
    } catch (error) {
        console.error('Error in /api/forge/project/:projectName/files endpoint:', error);
        res.status(500).json({ 
            error: 'Internal Server Error',
            message: error.message 
        });
    }
});

// GET /api/forge/file - Read text content of a file
app.get('/api/forge/file', forgeAuthMiddleware, async (req, res) => {
    try {
        const { filePath } = req.query;
        
        if (!filePath) {
            return res.status(400).json({
                error: 'Bad Request',
                message: 'File path is required'
            });
        }
        
        // Validate file path
        if (!isValidPath(filePath)) {
            return res.status(403).json({
                error: 'Forbidden',
                message: 'Access to requested path is not allowed'
            });
        }
        
        const stat = await fs.stat(filePath);
        
        // Check if it's a file
        if (!stat.isFile()) {
            return res.status(400).json({
                error: 'Bad Request',
                message: 'Requested path is not a file'
            });
        }
        
        // Check file size limit
        if (!isValidFileSize(stat.size)) {
            return res.status(400).json({
                error: 'File Too Large',
                message: `File exceeds maximum size of ${MAX_FILE_SIZE / 1024} KB`
            });
        }
        
        // Check file extension
        if (!isAllowedExtension(path.basename(filePath))) {
            return res.status(400).json({
                error: 'Forbidden',
                message: 'File type not allowed for viewing'
            });
        }
        
        const content = await fs.readFile(filePath, 'utf8');
        
        res.status(200).json({
            data: {
                name: path.basename(filePath),
                path: filePath,
                size: stat.size,
                content: content
            }
        });
    } catch (error) {
        console.error('Error in /api/forge/file endpoint:', error);
        if (error.code === 'ENOENT') {
            return res.status(404).json({
                error: 'Not Found',
                message: 'File not found'
            });
        }
        res.status(500).json({ 
            error: 'Internal Server Error',
            message: error.message 
        });
    }
});

// ── NEXUS multi-agent workflow engine (Phase 1D secure API) ────────────
// Successor to the Phase 1B router (workflows/router.mjs, now exercised
// only by its standalone test suite): auth-gated routes over the same
// store, with the orchestrator driving design + approve/reject/cancel
// gates. Mounted before the 404 catch-all; it defines only
// /api/workflows* routes (no catch-all inside), so it shadows no existing
// app route and unmatched paths still reach the 404/SPA chain below.
// Its own error handling shapes workflow responses (400/401/403/404/409/
// 413/502/503) without leaking stacks or keys.
app.use(workflowsApiRouter);

// ── 404 + centralized error handling ───────────────────────────────────
// Unknown routes (anything not matched above) → a clean JSON 404.
app.use((req, res) => {
  res.status(404).json({ error: `Not found: ${req.method} ${req.path}` });
});

// Central error handler. In Express 5, rejected promises from async handlers
// are forwarded here — the one place to shape error responses and avoid
// leaking stack traces to clients.
app.use((err, req, res, _next) => {
  if (err instanceof SyntaxError && 'body' in err) {
    res.status(400).json({ error: 'Invalid JSON body.' });
    return;
  }
  const status = Number.isInteger(err.status) ? err.status : 500;
  if (status >= 500) console.error(err);
  res.status(status).json({
    error: status >= 500 ? 'Internal server error.' : err.message || 'Error',
  });
});

// ── Startup / graceful shutdown ─────────────────────────────────────────
// Only bind the port when run directly (`node server/index.mjs`). When
// imported as a module (e.g. in tests) we skip listen() and just export app.
const isMain =
  typeof process.argv[1] === 'string' &&
  pathToFileURL(process.argv[1]).href === import.meta.url;

if (isMain) {
  const server = app.listen(port, () => {
    console.log(`Nexus Dashboard API server running at http://localhost:${port}`);
  });

  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n${signal} received — shutting down gracefully…`);
    server.close(() => {
      try {
        imageDb.close();
      } catch {
        /* already closed */
      }
      try {
        workflowDb.close();
      } catch {
        /* already closed */
      }
      console.log('Drained connections and closed the database. Bye.');
      process.exit(0);
    });
    // Hard exit if connections refuse to drain.
    setTimeout(() => process.exit(1), 10_000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

export default app;