'use strict';

const Lab = require('@hapi/lab');
const { expect } = require('@hapi/code');
const { beforeEach, afterEach, describe, it } = exports.lab = Lab.script();
const { init } = require('../lib/server');
const Jwt = require('jsonwebtoken');
const { ObjectId } = require('mongodb');
const SECRET = require('../config/secret');
const { usersTable } = require('../config/db_constants');

describe('Users API', () => {
  let server;
  let db;

  const adminUser = {
    _id: new ObjectId('000000000000000000000001'),
    username: 'admin',
    fullname: 'Test Admin',
    email: 'admin@example.com',
    password: 'hashed',
    last_login: new Date(),
    roles: ['admin'],
    system_user: false,
    disabled: false,
    loginToken: 'admintoken12345678901'
  };

  const regularUser = {
    _id: new ObjectId('000000000000000000000002'),
    username: 'bob',
    fullname: 'Bob Smith',
    email: 'bob@example.com',
    password: 'hashed',
    last_login: new Date(),
    roles: ['event_logger'],
    system_user: false,
    disabled: false,
    loginToken: 'bobstoken12345678901'
  };

  const systemUser = {
    _id: new ObjectId('000000000000000000000003'),
    username: 'system',
    fullname: 'System User',
    email: 'system@example.com',
    password: 'hashed',
    last_login: new Date(),
    roles: ['event_watcher'],
    system_user: true,
    disabled: false,
    loginToken: 'systemtoken1234567890'
  };

  const adminJwt = Jwt.sign(
    { id: adminUser._id, roles: adminUser.roles, scope: ['admin'] },
    SECRET
  );

  const regularJwt = Jwt.sign(
    { id: regularUser._id, roles: regularUser.roles, scope: ['read_events', 'write_events', 'read_event_templates', 'read_cruises', 'read_lowerings'] },
    SECRET
  );

  const cruiseManagerJwt = Jwt.sign(
    { id: regularUser._id, roles: ['cruise_manager'], scope: ['read_events', 'write_events', 'read_event_templates', 'write_event_templates', 'read_cruises', 'write_cruises', 'read_lowerings', 'write_lowerings', 'read_users', 'write_users'] },
    SECRET
  );

  beforeEach(async () => {
    server = await init();
    db = server.mongo.db;
    await db.collection(usersTable).deleteMany({});
    await db.collection(usersTable).insertMany([adminUser, regularUser, systemUser]);
  });

  afterEach(async () => {
    await server.stop();
  });

  // ───────────────────────────────────────────────
  // GET /users
  // ───────────────────────────────────────────────
  describe('GET /users', () => {
    it('returns all users including system users for admin', async () => {
      const res = await server.inject({
        method: 'GET',
        url: '/sealog-server/api/v1/users',
        headers: { Authorization: 'Bearer ' + adminJwt }
      });

      expect(res.statusCode).to.equal(200);
      expect(res.result.length).to.equal(3);
      expect(res.result[0].password).to.not.exist();
    });

    it('excludes system users for non-admin with read_users scope', async () => {
      const jwt = Jwt.sign(
        { id: regularUser._id, roles: ['cruise_manager'], scope: ['read_users', 'write_users'] },
        SECRET
      );
      await db.collection(usersTable).updateOne({ _id: regularUser._id }, { $set: { roles: ['cruise_manager'] } });

      const res = await server.inject({
        method: 'GET',
        url: '/sealog-server/api/v1/users',
        headers: { Authorization: 'Bearer ' + jwt }
      });

      expect(res.statusCode).to.equal(200);
      const usernames = res.result.map((u) => u.username);
      expect(usernames).to.not.include('system');
    });

    it('returns 403 for user without read_users scope', async () => {
      const res = await server.inject({
        method: 'GET',
        url: '/sealog-server/api/v1/users',
        headers: { Authorization: 'Bearer ' + regularJwt }
      });

      expect(res.statusCode).to.equal(403);
    });

    it('returns 401 without JWT', async () => {
      const res = await server.inject({
        method: 'GET',
        url: '/sealog-server/api/v1/users'
      });

      expect(res.statusCode).to.equal(401);
    });
  });

  // ───────────────────────────────────────────────
  // GET /users/{id}
  // ───────────────────────────────────────────────
  describe('GET /users/{id}', () => {
    it('returns a user by id for admin', async () => {
      const res = await server.inject({
        method: 'GET',
        url: `/sealog-server/api/v1/users/${regularUser._id}`,
        headers: { Authorization: 'Bearer ' + adminJwt }
      });

      expect(res.statusCode).to.equal(200);
      expect(res.result.username).to.equal('bob');
      expect(res.result.password).to.not.exist();
    });

    it('returns 404 for unknown id', async () => {
      const res = await server.inject({
        method: 'GET',
        url: '/sealog-server/api/v1/users/000000000000000000000099',
        headers: { Authorization: 'Bearer ' + adminJwt }
      });

      expect(res.statusCode).to.equal(404);
    });

    it('blocks non-admin from accessing a system user', async () => {
      await db.collection(usersTable).updateOne({ _id: regularUser._id }, { $set: { roles: ['cruise_manager'] } });
      const jwt = Jwt.sign(
        { id: regularUser._id, roles: ['cruise_manager'], scope: ['read_users'] },
        SECRET
      );

      const res = await server.inject({
        method: 'GET',
        url: `/sealog-server/api/v1/users/${systemUser._id}`,
        headers: { Authorization: 'Bearer ' + jwt }
      });

      expect(res.statusCode).to.equal(400);
    });
  });

  // ───────────────────────────────────────────────
  // POST /users
  // ───────────────────────────────────────────────
  describe('POST /users', () => {
    it('creates a new user as admin', async () => {
      const res = await server.inject({
        method: 'POST',
        url: '/sealog-server/api/v1/users',
        headers: { Authorization: 'Bearer ' + adminJwt },
        payload: {
          username: 'charlie',
          fullname: 'Charlie Brown',
          email: 'charlie@example.com',
          password: 'pass123',
          roles: ['event_logger'],
          resetURL: 'https://example.com/reset/'
        }
      });

      expect(res.statusCode).to.equal(201);
      const created = await db.collection(usersTable).findOne({ username: 'charlie' });
      expect(created).to.exist();
    });

    it('returns 409 for duplicate username', async () => {
      const res = await server.inject({
        method: 'POST',
        url: '/sealog-server/api/v1/users',
        headers: { Authorization: 'Bearer ' + adminJwt },
        payload: {
          username: 'bob',
          fullname: 'Bob Clone',
          email: 'bobclone@example.com',
          password: 'pass',
          roles: ['event_logger'],
          resetURL: 'https://example.com/reset/'
        }
      });

      expect(res.statusCode).to.equal(409);
    });

    it('returns 403 without write_users scope', async () => {
      const res = await server.inject({
        method: 'POST',
        url: '/sealog-server/api/v1/users',
        headers: { Authorization: 'Bearer ' + regularJwt },
        payload: {
          username: 'charlie',
          fullname: 'Charlie Brown',
          email: 'charlie@example.com',
          password: 'pass123',
          roles: ['event_logger'],
          resetURL: 'https://example.com/reset/'
        }
      });

      expect(res.statusCode).to.equal(403);
    });
  });

  // ───────────────────────────────────────────────
  // PATCH /users/{id}
  // ───────────────────────────────────────────────
  describe('PATCH /users/{id}', () => {
    it('allows a user to update their own record', async () => {
      const res = await server.inject({
        method: 'PATCH',
        url: `/sealog-server/api/v1/users/${regularUser._id}`,
        headers: { Authorization: 'Bearer ' + regularJwt },
        payload: { fullname: 'Robert Smith' }
      });

      expect(res.statusCode).to.equal(204);
      const updated = await db.collection(usersTable).findOne({ _id: regularUser._id });
      expect(updated.fullname).to.equal('Robert Smith');
    });

    it('allows admin to update any user', async () => {
      const res = await server.inject({
        method: 'PATCH',
        url: `/sealog-server/api/v1/users/${regularUser._id}`,
        headers: { Authorization: 'Bearer ' + adminJwt },
        payload: { fullname: 'Bobby Smith' }
      });

      expect(res.statusCode).to.equal(204);
    });

    it('blocks non-admin from updating another user', async () => {
      const res = await server.inject({
        method: 'PATCH',
        url: `/sealog-server/api/v1/users/${adminUser._id}`,
        headers: { Authorization: 'Bearer ' + regularJwt },
        payload: { fullname: 'Hacked' }
      });

      expect(res.statusCode).to.equal(400);
    });

    it('blocks non-admin from granting admin role', async () => {
      const res = await server.inject({
        method: 'PATCH',
        url: `/sealog-server/api/v1/users/${regularUser._id}`,
        headers: { Authorization: 'Bearer ' + regularJwt },
        payload: { roles: ['admin'] }
      });

      expect(res.statusCode).to.equal(400);
    });
  });

  // ───────────────────────────────────────────────
  // User management by cruise managers
  // ───────────────────────────────────────────────
  describe('User management by cruise managers', () => {

    const otherId = new ObjectId('000000000000000000000004');

    const call = async (jwt, method, path, payload) => {

      const res = await server.inject({
        method,
        url: '/sealog-server/api/v1/users' + path,
        headers: { Authorization: 'Bearer ' + jwt },
        payload
      });

      return res.statusCode;
    };

    const create = (jwt, roles) => call(jwt, 'POST', '', {
      username: 'new', fullname: 'New User', email: 'new@example.com', password: 'secret', roles, resetURL: 'http://localhost/reset/'
    });

    const getUser = (_id) => db.collection(usersTable).findOne({ _id });

    beforeEach(async () => {
      await db.collection(usersTable).updateOne({ _id: regularUser._id }, { $set: { roles: ['cruise_manager'] } });
      await db.collection(usersTable).insertOne({
        ...regularUser, _id: otherId, username: 'alice', email: 'alice@example.com', roles: ['event_watcher', 'event_logger'], loginToken: 'alicestoken123456789'
      });
    });

    it('creates users with the roles cruise managers manage', async () => {
      expect(await create(cruiseManagerJwt, ['cruise_manager', 'template_manager', 'event_logger'])).to.equal(201);
    });

    it('refuses to create users with any other role', async () => {
      for (const role of ['admin', 'event_manager', 'event_watcher', 'power_logger']) {
        expect(await create(cruiseManagerJwt, ['event_logger', role])).to.equal(400);
      }

      expect(await db.collection(usersTable).findOne({ username: 'new' })).to.be.null();
      expect(await create(adminJwt, ['admin'])).to.equal(201);
    });

    it('adds and removes managed roles, keeping the others', async () => {
      expect(await call(cruiseManagerJwt, 'PATCH', '/' + otherId, { roles: ['event_watcher', 'template_manager'] })).to.equal(204);
      expect((await getUser(otherId)).roles).to.equal(['event_watcher', 'template_manager']);
    });

    it('refuses to add or remove any other role', async () => {
      for (const roles of [['event_logger'], ['event_watcher', 'event_logger', 'event_manager'], ['event_watcher', 'event_logger', 'admin']]) {
        expect(await call(cruiseManagerJwt, 'PATCH', '/' + otherId, { roles })).to.equal(400);
      }

      expect((await getUser(otherId)).roles).to.equal(['event_watcher', 'event_logger']);
      expect(await call(adminJwt, 'PATCH', '/' + otherId, { roles: ['event_manager'] })).to.equal(204);
    });

    it('resets the passwords of users who are not admins', async () => {
      expect(await call(cruiseManagerJwt, 'PATCH', '/' + otherId, { password: 'secret' })).to.equal(204);
      expect((await getUser(otherId)).password).to.not.equal('hashed');
    });

    it('refuses to rename, disable, enable or delete users', async () => {
      const path = '/' + otherId;
      for (const payload of [{ username: 'eve' }, { fullname: 'Eve' }, { disabled: true }]) {
        expect(await call(cruiseManagerJwt, 'PATCH', path, payload)).to.equal(400);
      }

      expect(await call(cruiseManagerJwt, 'DELETE', path)).to.equal(403);

      const user = await getUser(otherId);
      expect([user.username, user.fullname, user.disabled]).to.equal(['alice', 'Bob Smith', false]);

      expect(await call(adminJwt, 'PATCH', path, { disabled: true })).to.equal(204);
      expect(await call(cruiseManagerJwt, 'PATCH', path, { disabled: false })).to.equal(400);
    });

    it('accepts unchanged values, as the user form sends the whole record', async () => {
      const { username, fullname, system_user, disabled } = await getUser(otherId);
      expect(await call(cruiseManagerJwt, 'PATCH', '/' + otherId, { username, fullname, system_user, disabled, roles: ['event_watcher'], password: 'secret' })).to.equal(204);
    });

    it('lets cruise managers change their own names', async () => {
      expect(await call(cruiseManagerJwt, 'PATCH', '/' + regularUser._id, { username: 'bobby', fullname: 'Bobby' })).to.equal(204);
    });

    it('refuses to edit or delete admins', async () => {
      expect(await call(cruiseManagerJwt, 'PATCH', '/' + adminUser._id, { password: 'secret' })).to.equal(400);
      expect(await call(cruiseManagerJwt, 'PATCH', '/' + adminUser._id, { disabled: true })).to.equal(400);
      expect(await call(cruiseManagerJwt, 'DELETE', '/' + adminUser._id)).to.equal(403);

      const admin = await getUser(adminUser._id);
      expect(admin.password).to.equal('hashed');
      expect(admin.disabled).to.be.false();
    });

    it('refuses other users changing their own roles', async () => {
      await db.collection(usersTable).updateOne({ _id: regularUser._id }, { $set: { roles: regularUser.roles } });

      expect(await call(regularJwt, 'PATCH', '/' + regularUser._id, { roles: ['event_logger', 'cruise_manager'] })).to.equal(400);
      expect(await call(regularJwt, 'PATCH', '/' + regularUser._id, { fullname: 'Bob', roles: ['event_logger'] })).to.equal(204);
      expect((await getUser(regularUser._id)).roles).to.equal(['event_logger']);
    });
  });

  // ───────────────────────────────────────────────
  // DELETE /users/{id}
  // ───────────────────────────────────────────────
  describe('DELETE /users/{id}', () => {
    it('deletes a user as admin', async () => {
      const res = await server.inject({
        method: 'DELETE',
        url: `/sealog-server/api/v1/users/${regularUser._id}`,
        headers: { Authorization: 'Bearer ' + adminJwt }
      });

      expect(res.statusCode).to.equal(204);
      const gone = await db.collection(usersTable).findOne({ _id: regularUser._id });
      expect(gone).to.not.exist();
    });

    it('prevents a user from deleting themselves', async () => {
      const res = await server.inject({
        method: 'DELETE',
        url: `/sealog-server/api/v1/users/${adminUser._id}`,
        headers: { Authorization: 'Bearer ' + adminJwt }
      });

      expect(res.statusCode).to.equal(400);
    });

    it('returns 404 for non-existent user', async () => {
      const res = await server.inject({
        method: 'DELETE',
        url: '/sealog-server/api/v1/users/000000000000000000000099',
        headers: { Authorization: 'Bearer ' + adminJwt }
      });

      expect(res.statusCode).to.equal(404);
    });

    it('returns 403 without write_users scope', async () => {
      const res = await server.inject({
        method: 'DELETE',
        url: `/sealog-server/api/v1/users/${regularUser._id}`,
        headers: { Authorization: 'Bearer ' + regularJwt }
      });

      expect(res.statusCode).to.equal(403);
    });
  });

  // ───────────────────────────────────────────────
  // GET /users/{id}/token
  // ───────────────────────────────────────────────
  describe('GET /users/{id}/token', () => {
    it('returns JWT token for the user themselves', async () => {
      const res = await server.inject({
        method: 'GET',
        url: `/sealog-server/api/v1/users/${regularUser._id}/token`,
        headers: { Authorization: 'Bearer ' + regularJwt }
      });

      expect(res.statusCode).to.equal(200);
      expect(res.result.token).to.exist();
    });

    it('returns JWT token for any user when requested by admin', async () => {
      const res = await server.inject({
        method: 'GET',
        url: `/sealog-server/api/v1/users/${regularUser._id}/token`,
        headers: { Authorization: 'Bearer ' + adminJwt }
      });

      expect(res.statusCode).to.equal(200);
      expect(res.result.token).to.exist();
    });

    it('returns 401 when non-admin requests another user\'s token', async () => {
      const res = await server.inject({
        method: 'GET',
        url: `/sealog-server/api/v1/users/${adminUser._id}/token`,
        headers: { Authorization: 'Bearer ' + regularJwt }
      });

      expect(res.statusCode).to.equal(401);
    });
  });

  // ───────────────────────────────────────────────
  // GET /users/{id}/loginToken
  // ───────────────────────────────────────────────
  describe('GET /users/{id}/loginToken', () => {
    it('returns loginToken for the user themselves', async () => {
      const res = await server.inject({
        method: 'GET',
        url: `/sealog-server/api/v1/users/${regularUser._id}/loginToken`,
        headers: { Authorization: 'Bearer ' + regularJwt }
      });

      expect(res.statusCode).to.equal(200);
      expect(res.result.loginToken).to.equal(regularUser.loginToken);
    });

    it('returns 401 when non-admin requests another user\'s loginToken', async () => {
      const res = await server.inject({
        method: 'GET',
        url: `/sealog-server/api/v1/users/${adminUser._id}/loginToken`,
        headers: { Authorization: 'Bearer ' + regularJwt }
      });

      expect(res.statusCode).to.equal(401);
    });
  });
});
