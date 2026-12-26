import "dotenv/config";
import express from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";

interface StrokeMetaInput {
  id: number;
  bounds: {
    min_x: number;
    min_y: number;
    max_x: number;
    max_y: number;
  };
  point_count: number;
  order?: number;
  duration_ms?: number;
  closed?: boolean;
  start_x?: number;
  start_y?: number;
  end_x?: number;
  end_y?: number;
}

interface ContextCorrectBody {
  cluster_id?: number;
  strength?: "weak" | "strong";
  image_base64?: string;
  strokes?: StrokeMetaInput[];
  web_hint?: string;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);

const geminiClientCache = new Map<number, { key: string; client: GoogleGenAI }>();

function getGeminiClient(timeoutMs = 6500): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === "MY_GEMINI_API_KEY") {
    return null;
  }
  const cached = geminiClientCache.get(timeoutMs);
  if (cached && cached.key === apiKey) {
    return cached.client;
  }
  const client = new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: timeoutMs,
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
  geminiClientCache.set(timeoutMs, { key: apiKey, client });
  return client;
}

function extractHttpStatus(err: unknown): number {
  if (typeof err === "object" && err !== null && "status" in err) {
    const num = Number((err as { status?: unknown }).status);
    if (Number.isFinite(num) && num > 0) return num;
  }
  return 0;
}

function sanitizeAiText(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function sanitizeIncomingWebHint(raw: unknown): string {
  const cleaned = sanitizeAiText(raw).slice(0, 120);
  if (!cleaned || /[₀-₉⁰-⁹]/.test(cleaned)) return "";
  for (const tok of cleaned.split(" ")) {
    const lettersOnly = tok.replace(/[^A-Za-zÀ-Üà-ü]/g, "");
    if (lettersOnly.length >= 3) {
      if (/[a-zà-ü][A-ZÀ-Ü]/.test(lettersOnly)) return "";
      if (/^[A-ZÀ-Ü].*[a-zà-ü].*[A-ZÀ-Ü]/.test(lettersOnly)) return "";
      if (/^[A-ZÀ-Ü]{2,}[a-zà-ü]/.test(lettersOnly)) return "";
    }
  }
  return cleaned;
}

function isFallbackableError(err: unknown): boolean {
  const status = extractHttpStatus(err);
  if (status === 429 || status === 503 || status === 504 || status === 500 || status === 408) {
    return true;
  }
  if (err instanceof Error) {
    const msg = err.message.toLowerCase();
    return (
      err.name === "AbortError" ||
      msg.includes("timeout") ||
      msg.includes("high demand") ||
      msg.includes("resource_exhausted") ||
      msg.includes("quota") ||
      msg.includes("unavailable")
    );
  }
  return false;
}

function createRateLimiter(maxRequests: number, windowMs: number) {
  const hits = new Map<string, number[]>();
  const cleanupTimer = setInterval(() => {
    const cutoff = Date.now() - windowMs;
    for (const [ip, timestamps] of hits) {
      const recent = timestamps.filter((t) => t > cutoff);
      if (recent.length === 0) {
        hits.delete(ip);
      } else {
        hits.set(ip, recent);
      }
    }
  }, Math.max(windowMs, 60_000));
  cleanupTimer.unref?.();

  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const key = req.ip || req.socket.remoteAddress || "unknown";
    const now = Date.now();
    const cutoff = now - windowMs;
    const recent = (hits.get(key) ?? []).filter((t) => t > cutoff);
    if (recent.length >= maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000));
      res.setHeader("Retry-After", String(retryAfterSec));
      res.status(429).json({
        error: "Troppe richieste ravvicinate. Riprova tra qualche secondo.",
      });
      return;
    }
    recent.push(now);
    hits.set(key, recent);
    next();
  };
}

const VALID_CONTEXT_TYPES = new Set(["word", "math", "note", "diagram"]);

