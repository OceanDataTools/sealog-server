const Boom = require('@hapi/boom');

const {
  authorizationHeader,
  conventionCreatePayload,
  conventionImportPayload,
  conventionParam,
  conventionResponse,
  conventionsResponse,
  conventionUpdatePayload,
  sequenceImportResponse,
  sequenceNextQuery,
  sequenceNextResponse
} = require('../../../lib/validations');

const { ensureCollectionIndexes } = require('../../../lib/db_indexes');
const { sequenceErrorResponse } = require('../../../lib/utils');
const { previewRecordId } = require('../../../lib/sequences');

const {
  EMPTY_CONVENTION,
  RECORD_CONVENTIONS,
  conventionError,
  findConvention,
  conventionsTable,
  recordSequence,
  templatesUsingPattern
} = require('../../../lib/conventions');

// Names the routes below use as path segments
const RESERVED_NAMES = ['export', 'import'];

const notFound = (name) => Boom.notFound(`No convention named ${name}`);

const UPDATES = '/ws/status/updateConventions';

exports.plugin = {
  name: 'routes-api-conventions',
  dependencies: ['hapi-mongodb', '@hapi/nes'],
  register: async (server, options) => {

    await ensureCollectionIndexes(server.mongo.db, conventionsTable);

    server.subscription(UPDATES);

    const listConventions = async (request) => {

      try {
        return await request.mongo.db.collection(conventionsTable).find({}, { projection: { _id: 0 } }).sort({ name: 1 }).toArray();
      }
      catch (err) {
        return sequenceErrorResponse(err);
      }
    };

    server.route({
      method: 'GET',
      path: '/conventions',
      handler: listConventions,
      config: {
        auth: {
          strategy: 'jwt'
        },
        validate: {
          headers: authorizationHeader
        },
        response: {
          status: {
            200: conventionsResponse
          }
        },
        description: 'Return the conventions',
        notes: '<p>Requires authorization via: <strong>JWT token</strong></p>\
          <p>Available to: <strong>all users</strong></p>',
        tags: ['conventions','api']
      }
    });

    server.route({
      method: 'GET',
      path: '/conventions/export',
      handler: listConventions,
      config: {
        auth: {
          strategy: 'jwt',
          scope: ['admin']
        },
        validate: {
          headers: authorizationHeader
        },
        response: {
          status: {
            200: conventionsResponse
          }
        },
        description: 'Export the conventions',
        notes: '<p>Requires authorization via: <strong>JWT token</strong></p>\
          <p>Available to: <strong>admin</strong></p>',
        tags: ['conventions','api']
      }
    });

    server.route({
      method: 'POST',
      path: '/conventions/import',
      async handler(request) {

        const db = request.mongo.db;
        const report = { created: [], updated: [] };

        try {
          // Checked for all before any is saved
          for (const convention of request.payload) {
            const error = RESERVED_NAMES.includes(convention.name) ? `${convention.name} is reserved; choose another name` : await conventionError(db, convention);
            if (error) {
              return Boom.badRequest(`${convention.name}: ${error}`);
            }
          }

          for (const { name, ...fields } of request.payload) {
            const result = await db.collection(conventionsTable).updateOne({ name }, { $set: fields }, { upsert: true });
            (result.upsertedCount ? report.created : report.updated).push(name);
            server.publish(UPDATES, { name });
          }
        }
        catch (err) {
          return sequenceErrorResponse(err);
        }

        return report;
      },
      config: {
        auth: {
          strategy: 'jwt',
          scope: ['admin']
        },
        validate: {
          headers: authorizationHeader,
          payload: conventionImportPayload
        },
        response: {
          status: {
            200: sequenceImportResponse
          }
        },
        description: 'Import conventions',
        notes: '<p>Requires authorization via: <strong>JWT token</strong></p>\
          <p>Available to: <strong>admin</strong></p>\
          <p>Creates each convention, or replaces the one with the same name. A sequence one names must exist.</p>',
        tags: ['conventions','api']
      }
    });

    server.route({
      method: 'GET',
      path: '/conventions/{name}',
      async handler(request) {

        try {
          return await findConvention(request.mongo.db, request.params.name) || notFound(request.params.name);
        }
        catch (err) {
          return sequenceErrorResponse(err);
        }
      },
      config: {
        auth: {
          strategy: 'jwt'
        },
        validate: {
          headers: authorizationHeader,
          params: conventionParam
        },
        response: {
          status: {
            200: conventionResponse
          }
        },
        description: 'Return a convention',
        notes: '<p>Requires authorization via: <strong>JWT token</strong></p>\
          <p>Available to: <strong>all users</strong></p>',
        tags: ['conventions','api']
      }
    });

    server.route({
      method: 'POST',
      path: '/conventions',
      async handler(request, h) {

        const { name } = request.payload;
        if (RESERVED_NAMES.includes(name)) {
          return Boom.badRequest(`${name} is reserved; choose another name`);
        }

        try {
          const error = await conventionError(request.mongo.db, request.payload);
          if (error) {
            return Boom.badRequest(error);
          }

          await request.mongo.db.collection(conventionsTable).insertOne({ ...request.payload });
        }
        catch (err) {
          return err.code === 11000 ? Boom.conflict(`A convention named ${name} already exists`) : sequenceErrorResponse(err);
        }

        server.publish(UPDATES, { name });
        return h.response(request.payload).code(201);
      },
      config: {
        auth: {
          strategy: 'jwt',
          scope: ['admin']
        },
        validate: {
          headers: authorizationHeader,
          payload: conventionCreatePayload
        },
        response: {
          status: {
            201: conventionResponse
          }
        },
        description: 'Create a convention',
        notes: '<p>Requires authorization via: <strong>JWT token</strong></p>\
          <p>Available to: <strong>admin</strong></p>\
          <p>Clients warn about a value that doesn\'t match <strong>pattern</strong> (a regular expression, without \
          slashes), showing <strong>hint</strong> and <strong>example</strong>. It can still be saved. Text options of \
          event templates name the convention in <strong>event_option_pattern</strong>.</p>',
        tags: ['conventions','api']
      }
    });

    server.route({
      method: 'PATCH',
      path: '/conventions/{name}',
      async handler(request, h) {

        const db = request.mongo.db;
        const { name } = request.params;

        try {
          const convention = await findConvention(db, name);
          if (!convention) {
            return notFound(name);
          }

          const error = await conventionError(db, { ...EMPTY_CONVENTION, ...convention, ...request.payload });
          if (error) {
            return Boom.badRequest(error);
          }

          await db.collection(conventionsTable).updateOne({ name }, { $set: request.payload });
        }
        catch (err) {
          return sequenceErrorResponse(err);
        }

        server.publish(UPDATES, { name });
        return h.response().code(204);
      },
      config: {
        auth: {
          strategy: 'jwt',
          scope: ['admin']
        },
        validate: {
          headers: authorizationHeader,
          params: conventionParam,
          payload: conventionUpdatePayload
        },
        response: {
          status: {}
        },
        description: 'Update a convention',
        notes: '<p>Requires authorization via: <strong>JWT token</strong></p>\
          <p>Available to: <strong>admin</strong></p>\
          <p><strong>cruise_id</strong> and <strong>lowering_id</strong> can name a <strong>sequence</strong> to \
          suggest the IDs of new cruises and lowerings from, instead of having a pattern. A cruise\'s sequence must be \
          global, without {cruise_id} or {lowering_id} in its format. A lowering\'s can be global or per cruise, \
          without {lowering_id}.</p>',
        tags: ['conventions','api']
      }
    });

    server.route({
      method: 'DELETE',
      path: '/conventions/{name}',
      async handler(request, h) {

        const db = request.mongo.db;
        const { name } = request.params;

        if (RECORD_CONVENTIONS[name]) {
          return Boom.badRequest(`${name} can't be deleted; clear its pattern or sequence instead`);
        }

        try {
          const templates = await templatesUsingPattern(db, name);
          if (templates.length) {
            const names = [...new Set(templates.map((template) => template.event_name))].join(', ');
            return Boom.conflict(`${name} is used by event templates: ${names}. Change their options first`);
          }

          const result = await db.collection(conventionsTable).deleteOne({ name });
          if (!result.deletedCount) {
            return notFound(name);
          }
        }
        catch (err) {
          return sequenceErrorResponse(err);
        }

        server.publish(UPDATES, { name, deleted: true });
        return h.response().code(204);
      },
      config: {
        auth: {
          strategy: 'jwt',
          scope: ['admin']
        },
        validate: {
          headers: authorizationHeader,
          params: conventionParam
        },
        response: {
          status: {}
        },
        description: 'Delete a convention',
        notes: '<p>Requires authorization via: <strong>JWT token</strong></p>\
          <p>Available to: <strong>admin</strong></p>\
          <p>Refused (409) while event templates use it. <strong>cruise_id</strong> and <strong>lowering_id</strong> \
          can\'t be deleted.</p>',
        tags: ['conventions','api']
      }
    });

    server.route({
      method: 'GET',
      path: '/conventions/{name}/next',
      async handler(request) {

        const db = request.mongo.db;
        const { name } = request.params;
        const kind = RECORD_CONVENTIONS[name];
        if (!kind) {
          return Boom.badRequest(`Only ${Object.keys(RECORD_CONVENTIONS).join(' and ')} can take IDs from a sequence`);
        }

        try {
          const sequence = await recordSequence(db, kind);
          return sequence ? await previewRecordId(db, sequence, kind, request.query.ts || new Date()) : Boom.notFound(`${name} has no sequence`);
        }
        catch (err) {
          return sequenceErrorResponse(err);
        }
      },
      config: {
        auth: {
          strategy: 'jwt',
          scope: ['admin']
        },
        validate: {
          headers: authorizationHeader,
          params: conventionParam,
          query: sequenceNextQuery
        },
        response: {
          status: {
            200: sequenceNextResponse
          }
        },
        description: 'Suggest the ID of a new cruise or lowering',
        notes: '<p>Requires authorization via: <strong>JWT token</strong></p>\
          <p>Available to: <strong>admin</strong></p>\
          <p>The next ID from the sequence of <strong>cruise_id</strong> or <strong>lowering_id</strong> for a record \
          starting at <strong>ts</strong> (default now), skipping IDs already in use. The number is taken when a record \
          with an ID in the sequence\'s format is saved. 404 without a sequence; 400 when it needs a cruise and none \
          covers ts.</p>',
        tags: ['conventions','api']
      }
    });
  }
};
