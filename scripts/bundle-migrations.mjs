import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const migrationsDir = path.join(root, 'supabase', 'migrations');
const outFile = path.join(root, 'supabase', 'full_setup.sql');

const files = fs
  .readdirSync(migrationsDir)
  .filter((name) => name.endsWith('.sql'))
  .sort();

const sections = files.map((file) => {
  const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8').trim();
  return `-- ============================================================================\n-- Migration: ${file}\n-- ============================================================================\n${sql}`;
});

const output = `${[
  '-- KhataScan Full Database Setup (auto-generated from supabase/migrations/*.sql)',
  '-- Paste this entire file into Supabase Dashboard -> SQL Editor and click Run.',
  '',
  ...sections,
  '',
  "NOTIFY pgrst, 'reload schema';",
  '',
].join('\n')}`;

fs.writeFileSync(outFile, output, 'utf8');
console.log(`Generated ${path.relative(root, outFile)} from ${files.length} migration files.`);
