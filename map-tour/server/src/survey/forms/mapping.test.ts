import fs from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { renderSourceFieldMapping } from './renderMapping.js';
import { SOURCE_FIELD_MAPPING_PATH } from './sourceInventory.js';

const REGEN_HINT = 'run: npx tsx scripts/generate-survey-mapping.ts (in map-tour/server)';

describe('SOURCE_FIELD_MAPPING.md synchronization', () => {
  it('matches renderSourceFieldMapping() output exactly', async () => {
    let existing: string;
    try {
      existing = await fs.readFile(SOURCE_FIELD_MAPPING_PATH, 'utf-8');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        expect.fail(REGEN_HINT);
      }
      throw error;
    }

    const expected = renderSourceFieldMapping();
    expect(existing, `SOURCE_FIELD_MAPPING.md is out of date — ${REGEN_HINT}`).toBe(expected);
  });
});
