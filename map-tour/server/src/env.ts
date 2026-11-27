import { config as loadDotenv } from 'dotenv';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const rootEnvPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../.env');
// Does not override vars already set in process.env (e.g. by docker-compose's
// `environment:` block), only fills in what's missing for local `npm run dev`.
loadDotenv({ path: rootEnvPath });

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name} (checked ${rootEnvPath} and process env)`);
  }
  return value;
}

const serverRootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const uploadsDir = path.resolve(process.env.UPLOADS_DIR ?? path.join(serverRootDir, 'uploads'));
const surveyUploadsDir = path.resolve(
  process.env.SURVEY_UPLOADS_DIR ?? path.join(serverRootDir, 'private-uploads/surveys'),
);
const resourceUploadsDir = path.resolve(
  process.env.RESOURCE_UPLOADS_DIR ?? path.join(serverRootDir, 'private-uploads/resources'),
);

function isPathInsideOrEqual(candidate: string, parent: string): boolean {
  const rel = path.relative(parent, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

if (isPathInsideOrEqual(surveyUploadsDir, uploadsDir)) {
  throw new Error(
    `SURVEY_UPLOADS_DIR (${surveyUploadsDir}) must not be inside or equal to public UPLOADS_DIR (${uploadsDir})`,
  );
}

if (isPathInsideOrEqual(resourceUploadsDir, uploadsDir)) {
  throw new Error(
    `RESOURCE_UPLOADS_DIR (${resourceUploadsDir}) must not be inside or equal to public UPLOADS_DIR (${uploadsDir})`,
  );
}

export const env = {
  postgresHost: process.env.POSTGRES_HOST ?? '127.0.0.1',
  postgresPort: Number(process.env.POSTGRES_PORT ?? 5432),
  postgresDb: required('POSTGRES_DB'),
  postgresUser: required('POSTGRES_USER'),
  postgresPassword: required('POSTGRES_PASSWORD'),
  apiPort: Number(process.env.API_PORT ?? 8787),
  corsOrigin: process.env.CORS_ORIGIN ?? 'http://localhost:5173',
  osrmUrl: process.env.OSRM_URL ?? 'http://osrm:5000',
  // Shared-secret gate for /api/admin/* (Excel data import) — unset disables
  // those routes entirely rather than leaving them open by default.
  adminImportKey: process.env.ADMIN_IMPORT_KEY,
  // Where admin-uploaded files (village cover images) land on disk. Defaults
  // next to the server so `npm run dev` works with zero config; production
  // should mount a persistent volume here (see compose.production.yml).
  uploadsDir,
  // Private directory for Module 4.1 survey evidence files — never served via /api/uploads.
  surveyUploadsDir,
  // Private directory for Module 4.4 tourism resource media — never served via /api/uploads (OPEN-03).
  resourceUploadsDir,
};
