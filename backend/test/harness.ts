import 'reflect-metadata';
process.env.DATABASE_URL = 'pglite://memory'; process.env.JWT_SECRET = 'test-secret-test-secret-test-secret-123'; process.env.LOGIN_RATE_LIMIT = '1000'; process.env.RATE_LIMIT = '100000'; process.env.WEB_DIST = '/nonexistent';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import { DB } from '../src/db/db';
import { seedBase } from '../src/db/seed';

export async function boot() {
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = mod.createNestApplication(); configureApp(app); await app.init();
  const db = app.get(DB); await seedBase(db, { companyName: 'Empresa de prueba', adminUsername: 'admin', adminPassword: 'una-clave-larga-123' });
  const http = app.getHttpServer();
  const login = async (username: string, password: string) => { const r = await request(http).post('/api/auth/login').send({ username, password }); if (r.status !== 200) throw new Error(`login ${username}: ${r.status} ${JSON.stringify(r.body)}`); return r.body.token as string; };
  const call = (token?: string) => async (method: string, url: string, body?: unknown, headers?: Record<string, string>) => {
    let r = (request(http) as any)[method.toLowerCase()](`/api${url}`); if (token) r = r.set('Authorization', `Bearer ${token}`); for (const [k, v] of Object.entries(headers ?? {})) r = r.set(k, v); if (body !== undefined) r = r.send(body as any);
    const res = await r; return { status: res.status as number, body: res.body as any };
  };
  return { app, db, http, login, call };
}
