import "dotenv/config";
import express from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT ?? 3000);

const IS_PROD = process.env.NODE_ENV === "production";

// Pin the optional onnxruntime-web CDN fallback to the exact installed package version and /dist/ path.
const ORT_CDN_FALLBACK = (() => {
  try {
    const pkgPath = path.resolve(__dirname, "node_modules/onnxruntime-web/package.json");
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { version?: unknown };
    if (typeof pkg.version === "string" && /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(pkg.version)) {
      return `https://cdn.jsdelivr.net/npm/onnxruntime-web@${pkg.version}/dist/`;
    }
  } catch {
    // Omit CDN fallback if package metadata is unavailable.
  }
  return "";
})();
const ORT_CDN_SRC = ORT_CDN_FALLBACK ? ` ${ORT_CDN_FALLBACK}` : "";

// JSON-LD in index.html is non-executable data, so production script-src omits 'unsafe-inline'.
// Dev mode keeps 'unsafe-inline' only for Vite's React Refresh preamble.
const CSP_DIRECTIVES = [
  "default-src 'self'",
  // Production script-src omits 'unsafe-inline'.
  // blob: and 'unsafe-eval' are required by onnxruntime-web (Blob URL WASM factory + Emscripten embind).
  // ORT_CDN_SRC permits only the exact onnxruntime-web /dist/ fallback when self.location.origin is unavailable.
  IS_PROD
    ? `script-src 'self' blob: 'wasm-unsafe-eval' 'unsafe-eval'${ORT_CDN_SRC}`
    : `script-src 'self' 'unsafe-inline' blob: 'wasm-unsafe-eval' 'unsafe-eval'${ORT_CDN_SRC}`,
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  // data:/blob: required by RawImage.fromURL(dataUrl); *.hf.co / *.huggingface.co cover HF Hub regional CDN redirects.
  `connect-src 'self' data: blob: https://fonts.googleapis.com https://fonts.gstatic.com https://huggingface.co https://*.huggingface.co https://hf.co https://*.hf.co${ORT_CDN_SRC}`,
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
].join("; ");

const ALLOWED_HOSTS = new Set(
  (process.env.ALLOWED_HOSTS ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean),
);

async function startServer() {
  const app = express();
  app.set("trust proxy", 1);
  app.disable("x-powered-by");

  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "microphone=(), camera=(), geolocation=()");
    res.setHeader("Content-Security-Policy", CSP_DIRECTIVES);
    if (process.env.ENABLE_COOP_COEP === "1") {
      res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
      res.setHeader("Cross-Origin-Embedder-Policy", "credentialless");
    }
    if (IS_PROD) {
      res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
    next();
  });

  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok", mode: "local-only" });
  });

  // Strict allowlist for locally bundled ONNX Runtime Web binaries (works offline via Workbox cache)
  const ORT_DIST_DIR = path.resolve(__dirname, "node_modules/onnxruntime-web/dist");
  const ALLOWED_ORT_FILES = new Set([
    "ort-wasm-simd-threaded.mjs",
    "ort-wasm-simd-threaded.wasm",
    "ort-wasm-simd-threaded.asyncify.mjs",
    "ort-wasm-simd-threaded.asyncify.wasm",
  ]);
  app.get("/ort/:file", (req, res) => {
    const fileName = req.params.file;
    if (!ALLOWED_ORT_FILES.has(fileName)) {
      res.status(404).end();
      return;
    }
    const resolvedOrtDir = path.resolve(ORT_DIST_DIR);
    const targetPath = path.resolve(resolvedOrtDir, fileName);
    if (!targetPath.startsWith(resolvedOrtDir + path.sep) || !fs.existsSync(targetPath)) {
      res.status(404).end();
      return;
    }
    res.setHeader(
      "Content-Type",
      fileName.endsWith(".wasm") ? "application/wasm" : "text/javascript; charset=utf-8",
    );
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    res.sendFile(targetPath);
  });

  app.all("/api/*", (_req, res) => {
    res.status(404).json({ error: "Endpoint API non disponibile: l'app funziona solo in locale." });
  });

  if (!IS_PROD) {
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
          // Ignore invalid APP_URL
        }
      }
      if (ALLOWED_HOSTS.size === 0) {
        return "";
      }
      const rawHost = (req.get("x-forwarded-host") || req.get("host") || "").split(",")[0].trim();
      const rawProto = (req.get("x-forwarded-proto") || req.protocol || "https")
        .split(",")[0]
        .trim()
        .toLowerCase();
      if (
        rawHost &&
        ALLOWED_HOSTS.has(rawHost.toLowerCase()) &&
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
        .replace(/content="\/og-image\.jpg"/g, () => `content="${safeOrigin}/og-image.jpg"`)
        .replace("</head>", () => `${canonicalTag}\n  </head>`);
    };

    const sendHtml = (req: express.Request, res: express.Response) => {
      if (!rawIndexHtml) {
        res.status(404).send("Build not found");
        return;
      }
      res.setHeader("Cache-Control", "no-cache");
      res.type("html").send(renderIndexWithOrigin(req));
    };

    app.get("/", sendHtml);

    app.use(
      express.static(distDir, {
        index: false,
        dotfiles: "ignore",
        setHeaders: (res, filePath) => {
          if (filePath.endsWith(".webmanifest")) {
            res.setHeader("Content-Type", "application/manifest+json");
          }
          if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
          } else if (filePath.endsWith(".html") || filePath.endsWith("sw.js")) {
            res.setHeader("Cache-Control", "no-cache");
          }
        },
      }),
    );

    app.get("*", (req, res) => {
      if (req.path.startsWith("/api/")) {
        res.status(404).json({ error: "Endpoint API non trovato." });
        return;
      }
      sendHtml(req, res);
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
