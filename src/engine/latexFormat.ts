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

function replaceCommandWithTwoGroups(
  src: string,
  command: string,
  formatter: (a: string, b: string) => string,
): string {
  let out = src;
  let guard = 0;
  while (guard++ < 16) {
    const idx = out.indexOf(command);
    if (idx < 0) break;
    let cursor = idx + command.length;
    while (cursor < out.length && out[cursor] === ' ') cursor++;
    const g1 = extractBracedGroup(out, cursor);
    if (!g1) break;
    cursor = g1.end + 1;
    while (cursor < out.length && out[cursor] === ' ') cursor++;
    const g2 = extractBracedGroup(out, cursor);
    if (!g2) break;
    const replacement = formatter(g1.content, g2.content);
    out = out.slice(0, idx) + replacement + out.slice(g2.end + 1);
  }
  return out;
}

function replaceCommandWithOneGroup(
  src: string,
  command: string,
  formatter: (a: string) => string,
): string {
  let out = src;
  let guard = 0;
  while (guard++ < 20) {
    const idx = out.indexOf(command);
    if (idx < 0) break;
    let cursor = idx + command.length;
    while (cursor < out.length && out[cursor] === ' ') cursor++;
    const g1 = extractBracedGroup(out, cursor);
    if (!g1) break;
    const replacement = formatter(g1.content);
    out = out.slice(0, idx) + replacement + out.slice(g1.end + 1);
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
    .replace(/\s*([=+\-·÷±≠≤≥≈])\s*/g, ' $1 ')
    .replace(/\s*\/\s*/g, '/')
    .replace(/\s+/g, ' ')
    .trim();

  // Tighten unary minus after '=' or '(' or start
  s = s.replace(/(^|[=(])\s*-\s+/g, '$1-');

  return s;
}

/**
 * Strips quotes, prefixes, or markdown wrappers occasionally emitted by local VLMs.
 */
export function cleanLocalModelOutput(raw: string, isMathModel = false): string {
  let s = raw
    .normalize('NFC')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<think>[\s\S]*$/gi, '')
    .replace(/<\|(?:im_end|im_start|endoftext|end_of_text|end|begin_of_text)\|>/gi, '')
    .replace(/<\/s>|<s>/gi, '')
    .replace(/```[a-z]*\s*/gi, '')
    .replace(/```/g, '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Strip outer quotes if the model wrapped the whole output
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }

  // Strip common conversational lead-ins
  s = s
    .replace(/^(?:testo(?:\s+riconosciuto)?|trascrizione|output|result)\s*:\s*/i, '')
    .trim();

  if (isMathModel || /\\(?:frac|sqrt|times|div|pm|leq|geq|neq|pi|alpha|beta|sum|int)\b/.test(s) || /^\$[\s\S]*\$$/.test(s)) {
    return latexToReadableMath(s);
  }

  return s;
}
