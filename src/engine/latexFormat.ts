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
  i: 'ᵢ',
  n: 'ₙ',
};

const SYMBOL_COMMANDS: ReadonlyArray<[RegExp, string]> = [
  [/\\times(?![a-zA-Z])/g, '×'],
  [/\\cdot(?![a-zA-Z])/g, '·'],
  [/\\div(?![a-zA-Z])/g, '÷'],
  [/\\pm(?![a-zA-Z])/g, '±'],
  [/\\mp(?![a-zA-Z])/g, '∓'],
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
  while (guard++ < 32) {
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
  while (guard++ < 40) {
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

function replaceScriptBraces(
  src: string,
  marker: '^' | '_',
  map: Readonly<Record<string, string>>,
  fallbackFmt: (inner: string) => string,
): string {
  let out = '';
  let i = 0;
  while (i < src.length) {
    if (src[i] === marker && src[i + 1] === '{') {
      const grp = extractBracedGroup(src, i + 1);
      if (grp) {
        const mapped = toScriptChars(grp.content, map);
        out += mapped ?? fallbackFmt(grp.content.trim());
        i = grp.end + 1;
        continue;
      }
    }
    out += src[i++];
  }
  return out;
}

function replaceSqrtWithOptionalRoot(src: string, depth: number): string {
  let out = src;
  let searchFrom = 0;
  let guard = 0;
  while (guard++ < 32) {
    const idx = findCommandIndex(out, '\\sqrt', searchFrom);
    if (idx < 0) break;
    let cursor = idx + 5;
    while (cursor < out.length && out[cursor] === ' ') cursor++;
    let rootOrder: string | null = null;
    if (out[cursor] === '[') {
      const closeBracket = out.indexOf(']', cursor + 1);
      if (closeBracket > cursor) {
        rootOrder = out.slice(cursor + 1, closeBracket).trim();
        cursor = closeBracket + 1;
        while (cursor < out.length && out[cursor] === ' ') cursor++;
      }
    }
    const g1 = extractBracedGroup(out, cursor);
    if (!g1) {
      searchFrom = idx + 5;
      continue;
    }
    const rawInner = g1.content.trim();
    const inner =
      depth < 8 && /\\(?:frac|dfrac|tfrac|sqrt)|[\^_]/.test(rawInner)
        ? latexToReadableMath(rawInner, depth + 1)
        : rawInner;
    const radicand = inner.length === 1 ? inner : `(${inner})`;
    let prefix = '√';
    if (rootOrder === '3') {
      prefix = '∛';
    } else if (rootOrder === '4') {
      prefix = '∜';
    } else if (rootOrder && rootOrder !== '2') {
      const sup = toScriptChars(rootOrder, SUPERSCRIPT_MAP);
      prefix = sup ? `${sup}√` : `[${rootOrder}]√`;
    }
    const replacement = `${prefix}${radicand}`;
    out = out.slice(0, idx) + replacement + out.slice(g1.end + 1);
    searchFrom = idx + replacement.length;
  }
  return out;
}

/**
 * Converts common LaTeX math returned by GLM-OCR / VLMs into crisp Unicode text
 * that renders naturally in STIX Two Text on the canvas.
 */
export function latexToReadableMath(raw: string, depth = 0): string {
  let s = raw.trim();
  if (!s) return '';

  // Strip outer math delimiters only when they wrap the ENTIRE string cleanly
  if (s.startsWith('$$') && s.endsWith('$$') && s.length >= 4 && s.indexOf('$$', 2) === s.length - 2) {
    s = s.slice(2, -2);
  } else if (s.startsWith('$') && s.endsWith('$') && s.length >= 2 && s.indexOf('$', 1) === s.length - 1) {
    s = s.slice(1, -1);
  } else if (s.startsWith('\\(') && s.endsWith('\\)') && s.length >= 4 && s.indexOf('\\)', 2) === s.length - 2) {
    s = s.slice(2, -2);
  } else if (/^(?:\\\[)+\s*([\s\S]*?)\s*(?:\\\])+$/.test(s)) {
    const inner = s.replace(/^(?:\\\[)+\s*/, '').replace(/\s*(?:\\\])+$/, '');
    if (!inner.includes('\\]')) s = inner;
  }
  s = s
    .replace(/\\(?:left|right|displaystyle|textstyle|quad|qquad)(?![a-zA-Z])/g, ' ')
    .replace(/\\[,;:!]/g, ' ');

  // Unwrap styling wrappers
  for (const wrapper of ['\\text', '\\mathrm', '\\mathit', '\\mathbf', '\\operatorname']) {
    s = replaceCommandWithOneGroup(s, wrapper, (inner) => inner);
  }

  // Handle \binom{n}{k} before stripping braces/backslashes
  s = replaceCommandWithTwoGroups(s, '\\binom', (nRaw, kRaw) => {
    const n = depth < 8 && /\\|[\^_]/.test(nRaw) ? latexToReadableMath(nRaw, depth + 1) : nRaw.trim();
    const k = depth < 8 && /\\|[\^_]/.test(kRaw) ? latexToReadableMath(kRaw, depth + 1) : kRaw.trim();
    return `C(${n}, ${k})`;
  });

  // Handle accent wrappers (\vec, \bar, \hat, \tilde, \dot, \ddot) using Unicode combining marks
  const ACCENT_WRAPPERS: ReadonlyArray<readonly [string, string]> = [
    ['\\vec', '\u20D7'],
    ['\\bar', '\u0304'],
    ['\\overline', '\u0304'],
    ['\\hat', '\u0302'],
    ['\\tilde', '\u0303'],
    ['\\dot', '\u0307'],
    ['\\ddot', '\u0308'],
  ];
  for (const [cmd, combining] of ACCENT_WRAPPERS) {
    s = replaceCommandWithOneGroup(s, cmd, (inner) => {
      const t = inner.trim();
      return t.length === 1 ? `${t}${combining}` : t;
    });
  }

  // Preserve standard math function names with clean spacing
  s = s.replace(
    /\\(arcsin|arccos|arctan|sinh|cosh|tanh|sin|cos|tan|cot|sec|csc|lim|log|ln|exp|min|max|sup|inf|det|deg|gcd|mod)(?![a-zA-Z])/g,
    '$1',
  );

  // Handle nested \frac{a}{b}, \dfrac{a}{b}, \tfrac{a}{b}
  for (const fracCmd of ['\\dfrac', '\\tfrac', '\\frac']) {
    s = replaceCommandWithTwoGroups(s, fracCmd, (numRaw, denRaw) => {
      const num =
        depth < 8 && /\\(?:frac|dfrac|tfrac|sqrt)|[\^_]/.test(numRaw)
          ? latexToReadableMath(numRaw, depth + 1)
          : numRaw.trim();
      const den =
        depth < 8 && /\\(?:frac|dfrac|tfrac|sqrt)|[\^_]/.test(denRaw)
          ? latexToReadableMath(denRaw, depth + 1)
          : denRaw.trim();
      const fmtPart = (p: string) => (/[+\-\s/]/.test(p) ? `(${p})` : p);
      return `${fmtPart(num)}/${fmtPart(den)}`;
    });
  }

  // Handle \sqrt{x} and \sqrt[n]{x}
  s = replaceSqrtWithOptionalRoot(s, depth);

  // Replace LaTeX math/Greek commands
  for (const [re, sym] of SYMBOL_COMMANDS) {
    s = s.replace(re, sym);
  }

  // Handle superscripts ^{...} (including nested braces) and ^x
  s = replaceScriptBraces(s, '^', SUPERSCRIPT_MAP, (inner) => `^(${inner})`);
  s = s.replace(/\^([0-9ni+-])(?![a-zA-Z0-9])/g, (_, ch: string) => SUPERSCRIPT_MAP[ch] ?? `^${ch}`);

  // Handle subscripts _{...} (including nested braces) and _x
  s = replaceScriptBraces(s, '_', SUBSCRIPT_MAP, (inner) => `_${inner}`);
  s = s.replace(/_([0-9ni+-])(?![a-zA-Z0-9])/g, (_, ch: string) => SUBSCRIPT_MAP[ch] ?? `_${ch}`);

  // Clean stray braces and backslashes from leftover formatting commands
  s = s
    .replace(/\\([a-zA-Z]+)/g, '$1')
    .replace(/[{}]/g, '')
    .replace(/\s*([=+·×÷±≠≤≥≈])\s*/g, ' $1 ')
    .replace(/([^\^(\s])\s*-\s*/g, (match, prev: string, offset: number, full: string) => {
      const next = full[offset + match.length] ?? '';
      const hasSpaces = /\s/.test(match);
      // Preserve scientific notation (1e-5) and hyphenated words (well-known)
      if (!hasSpaces) {
        const beforePrev = offset > 0 ? full[offset - 1] : '';
        if (/[eE]/.test(prev) && /\d/.test(beforePrev) && /\d/.test(next)) {
          return match;
        }
        const leftWord =
          full.slice(Math.max(0, offset - 12), offset + 1).match(/\p{L}+$/u)?.[0] ?? '';
        const rightWord = full.slice(offset + match.length).match(/^\p{L}+/u)?.[0] ?? '';
        if (leftWord.length >= 2 && rightWord.length >= 2) {
          return match;
        }
      }
      return `${prev} - `;
    })
    .replace(/(\S)\s*\/\s*(\S)/g, (match, left: string, right: string) => {
      // Preserve spaced prose slashes like "e / o" or "km / h" when already surrounded by spaces
      if (/\s/.test(match) && /[a-zA-ZàèéìòùÀÈÉÌÒÙ]/.test(left) && /[a-zA-ZàèéìòùÀÈÉÌÒÙ]/.test(right)) {
        return `${left} / ${right}`;
      }
      return `${left}/${right}`;
    })
    .replace(/\s+/g, ' ')
    .trim();

  // Tighten unary minus after '=', '(', '^', or start
  s = s.replace(/(^|[=(^])\s*-\s+/g, '$1-');

  return s;
}

const SPECIAL_TOKENS_RE = /<\|(?:im_end|im_start|endoftext|end_of_text|end|begin_of_text|vision_pad|vision_end|image_pad)\|>/gi;
const FIGURE_TAG_BLOCK_RE = /<figure\b[^>]*>[\s\S]*?<\/figure>/gi;
const FIGCAPTION_BLOCK_RE = /<figcaption\b[^>]*>[\s\S]*?<\/figcaption>/gi;
const LAYOUT_MARKER_RE = /<\/?(?:figure|figcaption|table|thead|tbody|tr|td|th|div|span|p|br|img)\b[^>]*>/gi;
const MARKDOWN_IMAGE_RE = /!\[[^\]]*\]\([^)]*\)/g;
const PURE_NOISE_RE = /^[\s|_—–/\\.,:;'"`~^*#<>()[\]{}-]+$/;
const REPEATED_CHAR_LOOP_RE = /([^0-9.\-_=*])\1{8,}/;
const REPEATED_WORD_LOOP_RE = /(?<!\p{L})(\p{L}{2,16})(?:[\s,.;:]+?\1){4,}(?!\p{L})/iu;
const REPEATED_PHRASE_LOOP_RE = /(?<!\p{L})(\p{L}+\s+\p{L}+(?:\s+\p{L}+)?)(?:[\s,.;:]+?\1){3,}(?!\p{L})/iu;
const VLM_CAPTION_HALLUCINATION_RE =
  /(?:(?:^|<figure[^>]*>|\n)\s*type\s*:\s*(?:other|image|figure|illustration|drawing|sketch|logo|icon|chart|diagram|photo|hand|object)\b|^(?:the|this)\s+image\s+(?:shows|depicts|contains|displays|features|is)\s+(?:a|an)\s+(?:blank|white|empty|handwritten|hand|drawing|sketch|logo|icon|symbol|doodle|simple)\b|^it\s+appears\s+to\s+be\b|\blikely\s+a\s+(?:hand|drawing|sketch|symbol|logo|doodle)\b|\bstylized\s+(?:hand|figure|drawing|logo|icon)\b|^description\s*:\s*(?:the|this|a|an)\b|^no\s+(?:readable\s+)?text\s+(?:found|detected|present|visible)\.?$|^i(?:\s+am|'m)\s+sorry\b|^i\s+cannot\s+(?:read|transcribe|see|identify)\b|^non\s+c['’]è\s+testo\.?$|^impossibile\s+leggere\.?$)/i;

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

function stripThinkTags(raw: string): string {
  let s = raw
    .normalize('NFC')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<think>[\s\S]*$/gi, '');
  // Qwen3.5 with enable_thinking=false places <think>\n\n</think> in the prompt and
  // occasionally echoes a stray closing </think> mid-output (e.g. "HI\n</think>\n\nHI").
  const closeIdx = s.toLowerCase().lastIndexOf('</think>');
  if (closeIdx >= 0) {
    const after = s.slice(closeIdx + '</think>'.length).trim();
    const before = s.slice(0, closeIdx).replace(/<\/?think>/gi, '').trim();
    s = after || before;
  }
  return s;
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
  // Strip <think>...</think> reasoning blocks, orphan </think>, and special stop tokens BEFORE hallucination checks
  const withoutThink = stripThinkTags(raw)
    .replace(SPECIAL_TOKENS_RE, '')
    .replace(/<\/s>|<s>/gi, '');

  // Reject raw figure-caption hallucinations and decoding loops before layout tag stripping
  if (isSuspiciousOcrOutput(withoutThink)) {
    return '';
  }

  let s = withoutThink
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

  if (!s || PURE_NOISE_RE.test(s) || (s !== withoutThink && isSuspiciousOcrOutput(s))) {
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
    /\\(?:frac|dfrac|tfrac|binom|vec|bar|overline|hat|tilde|dot|ddot|sin|cos|tan|lim|log|ln|exp|sqrt|times|cdot|div|pm|mp|leq|le|geq|ge|neq|ne|approx|equiv|infty|Delta|delta|theta|alpha|beta|gamma|epsilon|lambda|mu|pi|sigma|phi|omega|Omega|partial|sum|prod|int|rightarrow|leftarrow|Rightarrow|forall|exists|in|notin)\b/.test(s) ||
    /^\$[\s\S]*\$$/.test(s) ||
    /^\\[\(\[][\s\S]*\\[\)\]]$/.test(s) ||
    /[a-zA-Z0-9]\^(?:\{[^{}]+\}|[0-9ni+-])/.test(s) ||
    /[a-zA-Z]_\{\d+\}/.test(s)
  ) {
    const formatted = latexToReadableMath(s);
    if (!formatted || PURE_NOISE_RE.test(formatted) || (formatted !== s && isSuspiciousOcrOutput(formatted))) {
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
  const cleanedRaw = stripThinkTags(raw)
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
