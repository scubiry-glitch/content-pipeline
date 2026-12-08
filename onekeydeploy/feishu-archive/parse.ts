// Worker process. Output contains the business document and is sent directly to the Mac mini.
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { documentSections, extractDocument } from '../../api/src/modules/content-library/documents/extract';
async function main() {
  const format = process.argv[2];
  const bytes = readFileSync(0);
  // Keep PDF diagnostics off the JSON result stream.
  console.log = console.warn = (...args) => console.error(...args);
  if (['md', 'txt'].includes(format)) {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim();
    if (!text || text.includes('\0')) throw Error('Invalid text');
    const lines = text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    const points = lines
      .slice(0, 5)
      .map((s, i) => ({ unit: 'paragraph', index: i + 1, text: s.slice(0, 360) }));
    process.stdout.write(
      JSON.stringify({
        text,
        points,
        signalTier: points.length >= 5 && text.length >= 1000 ? 'high' : 'medium',
      }),
    );
  } else if (format === 'pdf') {
    const pages = JSON.parse(
      execFileSync(join(__dirname, 'pdf-text'), [], { input: bytes, maxBuffer: 48 * 1024 * 1024 }).toString(),
    );
    process.stdout.write(JSON.stringify(documentSections('pdf', pages)));
  } else if (format === 'docx' || format === 'pptx') {
    process.stdout.write(JSON.stringify(await extractDocument(format, bytes)));
  } else throw Error('Unsupported format');
}
main().catch(() => {
  process.stderr.write('Document extraction failed\n');
  process.exitCode = 1;
});
