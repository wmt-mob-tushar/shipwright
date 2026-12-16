import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  composeServices,
  maskUrl,
  parseComposeFile,
  parseComposePs,
  parseDockerInfo,
  parseEnv,
  parseSupabaseStatus,
  type RunResult,
} from './backend-cli';
import {
  parseDoc,
  parseDrift,
  parseFirestoreRules,
  parseFloor,
  parseLaravel,
  parsePrisma,
  parseSequelize,
  parseSql,
  readSchema,
  sqlStatements,
  tableUsage,
} from './backend-schema';
import { assertReadOnly, diffSchema, remoteOverview, supabaseApi } from './backend-supabase';

const FIXTURE = join(import.meta.dirname, '..', '..', 'e2e', 'fixtures', 'backend');
const ok = (stdout: string, code = 0): RunResult => ({ code, stdout, stderr: '', timedOut: false, error: null });

describe('SQL migrations', () => {
  const schema = readSchema(FIXTURE, { backend: 'supabase' });
  const table = (n: string) => schema.tables.find((t) => t.name === n)!;

  it('splits statements around comments and dollar-quoted bodies', () => {
    const st = sqlStatements("select 1; -- a; b\ncreate function f() returns int as $$ select 1; $$;\nselect ';';");
    expect(st.map((s) => s.text.split(' ')[0])).toEqual(['select', 'create', 'select']);
    expect(st[1]!.line).toBe(2);
  });

  it('reads tables, keys, defaults and foreign keys across migration files', () => {
    expect(table('plants').columns.map((c) => c.name)).toEqual([
      'id',
      'owner_id',
      'species',
      'nickname',
      'saved_at',
      'cover_photo',
      'notes',
    ]);
    const owner = table('plants').columns.find((c) => c.name === 'owner_id')!;
    expect(owner).toMatchObject({ nullable: false, references: { table: 'profiles', column: 'id' } });
    expect(table('plants').columns[0]).toMatchObject({ pk: true, default: 'gen_random_uuid()' });
    // Table-level FOREIGN KEY, a later ALTER … SET NOT NULL, quoted names.
    expect(table('photos').columns.find((c) => c.name === 'plant_id')).toMatchObject({
      nullable: false,
      references: { table: 'plants', column: 'id' },
    });
    expect(table('photos').columns.some((c) => c.name === 'media type')).toBe(true);
    expect(table('diagnoses').columns.find((c) => c.name === 'photo_id')!.references).toEqual({
      table: 'photos',
      column: 'id',
    });
    expect(table('plants').sources[0]).toMatchObject({
      file: 'supabase/migrations/20260101000000_init.sql',
      line: 11,
      kind: 'sql',
    });
  });

  it('marks RLS on, enabled without policies, and off', () => {
    expect(table('profiles').rls).toBe('on');
    expect(table('profiles').policies.map((p) => p.command)).toEqual(['select', 'update']);
    expect(table('profiles').policies[1]).toMatchObject({
      roles: ['authenticated'],
      using: 'auth.uid() = id',
      check: 'auth.uid() = id',
    });
    expect(table('diagnoses').rls).toBe('no-policies');
    expect(table('photos').rls).toBe('off');
    expect(schema.otherPolicies.map((p) => p.table)).toEqual(['storage.objects']);
  });

  it('reads indexes, unique ones included', () => {
    expect(table('plants').indexes).toEqual([
      { name: 'plants_owner_idx', columns: ['owner_id', 'saved_at'], unique: false },
    ]);
    expect(table('photos').indexes[0]).toMatchObject({ unique: true, columns: ['plant_id', 'object_key'] });
    expect(table('diagnoses').indexes[0]!.columns).toEqual(['photo_id']);
  });

  it('keeps doc-only tables as planned, with the doc policy, and builds relations', () => {
    expect(table('reminders')).toMatchObject({ planned: true, rls: 'on' });
    expect(schema.relations).toContainEqual({
      from: 'reminders',
      fromColumn: 'plant_id',
      to: 'plants',
      toColumn: 'id',
      label: null,
    });
    expect(schema.relations).toContainEqual({
      from: 'plants',
      fromColumn: 'owner_id',
      to: 'profiles',
      toColumn: 'id',
      label: null,
    });
  });

  it('drops tables and columns that later statements drop', () => {
    const p = parseSql(
      'create table a (id int primary key, x text); alter table a drop column x; create table b (id int); drop table b;',
      'm.sql',
    );
    expect(p.tables.map((t) => t.name)).toEqual(['a']);
    expect(p.tables[0]!.columns.map((c) => c.name)).toEqual(['id']);
  });
});

