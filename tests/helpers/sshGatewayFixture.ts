import assert from 'node:assert/strict';
import { once } from 'node:events';
import { cpSync, existsSync, mkdirSync, mkdtempSync, copyFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { createAdminApp } from '../../src/admin-server/app.ts';
import { AdminSessionRepository } from '../../src/core/db/repositories/adminSessionRepo.ts';
import { AdminAuthService } from '../../src/core/services/admin/adminAuthService.ts';
import { AdminUserService } from '../../src/core/services/admin/adminUserService.ts';
import { InitTokenService } from '../../src/server-entry/initToken.ts';
import type { TestServer } from './testServer.ts';
import type { SshStub } from './sshStub.ts';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export interface StagedPlugin {
  root: string;
  destination: string;
}

/** Stage only runtime files, proving the plugin has no dependency on the workspace node_modules. */
export function stageSshGatewayPlugin(): StagedPlugin {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ssh-gateway-stage-'));
  const destination = path.join(root, 'ssh-gateway');
  mkdirSync(destination, { recursive: true });
  const source = path.join(PROJECT_ROOT, 'plugins', 'ssh-gateway');
  for (const file of ['manifest.json', 'index.js', 'server.bundle.cjs', 'package.json', 'README.md']) {
    if (existsSync(path.join(source, file))) copyFileSync(path.join(source, file), path.join(destination, file));
  }
  cpSync(path.join(source, 'web-ui'), path.join(destination, 'web-ui'), { recursive: true });
  cpSync(path.join(source, 'admin-ui'), path.join(destination, 'admin-ui'), { recursive: true });
  return { root, destination };
}

export interface AdminFixture {
  baseUrl: string;
  cookie: string;
  csrf: string;
  server: import('node:http').Server;
  close: () => Promise<void>;
}

export async function startAdminServer(t: TestServer, options: { adminDist?: string } = {}): Promise<AdminFixture> {
  const adminUsers = new AdminUserService({
    db: t.services.db,
    users: t.services.users,
    quotas: t.services.quotas,
    sessions: t.services.sessions,
    auth: t.services.auth,
    audit: t.services.audit,
    settings: t.services.settings,
    loginIps: t.services.loginIps,
    storageRoot: t.storageRoot,
  });
  const adminAuth = new AdminAuthService({
    users: t.services.users,
    sessions: new AdminSessionRepository(t.services.db),
    adminUsers,
    settings: t.services.settings,
    audit: t.services.audit,
  });
  const initTokens = new InitTokenService(t.dataDir);
  const token = initTokens.ensure(true, 60_000).token!;
  const app = createAdminApp({
    services: t.services,
    version: '1.0.0-test',
    adminAuth,
    adminUsers,
    initToken: initTokens,
    ...(options.adminDist === undefined ? {} : { adminDist: options.adminDist }),
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const setup = await fetch(`${baseUrl}/api/admin/setup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token, username: 'webadmin', password: 'Passw0rd!' }),
  });
  assert.equal(setup.status, 201, await setup.clone().text());
  const headers = setup.headers as Headers & { getSetCookie?: () => string[] };
  const rawCookies = headers.getSetCookie?.() ?? [setup.headers.get('set-cookie') ?? ''];
  const pairs = rawCookies.map((raw) => raw.split(';')[0]!.trim()).filter(Boolean);
  const csrf = pairs.find((pair) => pair.startsWith('admin_csrf='))?.split('=')[1] ?? '';
  const cookie = pairs.join('; ');
  assert.ok(cookie.includes('admin_sid='), 'admin session cookie missing');
  assert.ok(csrf.length > 0, 'admin csrf cookie missing');
  return {
    baseUrl,
    cookie,
    csrf,
    server,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        setTimeout(resolve, 1_000).unref?.();
      });
    },
  };
}

export interface AdminResponse {
  status: number;
  data: any;
  text: string;
  headers?: Headers;
}

export async function adminCall(
  admin: AdminFixture,
  pathname: string,
  method = 'GET',
  body?: unknown,
): Promise<AdminResponse> {
  const headers: Record<string, string> = { cookie: admin.cookie };
  if (!['GET', 'HEAD'].includes(method)) headers['x-csrf-token'] = admin.csrf;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`${admin.baseUrl}/api/admin/plugins/ssh-gateway/proxy${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data: any = null;
  if (text !== '') {
    try { data = JSON.parse(text); } catch { data = null; }
  }
  return { status: response.status, data, text, headers: response.headers };
}

export async function createTargetViaAdmin(
  admin: AdminFixture,
  stub: SshStub,
  overrides: Record<string, unknown> = {},
): Promise<any> {
  const body = {
    name: 'Test VM',
    host: stub.host,
    port: stub.port,
    username: stub.username,
    authType: 'password',
    password: stub.password,
    enabled: true,
    tags: ['test'],
    allowAnyExec: false,
    execWhitelist: [],
    maxConcurrent: 0,
    ...overrides,
  };
  const response = await adminCall(admin, '/admin/targets', 'POST', body);
  assert.equal(response.status, 201, response.text);
  return response.data.target;
}

export async function createApiTokenViaAdmin(
  admin: AdminFixture,
  overrides: Record<string, unknown> = {},
): Promise<{ token: any; secret: string }> {
  const body = {
    name: 'Test Token',
    configIds: [],
    permissions: { connect: true, exec: true },
    rateLimit: { maxRequests: 500, windowSeconds: 60 },
    maxConcurrent: 8,
    ...overrides,
  };
  const response = await adminCall(admin, '/admin/tokens', 'POST', body);
  assert.equal(response.status, 201, response.text);
  return { token: response.data.token, secret: response.data.secret };
}

export async function bearerRequest(
  t: TestServer,
  token: string,
  pathname: string,
  body: unknown,
): Promise<AdminResponse> {
  const response = await fetch(`${t.client.baseUrl}${pathname}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  let data: any = null;
  if (text !== '') {
    try { data = JSON.parse(text); } catch { data = null; }
  }
  return { status: response.status, data, text, headers: response.headers };
}

export async function sessionTicket(t: TestServer, configId: string): Promise<any> {
  const response = await t.client.request('/api/plugins/ssh-gateway/connect', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ configId }),
  });
  const text = await response.text();
  assert.equal(response.status, 200, text);
  return JSON.parse(text);
}

export interface WsHandle {
  ws: WebSocket;
  messages: any[];
  waitFor: (predicate: string | ((message: any) => boolean), timeoutMs?: number) => Promise<any>;
  waitClose: (timeoutMs?: number) => Promise<{ code: number; reason: string }>;
  send: (value: unknown) => void;
  close: () => void;
}

export class WsRejectedError extends Error {
  readonly status: number;
  readonly body: string;

  constructor(status: number, body: string) {
    super(`WebSocket upgrade rejected with HTTP ${status}`);
    this.name = 'WsRejectedError';
    this.status = status;
    this.body = body;
  }
}

export async function openWs(url: string, options: { origin?: string } = {}): Promise<WsHandle> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    if (options.origin !== undefined) headers.Origin = options.origin;
    const ws = new WebSocket(url, { headers });
    const messages: any[] = [];
    const waiters: Array<{ predicate: (message: any) => boolean; resolve: (message: any) => void; timer: NodeJS.Timeout }> = [];
    let settled = false;
    let closedInfo: { code: number; reason: string } | null = null;
    const closeWaiters: Array<(info: { code: number; reason: string }) => void> = [];

    ws.on('message', (data) => {
      let message: any;
      try { message = JSON.parse(data.toString()); } catch { return; }
      messages.push(message);
      for (let index = waiters.length - 1; index >= 0; index -= 1) {
        const waiter = waiters[index]!;
        if (waiter.predicate(message)) {
          waiters.splice(index, 1);
          clearTimeout(waiter.timer);
          waiter.resolve(message);
        }
      }
    });
    ws.on('close', (code, reason) => {
      closedInfo = { code, reason: reason.toString() };
      for (const waiter of closeWaiters.splice(0)) waiter(closedInfo);
      if (!settled) {
        settled = true;
        reject(new Error(`WebSocket closed before open (${code})`));
      }
    });
    ws.on('error', () => { /* unexpected-response/close carries the useful error */ });
    ws.on('unexpected-response', (_request, response) => {
      let body = '';
      response.on('data', (chunk) => { body += chunk.toString(); });
      response.on('end', () => {
        if (!settled) {
          settled = true;
          reject(new WsRejectedError(response.statusCode ?? 0, body));
        }
      });
    });
    ws.on('open', () => {
      settled = true;
      resolve({
        ws,
        messages,
        waitFor(predicate, timeoutMs = 5_000) {
          const test = typeof predicate === 'string' ? (message: any) => message.type === predicate : predicate;
          const existing = messages.find(test);
          if (existing !== undefined) return Promise.resolve(existing);
          return new Promise((resolveMessage, rejectMessage) => {
            const waiter = {
              predicate: test,
              resolve: resolveMessage,
              timer: setTimeout(() => {
                const index = waiters.indexOf(waiter);
                if (index >= 0) waiters.splice(index, 1);
                rejectMessage(new Error('Timed out waiting for WebSocket message'));
              }, timeoutMs),
            };
            waiters.push(waiter);
          });
        },
        waitClose(timeoutMs = 5_000) {
          if (closedInfo !== null) return Promise.resolve(closedInfo);
          return new Promise((resolveClose, rejectClose) => {
            const timer = setTimeout(() => rejectClose(new Error('Timed out waiting for WebSocket close')), timeoutMs);
            closeWaiters.push((info) => {
              clearTimeout(timer);
              resolveClose(info);
            });
          });
        },
        send(value) { ws.send(JSON.stringify(value)); },
        close() { ws.close(); },
      });
    });
  });
}
