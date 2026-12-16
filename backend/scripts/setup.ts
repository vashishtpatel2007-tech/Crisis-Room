import { createClient } from '@supabase/supabase-js';
import { readFileSync, readdirSync, existsSync } from 'fs';
import { join } from 'path';

// Load .env from repo root or backend dir without overriding real env vars.
for (const candidate of [join(__dirname, '..', '..', '.env'), join(__dirname, '..', '.env')]) {
  if (!existsSync(candidate)) continue;
  for (const line of readFileSync(candidate, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    const [, key, raw] = m;
    if (!process.env[key]) process.env[key] = raw.replace(/^["']|["']$/g, '');
  }
  break;
}

async function main() {
  const dbUrl = process.env.SUPABASE_DB_URL;
  if (!dbUrl) throw new Error('SUPABASE_DB_URL is required (set it in the repo-root .env or the environment)');
  const orgEmail = process.env.ORG_EMAIL;
  const orgPassword = process.env.ORG_PASSWORD;
  if (!orgEmail || !orgPassword) throw new Error('ORG_EMAIL and ORG_PASSWORD are required');
  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required');

  // Apply migrations using pg
  const { Client } = await import('pg');
  const pgClient = new Client({ connectionString: dbUrl });
  await pgClient.connect();

  try {
    // backend/scripts -> repo root is ../.. (previous ../../../ pointed above the repo)
    const migrationsDir = join(__dirname, '..', '..', 'supabase', 'migrations');
    const migrationFiles = readdirSync(migrationsDir).filter(f => f.endsWith('.sql')).sort();
    for (const file of migrationFiles) {
      console.log(`Applying migration: ${file}`);
      const sql = readFileSync(join(migrationsDir, file), 'utf8');
      await pgClient.query(sql);
    }
    console.log('Migrations applied');

    // Apply seed.sql if present
    const seedPath = join(__dirname, '..', '..', 'supabase', 'seed.sql');
    if (existsSync(seedPath)) {
      console.log('Applying seed.sql');
      await pgClient.query(readFileSync(seedPath, 'utf8'));
      console.log('Seed applied');
    } else {
      console.log('No supabase/seed.sql found — skipping seed');
    }

    // Create organizer via Supabase Admin API (idempotent: reuse existing user on re-run)
    const admin = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } });
    let userId: string;
    const { data: userData, error: userError } = await admin.auth.admin.createUser({
      email: orgEmail,
      password: orgPassword,
      email_confirm: true,
    });
    if (userError || !userData.user) {
      const msg = userError?.message ?? 'Failed to create organizer user';
      if (/already|registered|exists/i.test(msg)) {
        const { data: list, error: listError } = await admin.auth.admin.listUsers({ page: 1, perPage: 200 });
        const existing = (list as any)?.users?.find((u: any) => u.email?.toLowerCase() === orgEmail.toLowerCase());        if (listError || !existing) throw new Error(`Organizer already exists but could not be located: ${msg}`);
        userId = existing.id;
        console.log(`Organizer user already exists, reusing: ${userId}`);
      } else {
        throw new Error(msg);
      }
    } else {
      userId = userData.user.id;
      console.log(`Created organizer user: ${userId}`);
    }

    // Keep bootstrap credentials in sync when setup is re-run. createUser fails
    // for an existing email, so explicitly update its password and confirmation.
    const { error: updateUserError } = await admin.auth.admin.updateUserById(userId, {
      email: orgEmail,
      password: orgPassword,
      email_confirm: true,
    });
    if (updateUserError) throw new Error(`Could not update organizer credentials: ${updateUserError.message}`);

    // Insert profiles row with role ORGANIZER
    const { error: profileError } = await admin.from('profiles').upsert({
      id: userId,
      role: 'ORGANIZER',
      team_id: null,
      display_name: 'Organizer',
    }, { onConflict: 'id' });
    if (profileError) throw new Error(profileError.message);
    console.log('Organizer profile created');

    console.log('SETUP COMPLETE');
  } finally {
    await pgClient.end();
  }
}

main().catch(e => { console.error('SETUP FAILED:', e.message); process.exit(1); });
