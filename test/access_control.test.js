'use strict';

const Lab = require('@hapi/lab');
const { expect } = require('@hapi/code');
const { before, after, beforeEach, afterEach, describe, it } = exports.lab = Lab.script();
const { init } = require('../lib/server');
const { updateCruiseLowerings } = require('../lib/access_control');
const Jwt = require('jsonwebtoken');
const { ObjectId } = require('mongodb');
const SECRET = require('../config/secret');
const ServerSettings = require('../config/server_settings');
const { usersTable, cruisesTable, loweringsTable, eventsTable, eventAuxDataTable } = require('../config/db_constants');

const API = '/sealog-server/api/v1';

describe('Access to hidden cruises and lowerings', () => {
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
    listed: makeUser(2, 'listed', ['cruise_manager']),
    unlisted: makeUser(3, 'unlisted', ['cruise_manager'])
  };

  const managerScope = ['read_events', 'write_events', 'read_cruises', 'write_cruises', 'read_lowerings', 'write_lowerings'];

  const tokens = Object.fromEntries(Object.entries(users).map(([name, { _id, roles }]) => {

    return [name, Jwt.sign({ id: _id, roles, scope: name === 'admin' ? ['admin'] : managerScope }, SECRET)];
  }));

  // One cruise, with one lowering, holding one event with one aux data record
  const makeSet = (digit, day, hidden, accessList) => {

    const _id = new ObjectId(digit.repeat(24));
    const access = (type) => ({ [`${type}_hidden`]: hidden, ...(accessList && { [`${type}_access_list`]: accessList }) });
    const range = { start_ts: new Date(`2024-01-${day}T00:00:00Z`), stop_ts: new Date(`2024-01-${day}T23:00:00Z`) };

    return {
      id: _id.toString(),
      cruise: { _id, cruise_id: `C${digit}`, ...range, cruise_location: '', cruise_additional_meta: {}, cruise_tags: [], ...access('cruise') },
      lowering: { _id, lowering_id: `L${digit}`, ...range, lowering_location: '', lowering_additional_meta: {}, lowering_tags: [], ...access('lowering') },
      event: { _id, event_author: 'admin', ts: new Date(`2024-01-${day}T12:00:00Z`), event_value: 'TEST', event_options: [], event_free_text: '' },
      auxData: { _id, event_id: _id, data_source: 'nav', data_array: [{ data_name: 'depth', data_value: '1' }] }
    };
  };

  const open = makeSet('a', '01', false, []);
  const hidden = makeSet('b', '02', true, [users.listed._id.toString()]);
  const hiddenNoList = makeSet('c', '03', true);
  const sets = [open, hidden, hiddenNoList];

  // Refused with a 401 when the cruise or lowering in the path is hidden
  const recordRoutes = [
    ...['cruises', 'lowerings'].flatMap((type) => [`/${type}/{id}`, `/${type}/{id}/bump`]),
    ...['bycruise', 'bylowering'].flatMap((by) => [
      `/events/${by}/{id}`,
      `/events/${by}/{id}/count`,
      `/event_exports/${by}/{id}`,
      `/event_aux_data/${by}/{id}`
    ])
  ];

  // Hidden records are left out: a 404 when nothing else matches
  const lookupRoutes = [
    '/cruises/bylowering/{id}',
    '/cruises/byevent/{id}',
    '/lowerings/byevent/{id}',
    '/lowerings/bycruise/{id}'
  ];

  const get = (path, user) => server.inject({ method: 'GET', url: API + path, headers: { Authorization: 'Bearer ' + tokens[user] } });

  const statuses = async (routes, set, user) => {

    const results = {};
    for (const route of routes) {
      results[route] = (await get(route.replace('{id}', set.id), user)).statusCode;
    }

    return results;
  };

  const all = (routes, status) => Object.fromEntries(routes.map((route) => [route, status]));

  const patchStatuses = async (set, user, suffix = '', payload = null, types = ['cruise', 'lowering']) => {

    const results = [];
    for (const type of types) {
      const res = await server.inject({
        method: 'PATCH',
        url: `${API}/${type}s/${set.id}${suffix}`,
        headers: { Authorization: 'Bearer ' + tokens[user] },
        payload: payload || { [`${type}_location`]: 'Changed' }
      });
      results.push(res.statusCode);
    }

    return results;
  };

  // The user adding themselves to the access lists
  const joinStatuses = (set, user) => patchStatuses(set, user, '/permissions', { add: [users[user]._id.toString()] });

  const listedIDs = async (type, user, query = '') => {

    const res = await get(`/${type}s${query}`, user);
    return res.result.map((record) => record[`${type}_id`]).sort();
  };

  const patchCruise = async (set, user, payload) => {

    const res = await server.inject({ method: 'PATCH', url: `${API}/cruises/${set.id}`, headers: { Authorization: 'Bearer ' + tokens[user] }, payload });
    return res.statusCode;
  };

  const findLowering = (set) => db.collection(loweringsTable).findOne({ _id: set.lowering._id });

  // A lowering's times within a cruise (a lowering ends before its cruise does)
  const cruiseRange = ({ cruise }) => ({ start_ts: cruise.start_ts, stop_ts: new Date(cruise.stop_ts.getTime() - 1000) });

  const setLoweringRange = (set, range) => db.collection(loweringsTable).updateOne({ _id: set.lowering._id }, { $set: range });

  before(async () => {
    server = await init();
    db = server.mongo.db;
  });

  after(async () => {
    await server.stop();
  });

  beforeEach(async () => {
    const collections = {
      [usersTable]: Object.values(users),
      [cruisesTable]: sets.map(({ cruise }) => cruise),
      [loweringsTable]: sets.map(({ lowering }) => lowering),
      [eventsTable]: sets.map(({ event }) => event),
      [eventAuxDataTable]: sets.map(({ auxData }) => auxData)
    };

    for (const [name, docs] of Object.entries(collections)) {
      await db.collection(name).deleteMany({});
      await db.collection(name).insertMany(docs);
    }
  });

  afterEach(() => {
    ServerSettings.useAccessControl = originalUseAccessControl;
  });

  for (const useAccessControl of [false, true]) {
    describe(`useAccessControl ${useAccessControl ? 'on' : 'off'}`, () => {
      beforeEach(() => {
        ServerSettings.useAccessControl = useAccessControl;
      });

      it('gives everyone the records that are not hidden', async () => {
        for (const user of Object.keys(users)) {
          expect(await statuses(recordRoutes, open, user)).to.equal(all(recordRoutes, 200));
          expect(await statuses(lookupRoutes, open, user)).to.equal(all(lookupRoutes, 200));
          expect(await patchStatuses(open, user)).to.equal([204, 204]);
        }
      });

      it('gives admins hidden records', async () => {
        for (const set of [hidden, hiddenNoList]) {
          expect(await statuses(recordRoutes, set, 'admin')).to.equal(all(recordRoutes, 200));
          expect(await statuses(lookupRoutes, set, 'admin')).to.equal(all(lookupRoutes, 200));
          expect(await patchStatuses(set, 'admin')).to.equal([204, 204]);
        }
      });

      it('refuses hidden records to users not on the access list', async () => {
        for (const set of [hidden, hiddenNoList]) {
          expect(await statuses(recordRoutes, set, 'unlisted')).to.equal(all(recordRoutes, 401));
          expect(await statuses(lookupRoutes, set, 'unlisted')).to.equal(all(lookupRoutes, 404));
          expect(await patchStatuses(set, 'unlisted')).to.equal([401, 401]);
        }
      });

      it(`${useAccessControl ? 'gives' : 'refuses'} hidden records to users on the access list`, async () => {
        expect(await statuses(recordRoutes, hidden, 'listed')).to.equal(all(recordRoutes, useAccessControl ? 200 : 401));
        expect(await statuses(lookupRoutes, hidden, 'listed')).to.equal(all(lookupRoutes, useAccessControl ? 200 : 404));
        expect(await patchStatuses(hidden, 'listed')).to.equal(useAccessControl ? [204, 204] : [401, 401]);
      });

      if (useAccessControl) {
        it('refuses changes to the access list of a record the user may not access', async () => {
          for (const set of [hidden, hiddenNoList]) {
            expect(await joinStatuses(set, 'unlisted')).to.equal([401, 401]);
            expect(await statuses(recordRoutes, set, 'unlisted')).to.equal(all(recordRoutes, 401));
            expect(await joinStatuses(set, 'admin')).to.equal([204, 204]);
          }

          expect(await joinStatuses(open, 'unlisted')).to.equal([204, 204]);
          expect(await joinStatuses(hidden, 'listed')).to.equal([204, 204]);
        });

        it('passes access list changes on to the lowerings of the cruise the user may access', async () => {
          await setLoweringRange(open, cruiseRange(open));
          await setLoweringRange(hidden, cruiseRange(open));

          const unlistedID = users.unlisted._id.toString();
          const listedID = users.listed._id.toString();
          const change = async (user, payload) => (await patchStatuses(open, user, '/permissions', payload, ['cruise']))[0];
          const lists = async () => [(await findLowering(open)).lowering_access_list, (await findLowering(hidden)).lowering_access_list];

          expect(await change('unlisted', { add: [unlistedID] })).to.equal(204);
          expect(await lists()).to.equal([[unlistedID], [listedID]]);
          expect((await get(`/lowerings/${hidden.id}`, 'unlisted')).statusCode).to.equal(401);

          expect(await change('unlisted', { remove: [listedID] })).to.equal(204);
          expect(await lists()).to.equal([[unlistedID], [listedID]]);

          // Already on the cruise's list, but not on the hidden lowering's
          expect(await change('admin', { add: [unlistedID], remove: [listedID] })).to.equal(204);
          expect(await lists()).to.equal([[unlistedID], [unlistedID]]);
        });
      }
      else {
        it('has no permissions routes', async () => {
          for (const user of Object.keys(users)) {
            expect(await joinStatuses(open, user)).to.equal([404, 404]);
          }

          expect((await db.collection(cruisesTable).findOne({ _id: open.cruise._id })).cruise_access_list).to.equal([]);
          expect((await findLowering(open)).lowering_access_list).to.equal([]);
        });
      }

      it('filters the lowerings of a cruise by hidden', async () => {
        const status = async (set, value, user) => (await get(`/lowerings/bycruise/${set.id}?hidden=${value}`, user)).statusCode;

        expect(await status(hidden, true, 'admin')).to.equal(200);
        expect(await status(hidden, false, 'admin')).to.equal(404);
        expect(await status(open, false, 'unlisted')).to.equal(200);
        expect(await status(hidden, true, 'unlisted')).to.equal(401);
      });

      it('hides and un-hides the lowerings of a cruise with it', async () => {
        await setLoweringRange(open, cruiseRange(open));

        for (const cruise_hidden of [true, false]) {
          expect(await patchCruise(open, 'admin', { cruise_hidden })).to.equal(204);
          expect((await findLowering(open)).lowering_hidden).to.equal(cruise_hidden);
          expect((await get(`/lowerings/${open.id}`, 'unlisted')).statusCode).to.equal(cruise_hidden ? 401 : 200);
          expect((await findLowering(hidden)).lowering_hidden).to.be.true();
        }
      });

      it('leaves the lowerings alone when the cruise was already hidden or visible', async () => {
        await setLoweringRange(hidden, cruiseRange(open));

        expect(await patchCruise(open, 'admin', { cruise_hidden: false, cruise_location: 'Changed' })).to.equal(204);
        expect((await findLowering(hidden)).lowering_hidden).to.be.true();
      });

      it('does not un-hide lowerings the user may not access', async () => {
        await setLoweringRange(hidden, cruiseRange(open));
        await db.collection(cruisesTable).updateOne({ _id: open.cruise._id }, { $set: { cruise_hidden: true, cruise_access_list: [users.unlisted._id.toString()] } });

        expect(await patchCruise(open, 'unlisted', { cruise_hidden: false })).to.equal(useAccessControl ? 204 : 401);
        expect((await findLowering(hidden)).lowering_hidden).to.be.true();
      });

      it('lists the records each user may access', async () => {
        for (const [type, prefix] of [['cruise', 'C'], ['lowering', 'L']]) {
          const ids = (...digits) => digits.map((digit) => prefix + digit);

          expect(await listedIDs(type, 'admin')).to.equal(ids('a', 'b', 'c'));
          expect(await listedIDs(type, 'listed')).to.equal(useAccessControl ? ids('a', 'b') : ids('a'));
          expect(await listedIDs(type, 'unlisted')).to.equal(ids('a'));
          expect(await listedIDs(type, 'admin', '?hidden=true')).to.equal(ids('b', 'c'));
          expect(await listedIDs(type, 'admin', '?hidden=false')).to.equal(ids('a'));
          expect((await get(`/${type}s?hidden=true`, 'unlisted')).statusCode).to.equal(401);
        }
      });
    });
  }

  // Called directly, as the route takes cruise_access_list only when the
  // server starts with useAccessControl on
  describe('updateCruiseLowerings', () => {
    const requestAs = (user) => ({ query: {}, auth: { credentials: { id: users[user]._id.toString(), scope: user === 'admin' ? ['admin'] : managerScope } } });
    const ids = Object.fromEntries(Object.entries(users).map(([name, { _id }]) => [name, _id.toString()]));

    beforeEach(async () => {
      ServerSettings.useAccessControl = true;
      await setLoweringRange(open, cruiseRange(open));
      await setLoweringRange(hidden, cruiseRange(open));
    });

    it('adds and removes only the users that changed', async () => {
      await db.collection(loweringsTable).updateOne({ _id: open.lowering._id }, { $set: { lowering_access_list: [ids.listed, ids.admin] } });

      const previous = { ...open.cruise, cruise_access_list: [ids.listed] };
      await updateCruiseLowerings(db, previous, { ...previous, cruise_access_list: [ids.unlisted, ids.admin] }, requestAs('admin'));

      expect((await findLowering(open)).lowering_access_list).to.equal([ids.admin, ids.unlisted]);
    });

    it('applies an access list change along with hiding the cruise', async () => {
      await updateCruiseLowerings(db, open.cruise, { ...open.cruise, cruise_hidden: true, cruise_access_list: [ids.unlisted] }, requestAs('unlisted'));

      const lowering = await findLowering(open);
      expect(lowering.lowering_hidden).to.be.true();
      expect(lowering.lowering_access_list).to.equal([ids.unlisted]);
    });

    it('skips lowerings the user may not access', async () => {
      await updateCruiseLowerings(db, open.cruise, { ...open.cruise, cruise_access_list: [ids.unlisted] }, requestAs('unlisted'));

      expect((await findLowering(open)).lowering_access_list).to.equal([ids.unlisted]);
      expect((await findLowering(hidden)).lowering_access_list).to.equal([ids.listed]);
    });
  });
});
