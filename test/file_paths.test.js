'use strict';

const Lab = require('@hapi/lab');
const { expect } = require('@hapi/code');
const { before, after, beforeEach, describe, it } = exports.lab = Lab.script();
const Fs = require('fs');
const Path = require('path');
const Tmp = require('tmp');
const Jwt = require('jsonwebtoken');
const { ObjectId } = require('mongodb');
const { init } = require('../lib/server');
const { pathInside, uploadFolder } = require('../lib/utils');
const SECRET = require('../config/secret');
const { usersTable, cruisesTable, loweringsTable } = require('../config/db_constants');
const { imagePath, cruisePath, loweringPath } = require('../config/server_settings');

const FILES = '/sealog-server/files';

describe('File paths', () => {
  let server;
  let outside;
  let victim;

  const user = { _id: new ObjectId('000000000000000000000001'), username: 'admin', roles: ['admin'], disabled: false };
  const id = 'aaaaaaaaaaaaaaaaaaaaaaaa';
  const folders = { images: imagePath, cruises: cruisePath, lowerings: loweringPath };
  const tables = { cruises: cruisesTable, lowerings: loweringsTable };

  const call = (method, url, payload, headers = {}) => {

    const token = Jwt.sign({ id: user._id, roles: user.roles, scope: ['admin'] }, SECRET);
    return server.inject({ method, url, payload, headers: { Authorization: 'Bearer ' + token, ...headers } });
  };

  const revert = async (type, name) => (await call('DELETE', `${FILES}/${type}/filepond/revert`, name, { 'content-type': 'text/plain' })).statusCode;

  const upload = (type, filename) => {

    const part = (disposition, body) => `--X\r\nContent-Disposition: form-data; name="filepond"${disposition}\r\n\r\n${body}\r\n`;
    const payload = part('', '{}') + part(`; filename="${filename}"`, 'text') + '--X--\r\n';
    return call('POST', `${FILES}/${type}/filepond/process/${id}`, payload, { 'content-type': 'multipart/form-data; boundary=X' });
  };

  const patchFiles = async (type, files) => {

    const field = type.slice(0, -1);
    return (await call('PATCH', `/sealog-server/api/v1/${type}/${id}`, { [`${field}_additional_meta`]: { [`${field}_files`]: files } })).statusCode;
  };

  before(async () => {
    server = await init();
    const db = server.mongo.db;
    await db.collection(usersTable).deleteMany({});
    await db.collection(usersTable).insertOne(user);

    for (const [type, table] of Object.entries(tables)) {
      const field = type.slice(0, -1);
      await db.collection(table).deleteMany({});
      await db.collection(table).insertOne({ _id: new ObjectId(id), [`${field}_id`]: 'X', start_ts: new Date('2024-01-01'), stop_ts: new Date('2024-01-02'), [`${field}_additional_meta`]: {}, [`${field}_tags`]: [] });
    }

    Fs.mkdirSync(imagePath, { recursive: true });
    outside = Tmp.dirSync({ prefix: 'sealog-test' }).name;
    victim = Path.join(outside, 'victim.txt');
  });

  after(async () => {
    Fs.rmSync(outside, { recursive: true, force: true });
    for (const folder of [cruisePath, loweringPath]) {
      Fs.rmSync(Path.join(folder, id), { recursive: true, force: true });
    }

    await server.stop();
  });

  beforeEach(() => {
    Fs.mkdirSync(outside, { recursive: true });
    Fs.writeFileSync(victim, 'text');
  });

  it('accepts only paths inside a folder', () => {
    expect(pathInside('/files', 'a.txt')).to.equal('/files/a.txt');
    expect(pathInside('/files', 'a/..b.txt')).to.equal('/files/a/..b.txt');
    expect(pathInside('/files', '..a/b')).to.equal('/files/..a/b');
    for (const name of ['', '.', '..', '../a', 'a/../..', 'a/../../files2/b', 'a\0b', null, undefined, {}]) {
      expect(pathInside('/files', name)).to.be.null();
    }
  });

  it('accepts only the names of uploads', () => {
    const name = `${id}_-12-Ab3`;
    expect(uploadFolder(name)).to.equal(Path.join(Tmp.tmpdir, name));
    expect(uploadFolder(name, id)).to.exist();
    expect(uploadFolder(name, 'b'.repeat(24))).to.be.null();
    for (const other of ['', '.', '..', 'other', `${id}_a/../../b`, `${id}_/..`, null, true]) {
      expect(uploadFolder(other)).to.be.null();
    }
  });

  it('does not delete files outside the folder of the route', async () => {
    for (const [type, folder] of Object.entries(folders)) {
      const res = await call('DELETE', `${FILES}/${type}/${encodeURIComponent(Path.relative(folder, victim))}`);
      expect(res.statusCode, type).to.equal(400);
    }

    expect(Fs.existsSync(victim)).to.be.true();
  });

  it('does not revert anything but uploads', async () => {
    expect(await revert('images', Path.relative(imagePath, victim))).to.equal(400);
    for (const type of ['cruises', 'lowerings']) {
      for (const name of [Path.basename(outside), Path.relative(Tmp.tmpdir, outside), `${id}_a/../${Path.basename(outside)}`]) {
        expect(await revert(type, name), name).to.equal(400);
      }
    }

    expect(Fs.existsSync(victim)).to.be.true();
  });

  it('does not attach anything but uploads for the record', async () => {
    const other = Tmp.dirSync({ prefix: 'b'.repeat(24) + '_' }).name;

    for (const type of Object.keys(tables)) {
      for (const files of [[Path.basename(outside)], [Path.basename(other)], [null], 'text']) {
        expect(await patchFiles(type, files)).to.equal(400);
      }
    }

    expect(Fs.existsSync(victim)).to.be.true();
    Fs.rmdirSync(other);
  });

  it('saves uploads under the name of the file only', async () => {
    const name = `escaped-${process.pid}.txt`;

    for (const type of Object.keys(tables)) {
      const res = await upload(type, `../${name}`);
      expect(res.statusCode).to.equal(201);
      expect(Fs.existsSync(Path.join(Tmp.tmpdir, name))).to.be.false();
      expect(Fs.readdirSync(Path.join(Tmp.tmpdir, res.payload))).to.equal([name]);
      expect(await revert(type, res.payload)).to.equal(204);
      expect(Fs.existsSync(Path.join(Tmp.tmpdir, res.payload))).to.be.false();
    }
  });

  it('uploads, attaches and deletes files', async () => {
    for (const type of Object.keys(tables)) {
      const { payload: name } = await upload(type, 'a file.txt');
      expect(await patchFiles(type, [name])).to.equal(204);

      const file = Path.join(folders[type], id, 'a file.txt');
      expect(Fs.readFileSync(file, 'utf8')).to.equal('text');
      expect((await call('DELETE', `${FILES}/${type}/${id}/a%20file.txt`)).statusCode).to.equal(204);
      expect(Fs.existsSync(file)).to.be.false();
    }

    for (const remove of [(name) => revert('images', name), async (name) => (await call('DELETE', `${FILES}/images/${name}`)).statusCode]) {
      const { payload: name } = await upload('images', 'a.txt');
      expect(name).to.equal(`${id}_a.txt`);
      expect(Fs.existsSync(Path.join(imagePath, name))).to.be.true();
      expect(await remove(name)).to.equal(204);
      expect(Fs.existsSync(Path.join(imagePath, name))).to.be.false();
    }
  });
});
