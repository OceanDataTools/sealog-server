'use strict';

const Lab = require('@hapi/lab');
const { expect } = require('@hapi/code');
const { before, after, beforeEach, describe, it } = exports.lab = Lab.script();
const { init } = require('../lib/server');
const Jwt = require('jsonwebtoken');
const { ObjectId } = require('mongodb');
const SECRET = require('../config/secret');
const Fs = require('fs');
const Path = require('path');
const { usersTable, cruisesTable, loweringsTable } = require('../config/db_constants');
const { cruisePath, loweringPath } = require('../config/server_settings');

const API = '/sealog-server/api/v1';

describe('Cruise managers editing cruises and lowerings', () => {
  let server;
  let db;

  const _id = new ObjectId('aaaaaaaaaaaaaaaaaaaaaaaa');

  const users = ['admin', 'cruise_manager'].map((role, i) => ({
    _id: new ObjectId(String(i + 1).padStart(24, '0')), username: role, fullname: role, email: `${role}@example.com`, roles: [role], disabled: false
  }));

  const day = (n) => new Date(Date.now() + n * 24 * 60 * 60 * 1000);

  const range = { start_ts: day(-2), stop_ts: day(2) };
  const loweringRange = { start_ts: day(-1), stop_ts: day(1) };

  const types = {
    cruise: {
      table: cruisesTable,
      filesPath: cruisePath,
      record: {
        _id, cruise_id: 'C1', ...range, cruise_location: 'Here', cruise_tags: ['a'], cruise_hidden: false,
        cruise_additional_meta: { cruise_name: 'Name', cruise_description: 'Text', cruise_participants: ['Ann'], cruise_vessel: 'Ship', cruise_pi: 'Dr. X', cruise_departure_location: 'A', cruise_arrival_location: 'B', custom: { x: 1 } }
      },
      allowed: { cruise_location: 'There', cruise_tags: ['b'] },
      allowedMeta: { cruise_name: 'New', cruise_description: 'New', cruise_participants: ['Bob'] },
      refused: { cruise_id: 'C2', cruise_hidden: true },
      refusedMeta: { cruise_vessel: 'Boat', cruise_pi: 'Dr. Y', cruise_departure_location: 'C', cruise_arrival_location: 'D', custom: { x: 2 }, added: 'z' }
    },
    lowering: {
      table: loweringsTable,
      filesPath: loweringPath,
      record: {
        _id, lowering_id: 'L1', ...loweringRange, lowering_location: 'Here', lowering_tags: ['a'], lowering_hidden: false,
        lowering_additional_meta: { lowering_description: 'Text', milestones: { lowering_on_bottom: '2024-01-02T00:00:00.000Z' }, stats: { max_depth: 100, bounding_box: [1, 2, 3, 4] } }
      },
      allowed: { lowering_location: 'There', lowering_tags: ['b'] },
      allowedMeta: { lowering_description: 'New' },
      refused: { lowering_id: 'L2', lowering_hidden: true },
      refusedMeta: { milestones: {}, stats: { max_depth: 101, bounding_box: [1, 2, 3, 4] }, added: 'z' }
    }
  };

  before(async () => {
    server = await init();
    db = server.mongo.db;
    await db.collection(usersTable).deleteMany({});
    await db.collection(usersTable).insertMany(users);
  });

  after(async () => {
    await server.stop();
  });

  beforeEach(async () => {
    for (const { table: name, record: doc } of Object.values(types)) {
      await db.collection(name).deleteMany({});
      await db.collection(name).insertOne(doc);
    }
  });

  for (const [type, { table, filesPath, record, allowed, allowedMeta, refused, refusedMeta }] of Object.entries(types)) {
    describe(type, () => {
      const metaField = `${type}_additional_meta`;
      const meta = record[metaField];

      const call = (role, method, url, payload) => {

        const user = users.find(({ username }) => username === role);
        const token = Jwt.sign({ id: user._id, roles: user.roles, scope: server.methods._rolesToScope(user.roles) }, SECRET);
        return server.inject({ method, url, headers: { Authorization: 'Bearer ' + token }, payload });
      };

      const patch = (role, payload) => call(role, 'PATCH', `${API}/${type}s/${_id}`, payload);

      const setCruise = (fields) => db.collection(cruisesTable).updateOne({ _id }, { $set: fields });

      const stored = () => db.collection(table).findOne({ _id });

      it('saves the fields they may edit', async () => {
        const res = await patch('cruise_manager', { ...allowed, [metaField]: { ...meta, ...allowedMeta } });
        expect(res.statusCode).to.equal(204);
        expect(await stored()).to.equal({ ...record, ...allowed, [metaField]: { ...meta, ...allowedMeta } });
      });

      it('refuses edits when the cruise is not in progress', async () => {
        for (const dates of [{ start_ts: day(-9), stop_ts: day(-0.01) }, { start_ts: day(0.01), stop_ts: day(9) }]) {
          await setCruise(dates);
          expect((await patch('cruise_manager', allowed)).statusCode).to.equal(403);
          expect((await patch('admin', allowed)).statusCode).to.equal(204);
        }
      });

      it('limits file changes to the cruise in progress', async () => {
        const dir = Path.join(filesPath, _id.toString());
        const file = Path.join(dir, 'a.txt');
        const remove = async (role, path = `${_id}/a.txt`) => (await call(role, 'DELETE', `/sealog-server/files/${type}s/${path}`)).statusCode;

        Fs.mkdirSync(dir, { recursive: true });
        Fs.writeFileSync(file, 'text');

        await setCruise({ stop_ts: day(-0.01) });
        expect(await remove('cruise_manager')).to.equal(403);
        expect((await call('cruise_manager', 'POST', `/sealog-server/files/${type}s/filepond/process/${_id}`)).statusCode).to.not.equal(201);
        expect(Fs.existsSync(file)).to.be.true();

        await setCruise({ stop_ts: day(2) });
        expect(await remove('cruise_manager', 'ffffffffffffffffffffffff/a.txt')).to.equal(403);
        expect(await remove('cruise_manager')).to.equal(204);
        expect(Fs.existsSync(file)).to.be.false();

        Fs.rmSync(dir, { recursive: true });
      });

      it('refuses changes to any other field, saving nothing', async () => {
        const dates = { start_ts: day(-3).toISOString(), stop_ts: day(3).toISOString() };
        const changes = [
          ...Object.entries({ ...refused, ...dates }).map(([field, value]) => [field, { ...allowed, [field]: value }]),
          ...Object.entries(refusedMeta).map(([field, value]) => [field, { ...allowed, [metaField]: { ...meta, [field]: value } }])
        ];

        for (const [field, payload] of changes) {
          const res = await patch('cruise_manager', payload);
          expect(res.statusCode, field).to.equal(403);
          expect(res.result.message).to.equal('Only admins can change: ' + field);
          expect(await stored()).to.equal(record);
          expect((await patch('admin', payload)).statusCode, field).to.equal(204);
          await db.collection(table).replaceOne({ _id }, record);
        }
      });

      it('accepts the whole record when only fields they may edit change', async () => {
        const { _id: _, ...fields } = JSON.parse(JSON.stringify(record));
        expect((await patch('cruise_manager', { ...fields, ...allowed })).statusCode).to.equal(204);
        expect(await stored()).to.equal({ ...record, ...allowed });
      });

      it('accepts empty values for fields an older record lacks', async () => {
        await db.collection(table).updateOne({ _id }, { $unset: { [`${type}_hidden`]: '' } });
        expect((await patch('cruise_manager', { ...allowed, [`${type}_hidden`]: false })).statusCode).to.equal(204);
      });

      it('keeps the admin-only metadata an update leaves out', async () => {
        expect((await patch('cruise_manager', { [metaField]: allowedMeta })).statusCode).to.equal(204);
        expect((await stored())[metaField]).to.equal({ ...meta, ...allowedMeta });
      });
    });
  }

  it('refuses lowerings outside the cruise in progress', async () => {
    const user = users[1];
    const token = Jwt.sign({ id: user._id, roles: user.roles, scope: server.methods._rolesToScope(user.roles) }, SECRET);
    await db.collection(loweringsTable).updateOne({ _id }, { $set: { start_ts: day(-20), stop_ts: day(-19) } });

    const res = await server.inject({ method: 'PATCH', url: `${API}/lowerings/${_id}`, headers: { Authorization: 'Bearer ' + token }, payload: { lowering_location: 'There' } });
    expect(res.statusCode).to.equal(403);
  });
});
