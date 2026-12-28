const SUPERSCRIPT_MAP: Readonly<Record<string, string>> = {
  '0': '⁰',
  '1': '¹',
  '2': '²',
  '3': '³',
  '4': '⁴',
  '5': '⁵',
  '6': '⁶',
  '7': '⁷',
  '8': '⁸',
  '9': '⁹',
  '+': '⁺',
  '-': '⁻',
  '=': '⁼',
  '(': '⁽',
  ')': '⁾',
  n: 'ⁿ',
  i: 'ⁱ',
};

const SUBSCRIPT_MAP: Readonly<Record<string, string>> = {
  '0': '₀',
  '1': '₁',
  '2': '₂',
  '3': '₃',
  '4': '₄',
  '5': '₅',
  '6': '₆',
  '7': '₇',
  '8': '₈',
  '9': '₉',
  '+': '₊',
  '-': '₋',
  '=': '₌',
  '(': '₍',
  ')': '₎',
};

const SYMBOL_COMMANDS: ReadonlyArray<[RegExp, string]> = [
  [/\\(?:times|cdot)/g, '·'],
  [/\\div/g, '÷'],
  [/\\pm/g, '±'],
  [/\\mp/g, '∓'],
  [/\\(?:neq|ne)(?![a-zA-Z])/g, '≠'],
  [/\\(?:leq|le)(?![a-zA-Z])/g, '≤'],
  [/\\(?:geq|ge)(?![a-zA-Z])/g, '≥'],
  [/\\approx(?![a-zA-Z])/g, '≈'],
  [/\\equiv(?![a-zA-Z])/g, '≡'],
  [/\\infty(?![a-zA-Z])/g, '∞'],
  [/\\sum(?![a-zA-Z])/g, '∑'],
  [/\\prod(?![a-zA-Z])/g, '∏'],
  [/\\int(?![a-zA-Z])/g, '∫'],
  [/\\partial(?![a-zA-Z])/g, '∂'],
  [/\\alpha(?![a-zA-Z])/g, 'α'],
  [/\\beta(?![a-zA-Z])/g, 'β'],
  [/\\gamma(?![a-zA-Z])/g, 'γ'],
  [/\\delta(?![a-zA-Z])/g, 'δ'],
  [/\\Delta(?![a-zA-Z])/g, 'Δ'],
  [/\\epsilon(?![a-zA-Z])/g, 'ε'],
  [/\\theta(?![a-zA-Z])/g, 'θ'],
  [/\\lambda(?![a-zA-Z])/g, 'λ'],
  [/\\mu(?![a-zA-Z])/g, 'μ'],
  [/\\pi(?![a-zA-Z])/g, 'π'],
  [/\\sigma(?![a-zA-Z])/g, 'σ'],
  [/\\phi(?![a-zA-Z])/g, 'φ'],
  [/\\omega(?![a-zA-Z])/g, 'ω'],
  [/\\Omega(?![a-zA-Z])/g, 'Ω'],
  [/\\(?:rightarrow|to)(?![a-zA-Z])/g, '→'],
  [/\\leftarrow(?![a-zA-Z])/g, '←'],
  [/\\Rightarrow(?![a-zA-Z])/g, '⇒'],
  [/\\in(?![a-zA-Z])/g, '∈'],
  [/\\notin(?![a-zA-Z])/g, '∉'],
  [/\\forall(?![a-zA-Z])/g, '∀'],
  [/\\exists(?![a-zA-Z])/g, '∃'],
];

function extractBracedGroup(src: string, openBraceIdx: number): { content: string; end: number } | null {
  if (src[openBraceIdx] !== '{') return null;
  let depth = 0;
  for (let i = openBraceIdx; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') {
      depth--;
      if (depth === 0) {
        return { content: src.slice(openBraceIdx + 1, i), end: i };
      }
    }
  }
  return null;
}

function toScriptChars(value: string, map: Readonly<Record<string, string>>): string | null {
  const clean = value.trim();
  if (!clean) return null;
  let out = '';
  for (const ch of clean) {
    const mapped = map[ch];
    if (!mapped) return null;
    out += mapped;
  }
  return out;
}

function findCommandIndex(src: string, command: string, fromIdx: number): number {
  let pos = fromIdx;
  while (pos < src.length) {
    const idx = src.indexOf(command, pos);
    if (idx < 0) return -1;
    const nextChar = src[idx + command.length];
    if (!nextChar || !/[a-zA-Z]/.test(nextChar)) {
      return idx;
    }
    pos = idx + command.length;
  }
  return -1;
}

