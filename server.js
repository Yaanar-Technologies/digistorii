// Load .env.local variables explicitly for the custom server
require("dotenv").config({ path: ".env.local" });
require("dotenv").config(); // Fallback to .env if present

const { createServer } = require("http");
const { parse } = require("url");
const fs = require("fs");
const path = require("path");
const next = require("next");
const { Server } = require("socket.io");

// Use tsx/cjs hook to allow requiring TypeScript files inside CommonJS server.js
const { register } = require("tsx/cjs/api");
register();

const { ensureDB } = require("./src/lib/ensure-db");

const dev = process.env.NODE_ENV !== "production";
const app = next({ dev });
const handle = app.getRequestHandler();

app.prepare().then(async () => {
  try {
    // Run DB initialization and cron startup ONCE here
    await ensureDB();

    // Initialize node-cron scheduler (every 5 minutes) if enabled and not already running
    if (process.env.ENABLE_CRON !== "false" && !global.cronInitialized) {
      global.cronInitialized = true;
      const cron = require("node-cron");
      cron.schedule("0 14 * * *", async () => {
        console.log("[NodeCron] Running scheduled cleanup tasks...");
        try {
          const { runAllCleanupTasks } = require("./src/lib/reservationCleanup");
          const results = await runAllCleanupTasks();
          console.log("[NodeCron] Cleanup finished:", results);
        } catch (cronErr) {
          console.error("[NodeCron] Error during cleanup execution:", cronErr);
        }
      });
      console.log("[NodeCron] Cron scheduler initialized (running every 5 minutes)");
    }
  } catch (err) {
    console.error("Failed to initialize database on startup:", err);
    process.exit(1);
  }

  const server = createServer((req, res) => {
    const parsedUrl = parse(req.url, true);
    const { pathname } = parsedUrl;

    if (pathname && pathname.startsWith("/uploads/")) {
      try {
        const decodedPath = decodeURIComponent(pathname.replace(/^\/uploads\//, ""));
        const uploadsBase = path.normalize(path.join(process.cwd(), "public", "uploads"));
        const filePath = path.normalize(path.join(uploadsBase, decodedPath));

        if (!filePath.startsWith(uploadsBase)) {
          res.statusCode = 403;
          res.end("Forbidden");
          return;
        }

        if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
          const ext = path.extname(filePath).toLowerCase();
          const mimeTypes = {
            ".png": "image/png",
            ".jpg": "image/jpeg",
            ".jpeg": "image/jpeg",
            ".webp": "image/webp",
            ".svg": "image/svg+xml",
            ".gif": "image/gif",
            ".pdf": "application/pdf",
            ".ico": "image/x-icon",
            ".avif": "image/avif",
          };
          res.setHeader("Content-Type", mimeTypes[ext] || "application/octet-stream");
          res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
          const stream = fs.createReadStream(filePath);
          stream.pipe(res);
          return;
        }
      } catch (err) {
        console.error("Error serving uploaded asset in server.js:", err);
      }
    }

    handle(req, res, parsedUrl);
  });

  // Same-origin only unless APP_ORIGINS lists extra tenant domains (comma separated).
  const allowedOrigins = [process.env.NEXT_PUBLIC_APP_URL, ...(process.env.APP_ORIGINS || "").split(",")]
    .map((o) => (o || "").trim())
    .filter(Boolean);

  const io = new Server(server, {
    cors: {
      origin: allowedOrigins.length ? allowedOrigins : false,
      methods: ["GET", "POST"],
      credentials: true,
    },
  });

  const { verifySession, STAFF_COOKIE_NAME } = require("./src/lib/session");

  function readCookie(header, name) {
    for (const part of String(header || "").split(";")) {
      const idx = part.indexOf("=");
      if (idx > 0 && part.slice(0, idx).trim() === name) {
        try {
          return decodeURIComponent(part.slice(idx + 1).trim());
        } catch {
          return null;
        }
      }
    }
    return null;
  }

  // Only a signed staff session may connect; the room comes from the token, never the client.
  io.use(async (socket, nextMiddleware) => {
    const token = readCookie(socket.handshake.headers.cookie, STAFF_COOKIE_NAME);
    const session = await verifySession(token, "staff");
    const userId = session && (session.user_id ?? session.id);
    if (!userId) return nextMiddleware(new Error("Unauthorized"));
    socket.data.userId = Number(userId);
    socket.data.companyId = session.company_id ? Number(session.company_id) : null;
    socket.data.companyName = session.company_name || null;
    nextMiddleware();
  });

  io.on("connection", (socket) => {
    socket.join(`user:${socket.data.userId}`);
    if (socket.data.companyId) {
      socket.join(`company:${socket.data.companyId}`);
    }
    if (socket.data.companyName) {
      socket.join(`company:${String(socket.data.companyName).toLowerCase().trim()}`);
    }

    socket.on("join_user_room", () => {
      // Kept for older clients; the room is already joined from the verified session.
      socket.join(`user:${socket.data.userId}`);
    });

    socket.on("join_company", (company) => {
      if (company && typeof company === "string") {
        socket.join(`company:${company.toLowerCase().trim()}`);
      }
    });
  });

  global.io = io;

  const PORT = process.env.PORT || 3000;
  server.listen(PORT, (err) => {
    if (err) throw err;
    console.log(`> Ready on http://localhost:${PORT}`);
    console.log(`Database name: ${process.env.DATABASE_URL}`);
  });
});