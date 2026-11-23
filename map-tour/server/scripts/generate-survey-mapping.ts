import fs from 'node:fs/promises';
import { renderSourceFieldMapping } from '../src/survey/forms/renderMapping.js';
import { SOURCE_FIELD_MAPPING_PATH } from '../src/survey/forms/sourceInventory.js';

async function main(): Promise<void> {
  const markdown = renderSourceFieldMapping();
  await fs.writeFile(SOURCE_FIELD_MAPPING_PATH, markdown, 'utf-8');
  console.log(`Generated ${SOURCE_FIELD_MAPPING_PATH} (${markdown.length} chars)`);
}

main().catch((error) => {
  console.error('Failed to generate SOURCE_FIELD_MAPPING.md:', error);
  process.exitCode = 1;
});