function replaceCommandWithTwoGroups(
  src: string,
  command: string,
  formatter: (a: string, b: string) => string,
): string {
  let out = src;
  let searchFrom = 0;
  let guard = 0;
  while (guard++ < 16) {
    const idx = findCommandIndex(out, command, searchFrom);
    if (idx < 0) break;
    let cursor = idx + command.length;
    while (cursor < out.length && out[cursor] === ' ') cursor++;
    const g1 = extractBracedGroup(out, cursor);
    if (!g1) {
      searchFrom = idx + command.length;
      continue;
    }
    cursor = g1.end + 1;
    while (cursor < out.length && out[cursor] === ' ') cursor++;
    const g2 = extractBracedGroup(out, cursor);
    if (!g2) {
      searchFrom = idx + command.length;
      continue;
    }
    const replacement = formatter(g1.content, g2.content);
    out = out.slice(0, idx) + replacement + out.slice(g2.end + 1);
    searchFrom = idx + replacement.length;
  }
  return out;
}

function replaceCommandWithOneGroup(
  src: string,
  command: string,
  formatter: (a: string) => string,
): string {
  let out = src;
  let searchFrom = 0;
  let guard = 0;
  while (guard++ < 20) {
    const idx = findCommandIndex(out, command, searchFrom);
    if (idx < 0) break;
    let cursor = idx + command.length;
    while (cursor < out.length && out[cursor] === ' ') cursor++;
    const g1 = extractBracedGroup(out, cursor);
    if (!g1) {
      searchFrom = idx + command.length;
      continue;
    }
    const replacement = formatter(g1.content);
    out = out.slice(0, idx) + replacement + out.slice(g1.end + 1);
    searchFrom = idx + replacement.length;
  }
  return out;
}

/**
 * Converts common LaTeX math returned by GLM-OCR / VLMs into crisp Unicode text
 * that renders naturally in STIX Two Text on the canvas.
 */
