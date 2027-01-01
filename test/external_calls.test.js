'use strict';

const Fs = require('fs');
const Os = require('os');
const Path = require('path');
const Lab = require('@hapi/lab');
const { expect } = require('@hapi/code');
const Nes = require('@hapi/nes');
const Jwt = require('jsonwebtoken');
const { ObjectId } = require('mongodb');
const { afterEach, beforeEach, describe, it } = exports.lab = Lab.script();
const { init } = require('../lib/server');
const SECRET = require('../config/secret');
const { usersTable, loweringsTable } = require('../config/db_constants');

// The export runs ./venv/bin/python, which each test provides or leaves out in a folder of its own
describe('Exports', () => {
  let server;
  let client;
  let folder;
  let messages;
  let ended;

  const startFolder = process.cwd();
  const admin = {
    _id: new ObjectId('000000000000000000000001'),
    username: 'admin',
    fullname: 'admin',
    email: 'admin@example.com',
    password: 'hashed',
    last_login: new Date(),
    roles: ['admin'],
    system_user: false,
    disabled: false,
    loginToken: 'admintoken12345678901'
  };
  const lowering = {
    _id: new ObjectId('0000000000000000000000a1'),
    lowering_id: 'J2-1',
    start_ts: new Date('2026-01-10T00:00:00Z'),
    stop_ts: new Date('2026-01-11T00:00:00Z'),
    lowering_hidden: false,
    lowering_additional_meta: {}
  };
  const headers = { Authorization: 'Bearer ' + Jwt.sign({ id: admin._id, roles: admin.roles, scope: ['admin'] }, SECRET) };

  const provideScript = (script) => {

    Fs.mkdirSync(Path.join(folder, 'venv/bin'), { recursive: true });
    Fs.writeFileSync(Path.join(folder, 'venv/bin/python'), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  };

  // Connect like the web clients, which are disconnected when the export ends
  const connect = async () => {

    messages = [];
    client = new Nes.Client(`ws://127.0.0.1:${server.listener.address().port}`);
    client.onError = () => {};
    client.onUpdate = (message) => messages.push(message);
    ended = new Promise((resolve) => {

      client.onDisconnect = resolve;
    });
    await client.connect({ reconnect: false, auth: { headers } });
    await client.request('/ws/execute_output');
  };

  const startExport = () => server.inject({ url: `/sealog-server/api/v1/external_calls/export_lowering/${lowering._id}`, headers });

  beforeEach(async () => {

    server = await init();
    const db = server.mongo.db;
    await db.collection(usersTable).deleteMany({});
    await db.collection(loweringsTable).deleteMany({});
    await db.collection(usersTable).insertOne(admin);
    await db.collection(loweringsTable).insertOne(lowering);
    server.listener.listen(0, '127.0.0.1');
    await new Promise((resolve) => {

      server.listener.once('listening', resolve);
    });

    folder = Fs.mkdtempSync(Path.join(Os.tmpdir(), 'sealog-export-'));
    process.chdir(folder);
    await connect();
  });

  afterEach(async () => {

    process.chdir(startFolder);
    Fs.rmSync(folder, { recursive: true, force: true });
    await client.disconnect();
    server.listener.close();
    await server.stop();
  });

  it('reports a script that cannot be started, and can export afterwards', async () => {

    const res = await startExport();
    expect(res.statusCode).to.equal(202);
    await ended;
    expect(messages).to.contain('Error: could not start ./venv/bin/python (ENOENT)');
    expect(messages[messages.length - 1]).to.match(/^Process exited with code: -\d+$/);

    provideScript('echo done');
    await connect();
    expect((await startExport()).statusCode).to.equal(202);
    await ended;
    expect(messages).to.contain('done');
    expect(messages[messages.length - 1]).to.equal('Process exited with code: 0');
  });

  it('sends all output and the exit code before disconnecting', async () => {

    provideScript('echo "$@"; echo problem >&2; exit 3');
    await startExport();
    await ended;
    expect(messages[0]).to.match(/^Executing /);
    expect(messages.slice(1, -1)).to.only.include(['./misc/sealog_data_export.py -v -L J2-1', 'problem']);
    expect(messages[messages.length - 1]).to.equal('Process exited with code: 3');
  });

  it('refuses a second export while one is running', async () => {

    provideScript('sleep 1');
    expect((await startExport()).statusCode).to.equal(202);
    const res = await startExport();
    expect(res.statusCode).to.equal(409);
    expect(res.result.message).to.equal('A command is already running.');
    await ended;
  });
});
