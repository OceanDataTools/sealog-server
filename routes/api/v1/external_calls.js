const { spawn } = require('child_process');
const Boom = require('@hapi/boom');

const { canAccess } = require('../../../lib/access_control');

const {
  authorizationHeader,
  cruiseParam,
  loweringParam
} = require('../../../lib/validations');

const {
  loweringsTable,
  cruisesTable
} = require('../../../config/db_constants');

exports.plugin = {
  name: 'routes-api-external-calls',
  dependencies: ['hapi-mongodb', '@hapi/nes'],
  register: (server, options) => {

    const clients = options.clients;

    // Send a message to all connected clients, and forget those that are gone
    const sendToClients = (message) => {

      return Promise.all([...clients].map(async (client) => {

        try {
          await client.send(message);
        }
        catch {
          clients.delete(client);
        }
      }));
    };

    const execute_cmd = (request, h, command) => {

      if (!command) {
        return h.response({ message: 'No command specified.' }).code(409);
      }

      if (options.child) {
        return h.response({ message: 'A command is already running.' }).code(409);
      }

      // Start the new child process
      sendToClients(`Executing ${command}`);

      const args = command.split(' ');
      options.child = spawn(args[0], args.slice(1));

      // Stream the output back to all connected WebSocket clients
      const sendOutput = (data) => sendToClients(data.toString().replace(/\n+$/, ''));
      options.child.stdout.on('data', sendOutput);
      options.child.stderr.on('data', sendOutput);

      // The command couldn't be started, e.g. because it doesn't exist. Without this handler the
      // error ends the server. 'close' follows, as after a command that ran.
      options.child.on('error', (err) => {

        console.log('ERROR:', err);
        sendToClients(`Error: could not start ${args[0]} (${err.code})`);
      });

      // Handle child process exit
      options.child.on('close', async (code) => {

        options.child = null; // Reset child process

        const told = [...clients];
        await sendToClients(`Process exited with code: ${code}`);
        told.forEach((client) => {

          clients.delete(client);
          client.disconnect();
        });
      });

      return h.response({ message: 'Command is being executed.' }).code(202);
    };


    server.route({
      method: 'GET',
      path: '/external_calls/export_lowering/{id}',
      async handler(request, h) {

        const db = request.mongo.db;
        const ObjectID = request.mongo.ObjectID;

        try {
          const lowering = await db.collection(loweringsTable).findOne({ _id: new ObjectID(request.params.id) });

          if (!lowering) {
            return Boom.badRequest('No record lowering found for id: ' + request.params.id );
          }

          if (!canAccess(lowering, 'lowering', request)) {
            return Boom.unauthorized('User not authorized to execute this route');
          }

          const command = './venv/bin/python ./misc/sealog_data_export.py -v -L ' + lowering.lowering_id;
          return execute_cmd(request, h, command);
        }
        catch (err) {
          console.log(err);
          return Boom.serverUnavailable('database error');
        }

      },
      config: {
        auth: {
          strategy: 'jwt',
          scope: ['admin']
        },
        validate: {
          headers: authorizationHeader,
          params: loweringParam
        },
        response: {
          status: {}
        },
        description: 'Execute post lowering data export for a specific lowering',
        notes: '<p>Requires authorization via: <strong>JWT token</strong></p>\
          <p>Available to: <strong>admin</strong></p>',
        tags: ['external_calls','api']
      }
    });


    server.route({
      method: 'GET',
      path: '/external_calls/export_cruise/{id}',
      async handler(request, h) {

        const db = request.mongo.db;
        const ObjectID = request.mongo.ObjectID;

        try {
          const cruise = await db.collection(cruisesTable).findOne({ _id: new ObjectID(request.params.id) });

          if (!cruise) {
            return Boom.badRequest('No record cruise found for id: ' + request.params.id );
          }

          if (!canAccess(cruise, 'cruise', request)) {
            return Boom.unauthorized('User not authorized to execute this route');
          }

          const command = './venv/bin/python ./misc/sealog_data_export.py -v -C ' + cruise.cruise_id;
          return execute_cmd(request, h, command);
        }
        catch (err) {
          console.log(err);
          return Boom.serverUnavailable('database error');
        }

      },
      config: {
        auth: {
          strategy: 'jwt',
          scope: ['admin']
        },
        validate: {
          headers: authorizationHeader,
          params: cruiseParam
        },
        response: {
          status: {}
        },
        description: 'Execute post cruise data export for a specific cruise',
        notes: '<p>Requires authorization via: <strong>JWT token</strong></p>\
          <p>Available to: <strong>admin</strong></p>',
        tags: ['external_calls','api']
      }
    });
  }
};