describe('ORM and framework schemas', () => {
  it('Prisma: models, @@map, optional fields, relations and composite indexes', () => {
    const p = parsePrisma(
      `model User {
  id    Int     @id @default(autoincrement())
  email String  @unique
  posts Post[]
  @@map("users")
}
model Post {
  id       Int   @id
  title    String?
  author   User  @relation(fields: [authorId], references: [id])
  authorId Int   @map("author_id")
  @@index([authorId, title])
}`,
      'prisma/schema.prisma',
    );
    expect(p.tables.map((t) => t.name)).toEqual(['users', 'Post']);
    expect(p.tables[0]!.columns.map((c) => c.name)).toEqual(['id', 'email']);
    const post = p.tables[1]!;
    expect(post.columns.find((c) => c.name === 'title')!.nullable).toBe(true);
    expect(post.indexes[0]!.columns).toEqual(['authorId', 'title']);
    // @map renames the column; the relation names the field, which keeps its Prisma name.
    expect(post.columns.map((c) => c.name)).toContain('author_id');
  });

  it('Drift: snake_case names, nullable, autoIncrement, references and primaryKey', () => {
    const tables = readSchema(FIXTURE).tables.filter((t) => t.sources[0]!.kind === 'drift');
    expect(tables.map((t) => t.name)).toEqual(['cached_plants', 'care_logs']);
    const care = parseDrift(
      'class CareLogs extends Table {\n  IntColumn get id => integer().autoIncrement()();\n  TextColumn get plantId => text().references(CachedPlants, #id)();\n}',
      'x.dart',
    ).tables[0]!;
    expect(care.columns[0]).toMatchObject({ name: 'id', pk: true });
    expect(care.columns[1]).toMatchObject({ name: 'plant_id', references: { table: 'cached_plants', column: 'id' } });
  });

  it('Floor: @Entity tables with primary and foreign keys', () => {
    const p = parseFloor(
      `@Entity(tableName: 'dogs', foreignKeys: [ForeignKey(childColumns: ['owner_id'], parentColumns: ['id'], entity: Person)])
class Dog {
  @PrimaryKey(autoGenerate: true)
  final int? id;
  final String name;
  @ColumnInfo(name: 'owner_id')
  final int ownerId;
}`,
      'lib/dog.dart',
    );
    expect(p.tables[0]!.name).toBe('dogs');
    expect(p.tables[0]!.columns.map((c) => [c.name, c.pk])).toEqual([
      ['id', true],
      ['name', false],
      ['owner_id', false],
    ]);
    expect(p.tables[0]!.columns[2]!.references).toEqual({ table: 'Person', column: 'id' });
  });

  it('Laravel: Schema::create with id, foreignId()->constrained(), timestamps and indexes', () => {
    const p = parseLaravel(
      `<?php
return new class extends Migration {
  public function up(): void {
    Schema::create('posts', function (Blueprint $table) {
      $table->id();
      $table->foreignId('category_id')->constrained();
      $table->string('title', 120)->unique();
      $table->text('body')->nullable();
      $table->unsignedBigInteger('author_id');
      $table->foreign('author_id')->references('id')->on('users');
      $table->timestamps();
      $table->index(['title', 'author_id']);
    });
  }
};`,
      'database/migrations/2026_01_01_create_posts.php',
    );
    const t = p.tables[0]!;
    expect(t.columns.map((c) => c.name)).toEqual([
      'id',
      'category_id',
      'title',
      'body',
      'author_id',
      'created_at',
      'updated_at',
    ]);
    expect(t.columns[1]!.references).toEqual({ table: 'categories', column: 'id' });
    expect(t.columns[4]!.references).toEqual({ table: 'users', column: 'id' });
    expect(t.columns[3]!.nullable).toBe(true);
    expect(t.indexes[0]!.columns).toEqual(['title', 'author_id']);
  });

  it('Sequelize: define() with attributes, references and tableName', () => {
    const p = parseSequelize(
      `const Order = sequelize.define('Order', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  total: { type: DataTypes.DECIMAL(10, 2), allowNull: false },
  note: DataTypes.TEXT,
  userId: { type: DataTypes.INTEGER, references: { model: 'users', key: 'id' }, field: 'user_id' },
}, { tableName: 'orders' });`,
      'src/models/order.js',
    );
    expect(p.tables[0]!.name).toBe('orders');
    expect(p.tables[0]!.columns.map((c) => c.name)).toEqual(['id', 'total', 'note', 'user_id']);
    expect(p.tables[0]!.columns[1]!.nullable).toBe(false);
    expect(p.tables[0]!.columns[3]!.references).toEqual({ table: 'users', column: 'id' });
  });

  it('Firestore rules: collections, nested subcollections and allow rules', () => {
    const p = parseFirestoreRules(
      `rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /users/{userId} {
      allow read, write: if request.auth.uid == userId;
      match /plants/{plantId} {
        allow read: if request.auth != null;
      }
    }
    match /public/{doc} {
      allow read;
    }
  }
}`,
      'firestore.rules',
    );
    expect(p.tables.map((t) => t.name)).toEqual(['users', 'users/{userId}/plants', 'public']);
    expect(p.tables[0]!.policies[0]).toMatchObject({ command: 'read, write', using: 'request.auth.uid == userId' });
  });

  it('docs: Mermaid entities and relations, Markdown column tables win', () => {
    const p = parseDoc(
      '# DB\n\n```mermaid\nerDiagram\n  a ||--o{ b : has\n  a {\n    uuid id PK\n  }\n  b {\n    uuid id PK\n    uuid a_id FK\n  }\n```\n\n### b\n\n| Column | Type | Null |\n| --- | --- | --- |\n| id | uuid PK | no |\n| a_id | uuid references a(id) | no |\n| label | text | yes |\n',
      'docs/04-database.md',
    );
    expect(p.tables.map((t) => t.name)).toEqual(['a', 'b']);
    expect(p.tables[1]!.columns.map((c) => [c.name, c.nullable])).toEqual([
      ['id', false],
      ['a_id', false],
      ['label', true],
    ]);
    expect(p.tables[1]!.columns[1]!.references).toEqual({ table: 'a', column: 'id' });
    expect(p.relations).toEqual([{ from: 'b', fromColumn: null, to: 'a', toColumn: null, label: 'has' }]);
  });
});

