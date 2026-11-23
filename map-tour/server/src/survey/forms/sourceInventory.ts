import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FormKey } from '../formTypes.js';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(THIS_DIR, '../../../../..');
export const SOURCE_INVENTORY_PATH = path.join(REPO_ROOT, 'docs/module-4.1/source-inventory.json');
export const SOURCE_FIELD_MAPPING_PATH = path.join(REPO_ROOT, 'docs/module-4.1/SOURCE_FIELD_MAPPING.md');

export interface InventoryCell {
  ref: string;
  text: string;
}

export interface InventoryComment {
  ref: string;
  text: string;
}

export interface InventorySheet {
  name: string;
  cells: InventoryCell[];
  merged: string[];
  comments: InventoryComment[];
}

export interface InventorySource {
  code: '4.1.1' | '4.1.2' | '4.1.3' | '4.1.4' | '4.1.5';
  groupKey: FormKey;
  file: string;
  sha256: string;
  sheets: InventorySheet[];
}

export interface SourceInventory {
  generatedBy: string;
  sources: InventorySource[];
}

let cachedInventory: SourceInventory | null = null;

export function loadSourceInventory(): SourceInventory {
  if (!cachedInventory) {
    const raw = fs.readFileSync(SOURCE_INVENTORY_PATH, 'utf-8');
    cachedInventory = JSON.parse(raw) as SourceInventory;
  }
  return cachedInventory;
}

export function getInventorySource(key: FormKey): InventorySource {
  const inventory = loadSourceInventory();
  const found = inventory.sources.find((s) => s.groupKey === key);
  if (!found) {
    throw new Error(`Missing source-inventory.json entry for form key "${key}"`);
  }
  return found;
}
