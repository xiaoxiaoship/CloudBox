import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createTestServer } from '../helpers/testServer.ts';
import { AdminUserService } from '../../src/core/services/admin/adminUserService.ts';

describe('admin online user sessions', () => {
  it('lists active user Web sessions and revokes exactly one session', async () => {
    const t = await createTestServer();
    try {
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
      const sessions = adminUsers.onlineSessions(t.user.id);
      assert.equal(sessions.length, 1);
      assert.ok(sessions[0]?.sessionId);
      assert.equal(typeof sessions[0]?.lastSeenAt, 'number');

      assert.equal(adminUsers.revokeSession(t.user.id, sessions[0]!.sessionId, { id: 1, username: 'admin' }), true);
      assert.equal(adminUsers.onlineSessions(t.user.id).length, 0);
      assert.equal((await t.client.request('/api/files?path=')).status, 401);
      assert.equal(adminUsers.revokeSession(t.user.id, sessions[0]!.sessionId, { id: 1, username: 'admin' }), false);
    } finally {
      await t.close();
    }
  });
});
