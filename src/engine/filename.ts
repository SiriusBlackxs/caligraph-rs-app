export function sanitizeExportFilename(raw: string, fallback = 'caligraph-appunti'): string {
  const clean = raw
    .toLowerCase()
    .replace(/[^a-z0-9àèéìòù_-]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return clean || fallback;
}
