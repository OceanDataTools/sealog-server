const { ensureCollectionIndexes } = require('../lib/db_indexes');
const { addRecordConventions, idConventionsTable } = require('../lib/id_conventions');

// Missing from a server_settings.js made before it was added
const { idConventions } = require('../config/server_settings');

exports.plugin = {
  name: 'db_populate_id_conventions',
  dependencies: ['hapi-mongodb'],
  register: async (server, options) => {

    console.log('Checking ID Conventions Collection');
    try {
      await ensureCollectionIndexes(server.mongo.db, idConventionsTable);
      await addRecordConventions(server.mongo.db, idConventions);
    }
    catch (err) {
      console.error('CREATE ERROR:', err.code);
      throw (err);
    }
  }
};
