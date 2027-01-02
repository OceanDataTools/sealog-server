const Boom = require('@hapi/boom');

const {
  eventTemplatesTable
} = require('../../../config/db_constants');

const {
  authorizationHeader,
  databaseInsertResponse,
  eventTemplateParam,
  eventTemplateQuery,
  eventTemplateSuccessResponse,
  eventTemplateCreatePayload,
  eventTemplateUpdatePayload
} = require('../../../lib/validations');

const { expandTemplates, prepareOptions, prepareStaticValues } = require('../../../lib/template_vocab');
const { prepareOptionPatterns } = require('../../../lib/id_conventions');
const { prepareSequenceOptions } = require('../../../lib/sequences');

// Whether the template is one only admins may create, edit or delete. Admin-only
// templates are always system templates
const isAdminTemplate = (template) => !!(template.system_template || template.admin_only);

const isAdmin = (request) => request.auth.credentials.scope.includes('admin');

// Admin-only templates are for admins, and for power loggers to log events with
const canUseAdminOnly = (request) => isAdmin(request) || request.auth.credentials.scope.includes('read_admin_templates');

const _renameAndClearFields = (doc, admin = false) => {

  //rename id
  doc.id = doc._id;
  delete doc._id;
  if (!admin) {
    delete doc.disabled;
  }

  return doc;
};

