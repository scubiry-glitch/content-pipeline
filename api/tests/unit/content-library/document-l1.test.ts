import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { extractDocument } from '../../../src/modules/content-library/documents/extract.js';

it.each(['pdf','docx','pptx'] as const)('extracts cited text from a real %s fixture', async format => {
  const result = await extractDocument(format, readFileSync(resolve('tests/fixtures/knowledge/sample.' + format)));
  expect(result.points[0].text).toBe('Pilot review recorded 42 orders.');
  expect(result.points[0].index).toBe(1);
  expect(result.signalTier).toBe('low');
  if (format === 'pptx') expect(result.text).toMatch(/42 orders\.[\s\S]+Second slide/);
});
it('rejects damaged input instead of ingesting error text', async () => {
  await expect(extractDocument('docx', Buffer.from('invalid'))).rejects.toThrow();
});
