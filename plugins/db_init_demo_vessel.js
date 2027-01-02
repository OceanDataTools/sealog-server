const {
  cruisesTable,
  eventAuxDataTable,
  eventsTable,
  eventTemplatesTable,
  usersTable
} = require('../config/db_constants');

const { filePreProcessor } = require('../lib/utils');
const { currentCruise } = require('../lib/demo');
const { ensureCollectionIndexes } = require('../lib/db_indexes');
const { idConventionsTable } = require('../lib/id_conventions');
const { sequenceCountersTable, sequencesTable } = require('../lib/sequences');
const { setVisibility } = require('../lib/vocabularies');
const DemoIdConventions = require('../demo/demo_vessel_id_conventions.json');
const DemoSequences = require('../demo/demo_sequences.json');
const DemoVocabularies = require('../demo/demo_vocabularies.json');

exports.plugin = {
  name: 'db_init_demo_vessel',
  dependencies: ['hapi-mongodb'],
  register: async (server, options) => {

    const db = server.mongo.db;

    console.log('~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~');
    console.log('Resetting database with demo datasets');
    console.log('~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~');

    console.log('Searching for Cruises Collection');
    let result = await db.listCollections({ name: cruisesTable }).toArray();

    if (result.length) {
      console.log('Cruises Collection exists... dropping it!');
      try {
        await db.dropCollection(cruisesTable);
      }
      catch (err) {
        console.error('DROP ERROR:', err.code);
        throw (err);
      }
    }

    console.log('Creating Cruises Collection');
    try {
      const collection = await db.createCollection(cruisesTable);
      const init_data = filePreProcessor('./demo/FKt230303_cruiseRecord.json', 'cruises');
      await collection.insertMany([...init_data, currentCruise()]);
    }
    catch (err) {
      console.error('CREATE ERROR:', err.code);
      throw (err);
    }


    console.log('Searching for Events Collection');
    result = await db.listCollections({ name: eventsTable }).toArray();

    if (result.length) {
      console.log('Events Collection exists... dropping it!');
      try {
        await db.dropCollection(eventsTable);
      }
      catch (err) {
        console.error('DROP ERROR:', err.code);
        throw (err);
      }
    }

    console.log('Creating Events Collection');
    try {
      const collection = await db.createCollection(eventsTable);

      const init_data = filePreProcessor('./demo/FKt230303_eventOnlyExport.json', 'events');
      await collection.insertMany(init_data);
      await ensureCollectionIndexes(db, eventsTable);
    }
    catch (err) {
      console.error('CREATE ERROR:', err.code);
      throw (err);
    }


    console.log('Searching for Event Aux Data Collection');
    result = await db.listCollections({ name: eventAuxDataTable }).toArray();

    if (result.length) {
      console.log('Event Aux Data Collection exists... dropping it!');
      try {
        await db.dropCollection(eventAuxDataTable);
      }
      catch (err) {
        console.error('DROP ERROR:', err.code);
        throw (err);
      }
    }

    console.log('Creating Event Aux Data Collection');
    try {
      const collection = await db.createCollection(eventAuxDataTable);

      const init_data = filePreProcessor('./demo/FKt230303_auxDataExport.json', 'event_aux_data');
      await collection.insertMany(init_data);
      await ensureCollectionIndexes(db, eventAuxDataTable);
    }
    catch (err) {
      console.error('CREATE ERROR:', err.code);
      throw (err);
    }


    console.log('Searching for Event Templates Collection');
    result = await db.listCollections({ name: eventTemplatesTable }).toArray();

    if (result.length) {
      console.log('Event Templates Collection exists... dropping it!');
      try {
        await db.dropCollection(eventTemplatesTable);
      }
      catch (err) {
        console.error('DROP ERROR:', err.code);
        throw (err);
      }
    }

    console.log('Creating Event Templates Collection');
    try {
      const collection = await db.createCollection(eventTemplatesTable);
      const init_data = filePreProcessor('./demo/FKt230303_eventTemplates.json', 'event_templates');
      await collection.insertMany(init_data);
    }
    catch (err) {
      console.error('CREATE ERROR:', err.code);
      throw (err);
    }


    // Emptied rather than dropped: the sequences routes built their indexes
    // when they registered
    console.log('Resetting ID Sequences');
    try {
      await db.collection(sequenceCountersTable).deleteMany({});
      await db.collection(sequencesTable).deleteMany({});
      await db.collection(sequencesTable).insertMany(DemoSequences.map((sequence) => ({ ...sequence })));
    }
    catch (err) {
      console.error('CREATE ERROR:', err.code);
      throw (err);
    }

    console.log('Resetting ID Conventions');
    try {
      await db.collection(idConventionsTable).deleteMany({});
      await db.collection(idConventionsTable).insertMany(DemoIdConventions.map((convention) => ({ ...convention })));
    }
    catch (err) {
      console.error('CREATE ERROR:', err.code);
      throw (err);
    }


    // Registered after db_vocabularies, so the seed bundle is already loaded
    console.log('Setting Vocabulary Term Visibility');
    try {
      for (const { collection, visibility } of DemoVocabularies) {
        await setVisibility(db, collection, visibility);
      }
    }
    catch (err) {
      console.error('UPDATE ERROR:', err.code);
      throw (err);
    }


    console.log('Searching for Users Collection');
    result = await db.listCollections({ name: usersTable }).toArray();

    if (result.length) {
      console.log('Users Collection exists... dropping it!');
      try {
        await db.dropCollection(usersTable);
      }
      catch (err) {
        console.error('DROP ERROR:', err.code);
        throw (err);
      }
    }

    console.log('Creating Users Collection');
    try {
      const collection = await db.createCollection(usersTable);
      const init_data = filePreProcessor('./demo/demo_users.json', 'users');
      await collection.insertMany(init_data);
    }
    catch (err) {
      console.error('CREATE ERROR:', err.code);
      throw (err);
    }
  }
};