exports.plugin = {
  name: 'routes-api-event_templates',
  dependencies: ['hapi-mongodb', '@hapi/nes'],
  register: (server, options) => {

    server.subscription('/ws/status/newEventTemplates');
    server.subscription('/ws/status/updateEventTemplates');
    server.subscription('/ws/status/deleteEventTemplates');

    server.route({
      method: 'GET',
      path: '/event_templates',
      async handler(request, h) {

        const db = request.mongo.db;

        const limit = (request.query.limit) ? request.query.limit : 0;
        const offset = (request.query.offset) ? request.query.offset : 0;
        const sort = (request.query.sort) ? { [request.query.sort]: 1 } : {};

        const query = (request.auth.credentials.scope.some((role) => ['admin', 'write_event_templates'].includes(role))) ? {} : { disabled: { $eq: false } };

        if (!canUseAdminOnly(request)) {
          query.admin_only = { $ne: true };
        }

        if (typeof request.query.system_template !== 'undefined') {
          query.system_template = request.query.system_template;
        }

        try {
          const results = await expandTemplates(db, await db.collection(eventTemplatesTable).find(query).sort(sort).skip(offset).limit(limit).toArray());

          if (results.length > 0) {
            results.forEach((result) => {

              return _renameAndClearFields(result, request.auth.credentials.scope.some((role) => ['admin', 'write_event_templates'].includes(role)));
            });

            return h.response(results).code(200);
          }

          return Boom.notFound('No records found');

        }
        catch (err) {
          console.log(err);
          return Boom.serverUnavailable('database error');
        }
      },
      config: {
        auth: {
          strategy: 'jwt',
          scope: ['admin', 'read_event_templates']
        },
        validate: {
          headers: authorizationHeader,
          query: eventTemplateQuery
        },
        response: {
          status: {
            200: eventTemplateSuccessResponse
          }
        },
        description: 'Return the event templates based on query parameters',
        notes: '<p>Requires authorization via: <strong>JWT token</strong></p>\
          <p>Available to: <strong>admin</strong>, <strong>event_manager</strong> or <strong>event_logger</strong></p>\
          <p>Options with an <strong>event_option_vocab</strong> get their <strong>event_option_values</strong> \
          from that vocabulary: the labels of its terms shown on this server (only the listed ones when it lists \
          <strong>terms</strong>), without deprecated terms. Their <strong>event_option_notations</strong> list \
          the vocabulary notation of each value, in the same order (for static text, of the default value).</p>',
        tags: ['event_templates','api']
      }
    });

    server.route({
      method: 'GET',
      path: '/event_templates/{id}',
      async handler(request, h) {

        const db = request.mongo.db;
        const ObjectID = request.mongo.ObjectID;

        const query = {};

        try {
          query._id = new ObjectID(request.params.id);
        }
        catch (err) {
          return Boom.badRequest('id must be a single String of 12 bytes or a string of 24 hex characters');
        }

        try {
          const result = await db.collection(eventTemplatesTable).findOne(query);

          if (!result) {
            return Boom.notFound('No record found for id: ' + request.params.id);
          }

          if (result.admin_only && !canUseAdminOnly(request)) {
            return Boom.notFound('template only available to admin users');
          }

          await expandTemplates(db, [result]);
          return h.response(_renameAndClearFields(result, request.auth.credentials.scope.some((role) => ['admin', 'write_event_templates'].includes(role)))).code(200);
        }
        catch (err) {
          console.log(err);
          return Boom.serverUnavailable('database error');
        }
      },
      config: {
        auth: {
          strategy: 'jwt',
          scope: ['admin', 'read_event_templates']
        },
        validate: {
          headers: authorizationHeader,
          params: eventTemplateParam
        },
        response: {
          status: {
            200: eventTemplateSuccessResponse
          }
        },
        description: 'Return the event template based on the event template id',
        notes: '<p>Requires authorization via: <strong>JWT token</strong></p>\
          <p>Available to: <strong>admin</strong>, <strong>event_manager</strong> or <strong>event_logger</strong></p>',
        tags: ['event_templates','api']
      }
    });

    server.route({
      method: 'POST',
      path: '/event_templates',
      async handler(request, h) {

        const db = request.mongo.db;
        const ObjectID = request.mongo.ObjectID;

        const event_template = request.payload;

        if (isAdminTemplate(event_template) && !isAdmin(request)) {
          return Boom.forbidden('Only admins can create system templates');
        }

        if (request.payload.id) {
          try {
            event_template._id = new ObjectID(request.payload.id);
            delete event_template.id;
          }
          catch (err) {
            console.log('invalid ObjectID');
            return Boom.badRequest('id must be a single String of 12 bytes or a string of 24 hex characters');
          }
        }

        if (!event_template.event_options) {
          event_template.event_options = [];
        }

        try {
          const error = await prepareOptions(db, event_template.event_options) || await prepareSequenceOptions(db, event_template.event_options) ||
            await prepareStaticValues(db, event_template.event_options) || await prepareOptionPatterns(db, event_template.event_options);
          if (error) {
            return Boom.badRequest(error);
          }
        }
        catch (err) {
          console.log(err);
          return Boom.serverUnavailable('database error');
        }

        if (typeof event_template.event_free_text_required === 'undefined') {
          event_template.event_free_text_required = false;
        }

        if (!event_template.template_categories) {
          event_template.template_categories = [];
        }

        if (typeof event_template.disabled === 'undefined') {
          event_template.disabled = false;
        }

        if (typeof event_template.admin_only === 'undefined') {
          event_template.admin_only = false;
        }

        try {
          const result = await db.collection(eventTemplatesTable).insertOne(event_template);

          event_template._id = result.insertedId;
          await expandTemplates(db, [event_template]);
          _renameAndClearFields(event_template);
          server.publish('/ws/status/newEventTemplates', event_template);

          return h.response(result).code(201);

        }
        catch (err) {
          console.log(err);
          return Boom.serverUnavailable('database error');
        }
      },
      config: {
        auth: {
          strategy: 'jwt',
          scope: ['admin', 'write_event_templates']
        },
        validate: {
          headers: authorizationHeader,
          payload: eventTemplateCreatePayload,
          failAction: (request, h, err) => {

            throw Boom.badRequest(err.message);
          }
        },
        response: {
          status: {
            201: databaseInsertResponse
          }
        },

        description: 'Create a new event template',
        notes: '<p>Requires authorization via: <strong>JWT token</strong></p>\
          <p>Available to: <strong>admin</strong>, <strong>event_manager</strong> or <strong>event_logger</strong></p>\
          <p>A dropdown, radio buttons, checkboxes or static text option can take its values from a vocabulary: \
          <strong>event_option_vocab: { collection: \'L22\', terms: [\'TOOL0058\', ...] }</strong>. \
          Leave out <strong>terms</strong> for every term shown on this server; static text lists exactly one term. \
          The values are filled in when templates are returned; any sent for such an option are ignored.</p>\
          <p>A <strong>text</strong> option can name an ID convention in <strong>event_option_pattern</strong>: \
          clients warn about a value that doesn\'t match its pattern.</p>\
          <p>A <strong>sequence</strong> option takes an ID from a sequence (<strong>event_option_sequence</strong>: \
          its name), filled in when events are saved. With <strong>event_option_sequence_new_when</strong> \
          (conditions, all of which must match: <strong>{ event_option_name, event_option_values }</strong>), it takes \
          a new ID only when the event meets them, and otherwise reuses the current one. With \
          <strong>event_option_sequences</strong> (<strong>[{ sequence, when: [conditions] }]</strong>), it takes its ID \
          from the first sequence whose conditions the event meets, else from <strong>event_option_sequence</strong> \
          (optional then); when none applies, the event gets no ID for it.</p>\
          <p>A <strong>static text</strong> option can pick its value by condition: <strong>event_option_static_values</strong> \
          (<strong>[{ value, when: [conditions] }]</strong>, or <strong>{ term, when }</strong> with a vocabulary) is checked \
          in order, and clients show the first whose conditions the event meets, else the option\'s own value or term \
          (optional then). Reads fill in each term\'s <strong>value</strong> and <strong>notation</strong>.</p>\
          <p>A text option\'s default and a static text option\'s values can hold placeholders, filled in when \
          events are saved: <strong>{seq:name}</strong> (the event\'s own ID on that sequence, else its current ID), \
          <strong>{cruise_id}</strong>, <strong>{lowering_id}</strong> and the event\'s date as <strong>{yyyy} {yy} {mm} \
          {dd} {doy}</strong> (UTC). An option with a placeholder that has no value is left out of the event.</p>',
        tags: ['event_templates','api']
      }
    });

    server.route({
      method: 'PATCH',
      path: '/event_templates/{id}',
      async handler(request, h) {

        const db = request.mongo.db;
        const ObjectID = request.mongo.ObjectID;

        const query = {};

        try {
          query._id = new ObjectID(request.params.id);
        }
        catch (err) {
          return Boom.badRequest('id must be a single String of 12 bytes or a string of 24 hex characters');
        }

        if (request.payload.event_options) {
          try {
            const error = await prepareOptions(db, request.payload.event_options) || await prepareSequenceOptions(db, request.payload.event_options) ||
              await prepareStaticValues(db, request.payload.event_options) || await prepareOptionPatterns(db, request.payload.event_options);
            if (error) {
              return Boom.badRequest(error);
            }
          }
          catch (err) {
            console.log(err);
            return Boom.serverUnavailable('database error');
          }
        }

        let event_template = {};
        try {
          const result = await db.collection(eventTemplatesTable).findOne(query);

          if (!result) {
            return Boom.badRequest('No record found for id: ' + request.params.id );
          }

          if ((isAdminTemplate(result) || isAdminTemplate(request.payload)) && !isAdmin(request)) {
            return Boom.forbidden('Only admins can edit system templates');
          }

          event_template = { ...result, ...request.payload };
        }
        catch (err) {
          console.log(err);
          return Boom.serverUnavailable('database error');
        }

        if (!event_template.system_template) {
          event_template.admin_only = false;
        }

        try {
          const result = await db.collection(eventTemplatesTable).findOneAndUpdate(query, { $set: event_template },{ returnDocument: 'after' });
          await expandTemplates(db, [result]);
          server.publish('/ws/status/updateEventTemplates', _renameAndClearFields(result));

          return h.response().code(204);
        }
        catch (err) {
          console.log(err);
          return Boom.serverUnavailable('database error');
        }
      },
      config: {
        auth: {
          strategy: 'jwt',
          scope: ['admin', 'write_event_templates']
        },
        validate: {
          headers: authorizationHeader,
          params: eventTemplateParam,
          payload: eventTemplateUpdatePayload,
          failAction: (request, h, err) => {

            throw Boom.badRequest(err.message);
          }
        },
        response: {
          status: {}
        },
        description: 'Update an event template record',
        notes: '<p>Requires authorization via: <strong>JWT token</strong></p>\
          <p>Available to: <strong>admin</strong>, <strong>event_manager</strong> or <strong>event_logger</strong></p>',
        tags: ['event_templates','api']
      }
    });

    server.route({
      method: 'DELETE',
      path: '/event_templates/{id}',
      async handler(request, h) {

        const db = request.mongo.db;
        const ObjectID = request.mongo.ObjectID;

        const query = {};

        try {
          query._id = new ObjectID(request.params.id);
        }
        catch (err) {
          return Boom.badRequest('id must be a single String of 12 bytes or a string of 24 hex characters');
        }

        try {
          const result = await db.collection(eventTemplatesTable).findOne(query);
          if (!result) {
            return Boom.notFound('No record found for id: ' + request.params.id );
          }

          if (isAdminTemplate(result) && !isAdmin(request)) {
            return Boom.unauthorized('user does not have permission to delete system templates');
          }
        }
        catch (err) {
          console.log(err);
          return Boom.serverUnavailable('database error');
        }

        try {
          const result = await db.collection(eventTemplatesTable).findOneAndDelete(query);
          server.publish('/ws/status/deleteEventTemplates', _renameAndClearFields(result));

          return h.response().code(204);
        }
        catch (err) {
          console.log(err);
          return Boom.serverUnavailable('database error');
        }
      },
      config: {
        auth: {
          strategy: 'jwt',
          scope: ['admin', 'write_event_templates']
        },
        validate: {
          headers: authorizationHeader,
          params: eventTemplateParam
        },
        response: {
          status: {}
        },
        description: 'Delete an event templates record',
        notes: '<p>Requires authorization via: <strong>JWT token</strong></p>\
          <p>Available to: <strong>admin</strong>, <strong>event_manager</strong> or <strong>event_logger</strong></p>',
        tags: ['event_templates','api']
      }
    });
  }
};

