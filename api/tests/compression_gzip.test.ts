import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import dotenv from 'dotenv';
import path from 'path';
import zlib from 'zlib';

dotenv.config({ path: path.resolve(process.cwd(), '../.env') });
dotenv.config();

if (process.env.DATABASE_URL?.includes('postgres:5432')) {
  process.env.DATABASE_URL = process.env.DATABASE_URL.replace('postgres:5432', '127.0.0.1:5433');
}
if (process.env.REDIS_URL?.includes('redis:6379')) {
  process.env.REDIS_URL = process.env.REDIS_URL.replace('redis:6379', '127.0.0.1:6380');
}

// Issue #129: o painel do dono baixa harém + wishlist (~2 MB em JSON) ao abrir.
// Sem compressão, esse payload atrasa o primeiro paint em conexões móveis.
// A API deve responder JSON acima do threshold com Content-Encoding: gzip.
describe('Compressão gzip das respostas JSON (issue #129)', () => {
  let server: any;

  beforeAll(async () => {
    const { buildServer } = await import('../src/server.js');
    server = await buildServer();
    await server.ready();
  });

  afterAll(async () => {
    await server?.close();
  });

  it('respostas JSON grandes devem vir gzip quando o cliente aceita', async () => {
    const res = await server.inject({
      method: 'GET',
      url: '/characters?page=1&limit=18&sort=wishlist',
      headers: { 'accept-encoding': 'gzip, deflate' },
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('application/json');
    expect(res.headers['content-encoding']).toBe('gzip');

    // O corpo precisa continuar sendo o JSON original após gunzip
    const decoded = zlib.gunzipSync(res.rawPayload).toString('utf-8');
    const json = JSON.parse(decoded);
    expect(json.success).toBe(true);
    expect(json.data).toBeTruthy();
  });

  it('clientes sem accept-encoding devem receber o JSON sem compressão', async () => {
    const res = await server.inject({
      method: 'GET',
      url: '/characters?page=1&limit=18&sort=wishlist',
      headers: { 'accept-encoding': 'identity' },
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-encoding']).toBeUndefined();
    const json = JSON.parse(res.body);
    expect(json.success).toBe(true);
  });
});