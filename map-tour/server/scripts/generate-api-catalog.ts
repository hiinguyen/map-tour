import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApiGuideMarkdown } from '../src/apiCatalog/apiGuide.js';
import {
  buildApiCatalogWorkbookBuffer,
  CATALOG_FILENAME,
} from '../src/apiCatalog/catalogWorkbook.js';
import { buildOpenApiDocument } from '../src/apiCatalog/openapi.js';
import { countApiCatalogByReadiness } from '../src/apiCatalog/registry.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// scripts/ -> server/ -> map-tour/ -> repo root
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const OUTPUT_DIR = path.join(REPO_ROOT, 'docs', 'module-4.2-4.4', 'api');

async function main(): Promise<void> {
  const generatedAt = new Date().toISOString();
  await fs.mkdir(OUTPUT_DIR, { recursive: true });

  const [xlsxBuffer, openApiDoc, guideMd] = await Promise.all([
    buildApiCatalogWorkbookBuffer({ generatedAt }),
    Promise.resolve(buildOpenApiDocument({ generatedAt })),
    Promise.resolve(buildApiGuideMarkdown({ generatedAt })),
  ]);

  const xlsxPath = path.join(OUTPUT_DIR, CATALOG_FILENAME);
  const openApiPath = path.join(OUTPUT_DIR, 'openapi.json');
  const guidePath = path.join(OUTPUT_DIR, 'API_GUIDE.md');

  await Promise.all([
    fs.writeFile(xlsxPath, xlsxBuffer),
    fs.writeFile(openApiPath, `${JSON.stringify(openApiDoc, null, 2)}\n`, 'utf-8'),
    fs.writeFile(guidePath, guideMd, 'utf-8'),
  ]);

  const counts = countApiCatalogByReadiness();
  console.log(
    `Generated API catalog artifacts in ${OUTPUT_DIR}: LIVE=${counts.LIVE}, PARTIAL=${counts.PARTIAL}, PLANNED=${counts.PLANNED}, BLOCKED=${counts.BLOCKED}`,
  );
  console.log(`  - ${xlsxPath} (${xlsxBuffer.length} bytes)`);
  console.log(`  - ${openApiPath}`);
  console.log(`  - ${guidePath}`);
}

main().catch((error) => {
  console.error('Failed to generate API catalog artifacts:', error);
  process.exitCode = 1;
});
