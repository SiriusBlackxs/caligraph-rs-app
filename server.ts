import "dotenv/config";
import express from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT ?? 3000);

const CSP_DIRECTIVES = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  "connect-src 'self' https://fonts.googleapis.com https://fonts.gstatic.com https://huggingface.co https://*.huggingface.co https://cdn-lfs.huggingface.co https://cdn-lfs-us-1.huggingface.co https://cas-bridge.xethub.hf.co https://cdn.jsdelivr.net",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
].join("; ");

async function startServer() {
  const app = express();
  app.set("trust proxy", 1);
  app.disable("x-powered-by");

  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "microphone=(), camera=(), geolocation=()");
    res.setHeader("Content-Security-Policy", CSP_DIRECTIVES);
    if (process.env.NODE_ENV === "production") {
      res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
    next();
  });

  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok", mode: "local-only" });
  });

  app.all("/api/*", (_req, res) => {
    res.status(404).json({ error: "Endpoint API non disponibile: l'app funziona solo in locale." });
  });

  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, "dist");
    const indexFile = path.join(distDir, "index.html");
    const rawIndexHtml = fs.existsSync(indexFile) ? fs.readFileSync(indexFile, "utf8") : "";

    const escapeHtmlAttr = (val: string) =>
      val.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

    const resolveSafeOrigin = (req: express.Request): string => {
      const configured = process.env.APP_URL?.trim();
      if (configured) {
        try {
          const parsed = new URL(configured);
          if (parsed.protocol === "https:" || parsed.protocol === "http:") {
            return parsed.origin;
          }
        } catch {
          // Ignore invalid APP_URL and fall back to validated request host
        }
      }
      const rawHost = (req.get("x-forwarded-host") || req.get("host") || "").split(",")[0].trim();
      const rawProto = (req.get("x-forwarded-proto") || req.protocol || "https")
        .split(",")[0]
        .trim()
        .toLowerCase();
      if (
        rawHost &&
        /^[a-zA-Z0-9.-]+(?::\d{1,5})?$/.test(rawHost) &&
        (rawProto === "http" || rawProto === "https")
      ) {
        return `${rawProto}://${rawHost}`;
      }
      return "";
    };

    const renderIndexWithOrigin = (req: express.Request): string => {
      if (!rawIndexHtml) return "";
      const origin = resolveSafeOrigin(req);
      if (!origin) return rawIndexHtml;
      const safeOrigin = escapeHtmlAttr(origin);
      const canonicalTag = `    <link rel="canonical" href="${safeOrigin}/" />\n    <meta property="og:url" content="${safeOrigin}/" />`;
      return rawIndexHtml
        .replace(/content="\/og-image\.jpg"/g, `content="${safeOrigin}/og-image.jpg"`)
        .replace("</head>", `${canonicalTag}\n  </head>`);
    };

    app.get("/", (req, res) => {
      if (!rawIndexHtml) {
        res.status(404).send("Build not found");
        return;
      }
      res.type("html").send(renderIndexWithOrigin(req));
    });

    app.use(
      express.static(distDir, {
        index: false,
        setHeaders: (res, filePath) => {
          if (filePath.endsWith(".webmanifest")) {
            res.setHeader("Content-Type", "application/manifest+json");
          }
        },
      }),
    );

    app.get("*", (req, res) => {
      if (req.path.startsWith("/api/")) {
        res.status(404).json({ error: "Endpoint API non trovato." });
        return;
      }
      if (!rawIndexHtml) {
        res.status(404).send("Build not found");
        return;
      }
      res.type("html").send(renderIndexWithOrigin(req));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`caligraph-rs studio listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
