const { ensureCollectionIndexes } = require('../lib/db_indexes');
const { addRecordConventions, conventionsTable } = require('../lib/conventions');

// Missing from a server_settings.js made before it was added
const { conventions } = require('../config/server_settings');

exports.plugin = {
  name: 'db_populate_conventions',
  dependencies: ['hapi-mongodb'],
  register: async (server, options) => {

    console.log('Checking Conventions Collection');
    try {
      await ensureCollectionIndexes(server.mongo.db, conventionsTable);
      await addRecordConventions(server.mongo.db, conventions);
    }
    catch (err) {
      console.error('CREATE ERROR:', err.code);
      throw (err);
    }
  }
};
