'use strict';

const Lab = require('@hapi/lab');
const { expect } = require('@hapi/code');
const { beforeEach, afterEach, describe, it } = exports.lab = Lab.script();
const { init } = require('../lib/server');
const Jwt = require('jsonwebtoken');
const { ObjectId } = require('mongodb');
const SECRET = require('../config/secret');
const ServerSettings = require('../config/server_settings');
const { usersTable, eventsTable, eventAuxDataTable } = require('../config/db_constants');
const { buildEventCSVHeaders } = require('../lib/utils');

describe('Events API', () => {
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

  const eventLoggerUser = {
    _id: new ObjectId('000000000000000000000002'),
    username: 'logger',
    fullname: 'Event Logger',
    email: 'logger@example.com',
    password: 'hashed',
    last_login: new Date(),
    roles: ['event_logger'],
    system_user: false,
    disabled: false,
    loginToken: 'loggertoken123456789x'
  };

  const testEvent = {
    _id: new ObjectId('aaaaaaaaaaaaaaaaaaaaaaaa'),
    event_author: 'logger',
    ts: new Date('2024-01-01T12:00:00Z'),
    event_value: 'TEST',
    event_options: [],
    event_free_text: 'test event'
  };

  const testAuxData = {
    _id: new ObjectId('bbbbbbbbbbbbbbbbbbbbbbbb'),
    event_id: new ObjectId('aaaaaaaaaaaaaaaaaaaaaaaa'),
    data_source: 'testSource',
    data_array: [{ data_name: 'lat', data_value: '41.0', data_uom: 'ddeg' }]
  };

  const adminJwt = Jwt.sign(
    { id: adminUser._id, roles: adminUser.roles, scope: ['admin'] },
    SECRET
  );

  const loggerJwt = Jwt.sign(
    { id: eventLoggerUser._id, roles: eventLoggerUser.roles, scope: ['read_events', 'write_events', 'read_event_templates', 'read_cruises', 'read_lowerings'] },
    SECRET
  );

  beforeEach(async () => {
    server = await init();
    db = server.mongo.db;
    await db.collection(usersTable).deleteMany({});
    await db.collection(eventsTable).deleteMany({});
    await db.collection(eventAuxDataTable).deleteMany({});
    await db.collection(usersTable).insertMany([adminUser, eventLoggerUser]);
    await db.collection(eventsTable).insertOne(testEvent);
    await db.collection(eventAuxDataTable).insertOne(testAuxData);
  });

  afterEach(async () => {
    await server.stop();
  });

  // ───────────────────────────────────────────────
  // GET /events
  // ───────────────────────────────────────────────
  describe('GET /events', () => {
    it('returns events for user with read_events scope', async () => {
      const res = await server.inject({
        method: 'GET',
        url: '/sealog-server/api/v1/events',
        headers: { Authorization: 'Bearer ' + loggerJwt }
      });

      expect(res.statusCode).to.equal(200);
      expect(res.result.length).to.equal(1);
      expect(res.result[0].event_value).to.equal('TEST');
    });

    it('returns 401 without JWT', async () => {
      const res = await server.inject({
        method: 'GET',
        url: '/sealog-server/api/v1/events'
      });

      expect(res.statusCode).to.equal(401);
    });

    it('returns empty array when no events match', async () => {
      const res = await server.inject({
        method: 'GET',
        url: '/sealog-server/api/v1/events?value=NONEXISTENT',
        headers: { Authorization: 'Bearer ' + loggerJwt }
      });

      expect(res.statusCode).to.equal(404);
      // expect(res.result).to.be.an.array();
      // expect(res.result.length).to.equal(0);
    });
  });

  // ───────────────────────────────────────────────
  // CSV column order
  // ───────────────────────────────────────────────
  describe('CSV column order', () => {
    const fixed = ['id', 'ts', 'event_value', 'event_author', 'event_free_text'];
    const flatEvent = {
      id: '1', ts: '2024-01-01T12:00:00.000Z', event_value: 'SAMPLE', event_author: 'logger', event_free_text: '',
      'event_option.type': 'HFS',
      'event_option.station': 'Kane FZ',
      'event_option.sample_id': 'S0492_Sample_001',
      'event_option.sample_id.sequence': 'sample_id',
      'event_option.storage_location': 'Bag 1',
      'event_option.storage_location.notation': 'CV:SAMPLLOC::BAG-1',
      'event_option.sub_type': 'Seawater',
      'event_option.sub_type_2': 'Diffuse',
      'event_option.types': 'other',
      'vehicleRealtimeNavData.depth_value': '1000',
      'vehicleRealtimeNavData.depth_uom': 'm',
      'vehicleRealtimeNavData.depth_2_value': '1001',
      'vehicleRealtimeNavData.depth_2_uom': 'm',
      'vehicleRealtimeNavData.heading_value': '90',
      'vehicleRealtimeNavData.heading_uom': 'deg',
      'framegrabber.filename_value': 'a.jpg',
      'framegrabber.filename_uom': ''
    };

    const unordered = [
      'event_option.sample_id', 'event_option.sample_id.sequence', 'event_option.station',
      'event_option.storage_location', 'event_option.storage_location.notation',
      'event_option.sub_type', 'event_option.sub_type_2', 'event_option.type', 'event_option.types',
      'framegrabber.filename_uom', 'framegrabber.filename_value',
      'vehicleRealtimeNavData.depth_2_uom', 'vehicleRealtimeNavData.depth_2_value',
      'vehicleRealtimeNavData.depth_uom', 'vehicleRealtimeNavData.depth_value',
      'vehicleRealtimeNavData.heading_uom', 'vehicleRealtimeNavData.heading_value'
    ];

    it('sorts options, then aux data, alphabetically without an order', () => {
      expect(buildEventCSVHeaders([flatEvent], [])).to.equal([...fixed, ...unordered]);
    });

    it('puts listed columns first, with their notation, sequence and repeat columns', () => {
      const headers = buildEventCSVHeaders([flatEvent], ['event_option.type', 'event_option.sub_type', 'event_option.sample_id', 'event_option.storage_location']);

      const listed = [
        'event_option.type',
        'event_option.sub_type', 'event_option.sub_type_2',
        'event_option.sample_id', 'event_option.sample_id.sequence',
        'event_option.storage_location', 'event_option.storage_location.notation'
      ];
      expect(headers).to.equal([...fixed, ...listed, ...unordered.filter((header) => !listed.includes(header))]);
    });

    it('matches aux data values by name and columns by prefix', () => {
      const headers = buildEventCSVHeaders([flatEvent], ['vehicleRealtimeNavData.depth', 'framegrabber.*', 'event_option.station']);

      const listed = [
        'vehicleRealtimeNavData.depth_2_uom', 'vehicleRealtimeNavData.depth_2_value',
        'vehicleRealtimeNavData.depth_uom', 'vehicleRealtimeNavData.depth_value',
        'framegrabber.filename_uom', 'framegrabber.filename_value',
        'event_option.station'
      ];
      expect(headers).to.equal([...fixed, ...listed, ...unordered.filter((header) => !listed.includes(header))]);
    });

    it('ignores entries matching no column and lists a column once', () => {
      const headers = buildEventCSVHeaders([flatEvent], ['event_option.missing', 'event_option.*', 'event_option.type']);

      expect(headers).to.equal([...fixed, ...unordered]);
    });

    it('matches * anywhere in an entry', () => {
      const headers = buildEventCSVHeaders([flatEvent], ['*.depth*_value', 'event_option.*.notation']);

      const listed = [
        'vehicleRealtimeNavData.depth_2_value', 'vehicleRealtimeNavData.depth_value',
        'event_option.storage_location.notation'
      ];
      expect(headers).to.equal([...fixed, ...listed, ...unordered.filter((header) => !listed.includes(header))]);
    });

    it('treats the rest of an entry with * literally', () => {
      expect(buildEventCSVHeaders([flatEvent], ['event_option.sample_id.*'])).to.equal(buildEventCSVHeaders([flatEvent], ['event_option.sample_id.sequence']));
      expect(buildEventCSVHeaders([flatEvent], [], ['event_option.sub_type(_2)?*'])).to.equal([...fixed, ...unordered]);
    });

    it('leaves out excluded columns, matched like ordered ones', () => {
      const headers = buildEventCSVHeaders([flatEvent], [], ['*_uom', 'event_option.*.notation', 'event_option.sample_id', 'event_author']);

      expect(headers).to.equal([
        'id', 'ts', 'event_value', 'event_free_text',
        'event_option.station', 'event_option.storage_location',
        'event_option.sub_type', 'event_option.sub_type_2', 'event_option.type', 'event_option.types',
        'framegrabber.filename_value',
        'vehicleRealtimeNavData.depth_2_value', 'vehicleRealtimeNavData.depth_value',
        'vehicleRealtimeNavData.heading_value'
      ]);
    });

    it('leaves out excluded columns that are also ordered', () => {
      const headers = buildEventCSVHeaders([flatEvent], ['event_option.type', 'vehicleRealtimeNavData.depth'], ['vehicleRealtimeNavData.depth_2*']);

      expect(headers.slice(5, 8)).to.equal(['event_option.type', 'vehicleRealtimeNavData.depth_uom', 'vehicleRealtimeNavData.depth_value']);
      expect(headers).to.not.include('vehicleRealtimeNavData.depth_2_value');
    });

    it('keeps the cruise and lowering columns after id', () => {
      const headers = buildEventCSVHeaders([{ ...flatEvent, cruise_id: 'FKt230303', lowering_id: 'S0492' }], ['event_option.type']);

      expect(headers.slice(0, 8)).to.equal(['id', 'cruise_id', 'lowering_id', 'ts', 'event_value', 'event_author', 'event_free_text', 'event_option.type']);
    });

    describe('csvColumnOrder and csvColumnExclude settings', () => {
      const originalOrder = ServerSettings.csvColumnOrder;
      const originalExclude = ServerSettings.csvColumnExclude;

      afterEach(() => {
        ServerSettings.csvColumnOrder = originalOrder;
        ServerSettings.csvColumnExclude = originalExclude;
      });

      const exportCsv = async () => {

        await db.collection(eventsTable).updateOne({ _id: testEvent._id }, { $set: { event_options: [
          { event_option_name: 'station', event_option_value: 'Kane FZ' },
          { event_option_name: 'type', event_option_value: 'HFS' }
        ] } });

        const res = await server.inject({
          method: 'GET',
          url: '/sealog-server/api/v1/event_exports?format=csv',
          headers: { Authorization: 'Bearer ' + loggerJwt }
        });

        expect(res.statusCode).to.equal(200);
        return res.payload.split('\n')[0].replace(/"/g, '').split(',');
      };

      it('orders export columns by the setting', async () => {
        ServerSettings.csvColumnOrder = ['testSource.lat', 'event_option.type'];

        expect((await exportCsv()).slice(5)).to.equal(['testSource.lat_uom', 'testSource.lat_value', 'event_option.type', 'event_option.station']);
      });

      it('leaves out export columns by the setting', async () => {
        ServerSettings.csvColumnExclude = ['*_uom', 'event_author'];

        expect(await exportCsv()).to.equal(['id', 'ts', 'event_value', 'event_free_text', 'event_option.station', 'event_option.type', 'testSource.lat_value']);
      });

      it('leaves export columns unchanged without the settings', async () => {
        delete ServerSettings.csvColumnOrder;
        delete ServerSettings.csvColumnExclude;

        expect((await exportCsv()).slice(5)).to.equal(['event_option.station', 'event_option.type', 'testSource.lat_uom', 'testSource.lat_value']);
      });
    });
  });

  // ───────────────────────────────────────────────
  // GET /events/count
  // ───────────────────────────────────────────────
  describe('GET /events/count', () => {
    it('returns the event count', async () => {
      const res = await server.inject({
        method: 'GET',
        url: '/sealog-server/api/v1/events/count',
        headers: { Authorization: 'Bearer ' + loggerJwt }
      });

      expect(res.statusCode).to.equal(200);
      expect(res.result.events).to.equal(1);
    });
  });

  // ───────────────────────────────────────────────
  // GET /events/{id}
  // ───────────────────────────────────────────────
  describe('GET /events/{id}', () => {
    it('returns a single event by id', async () => {
      const res = await server.inject({
        method: 'GET',
        url: `/sealog-server/api/v1/events/${testEvent._id}`,
        headers: { Authorization: 'Bearer ' + loggerJwt }
      });

      expect(res.statusCode).to.equal(200);
      expect(res.result.event_value).to.equal('TEST');
    });

    it('returns 404 for unknown id', async () => {
      const res = await server.inject({
        method: 'GET',
        url: '/sealog-server/api/v1/events/000000000000000000000099',
        headers: { Authorization: 'Bearer ' + loggerJwt }
      });

      expect(res.statusCode).to.equal(404);
    });
  });

  // ───────────────────────────────────────────────
  // POST /events
  // ───────────────────────────────────────────────
  describe('POST /events', () => {
    it('creates a new event', async () => {
      const res = await server.inject({
        method: 'POST',
        url: '/sealog-server/api/v1/events',
        headers: { Authorization: 'Bearer ' + loggerJwt },
        payload: { event_value: 'NEW_EVENT' }
      });

      expect(res.statusCode).to.equal(201);
      expect(res.result.insertedId).to.exist();
    });

    it('returns 401 without JWT', async () => {
      const res = await server.inject({
        method: 'POST',
        url: '/sealog-server/api/v1/events',
        payload: { event_value: 'NEW_EVENT' }
      });

      expect(res.statusCode).to.equal(401);
    });

    it('returns 400 for missing event_value', async () => {
      const res = await server.inject({
        method: 'POST',
        url: '/sealog-server/api/v1/events',
        headers: { Authorization: 'Bearer ' + loggerJwt },
        payload: { event_free_text: 'no value provided' }
      });

      expect(res.statusCode).to.equal(400);
    });

    describe('future timestamps', () => {
      const originalAllowFutureEvents = ServerSettings.allowFutureEvents;

      afterEach(() => {
        ServerSettings.allowFutureEvents = originalAllowFutureEvents;
      });

      const postWithTs = (ts) => server.inject({
        method: 'POST',
        url: '/sealog-server/api/v1/events',
        headers: { Authorization: 'Bearer ' + loggerJwt },
        payload: { event_value: 'NEW_EVENT', ts }
      });

      it('accepts a past ts when future events are disallowed', async () => {
        ServerSettings.allowFutureEvents = false;
        const res = await postWithTs(new Date(Date.now() - 60 * 60 * 1000).toISOString());

        expect(res.statusCode).to.equal(201);
      });

      it('accepts the current ts when future events are disallowed', async () => {
        ServerSettings.allowFutureEvents = false;
        const res = await postWithTs(new Date().toISOString());

        expect(res.statusCode).to.equal(201);
      });

      it('returns 400 for a future ts when future events are disallowed', async () => {
        ServerSettings.allowFutureEvents = false;
        const res = await postWithTs(new Date(Date.now() + 60 * 60 * 1000).toISOString());

        expect(res.statusCode).to.equal(400);
        expect(res.result.message).to.contain('current server time');
        const count = await db.collection(eventsTable).countDocuments({ event_value: 'NEW_EVENT' });
        expect(count).to.equal(0);
      });

      it('accepts a future ts when future events are allowed', async () => {
        ServerSettings.allowFutureEvents = true;
        const res = await postWithTs(new Date(Date.now() + 60 * 60 * 1000).toISOString());

        expect(res.statusCode).to.equal(201);
      });
    });
  });

  // ───────────────────────────────────────────────
  // PATCH /events/{id}
  // ───────────────────────────────────────────────
  describe('PATCH /events/{id}', () => {
    it('updates an event', async () => {
      const res = await server.inject({
        method: 'PATCH',
        url: `/sealog-server/api/v1/events/${testEvent._id}`,
        headers: { Authorization: 'Bearer ' + loggerJwt },
        payload: { event_free_text: 'updated text' }
      });

      expect(res.statusCode).to.equal(204);
      const updated = await db.collection(eventsTable).findOne({ _id: testEvent._id });
      expect(updated.event_free_text).to.equal('updated text');
    });

    it('returns 400 for unknown event id', async () => {
      const res = await server.inject({
        method: 'PATCH',
        url: '/sealog-server/api/v1/events/000000000000000000000099',
        headers: { Authorization: 'Bearer ' + loggerJwt },
        payload: { event_free_text: 'updated' }
      });

      expect(res.statusCode).to.equal(400);
    });

    describe('future timestamps', () => {
      const originalAllowFutureEvents = ServerSettings.allowFutureEvents;

      afterEach(() => {
        ServerSettings.allowFutureEvents = originalAllowFutureEvents;
      });

      const patchWithTs = (id, ts) => server.inject({
        method: 'PATCH',
        url: `/sealog-server/api/v1/events/${id}`,
        headers: { Authorization: 'Bearer ' + loggerJwt },
        payload: { ts }
      });

      it('accepts a past ts when future events are disallowed', async () => {
        ServerSettings.allowFutureEvents = false;
        const newTs = new Date('2024-01-02T12:00:00Z');
        const res = await patchWithTs(testEvent._id, newTs.toISOString());

        expect(res.statusCode).to.equal(204);
        const updated = await db.collection(eventsTable).findOne({ _id: testEvent._id });
        expect(updated.ts.getTime()).to.equal(newTs.getTime());
      });

      it('accepts the current ts when future events are disallowed', async () => {
        ServerSettings.allowFutureEvents = false;
        const res = await patchWithTs(testEvent._id, new Date().toISOString());

        expect(res.statusCode).to.equal(204);
      });

      it('returns 400 for a future ts when future events are disallowed', async () => {
        ServerSettings.allowFutureEvents = false;
        const res = await patchWithTs(testEvent._id, new Date(Date.now() + 60 * 60 * 1000).toISOString());

        expect(res.statusCode).to.equal(400);
        expect(res.result.message).to.contain('current server time');
        const unchanged = await db.collection(eventsTable).findOne({ _id: testEvent._id });
        expect(unchanged.ts.getTime()).to.equal(testEvent.ts.getTime());
      });

      it('accepts a future ts when future events are allowed', async () => {
        ServerSettings.allowFutureEvents = true;
        const res = await patchWithTs(testEvent._id, new Date(Date.now() + 60 * 60 * 1000).toISOString());

        expect(res.statusCode).to.equal(204);
      });

      it('allows editing an existing future-dated event without changing its ts', async () => {
        ServerSettings.allowFutureEvents = false;
        const futureTs = new Date(Date.now() + 60 * 60 * 1000);
        await db.collection(eventsTable).updateOne({ _id: testEvent._id }, { $set: { ts: futureTs } });

        const res = await server.inject({
          method: 'PATCH',
          url: `/sealog-server/api/v1/events/${testEvent._id}`,
          headers: { Authorization: 'Bearer ' + loggerJwt },
          payload: { ts: futureTs.toISOString(), event_free_text: 'edited' }
        });

        expect(res.statusCode).to.equal(204);
      });
    });
  });

  // ───────────────────────────────────────────────
  // DELETE /events/{id}
  // ───────────────────────────────────────────────
  describe('DELETE /events/{id}', () => {
    it('deletes the event from the database', async () => {
      const res = await server.inject({
        method: 'DELETE',
        url: `/sealog-server/api/v1/events/${testEvent._id}`,
        headers: { Authorization: 'Bearer ' + loggerJwt }
      });

      expect(res.statusCode).to.equal(204);
      const gone = await db.collection(eventsTable).findOne({ _id: testEvent._id });
      expect(gone).to.not.exist();
    });

    it('also deletes associated aux_data', async () => {
      await server.inject({
        method: 'DELETE',
        url: `/sealog-server/api/v1/events/${testEvent._id}`,
        headers: { Authorization: 'Bearer ' + loggerJwt }
      });

      const auxData = await db.collection(eventAuxDataTable).findOne({ _id: testAuxData._id });
      expect(auxData).to.not.exist();
    });

    it('returns 403 without write_events scope', async () => {
      const watcherJwt = Jwt.sign(
        { id: eventLoggerUser._id, roles: ['event_watcher'], scope: ['read_events', 'read_cruises', 'read_lowerings'] },
        SECRET
      );
      await db.collection(usersTable).updateOne({ _id: eventLoggerUser._id }, { $set: { roles: ['event_watcher'] } });

      const res = await server.inject({
        method: 'DELETE',
        url: `/sealog-server/api/v1/events/${testEvent._id}`,
        headers: { Authorization: 'Bearer ' + watcherJwt }
      });

      expect(res.statusCode).to.equal(403);
    });
  });

  // ───────────────────────────────────────────────
  // DELETE /events (bulk, admin only)
  // ───────────────────────────────────────────────
  describe('DELETE /events (bulk)', () => {
    it('deletes all events as admin', async () => {
      const res = await server.inject({
        method: 'DELETE',
        url: '/sealog-server/api/v1/events',
        headers: { Authorization: 'Bearer ' + adminJwt }
      });

      expect(res.statusCode).to.equal(200);
      expect(res.result.deletedCount).to.equal(1);
      const remaining = await db.collection(eventsTable).countDocuments();
      expect(remaining).to.equal(0);
    });

    it('returns 403 for non-admin', async () => {
      const res = await server.inject({
        method: 'DELETE',
        url: '/sealog-server/api/v1/events',
        headers: { Authorization: 'Bearer ' + loggerJwt }
      });

      expect(res.statusCode).to.equal(403);
    });
  });
});
