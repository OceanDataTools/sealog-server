'use strict';

const Lab = require('@hapi/lab');
const { expect } = require('@hapi/code');
const { beforeEach, afterEach, describe, it } = exports.lab = Lab.script();
const { init } = require('../lib/server');
const Jwt = require('jsonwebtoken');
const { ObjectId } = require('mongodb');
const SECRET = require('../config/secret');
const { usersTable, eventTemplatesTable, cruisesTable, loweringsTable } = require('../config/db_constants');
const { sequenceCountersTable, sequencesTable } = require('../lib/sequences');
const { addRecordConventions, idConventionsTable } = require('../lib/id_conventions');
const DemoVehicleSequences = require('../demo/demo_vehicle_sequences.json');

describe('ID conventions', () => {
  let server;
  let db;

  const users = [['admin', 'admin'], ['manager', 'cruise_manager'], ['logger', 'event_logger']].map(([username, role], i) => ({
    _id: new ObjectId(`00000000000000000000000${i + 1}`), username, fullname: username, email: `${username}@example.com`, password: 'hashed',
    last_login: new Date(), roles: [role], system_user: false, disabled: false, loginToken: `${username}token1234567890123`.slice(0, 21)
  }));

  const jwt = (i, scope) => 'Bearer ' + Jwt.sign({ id: users[i]._id, roles: users[i].roles, scope }, SECRET);
  const admin = jwt(0, ['admin']);
  const manager = jwt(1, ['read_events', 'write_events', 'read_event_templates', 'write_event_templates', 'read_cruises', 'write_cruises', 'read_lowerings', 'write_lowerings']);
  const logger = jwt(2, ['read_events', 'write_events', 'read_event_templates', 'read_cruises', 'read_lowerings']);

  const request = (method, url, token, payload) => server.inject({ method, url: `/sealog-server/api/v1${url}`, headers: { Authorization: token }, payload });
  const patch = async (name, payload) => (await request('PATCH', `/id_conventions/${name}`, admin, payload)).statusCode;
  const next = (name, ts) => request('GET', `/id_conventions/${name}/next?ts=${ts}`, admin);

  const inCruise = '2026-01-10T12:00:00.000Z';
  const ashore = '2026-03-10T12:00:00.000Z';
  const sampler = { name: 'sampler', pattern: '^[A-Z]{2}[0-9]{3}$', hint: 'Use two letters and three digits', example: 'AB123' };

  const lowering = (lowering_id, start_ts = inCruise) => ({
    lowering_id, start_ts, stop_ts: new Date(new Date(start_ts).getTime() + 3600000).toISOString(),
    lowering_additional_meta: {}, lowering_location: '', lowering_tags: []
  });

  const cruise = (cruise_id) => ({
    cruise_id, start_ts: '2026-05-01T00:00:00.000Z', stop_ts: '2026-05-10T00:00:00.000Z',
    cruise_additional_meta: {}, cruise_location: '', cruise_tags: []
  });

  const template = (option) => ({
    event_name: 'Sample', event_value: 'SAMPLE', event_free_text_required: false, system_template: false, template_categories: [],
    event_options: [{ event_option_name: 'Sampler', event_option_type: 'text', event_option_values: [], event_option_allow_freeform: false, event_option_required: false, ...option }]
  });

  beforeEach(async () => {
    server = await init();
    db = server.mongo.db;
    for (const table of [usersTable, eventTemplatesTable, cruisesTable, loweringsTable, sequencesTable, sequenceCountersTable, idConventionsTable]) {
      await db.collection(table).deleteMany({});
    }

    await db.collection(usersTable).insertMany(users);
    await db.collection(cruisesTable).insertOne({ cruise_id: 'NA123', cruise_hidden: false, start_ts: new Date('2026-01-01T00:00:00Z'), stop_ts: new Date('2026-01-31T00:00:00Z') });
    await db.collection(loweringsTable).insertOne({ lowering_id: 'S0494', lowering_hidden: false, start_ts: new Date('2026-01-02T00:00:00Z'), stop_ts: new Date('2026-01-03T00:00:00Z') });
    await db.collection(sequencesTable).insertMany([
      { name: 'dive', format: 'S{n:04}', scope: 'global', start: 493, description: '' },
      { name: 'cruise_dive', format: '{cruise_id}-D{n:02}', scope: 'cruise', start: 1, description: '' },
      { name: 'sample', format: '{lowering_id}-S{n:03}', scope: 'lowering', start: 1, description: '' },
      { name: 'yearly', format: 'NA{yy}{n:02}', scope: 'global', start: 1, description: '' }
    ]);
    await addRecordConventions(db);
  });

  afterEach(async () => {
    await server.stop();
  });

  describe('starting records', () => {
    it('are there after a start', async () => {
      await db.collection(idConventionsTable).deleteMany({});
      await server.stop();
      server = await init();
      db = server.mongo.db;
      const names = (await db.collection(idConventionsTable).find({}).toArray()).map(({ name }) => name);
      expect(names.sort()).to.equal(['cruise_id', 'lowering_id']);
    });

    it('take the server\'s starting values once, and keep an admin\'s changes', async () => {
      await db.collection(idConventionsTable).deleteMany({});
      const values = { cruise_id: { pattern: '^CS', hint: 'Start with CS', example: 'CS2001' }, lowering_id: { pattern: '(' } };
      await addRecordConventions(db, values);
      expect((await request('GET', '/id_conventions/cruise_id', logger)).result).to.include(values.cruise_id);
      expect((await request('GET', '/id_conventions/lowering_id', logger)).result.pattern).to.equal('');

      expect(await patch('cruise_id', { pattern: '', hint: 'Anything goes' })).to.equal(204);
      await addRecordConventions(db, values);
      expect((await request('GET', '/id_conventions/cruise_id', logger)).result).to.include({ pattern: '', hint: 'Anything goes' });
    });

    it('can not be deleted', async () => {
      expect((await request('DELETE', '/id_conventions/cruise_id', admin)).statusCode).to.equal(400);
      expect((await request('DELETE', '/id_conventions/lowering_id', admin)).statusCode).to.equal(400);
    });
  });

  describe('definitions', () => {
    it('are changed by admins only and read by everyone', async () => {
      for (const token of [manager, logger]) {
        expect((await request('POST', '/id_conventions', token, sampler)).statusCode).to.equal(403);
        expect((await request('PATCH', '/id_conventions/cruise_id', token, { hint: 'x' })).statusCode).to.equal(403);
        expect((await request('DELETE', '/id_conventions/cruise_id', token)).statusCode).to.equal(403);
        expect((await request('POST', '/id_conventions/import', token, [sampler])).statusCode).to.equal(403);
        expect((await request('GET', '/id_conventions/export', token)).statusCode).to.equal(403);
      }

      const res = await request('POST', '/id_conventions', admin, sampler);
      expect(res.statusCode).to.equal(201);
      expect(res.result).to.equal({ ...sampler, description: '', sequence: '' });
      expect((await request('GET', '/id_conventions/sampler', logger)).result).to.equal(res.result);
      expect((await request('POST', '/id_conventions', admin, sampler)).statusCode).to.equal(409);
      expect((await request('GET', '/id_conventions/other', logger)).statusCode).to.equal(404);
      expect(await patch('other', { hint: 'x' })).to.equal(404);
      expect((await request('DELETE', '/id_conventions/other', admin)).statusCode).to.equal(404);
      expect((await request('DELETE', '/id_conventions/sampler', admin)).statusCode).to.equal(204);
    });

    it('refuse patterns and names that can not work', async () => {
      const res = await request('POST', '/id_conventions', admin, { ...sampler, pattern: '[A-Z' });
      expect(res.statusCode).to.equal(400);
      expect(res.result.message).to.contain('regular expression');
      expect((await request('POST', '/id_conventions', admin, { ...sampler, name: 'export' })).statusCode).to.equal(400);
      expect((await request('POST', '/id_conventions', admin, { ...sampler, name: 'a b' })).statusCode).to.equal(400);
      expect(await patch('cruise_id', { pattern: '(' })).to.equal(400);
    });

    it('are exported and imported', async () => {
      await request('POST', '/id_conventions', admin, sampler);
      const exported = (await request('GET', '/id_conventions/export', admin)).result;
      expect(exported.length).to.equal(3);
      await request('DELETE', '/id_conventions/sampler', admin);
      const res = await request('POST', '/id_conventions/import', admin, exported);
      expect(res.result).to.equal({ created: ['sampler'], updated: ['cruise_id', 'lowering_id'] });

      // Nothing is saved when one can't be
      const bad = await request('POST', '/id_conventions/import', admin, [{ ...sampler, hint: 'changed' }, { name: 'lowering_id', sequence: 'missing' }]);
      expect(bad.statusCode).to.equal(400);
      expect((await request('GET', '/id_conventions/sampler', admin)).result.hint).to.equal(sampler.hint);
    });
  });

  describe('sequences for new cruises and lowerings', () => {
    it('must be able to number them', async () => {
      expect(await patch('cruise_id', { sequence: 'yearly' })).to.equal(204);
      expect(await patch('cruise_id', { sequence: 'cruise_dive' })).to.equal(400);
      expect(await patch('cruise_id', { sequence: 'sample' })).to.equal(400);
      expect(await patch('lowering_id', { sequence: 'dive' })).to.equal(204);
      expect(await patch('lowering_id', { sequence: 'cruise_dive' })).to.equal(204);
      expect(await patch('lowering_id', { sequence: 'sample' })).to.equal(400);
      expect(await patch('lowering_id', { sequence: 'missing' })).to.equal(400);
      expect(await patch('lowering_id', { pattern: '^S' })).to.equal(400);
      expect(await patch('lowering_id', { pattern: '^S', sequence: '' })).to.equal(204);
      expect((await request('POST', '/id_conventions', admin, { ...sampler, pattern: '', sequence: 'dive' })).statusCode).to.equal(400);
    });

    it('can not be deleted, or changed so they no longer can, while in use', async () => {
      await patch('lowering_id', { sequence: 'dive' });
      expect((await request('DELETE', '/sequences/dive', admin)).statusCode).to.equal(409);
      expect((await request('PATCH', '/sequences/dive', admin, { format: '{lowering_id}-{n}' })).statusCode).to.equal(409);
      expect((await request('POST', '/sequences/import', admin, [{ name: 'dive', format: '{lowering_id}-{n}', scope: 'lowering' }])).statusCode).to.equal(409);
      expect((await request('PATCH', '/sequences/dive', admin, { format: 'D{n:04}' })).statusCode).to.equal(204);
      await patch('lowering_id', { sequence: '' });
      expect((await request('DELETE', '/sequences/dive', admin)).statusCode).to.equal(204);
    });

    it('suggest the next lowering ID, which is taken on save', async () => {
      expect((await next('lowering_id', ashore)).statusCode).to.equal(404);
      await patch('lowering_id', { sequence: 'dive' });
      expect((await next('lowering_id', ashore)).result).to.equal({ id: 'S0493', n: 493, scope_key: '', prefix: 'S', suffix: '' });
      expect((await next('lowering_id', ashore)).result.id).to.equal('S0493');

      // S0494 is another lowering's
      expect((await request('POST', '/lowerings', admin, lowering('S0493'))).statusCode).to.equal(201);
      expect((await next('lowering_id', ashore)).result.id).to.equal('S0495');

      // IDs typed by hand: one in the format moves it on, others don't
      expect((await request('POST', '/lowerings', admin, lowering('TEST-9999'))).statusCode).to.equal(201);
      expect((await next('lowering_id', ashore)).result.id).to.equal('S0495');
      const { insertedId } = (await request('POST', '/lowerings', admin, lowering('S0500'))).result;
      expect((await next('lowering_id', ashore)).result.id).to.equal('S0501');

      // Correcting an ID counts too, and a deleted one isn't reused
      expect((await request('PATCH', `/lowerings/${insertedId}`, admin, { lowering_id: 'S0510' })).statusCode).to.equal(204);
      expect((await request('DELETE', `/lowerings/${insertedId}`, admin)).statusCode).to.equal(204);
      expect((await next('lowering_id', ashore)).result.id).to.equal('S0511');
    });

    it('count lowerings per cruise when the sequence does', async () => {
      await db.collection(cruisesTable).insertOne({ cruise_id: 'NA124', cruise_hidden: false, start_ts: new Date('2026-02-01T00:00:00Z'), stop_ts: new Date('2026-02-20T00:00:00Z') });
      await patch('lowering_id', { sequence: 'cruise_dive' });
      expect((await next('lowering_id', inCruise)).result.id).to.equal('NA123-D01');
      await request('POST', '/lowerings', admin, lowering('NA123-D01'));
      expect((await next('lowering_id', inCruise)).result.id).to.equal('NA123-D02');
      expect((await next('lowering_id', '2026-02-10T00:00:00.000Z')).result.id).to.equal('NA124-D01');

      const res = await next('lowering_id', ashore);
      expect(res.statusCode).to.equal(400);
      expect(res.result.message).to.contain('no cruise covers');
    });

    it('suggest the next cruise ID, by its start date', async () => {
      await patch('cruise_id', { sequence: 'yearly' });
      expect((await next('cruise_id', '2026-05-01T00:00:00.000Z')).result.id).to.equal('NA2601');
      expect((await request('POST', '/cruises', admin, cruise('NA2601'))).statusCode).to.equal(201);
      expect((await next('cruise_id', '2027-05-01T00:00:00.000Z')).result.id).to.equal('NA2702');
      expect((await request('GET', '/id_conventions/cruise_id/next', logger)).statusCode).to.equal(403);
      expect((await next('sampler', ashore)).statusCode).to.equal(400);
    });

    it('never stop a record with another ID from being saved', async () => {
      await patch('cruise_id', { pattern: '^CS[0-9]{4}$' });
      expect((await request('POST', '/cruises', admin, cruise('anything'))).statusCode).to.equal(201);
    });
  });

  describe('event template options', () => {
    it('name a pattern that must exist, on text options only', async () => {
      await request('POST', '/id_conventions', admin, sampler);
      expect((await request('POST', '/event_templates', manager, template({ event_option_pattern: 'missing' }))).statusCode).to.equal(400);
      expect((await request('POST', '/event_templates', manager, template({ event_option_type: 'dropdown', event_option_pattern: 'sampler' }))).statusCode).to.equal(400);

      const res = await request('POST', '/event_templates', manager, template({ event_option_pattern: 'sampler' }));
      expect(res.statusCode).to.equal(201);
      const url = `/event_templates/${res.result.insertedId}`;
      expect((await request('GET', url, logger)).result.event_options[0].event_option_pattern).to.equal('sampler');

      const refused = await request('DELETE', '/id_conventions/sampler', admin);
      expect(refused.statusCode).to.equal(409);
      expect(refused.result.message).to.contain('Sample');

      expect((await request('PATCH', url, manager, { event_options: template({ event_option_pattern: '' }).event_options })).statusCode).to.equal(204);
      expect((await request('GET', url, logger)).result.event_options[0].event_option_pattern).to.be.undefined();
      expect((await request('DELETE', '/id_conventions/sampler', admin)).statusCode).to.equal(204);
    });
  });

  it('are all named in the vehicle demo by something that exists', () => {
    const conventions = require('../demo/demo_vehicle_id_conventions.json');
    const names = conventions.map(({ name }) => name);
    const sequences = DemoVehicleSequences.map(({ name }) => name);
    expect(conventions.every(({ sequence }) => !sequence || sequences.includes(sequence))).to.be.true();
    for (const [file, list] of [['FKt230303_S0492_eventTemplates', names], ['FKt230303_eventTemplates', require('../demo/demo_vessel_id_conventions.json').map(({ name }) => name)]]) {
      const used = require(`../demo/${file}.json`).flatMap((item) => item.event_options).map((option) => option.event_option_pattern).filter(Boolean);
      expect(used.length).to.be.above(0);
      expect(used.every((name) => list.includes(name))).to.be.true();
    }
  });

  it('hiding a cruise includes a lowering that ends with it', async () => {
    const { _id } = await db.collection(cruisesTable).findOne({ cruise_id: 'NA123' });
    await db.collection(loweringsTable).insertOne({ lowering_id: 'LAST', lowering_hidden: false, start_ts: new Date('2026-01-30T00:00:00Z'), stop_ts: new Date('2026-01-31T00:00:00Z') });
    expect((await request('PATCH', `/cruises/${_id}`, admin, { cruise_hidden: true })).statusCode).to.equal(204);
    expect((await db.collection(loweringsTable).findOne({ lowering_id: 'LAST' })).lowering_hidden).to.be.true();
  });
});
