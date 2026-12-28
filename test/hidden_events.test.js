'use strict';

const Lab = require('@hapi/lab');
const { expect } = require('@hapi/code');
const Nes = require('@hapi/nes');
const { before, after, beforeEach, afterEach, describe, it } = exports.lab = Lab.script();
const { init } = require('../lib/server');
const { eventSubscription, recordSubscription } = require('../lib/access_control');
const Jwt = require('jsonwebtoken');
const { ObjectId } = require('mongodb');
const SECRET = require('../config/secret');
const ServerSettings = require('../config/server_settings');
const { usersTable, cruisesTable, loweringsTable, eventsTable, eventAuxDataTable } = require('../config/db_constants');

const API = '/sealog-server/api/v1';

describe('Events of hidden cruises and lowerings', () => {
  let server;
  let db;
  const originalUseAccessControl = ServerSettings.useAccessControl;

  const makeUser = (n, username, roles) => ({
    _id: new ObjectId(String(n).padStart(24, '0')),
    username,
    fullname: username,
    email: `${username}@example.com`,
    password: 'hashed',
    last_login: new Date(),
    roles,
    system_user: false,
    disabled: false,
    loginToken: `${username}token`
  });

  const users = {
    admin: makeUser(1, 'admin', ['admin']),
    listed: makeUser(2, 'listed', ['event_logger']),
    unlisted: makeUser(3, 'unlisted', ['event_logger'])
  };

  const headers = Object.fromEntries(Object.entries(users).map(([name, { _id, roles }]) => {

    const scope = name === 'admin' ? ['admin'] : ['read_events', 'write_events', 'read_cruises', 'read_lowerings'];
    return [name, { Authorization: 'Bearer ' + Jwt.sign({ id: _id, roles, scope }, SECRET) }];
  }));

  // One day each: a cruise, a lowering within it, an event and its aux data
  const makeDay = (name, digit, day, cruiseHidden, loweringHidden, list = [users.listed._id.toString()]) => {

    const _id = new ObjectId(digit.repeat(24));
    const at = (time) => new Date(`2024-01-${day}T${time}:00Z`);

    return {
      name,
      id: _id.toString(),
      ts: at('12:00'),
      cruise: { _id, cruise_id: name, start_ts: at('00:00'), stop_ts: at('23:00'), cruise_location: '', cruise_additional_meta: {}, cruise_tags: [], cruise_hidden: cruiseHidden, cruise_access_list: cruiseHidden ? list : [] },
      lowering: { _id, lowering_id: name, start_ts: at('01:00'), stop_ts: at('22:00'), lowering_location: '', lowering_additional_meta: {}, lowering_tags: [], lowering_hidden: loweringHidden, lowering_access_list: loweringHidden ? list : [] },
      event: { _id, event_author: 'admin', ts: at('12:00'), event_value: name, event_options: [], event_free_text: '' },
      auxData: { _id, event_id: _id, data_source: 'nav', data_array: [{ data_name: 'day', data_value: name }] }
    };
  };

  const days = [
    makeDay('open', 'a', '01', false, false),
    makeDay('hiddenCruise', 'b', '02', true, false),
    makeDay('hiddenLowering', 'c', '03', false, true),
    makeDay('bothHidden', 'd', '04', true, true),
    makeDay('noList', 'e', '05', true, true, [])
  ];
  const all = days.map(({ name }) => name);
  const nameOf = (id) => days.find((day) => day.id === String(id)).name;

  // The days whose events each user may access
  const visibleTo = (user) => {

    if (user === 'admin') {
      return all;
    }

    return user === 'listed' && ServerSettings.useAccessControl ? all.filter((name) => name !== 'noList') : ['open'];
  };

  const call = (user, method, path, payload) => server.inject({ method, url: API + path, headers: headers[user], payload });
  const get = async (user, path) => {

    const res = await call(user, 'GET', path);
    expect([200, 404], `${user} ${path}`).to.include(res.statusCode);
    return res.statusCode === 200 ? JSON.parse(res.payload) : [];
  };

  before(async () => {
    server = await init();
    db = server.mongo.db;
    server.listener.listen(0, '127.0.0.1');
    await new Promise((resolve) => {

      server.listener.once('listening', resolve);
    });
  });

  beforeEach(async () => {
    for (const table of [usersTable, cruisesTable, loweringsTable, eventsTable, eventAuxDataTable]) {
      await db.collection(table).deleteMany({});
    }

    await db.collection(usersTable).insertMany(Object.values(users));
    await db.collection(cruisesTable).insertMany(days.map(({ cruise }) => ({ ...cruise })));
    await db.collection(loweringsTable).insertMany(days.map(({ lowering }) => ({ ...lowering })));
    await db.collection(eventsTable).insertMany(days.map(({ event }) => ({ ...event })));
    await db.collection(eventAuxDataTable).insertMany(days.map(({ auxData }) => ({ ...auxData })));
  });

  after(async () => {
    ServerSettings.useAccessControl = originalUseAccessControl;
    for (const table of [usersTable, cruisesTable, loweringsTable, eventsTable, eventAuxDataTable]) {
      await db.collection(table).deleteMany({});
    }

    server.listener.close();
    await server.stop();
  });

  describe('websocket logins', () => {
    const connect = async (auth) => {

      const client = new Nes.Client(`ws://127.0.0.1:${server.listener.address().port}`);
      try {
        await client.connect({ reconnect: false, ...(auth && { auth }) });
        await client.subscribe('/ws/status/newEvents', () => {});
      }
      finally {
        await client.disconnect();
      }
    };

    const token = (claims, secret = SECRET, options = {}) => ({ headers: { Authorization: 'Bearer ' + Jwt.sign({ id: users.listed._id, roles: users.listed.roles, scope: ['read_events'], ...claims }, secret, options) } });

    it('accepts a valid token', async () => {
      await connect(token());
    });

    it('refuses connections without a valid token', async () => {
      await expect(connect()).to.reject('Connection requires authentication');
      await expect(connect({ headers: {} })).to.reject();
      await expect(connect({ headers: { Authorization: 'Bearer undefined' } })).to.reject();
      await expect(connect(token({}, 'another-secret'))).to.reject();
      await expect(connect(token({}, SECRET, { expiresIn: -60 }))).to.reject();
      await expect(connect(token({ roles: ['admin'] }))).to.reject();
    });

    it('refuses disabled and deleted users', async () => {
      await db.collection(usersTable).updateOne({ _id: users.listed._id }, { $set: { disabled: true } });
      await expect(connect(token())).to.reject();
      await db.collection(usersTable).deleteOne({ _id: users.listed._id });
      await expect(connect(token())).to.reject();
    });

    // A manifest.js from before logins were required still lets them connect
    it('keeps hidden records from clients that are not logged in', () => {
      const context = { credentials: null, internal: { hidden: { cruises: [days[1].cruise], lowerings: [] } } };
      expect(eventSubscription.filter('', {}, context)).to.be.false();
      expect(eventSubscription.filter('', {}, { credentials: null })).to.be.false();
      expect(recordSubscription('cruise').filter('', days[1].cruise, context)).to.be.false();
      expect(recordSubscription('cruise').filter('', days[0].cruise, context)).to.be.true();
    });
  });

  for (const useAccessControl of [false, true]) {
    describe(`useAccessControl ${useAccessControl ? 'on' : 'off'}`, () => {

      beforeEach(() => {
        ServerSettings.useAccessControl = useAccessControl;
      });

      it('leaves them out of lists, counts and exports', async () => {
        for (const user of Object.keys(users)) {
          const visible = visibleTo(user);

          for (const path of ['/events', '/events?datasource=nav', '/events?fulltext=.&fulltext=!zzz', '/event_exports', '/event_exports?datasource=nav']) {
            expect((await get(user, path)).map((event) => event.event_value), `${user} ${path}`).to.equal(visible);
          }

          for (const path of ['/events/count', '/events/count?datasource=nav']) {
            expect((await get(user, path)).events, `${user} ${path}`).to.equal(visible.length);
          }

          for (const path of ['/event_aux_data', '/event_aux_data?datasource=nav', '/event_aux_data?author=admin']) {
            expect((await get(user, path)).map((auxData) => nameOf(auxData.event_id)), `${user} ${path}`).to.equal(visible);
          }

          for (const { id, name } of days) {
            expect((await get(user, `/event_aux_data?eventID=${id}`)).length, `${user} ${name}`).to.equal(visible.includes(name) ? 1 : 0);
          }
        }
      });

      it('applies limit and offset after leaving them out', async () => {
        for (const user of Object.keys(users)) {
          const visible = visibleTo(user);
          expect((await get(user, '/events?sort=newest&limit=1')).map((event) => event.event_value)).to.equal(visible.slice(-1));
          expect((await get(user, '/events?offset=1&limit=2')).map((event) => event.event_value)).to.equal(visible.slice(1, 3));
        }
      });

      it('refuses them by ID', async () => {
        for (const user of Object.keys(users)) {
          for (const { id, name } of days) {
            for (const path of [`/events/${id}`, `/event_exports/${id}`, `/event_aux_data/${id}`]) {
              expect((await call(user, 'GET', path)).statusCode, `${user} ${path} ${name}`).to.equal(visibleTo(user).includes(name) ? 200 : 401);
            }
          }
        }
      });

      it('leaves them out of cruises and lowerings that are not hidden', async () => {
        const [, hiddenCruise, hiddenLowering] = days;

        for (const user of Object.keys(users)) {
          for (const [by, day] of [['bycruise', hiddenLowering], ['bylowering', hiddenCruise]]) {
            const expected = visibleTo(user).includes(day.name) ? 1 : 0;

            for (const route of ['events', 'event_exports', 'event_aux_data']) {
              expect((await get(user, `/${route}/${by}/${day.id}`)).length, `${user} ${route} ${by}`).to.equal(expected);
            }

            expect((await get(user, `/events/${by}/${day.id}/count`)).events).to.equal(expected);
          }
        }
      });

      describe('live updates', () => {
        let clients;
        let received;

        beforeEach(async () => {
          clients = {};
          received = {};

          for (const user of Object.keys(users)) {
            const client = clients[user] = new Nes.Client(`ws://127.0.0.1:${server.listener.address().port}`);
            received[user] = [];
            await client.connect({ reconnect: false, auth: { headers: headers[user] } });

            for (const channel of ['newEvents', 'updateEvents', 'deleteEvents', 'newEventAuxData', 'updateEventAuxData', 'deleteEventAuxData', 'updateCruises', 'updateLowerings']) {
              await client.subscribe(`/ws/status/${channel}`, (message) => received[user].push([channel, message]));
            }
          }
        });

        afterEach(async () => {
          await Promise.all(Object.values(clients).map((client) => client.disconnect()));
        });

        // What each client received since the last call. A socket's messages
        // arrive in order, so all are in once a later request is answered
        const collect = async (value) => {

          await Promise.all(Object.values(clients).map((client) => client.request('/sealog-server/server_time')));
          const result = Object.fromEntries(Object.entries(received).map(([user, messages]) => [user, messages.map(([channel, message]) => [channel, value(message)])]));
          Object.values(received).forEach((messages) => messages.splice(0));
          return result;
        };

        const expectVisible = (result, channel) => {

          for (const user of Object.keys(clients)) {
            expect(result[user], `${user} ${channel}`).to.equal(visibleTo(user).map((name) => [channel, name]));
          }
        };

        it('sends events and aux data only to users with access', async () => {
          for (const { id } of days) {
            expect((await call('admin', 'PATCH', `/events/${id}`, { event_free_text: 'x' })).statusCode).to.equal(204);
          }

          expectVisible(await collect((event) => event.event_value), 'updateEvents');

          for (const { id } of days) {
            expect((await call('admin', 'PATCH', `/event_aux_data/${id}`, { data_source: 'nav2' })).statusCode).to.equal(204);
          }

          expectVisible(await collect((auxData) => nameOf(auxData.event_id)), 'updateEventAuxData');

          for (const { id } of days) {
            expect((await call('admin', 'DELETE', `/event_aux_data/${id}`)).statusCode).to.equal(204);
          }

          expectVisible(await collect((auxData) => nameOf(auxData.event_id)), 'deleteEventAuxData');

          for (const { id } of days) {
            expect((await call('admin', 'DELETE', `/events/${id}`)).statusCode).to.equal(204);
          }

          expectVisible(await collect((event) => event.event_value), 'deleteEvents');
        });

        it('sends new events and aux data of a hidden cruise in progress only to users with access', async () => {
          const now = Date.now();
          await db.collection(cruisesTable).updateOne({ _id: days[1].cruise._id }, { $set: { start_ts: new Date(now - 3600000), stop_ts: new Date(now + 3600000) } });

          // Users without access can still log events
          const res = await call('unlisted', 'POST', '/events', { event_value: 'hiddenCruise' });
          expect(res.statusCode).to.equal(201);
          const { id } = JSON.parse(res.payload).insertedEvent;
          expect((await call('unlisted', 'PATCH', `/events/${id}`, { event_free_text: 'x' })).statusCode).to.equal(204);
          expect((await call('unlisted', 'POST', '/event_aux_data', { event_id: id, data_source: 'nav', data_array: [] })).statusCode).to.equal(201);

          const result = await collect(() => id);
          for (const user of Object.keys(clients)) {
            expect(result[user], user).to.equal(visibleTo(user).includes('hiddenCruise') ? ['newEvents', 'updateEvents', 'newEventAuxData'].map((channel) => [channel, id]) : []);
          }

          expect((await call('unlisted', 'GET', `/events/${id}`)).statusCode).to.equal(401);
        });

        it('follows an event moved to or from a hidden cruise', async () => {
          const [open, , , , noList] = days;
          const describeEvent = (event) => [event.event_free_text, new Date(event.ts).toISOString()];

          await call('admin', 'PATCH', `/events/${open.id}`, { ts: noList.ts, event_free_text: 'secret' });
          let result = await collect(describeEvent);
          expect(result.unlisted).to.equal([['deleteEvents', ['', open.ts.toISOString()]]]);
          expect(result.admin).to.equal([['deleteEvents', ['', open.ts.toISOString()]], ['newEvents', ['secret', noList.ts.toISOString()]]]);

          await call('admin', 'PATCH', `/events/${open.id}`, { ts: open.ts, event_free_text: '' });
          result = await collect(describeEvent);
          expect(result.unlisted).to.equal([['newEvents', ['', open.ts.toISOString()]]]);
        });

        it('sends cruises and lowerings only to users with access', async () => {
          // Editing a cruise sends the lowerings within it too
          await call('admin', 'PATCH', `/cruises/${days[2].id}`, { cruise_location: 'x' });
          let result = await collect((record) => record.cruise_id || record.lowering_id);
          for (const user of Object.keys(clients)) {
            expect(result[user], user).to.equal([['updateCruises', 'hiddenLowering'], ...(visibleTo(user).includes('hiddenLowering') ? [['updateLowerings', 'hiddenLowering']] : [])]);
          }

          await call('admin', 'PATCH', `/lowerings/${days[1].id}`, { lowering_location: 'x' });
          result = await collect((record) => record.cruise_id || record.lowering_id);
          for (const user of Object.keys(clients)) {
            expect(result[user], user).to.equal([['updateLowerings', 'hiddenCruise'], ...(visibleTo(user).includes('hiddenCruise') ? [['updateCruises', 'hiddenCruise']] : [])]);
          }
        });
      });
    });
  }
});