async function startServer() {
  const app = express();
  app.set("trust proxy", 1);
  app.disable("x-powered-by");

  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    next();
  });

  app.use(express.json({ limit: "4mb" }));

  // Return clean Italian JSON instead of HTML stack traces for malformed or oversized payloads
  app.use(
    (
      err: { status?: number; type?: string },
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction,
    ) => {
      if (err?.type === "entity.too.large" || err?.status === 413) {
        res.status(413).json({ error: "Richiesta troppo grande (limite 4 MB)." });
        return;
      }
      if (err instanceof SyntaxError && err?.status === 400) {
        res.status(400).json({ error: "Formato JSON non valido." });
        return;
      }
      next(err);
    },
  );

  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  const inkRateLimit = createRateLimiter(60, 60_000);
  const contextRateLimit = createRateLimiter(20, 60_000);

  app.post("/api/ink-recognize", inkRateLimit, async (req, res) => {
    const body = (req.body ?? {}) as {
      width?: unknown;
      height?: unknown;
      language?: unknown;
      pre_context?: unknown;
      strokes?: Array<{ xs?: unknown; ys?: unknown; ts?: unknown }>;
    };
    if (!Array.isArray(body.strokes) || body.strokes.length === 0) {
      res.status(400).json({ error: "Richiesta non valida: serve almeno un tratto." });
      return;
    }

    const width =
      typeof body.width === "number" && Number.isFinite(body.width)
        ? Math.max(32, Math.min(2400, Math.round(body.width)))
        : 800;
    const height =
      typeof body.height === "number" && Number.isFinite(body.height)
        ? Math.max(32, Math.min(1200, Math.round(body.height)))
        : 240;
    const language =
      typeof body.language === "string" && /^[a-z]{2}(?:-[A-Z]{2})?$/.test(body.language.trim())
        ? body.language.trim()
        : "it";
    const preContext =
      typeof body.pre_context === "string"
        ? sanitizeAiText(body.pre_context).slice(-140)
        : "";

    const ink: number[][][] = [];
    for (const s of body.strokes.slice(0, 64)) {
      if (!s || !Array.isArray(s.xs) || !Array.isArray(s.ys) || !Array.isArray(s.ts)) {
        res.status(400).json({ error: "Formato tratti non valido." });
        return;
      }
      const len = Math.min(s.xs.length, s.ys.length, s.ts.length, 240);
      if (len < 1) continue;
      const xs: number[] = [];
      const ys: number[] = [];
      const ts: number[] = [];
      for (let i = 0; i < len; i++) {
        const x = Number(s.xs[i]);
        const y = Number(s.ys[i]);
        const t = Number(s.ts[i]);
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(t)) continue;
        xs.push(Math.round(x));
        ys.push(Math.round(y));
        ts.push(Math.max(0, Math.round(t)));
      }
      if (xs.length >= 1) {
        ink.push([xs, ys, ts]);
      }
    }

    if (ink.length === 0) {
      res.status(400).json({ error: "Nessun punto valido nei tratti inviati." });
      return;
    }

    const t0 = Date.now();
    try {
      const upstream = await fetch(
        "https://www.google.com/inputtools/request?ime=handwriting&app=mobilesearch&cs=1&oe=UTF-8",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: AbortSignal.timeout(6000),
          body: JSON.stringify({
            options: "enable_pre_space",
            requests: [
              {
                writing_guide: {
                  writing_area_width: width,
                  writing_area_height: height,
                },
                ink,
                language,
                ...(preContext ? { pre_context: `${preContext} ` } : {}),
              },
            ],
          }),
        },
      );

      if (!upstream.ok) {
        res.status(502).json({ error: `Motore handwriting non disponibile (${upstream.status}).` });
        return;
      }

      const data = (await upstream.json()) as unknown;
      const topCandidates =
        Array.isArray(data) &&
        data[0] === "SUCCESS" &&
        Array.isArray(data[1]) &&
        Array.isArray(data[1][0]) &&
        Array.isArray(data[1][0][1])
          ? (data[1][0][1] as unknown[])
              .filter((c): c is string => typeof c === "string")
              .map((c) => sanitizeAiText(c))
              .filter((c) => c.length > 0)
              .slice(0, 12)
          : [];

      res.json({
        text: topCandidates[0] ?? "",
        candidates: topCandidates,
        engine: "google-ink",
        elapsed_ms: Date.now() - t0,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Errore motore handwriting.";
      res.status(502).json({ error: msg });
    }
  });

  app.post("/api/context-correct", contextRateLimit, async (req, res) => {
    const body = (req.body ?? {}) as ContextCorrectBody;
    if (
      typeof body.cluster_id !== "number" ||
      !Array.isArray(body.strokes) ||
      body.strokes.length === 0 ||
      typeof body.image_base64 !== "string" ||
      body.image_base64.length < 32
    ) {
      res.status(400).json({
        error: "Richiesta non valida: servono cluster_id, strokes e image_base64.",
      });
      return;
    }

    const liteAi = getGeminiClient(9500);
    if (!liteAi) {
      res.status(503).json({
        error: "GEMINI_API_KEY non configurata in Settings > Secrets.",
      });
      return;
    }
    const heliumAi = getGeminiClient(6000)!;
    const hydrogenAi = getGeminiClient(6500)!;

    const mimeMatch = body.image_base64.match(/^data:image\/(png|jpeg|webp);base64,/i);
    const imageMimeType = mimeMatch ? `image/${mimeMatch[1].toLowerCase()}` : "image/png";
    const cleanBase64 = body.image_base64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, "").trim();
    if (cleanBase64.length < 16) {
      res.status(400).json({
        error: "Richiesta non valida: image_base64 vuoto o non valido.",
      });
      return;
    }
    if (cleanBase64.length > 3_500_000) {
      res.status(413).json({
        error: "Immagine troppo grande per l'analisi contestuale.",
      });
      return;
    }

    const validatedStrokes: StrokeMetaInput[] = [];
    for (const s of body.strokes.slice(0, 40)) {
      if (
        !s ||
        typeof s !== "object" ||
        typeof s.id !== "number" ||
        !Number.isFinite(s.id) ||
        !s.bounds ||
        typeof s.bounds !== "object" ||
        !Number.isFinite(s.bounds.min_x) ||
        !Number.isFinite(s.bounds.min_y) ||
        !Number.isFinite(s.bounds.max_x) ||
        !Number.isFinite(s.bounds.max_y)
      ) {
        res.status(400).json({
          error: "Richiesta non valida: formato strokes o bounds non valido.",
        });
        return;
      }
      validatedStrokes.push(s);
    }

    const strokeSummary = validatedStrokes.map((s) => {
      const entry: Record<string, number | boolean> = {
        id: s.id,
        min_x: Math.round(s.bounds.min_x),
        min_y: Math.round(s.bounds.min_y),
        max_x: Math.round(s.bounds.max_x),
        max_y: Math.round(s.bounds.max_y),
        w: Math.round(s.bounds.max_x - s.bounds.min_x),
        h: Math.round(s.bounds.max_y - s.bounds.min_y),
      };
      if (typeof s.order === "number" && Number.isFinite(s.order)) entry.order = Math.round(s.order);
      if (typeof s.duration_ms === "number" && Number.isFinite(s.duration_ms)) {
        entry.dur_ms = Math.max(0, Math.round(s.duration_ms));
      }
      if (typeof s.closed === "boolean") entry.closed = s.closed;
      if (
        typeof s.start_x === "number" &&
        typeof s.start_y === "number" &&
        typeof s.end_x === "number" &&
        typeof s.end_y === "number"
      ) {
        entry.sx = Math.round(s.start_x);
        entry.sy = Math.round(s.start_y);
        entry.ex = Math.round(s.end_x);
        entry.ey = Math.round(s.end_y);
      }
      return entry;
    });

    const cleanWebHint = sanitizeIncomingWebHint(body.web_hint);

    const promptText = [
      "Analizza questo cluster di scrittura manuale (mouse o tavoletta grafica) in caligraph-rs.",
      "L'immagine è divisa in DUE fasce verticali allineate:",
      "1) FASCIA SUPERIORE: inchiostro nero pulito ad alto contrasto senza etichette -> leggi qui OGNI parola o espressione completa nel suo contesto reale italiano o inglese (es. 'ciao', 'casa', 'come', 'caso', 'TROTA', 'CASA', 'perché', 'buongiorno', 'grazie', 'tutto', 'appunti', 'scuola', 'f(x)=a+b'), anche se scritta col mouse, tremolante, inclinata o con trattini della 'T' un po' bassi.",
      "2) FASCIA INFERIORE: gli stessi tratti colorati e numerati 1, 2, 3... -> usa questo riferimento per associare i numeri id (1..N) sia alle parole intere (campo 'words') sia ai singoli tratti ('stroke_corrections').",
      "Coordinate normalizzate [0..1000], dimensioni e cinematica temporale dei tratti 1..N (order=ordine disegno, closed=loop chiuso, sx/sy->ex/ey=inizio->fine, dur_ms=durata):",
      JSON.stringify(strokeSummary),
      ...(cleanWebHint
        ? [`Suggerimento secondario dal motore temporale del browser (ignoralo completamente se non corrisponde chiaramente all'immagine): "${cleanWebHint}"`]
        : []),
      "",
      "REGOLA PRIORITARIA 'words': dividi il cluster in parole o espressioni separate in ordine da sinistra a destra (o dall'alto in basso su più righe). Per ogni parola inserisci in 'words':",
      "- text: la parola esatta leggibile in italiano/inglese (es. 'ciao', 'casa', 'TROTA', 'perché', 'il', 'libro', 'sole', 'buongiorno'). Usa l'ordine dei tratti e la chiusura (closed=true per o/a/d/p/b/0/e) per disambiguare scrittura incerta col mouse. NON scrivere maiuscole casuali dentro parole minuscole o miste assurde (mai 'TizoTA', 'POMee', 'CoMe', 'tRotA', 'soIe', 'aI', 'Iibro'): non spezzare una singola 'R' in 'iz' e NON inventare accenti circonflessi o diacritici non disegnati (mai 'TRÔTA' se non c'è un accento sopra la O). Distingui 'i' (bassa o con puntino) da 'l' (asta alta senza puntino) e usa maiuscola iniziale solo se davvero evidente o TUTTO MAIUSCOLO se le lettere sono stampatello maiuscolo. Se un elemento è un disegno/freccia/riquadro non testuale, imposta is_diagram=true.",
      "- stroke_ids: lista ordinata di tutti gli id (1..N) della fascia inferiore che formano quella parola (anche se 1 solo tratto contiene più lettere legate in corsivo!). Ogni id 1..N deve appartenere al più a una voce in 'words'.",
      "- is_diagram: false per testo/formule, true solo per frecce, riquadri, schemi o scarabocchi puri.",
      "",
      "REGOLA SCALA FONDAMENTALE: se coesistono più lettere o parole di dimensione normale uniforme e una sola lettera o parola molto più grande, NON ingrandire mai le lettere piccole: considera SEMPRE la maggioranza più piccola come scala normale (oversized_or_misplaced=false) e marca SOLO gli elementi giganti come oversized_or_misplaced=true con target_height_ratio=1.0 (o 1.55 se ascender/cap).",
      "Nel campo 'glyph' di stroke_corrections indica un solo carattere rappresentativo del tratto (es. 'c', 'o', 'm', 'e', 'a', 's', 'à', 'è', 'é', 't', '=', '+', '?', '!', '.').",
      "Ruoli consentiti:",
      "- x_height: lettere minuscole basse incluse accentate (a,à,c,e,è,é,i-corpo,ì,m,n,o,ò,r,s,u,ù,v,w,x,z) -> target_height_ratio ~ 1.0",
      "- ascender: minuscole alte (b,d,f,h,k,l,t) -> target_height_ratio ~ 1.55",
      "- descender: minuscole con coda sotto baseline (g,j,p,q,y) -> target_height_ratio ~ 1.55",
      "- cap: maiuscole (A-Z), cifre (0-9) o ?, ! -> target_height_ratio ~ 1.55",
      "- operator: simboli matematici o punteggiatura (=,+,-,*,/,.,:,;) -> target_height_ratio ~ 0.55",
      "- accent_dot: puntini di i/j, accenti, trattini orizzontali di t -> target_height_ratio ~ 0.25",
      "- diagram: disegno libero, freccia o forma geometrica non testuale -> target_height_ratio ~ 1.0",
      "",
      body.strength === "strong"
        ? "Restituisci sempre 'recognized_text', 'words', 'context_type' e 'notes'."
        : "Restituisci sempre 'recognized_text', 'words', 'context_type', 'notes' e una voce in 'stroke_corrections' per OGNI id (1..N).",
    ].join("\n");

    const isStrongMode = body.strength === "strong";

    const responseSchema = {
      type: Type.OBJECT,
      properties: {
        recognized_text: {
          type: Type.STRING,
          description: "La parola, frase o formula riconosciuta nel cluster.",
        },
        context_type: {
          type: Type.STRING,
          enum: ["word", "math", "note", "diagram"],
        },
        notes: {
          type: Type.STRING,
          description: "Breve sintesi (max 10 parole) della correzione contestuale.",
        },
        words: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              text: { type: Type.STRING },
              stroke_ids: {
                type: Type.ARRAY,
                items: { type: Type.INTEGER },
              },
              is_diagram: { type: Type.BOOLEAN },
            },
            required: ["text", "stroke_ids", "is_diagram"],
          },
        },
        ...(isStrongMode
          ? {}
          : {
              stroke_corrections: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    id: { type: Type.INTEGER },
                    glyph: { type: Type.STRING },
                    role: {
                      type: Type.STRING,
                      enum: [
                        "x_height",
                        "ascender",
                        "descender",
                        "cap",
                        "operator",
                        "accent_dot",
                        "diagram",
                      ],
                    },
                    oversized_or_misplaced: { type: Type.BOOLEAN },
                    target_height_ratio: { type: Type.NUMBER },
                  },
                  required: [
                    "id",
                    "glyph",
                    "role",
                    "oversized_or_misplaced",
                    "target_height_ratio",
                  ],
                },
              },
            }),
      },
      required: isStrongMode
        ? ["recognized_text", "context_type", "notes", "words"]
        : ["recognized_text", "context_type", "notes", "words", "stroke_corrections"],
    };

    const contents = {
      parts: [
        {
          inlineData: {
            mimeType: imageMimeType,
            data: cleanBase64,
          },
        },
        { text: promptText },
      ],
    };

    const systemInstruction =
      "Sei un esperto di paleografia e riconoscimento calligrafico contestuale. Rispondi sempre in JSON compatto e preciso in italiano per il campo notes.";

    try {
      let response;
      try {
        response = await liteAi.models.generateContent({
          model: "gemini-3.5-flash-lite",
          contents,
          config: {
            systemInstruction,
            responseMimeType: "application/json",
            responseSchema,
          },
        });
      } catch (liteErr) {
        if (!isFallbackableError(liteErr)) {
          throw liteErr;
        }
        try {
          response = await heliumAi.models.generateContent({
            model: "gemini-helium",
            contents,
            config: {
              systemInstruction,
              thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
              responseMimeType: "application/json",
              responseSchema,
            },
          });
        } catch (heliumErr) {
          if (!isFallbackableError(heliumErr)) {
            throw heliumErr;
          }
          await new Promise((r) => setTimeout(r, 200));
          response = await hydrogenAi.models.generateContent({
            model: "gemini-4-hydrogen",
            contents,
            config: {
              systemInstruction,
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              responseMimeType: "application/json",
              responseSchema,
            },
          });
        }
      }

      const rawJson = (response.text ?? "{}")
        .trim()
        .replace(/^```(?:json)?\s*/i, "")
        .replace(/\s*```$/, "");
      let parsed: {
        recognized_text?: string;
        context_type?: "word" | "math" | "note" | "diagram";
        notes?: string;
        words?: Array<{
          text: string;
          stroke_ids: number[];
          is_diagram?: boolean;
        }>;
        stroke_corrections?: Array<{
          id: number;
          glyph: string;
          role: string;
          oversized_or_misplaced: boolean;
          target_height_ratio: number;
        }>;
      };
      try {
        parsed = JSON.parse(rawJson || "{}");
      } catch {
        res.status(502).json({ error: "Risposta AI non valida (JSON malformato)." });
        return;
      }

      const validStrokeIdSet = new Set(validatedStrokes.map((s) => s.id));
      const claimedWordStrokeIds = new Set<number>();
      const sanitizedWords = (Array.isArray(parsed.words) ? parsed.words : [])
        .filter((w) => w && typeof w === "object")
        .map((w) => {
          const uniqueIds: number[] = [];
          if (Array.isArray(w.stroke_ids)) {
            for (const id of w.stroke_ids) {
              if (Number.isInteger(id) && validStrokeIdSet.has(id) && !claimedWordStrokeIds.has(id)) {
                claimedWordStrokeIds.add(id);
                uniqueIds.push(id);
              }
            }
          }
          return {
            text: sanitizeAiText(w.text),
            stroke_ids: uniqueIds,
            is_diagram: Boolean(w.is_diagram),
          };
        })
        .filter((w) => w.stroke_ids.length > 0 && (w.is_diagram || w.text.length > 0));

      const sanitizedCorrections = (
        Array.isArray(parsed.stroke_corrections) ? parsed.stroke_corrections : []
      )
        .filter((c) => c && typeof c === "object" && Number.isInteger(c.id) && validStrokeIdSet.has(c.id));

      res.json({
        cluster_id: body.cluster_id,
        recognized_text: sanitizeAiText(parsed.recognized_text),
        context_type:
          typeof parsed.context_type === "string" && VALID_CONTEXT_TYPES.has(parsed.context_type)
            ? parsed.context_type
            : "note",
        notes: sanitizeAiText(parsed.notes),
        words: sanitizedWords,
        stroke_corrections: sanitizedCorrections,
      });
    } catch (err) {
      const extracted = extractHttpStatus(err);
      const status = extracted >= 400 && extracted <= 599 ? extracted : 502;
      let message =
        err instanceof Error ? err.message : "Errore chiamata Gemini AI.";
      try {
        const jsonStart = message.indexOf("{");
        if (jsonStart >= 0) {
          const parsedErr = JSON.parse(message.slice(jsonStart)) as {
            error?: { message?: string };
          };
          if (parsedErr.error?.message) {
            message = parsedErr.error.message;
          }
        }
      } catch {
        // Keep original message if not JSON-wrapped
      }
      res.status(status).json({ error: message });
    }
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