export function latexToReadableMath(raw: string): string {
  let s = raw.trim();
  if (!s) return '';

  // Strip surrounding math delimiters ($...$, $$...$$, \(...\), \[...\])
  s = s
    .replace(/^\$\$([\s\S]*?)\$\$$/, '$1')
    .replace(/^\$([\s\S]*?)\$$/, '$1')
    .replace(/^\\\(([\s\S]*?)\\\)$/, '$1')
    .replace(/^\\\[([\s\S]*?)\\\]$/, '$1')
    .replace(/\\(?:left|right|displaystyle|textstyle|quad|qquad)(?![a-zA-Z])/g, ' ')
    .replace(/\\[,;:!]/g, ' ');

  // Unwrap styling wrappers
  for (const wrapper of ['\\text', '\\mathrm', '\\mathit', '\\mathbf', '\\operatorname']) {
    s = replaceCommandWithOneGroup(s, wrapper, (inner) => inner);
  }

  // Handle \frac{a}{b}, \dfrac{a}{b}, \tfrac{a}{b}
  for (const fracCmd of ['\\dfrac', '\\tfrac', '\\frac']) {
    s = replaceCommandWithTwoGroups(s, fracCmd, (numRaw, denRaw) => {
      const num = numRaw.trim();
      const den = denRaw.trim();
      const fmtPart = (p: string) => (/[+\-\s]/.test(p) ? `(${p})` : p);
      return `${fmtPart(num)}/${fmtPart(den)}`;
    });
  }

  // Handle \sqrt{x}
  s = replaceCommandWithOneGroup(s, '\\sqrt', (inner) => {
    const clean = inner.trim();
    return clean.length === 1 ? `√${clean}` : `√(${clean})`;
  });

  // Replace LaTeX math/Greek commands
  for (const [re, sym] of SYMBOL_COMMANDS) {
    s = s.replace(re, sym);
  }

  // Handle superscripts ^{...} and ^x
  s = s.replace(/\^\{([^{}]+)\}/g, (_, inner: string) => {
    const mapped = toScriptChars(inner, SUPERSCRIPT_MAP);
    return mapped ?? `^(${inner.trim()})`;
  });
  s = s.replace(/\^([0-9ni+-])(?![a-zA-Z0-9])/g, (_, ch: string) => SUPERSCRIPT_MAP[ch] ?? `^${ch}`);

  // Handle subscripts _{...} and _x
  s = s.replace(/_\{([^{}]+)\}/g, (_, inner: string) => {
    const mapped = toScriptChars(inner, SUBSCRIPT_MAP);
    return mapped ?? `_${inner.trim()}`;
  });
  s = s.replace(/_([0-9+-])(?![a-zA-Z0-9])/g, (_, ch: string) => SUBSCRIPT_MAP[ch] ?? `_${ch}`);

  // Clean stray braces and backslashes from leftover formatting commands
  s = s
    .replace(/\\([a-zA-Z]+)/g, '$1')
    .replace(/[{}]/g, '')
    .replace(/\s*([=+·÷±≠≤≥≈])\s*/g, ' $1 ')
    .replace(/([^\^(\s])\s*-\s*/g, '$1 - ')
    .replace(/\s*\/\s*/g, '/')
    .replace(/\s+/g, ' ')
    .trim();

  // Tighten unary minus after '=', '(', '^', or start
  s = s.replace(/(^|[=(^])\s*-\s+/g, '$1-');

  return s;
}

const FIGURE_TAG_BLOCK_RE = /<figure\b[^>]*>[\s\S]*?<\/figure>/gi;
const FIGCAPTION_BLOCK_RE = /<figcaption\b[^>]*>[\s\S]*?<\/figcaption>/gi;
const LAYOUT_MARKER_RE = /<\/?(?:figure|figcaption|table|thead|tbody|tr|td|th|div|span|p|br|img)\b[^>]*>/gi;
const MARKDOWN_IMAGE_RE = /!\[[^\]]*\]\([^)]*\)/g;
const PURE_NOISE_RE = /^[\s|_—–/\\.,:;'"`~^*#<>()[\]{}-]+$/;
const REPEATED_CHAR_LOOP_RE = /([^0-9])\1{6,}/;
const REPEATED_WORD_LOOP_RE = /\b(\w{2,16})(?:[\s,.;:]+?\1){3,}\b/i;
const REPEATED_PHRASE_LOOP_RE = /\b(\w+\s+\w+(?:\s+\w+)?)(?:[\s,.;:]+?\1){2,}\b/i;
const VLM_CAPTION_HALLUCINATION_RE =
  /(?:\btype\s*:\s*(?:other|image|figure|illustration|drawing|sketch|logo|icon|chart|diagram|photo|hand|object)\b|^(?:the|this)\s+image\s+(?:shows|depicts|contains|displays|features|is)\b|^it\s+appears\s+to\s+be\b|\blikely\s+a\s+(?:hand|drawing|sketch|symbol|logo|doodle)\b|\bstylized\s+(?:hand|figure|drawing|logo|icon)\b|^description\s*:\s*(?:the|this|a|an)\b|^no\s+(?:readable\s+)?text\s+(?:found|detected|present|visible)\.?$|^i(?:\s+am|'m)\s+sorry\b|^i\s+cannot\s+(?:read|transcribe|see|identify)\b|^non\s+c'è\s+testo\b|^impossibile\s+leggere\b)/i;

/**
 * Detects obvious VLM figure-caption hallucinations or greedy decoding loops
 * (such as LightOnOCR-3 describing a sparse handwritten stroke as a drawing).
 */
export function isSuspiciousOcrOutput(raw: string): boolean {
  const s = raw.trim();
  if (!s) return true;
  if (/<figure\b/i.test(s) && /type\s*:/i.test(s)) return true;
  if (VLM_CAPTION_HALLUCINATION_RE.test(s)) return true;
  if (REPEATED_CHAR_LOOP_RE.test(s)) return true;
  if (REPEATED_WORD_LOOP_RE.test(s)) return true;
  if (REPEATED_PHRASE_LOOP_RE.test(s)) return true;
  // Detect excessive repetition of XML/angle-bracket tokens like "<figure><figure>..."
  const figureTagCount = (s.match(/<\/?figure\b/gi) ?? []).length;
  if (figureTagCount >= 2) return true;
  // Detect high frequency of identical non-digit non-whitespace chars in longer strings (e.g. "|||||")
  const compact = s.replace(/\s+/g, '');
  if (compact.length >= 12) {
    const counts = new Map<string, number>();
    let maxChar = '';
    let maxCount = 0;
    for (const ch of compact) {
      const next = (counts.get(ch) ?? 0) + 1;
      counts.set(ch, next);
      if (next > maxCount) {
        maxCount = next;
        maxChar = ch;
      }
    }
    if (!/[0-9]/.test(maxChar) && maxCount / compact.length >= 0.72) return true;
  }
  return false;
}

/**
 * Strips quotes, prefixes, or markdown wrappers occasionally emitted by local VLMs,
 * and rejects figure-caption hallucinations or repetition loops.
 */
export function cleanLocalModelOutput(
  raw: string,
  isMathModel = false,
  maxExpectedChars?: number,
): string {
  // Strip <think>...</think> reasoning blocks BEFORE hallucination checks so valid Qwen3.5 answers survive
  const withoutThink = raw
    .normalize('NFC')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<think>[\s\S]*$/gi, '');

  // Reject raw figure-caption hallucinations and decoding loops before layout tag stripping
  if (isSuspiciousOcrOutput(withoutThink)) {
    return '';
  }

  let s = withoutThink
    .replace(/<\|(?:im_end|im_start|endoftext|end_of_text|end|begin_of_text|vision_pad|vision_end|image_pad)\|>/gi, '')
    .replace(/<\/s>|<s>/gi, '')
    .replace(FIGURE_TAG_BLOCK_RE, '')
    .replace(FIGCAPTION_BLOCK_RE, '')
    .replace(MARKDOWN_IMAGE_RE, '')
    .replace(LAYOUT_MARKER_RE, ' ')
    .replace(/```[a-z]*\s*/gi, '')
    .replace(/```/g, '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Strip outer quotes only when wrapping the whole output cleanly
  if (
    s.length >= 2 &&
    ((s.startsWith('"') && s.endsWith('"') && !s.slice(1, -1).includes('"')) ||
      (s.startsWith("'") && s.endsWith("'") && !s.slice(1, -1).includes("'")))
  ) {
    s = s.slice(1, -1).trim();
  }

  // Strip common conversational lead-ins
  s = s
    .replace(/^(?:testo(?:\s+riconosciuto)?|trascrizione|output|result)\s*:\s*/i, '')
    .trim();

  if (!s || PURE_NOISE_RE.test(s) || isSuspiciousOcrOutput(s)) {
    return '';
  }

  // Reject implausibly verbose essays for a small handwritten stroke cluster
  if (
    !isMathModel &&
    typeof maxExpectedChars === 'number' &&
    maxExpectedChars > 0 &&
    s.length > maxExpectedChars
  ) {
    return '';
  }

  if (
    isMathModel ||
    /\\(?:frac|dfrac|tfrac|sqrt|times|cdot|div|pm|mp|leq|le|geq|ge|neq|ne|approx|equiv|infty|Delta|delta|theta|alpha|beta|gamma|epsilon|lambda|mu|pi|sigma|phi|omega|Omega|partial|sum|prod|int|rightarrow|leftarrow|Rightarrow|forall|exists|in|notin)\b/.test(s) ||
    /^\$[\s\S]*\$$/.test(s) ||
    /^\\[\(\[][\s\S]*\\[\)\]]$/.test(s) ||
    /[a-zA-Z0-9]\^(?:\{[^{}]+\}|[0-9ni+-])/.test(s) ||
    /[a-zA-Z]_(?:\{\d+\}|\d)/.test(s)
  ) {
    const formatted = latexToReadableMath(s);
    if (!formatted || PURE_NOISE_RE.test(formatted) || isSuspiciousOcrOutput(formatted)) {
      return '';
    }
    return formatted;
  }

  return s;
}

/**
 * Detects WebGPU NaN-logit collapse in Qwen3/LightOnOCR-3 greedy decoding,
 * where argmax over NaN logits repeatedly selects token ID 0 ("!"), e.g.
 * "T%D!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!…".
 */
export function isNaNLogitCorruption(raw: string): boolean {
  const s = raw
    .replace(/<\|(?:im_end|im_start|endoftext|end_of_text|end|begin_of_text|vision_pad|vision_end|image_pad)\|>/gi, '')
    .replace(/\s+/g, '');
  if (!s) return false;
  if (/!{8,}/.test(s)) return true;
  if (s.length >= 14) {
    let bangs = 0;
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '!') bangs++;
    }
    if (bangs / s.length >= 0.65) return true;
  }
  return false;
}

/**
 * Produces a short, safe Italian diagnostic label explaining why a raw local
 * VLM output was rejected or empty (without exposing huge text blobs).
 */
export function describeEmptyOcrResult(raw: string): string {
  const cleanedRaw = raw
    .normalize('NFC')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<\|(?:im_end|im_start|endoftext|end_of_text|end|begin_of_text|vision_pad|vision_end|image_pad)\|>/gi, '')
    .replace(/<\/s>|<s>/gi, '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleanedRaw) {
    return 'output vuoto dal modello';
  }
  if (isNaNLogitCorruption(cleanedRaw)) {
    return 'errore numerico GPU (NaN)';
  }
  if (/<figure\b/i.test(cleanedRaw)) {
    return 'letto come figura';
  }
  const snippet = cleanedRaw.length > 36 ? `${cleanedRaw.slice(0, 36)}…` : cleanedRaw;
  return `scartato "${snippet}"`;
}