describe('table usage', () => {
  it('finds quoted table names in app code, with the feature module', () => {
    const u = tableUsage(FIXTURE, 'plants');
    expect(u.map((x) => x.path)).toEqual([
      'lib/features/garden/garden_repository.dart',
      'lib/features/garden/garden_repository.dart',
    ]);
    expect(u[0]).toMatchObject({ module: 'garden', line: 7 });
    expect(tableUsage(FIXTURE, 'diagnoses')[0]!.module).toBe('scan');
  });
});

describe('CLI output', () => {
  const STATUS = JSON.stringify({
    API_URL: 'http://127.0.0.1:54321',
    DB_URL: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres',
    STUDIO_URL: 'http://127.0.0.1:54323',
    INBUCKET_URL: 'http://127.0.0.1:54324',
    GRAPHQL_URL: 'http://127.0.0.1:54321/graphql/v1',
    ANON_KEY: 'eyJhbGciOi.anon',
    SERVICE_ROLE_KEY: 'eyJhbGciOi.service',
    JWT_SECRET: 'super-secret-jwt-token',
  });

  it('supabase status -o json: services, masked DB URL, key names only', () => {
    const s = parseSupabaseStatus(ok(`Stopped services: [supabase_imgproxy]\n${STATUS}\n`), true);
    expect(s.running).toBe(true);
    expect(s.services.map((x) => x.key)).toEqual([
      'api',
      'db',
      'studio',
      'auth',
      'storage',
      'realtime',
      'inbucket',
      'graphql',
    ]);
    expect(s.dbUrl).toBe('postgresql://postgres:••••@127.0.0.1:54322/postgres');
    expect(s.services.find((x) => x.key === 'db')!.port).toBe(54322);
    expect(s.keys).toEqual(['ANON_KEY', 'SERVICE_ROLE_KEY', 'JWT_SECRET']);
    expect(JSON.stringify(s)).not.toContain('eyJ');
    expect(JSON.stringify(s)).not.toContain('super-secret');
  });

  it('supabase status: stopped, docker down, missing CLI, not initialized', () => {
    expect(parseSupabaseStatus({ ...ok('', 1), stderr: 'supabase start is not running.' }, true)).toMatchObject({
      running: false,
      problem: 'The local stack is stopped',
    });
    expect(
      parseSupabaseStatus(
        { ...ok('', 1), stderr: 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock' },
        true,
      ).problem,
    ).toBe('Docker is not running');
    expect(parseSupabaseStatus({ ...ok(''), error: 'ENOENT' }, true).problem).toMatch(/not installed/);
    expect(parseSupabaseStatus(ok(STATUS), false).problem).toMatch(/config\.toml/);
  });

  it('docker info', () => {
    expect(parseDockerInfo(ok('{"ServerVersion":"29.1.0"}'))).toMatchObject({ running: true, version: '29.1.0' });
    expect(parseDockerInfo({ ...ok('{"ServerErrors":["Cannot connect"]}', 1) }).problem).toMatch(/not running/);
    expect(parseDockerInfo({ ...ok('', 1), stderr: 'permission denied while trying to connect' }).problem).toMatch(
      /docker group/,
    );
    expect(parseDockerInfo({ ...ok(''), error: 'ENOENT' }).installed).toBe(false);
  });

  it('docker compose ps: NDJSON and array forms, merged with the compose file', () => {
    const rows = [
      {
        Name: 'app-db-1',
        Service: 'db',
        Image: 'postgres:17',
        State: 'running',
        Health: 'healthy',
        Status: 'Up 2 minutes (healthy)',
        Publishers: [{ URL: '0.0.0.0', TargetPort: 5432, PublishedPort: 5432 }],
      },
      {
        Name: 'app-api-1',
        Service: 'api',
        Image: 'app-api',
        State: 'exited',
        Health: '',
        Status: 'Exited (1) 3 seconds ago',
        Publishers: [],
      },
    ];
    expect(parseComposePs(rows.map((r) => JSON.stringify(r)).join('\n'))).toHaveLength(2);
    expect(parseComposePs(JSON.stringify(rows))).toHaveLength(2);
    const declared = parseComposeFile(`name: app
services:
  db:
    image: postgres:17
    ports:
      - "5432:5432"
    environment:
      POSTGRES_PASSWORD: example
  api:
    build: .
    ports: ["3000:3000"]
  worker:
    image: app-worker # queue
volumes:
  data:
`);
    expect(declared).toEqual([
      { name: 'db', image: 'postgres:17', ports: ['5432:5432'] },
      { name: 'api', image: null, ports: ['3000:3000'] },
      { name: 'worker', image: 'app-worker', ports: [] },
    ]);
    const s = composeServices(declared, parseComposePs(JSON.stringify(rows)));
    expect(s.map((x) => [x.name, x.state, x.health])).toEqual([
      ['db', 'running', 'healthy'],
      ['api', 'exited', null],
      ['worker', 'not created', null],
    ]);
    expect(s[0]!.published).toEqual([{ url: '0.0.0.0', target: 5432, published: 5432 }]);
  });

  it('.env.example: secrets and URL passwords masked', () => {
    const e = parseEnv(
      'DATABASE_URL=postgres://app:hunter2@localhost:5432/app\nDB_PASSWORD=hunter2\nJWT_SECRET=\nPORT=3000 # api\nexport REDIS_URL="redis://localhost:6379"\n',
    );
    expect(e).toEqual([
      { key: 'DATABASE_URL', value: 'postgres://app:••••@localhost:5432/app', secret: false, db: true },
      { key: 'DB_PASSWORD', value: '••••', secret: true, db: true },
      { key: 'JWT_SECRET', value: '', secret: true, db: false },
      { key: 'PORT', value: '3000', secret: false, db: false },
      { key: 'REDIS_URL', value: 'redis://localhost:6379', secret: false, db: true },
    ]);
    expect(maskUrl('mysql://root@localhost/db')).toBe('mysql://root@localhost/db');
  });
});

describe('Supabase Management API client', () => {
  const REF = 'abcdefghijklmnopqrst';
  const fake = (
    routes: Record<string, unknown>,
    calls: { url: string; init?: { method?: string; headers?: Record<string, string>; body?: string } }[] = [],
  ) =>
    (async (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => {
      calls.push({ url, init });
      const path = new URL(url).pathname;
      const key = Object.keys(routes).find((k) => path.endsWith(k) && (init?.body ? k.includes('query') : true));
      if (!key) return { ok: false, status: 404, json: async () => ({}), text: async () => 'not found' };
      const body = routes[key];
      if (body instanceof Error)
        return { ok: false, status: 500, json: async () => ({}), text: async () => body.message };
      return {
        ok: true,
        status: 200,
        json: async () => (typeof body === 'function' ? (body as (b: string) => unknown)(init?.body ?? '') : body),
        text: async () => '',
      };
    }) as Parameters<typeof supabaseApi>[0]['fetch'];

  it('sends the bearer token to the documented paths', async () => {
    const calls: { url: string; init?: { method?: string; headers?: Record<string, string>; body?: string } }[] = [];
    const api = supabaseApi({
      token: 'sbp_test',
      base: 'http://fake',
      fetch: fake({ [`/v1/projects/${REF}`]: { name: 'LeafCheck' } }, calls),
    });
    expect((await api.project(REF)).name).toBe('LeafCheck');
    expect(calls[0]!.url).toBe(`http://fake/v1/projects/${REF}`);
    expect(calls[0]!.init!.headers!.Authorization).toBe('Bearer sbp_test');
    await expect(api.project('Bad-Ref')).rejects.toThrow(/20 lowercase letters/);
  });

  it('only sends single SELECT queries to the read-only endpoint', async () => {
    const calls: { url: string; init?: { method?: string; body?: string } }[] = [];
    const api = supabaseApi({
      token: 't',
      base: 'http://fake',
      fetch: fake({ '/database/query/read-only': [{ n: 1 }] }, calls),
    });
    await api.query(REF, 'select 1 as n');
    expect(calls[0]!.url).toMatch(/\/database\/query\/read-only$/);
    expect(calls[0]!.init!.method).toBe('POST');
    expect(() => assertReadOnly('delete from public.plants')).toThrow();
    expect(() => assertReadOnly('select 1; drop table x')).toThrow();
    expect(() => assertReadOnly('with x as (select 1) update y set a = 1')).toThrow();
    expect(() => assertReadOnly("select updated_at, created_at from t where note = 'drop table'")).not.toThrow();
  });

  it('maps HTTP errors to plain words', async () => {
    const api = supabaseApi({
      token: 't',
      base: 'http://fake',
      fetch: (async () => ({ ok: false, status: 401, json: async () => ({}), text: async () => '' })) as never,
    });
    await expect(api.project(REF)).rejects.toThrow('The access token was rejected');
  });

  it('builds the overview panel by panel; one failure leaves the rest', async () => {
    const api = supabaseApi({
      token: 't',
      base: 'http://fake',
      fetch: fake({
        [`/v1/projects/${REF}`]: { name: 'LeafCheck', region: 'eu-central-1', status: 'ACTIVE_HEALTHY' },
        '/health': [{ name: 'db', status: 'ACTIVE_HEALTHY', healthy: true }],
        '/advisors/security': {
          lints: [{ name: 'rls_disabled_in_public', title: 'RLS Disabled in Public', level: 'ERROR' }],
        },
        '/advisors/performance': new Error('boom'),
        '/usage.api-counts': {
          result: [
            {
              timestamp: '2026-12-09T00:00:00Z',
              total_rest_requests: 12,
              total_auth_requests: 3,
              total_storage_requests: 1,
              total_realtime_requests: 0,
            },
          ],
        },
        '/database/query/read-only': (body: string) =>
          body.includes('pg_database_size')
            ? [{ db_bytes: '9000000', users: 42, mau: 17, storage_bytes: 1234, objects: 5 }]
            : body.includes('date_trunc')
              ? [{ day: '2026-12-08', n: 4 }]
              : [{ name: 'plants', bytes: 8192, rows: -1 }],
        '/storage/buckets': [{ id: 'photos', name: 'photos', public: false }],
        '/functions': [{ slug: 'diagnose', name: 'diagnose', status: 'ACTIVE', version: 3 }],
        '/analytics/endpoints/logs': {
          result: [{ timestamp: 1765324800000000, event_message: 'GET /rest/v1/plants 200' }],
        },
      }),
    });
    const o = await remoteOverview(api, REF);
    expect(o.project.ok && o.project.data.name).toBe('LeafCheck');
    expect(o.advisors.security.ok && o.advisors.security.data[0]!.name).toBe('rls_disabled_in_public');
    expect(o.advisors.performance.ok).toBe(false);
    expect(o.stats.ok && o.stats.data).toEqual({
      dbBytes: 9000000,
      users: 42,
      mau: 17,
      storageBytes: 1234,
      objects: 5,
    });
    expect(o.apiCounts.ok && o.apiCounts.data[0]).toEqual({
      at: '2026-12-09T00:00:00Z',
      rest: 12,
      auth: 3,
      storage: 1,
      realtime: 0,
    });
    expect(o.tableSizes.ok && o.tableSizes.data[0]!.rows).toBe(0);
    expect(o.logs.ok && o.logs.data[0]!.at).toBe('2025-12-10T00:00:00.000Z');
  });

  it('diffs migrations against the remote schema', () => {
    const local = readSchema(FIXTURE, { backend: 'supabase' });
    const d = diffSchema(local, [
      {
        name: 'profiles',
        rls: true,
        columns: [
          { name: 'id', type: 'uuid' },
          { name: 'display_name', type: 'text' },
          { name: 'plan', type: 'text' },
          { name: 'created_at', type: 'timestamptz' },
        ],
        policies: ['Owners read their profile', 'Owners update their profile'],
      },
      {
        name: 'plants',
        rls: false,
        columns: [
          { name: 'id', type: 'uuid' },
          { name: 'legacy', type: 'text' },
        ],
        policies: [],
      },
      { name: 'audit', rls: false, columns: [], policies: null },
    ]);
    expect(d.onlyLocal).toEqual(['diagnoses', 'photos']);
    expect(d.onlyRemote).toEqual(['audit']);
    expect(d.columns.find((c) => c.table === 'plants')).toMatchObject({ onlyRemote: ['legacy'] });
    expect(d.policies).toEqual([{ table: 'plants', onlyLocal: ['Owners manage plants'], onlyRemote: [] }]);
    expect(d.rls).toEqual([{ table: 'plants', local: true, remote: false }]);
    expect(d.same).toBe(false);
  });
});
