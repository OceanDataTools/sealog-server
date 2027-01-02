const Boom = require('@hapi/boom');
const Joi = require('joi');
const Fs = require('fs');
const Path = require('path');
const Tmp = require('tmp');

const {
  imagePath,
  cruisePath,
  loweringPath
} = require('../config/server_settings');

const {
  authorizationHeader
} = require('../lib/validations');

const { pathInside, uploadFolder } = require('../lib/utils');

const { canEdit, isAdmin } = require('../lib/access_control');

const { cruisesTable, loweringsTable } = require('../config/db_constants');

const IMAGE_ROUTE = '/files/images';
const CRUISE_ROUTE = '/files/cruises';
const LOWERING_ROUTE = '/files/lowerings';

// The path a request may change, or a 400 when the request names one it may not
const checkPath = (path) => {

  if (!path) {
    throw Boom.badRequest('Invalid file path');
  }

  return path;
};

const handleFileUpload = (path, file, prefix = '') => {

  return new Promise((resolve, reject) => {

    // Only the name, as clients can send a path
    const filename = prefix + Path.basename(file.hapi.filename);
    const data = file._data;

    Fs.writeFile(path + '/' + filename, data, (err) => {

      if (err) {
        reject(err);
      }

      resolve({ message: 'Upload successfully!' });
    });
  });
};

const handleFolderDelete = (path) => {

  if (Fs.existsSync(path)) {
    Fs.readdirSync(path).forEach((file) => {

      const curPath = path + '/' + file;
      if (Fs.lstatSync(curPath).isDirectory()) { // recurse
        handleFolderDelete(curPath);
      }
      else { // delete file
        Fs.unlinkSync(curPath);
      }
    });
    Fs.rmdirSync(path);
  }
};

const handleFileDelete = (filePath) => {

  if (Fs.existsSync(filePath) && Fs.lstatSync(filePath).isFile()) {
    Fs.unlinkSync(filePath);
  }
};

// Refuse changes to the files of a cruise or lowering the user may not edit. The
// record's ID is the route's id parameter, or the file's folder.
const checkCanEdit = async (type, request, h) => {

  if (isAdmin(request)) {
    return h.continue;
  }

  const db = request.mongo.db;
  const ObjectID = request.mongo.ObjectID;
  const id = request.params.id || Path.normalize(request.params.file || '').split(Path.sep)[0];

  let record = null;

  if (ObjectID.isValid(id)) {
    record = await db.collection(type === 'cruise' ? cruisesTable : loweringsTable).findOne({ _id: new ObjectID(id) });
  }

  if (!record || !await canEdit(db, record, type, request)) {
    throw Boom.forbidden(`Only admins can change the files of this ${type}`);
  }

  return h.continue;
};

const checkCruiseFiles = (request, h) => checkCanEdit('cruise', request, h);
const checkLoweringFiles = (request, h) => checkCanEdit('lowering', request, h);

const fileParam = Joi.object({
  param: Joi.string().required()
}).label('fileParam');

const filePayload = Joi.object({
  file: Joi.any().meta({ swaggerType: 'file' }).allow('').optional()
}).label('filePayload');

const filepondFileParam = Joi.object({
  id: Joi.string().hex().length(24).optional()
}).label('filepondFileParam');

const filepondFilePayload = Joi.object({
  filepond: Joi.any().meta({ swaggerType: 'file' }).allow('').optional()
}).label('filepondFilePayload');

exports.plugin = {
  name: 'routes-default',
  dependencies: ['hapi-mongodb', '@hapi/inert'],
  register: (server, options) => {

    server.route({
      method: 'GET',
      path: '/',
      handler(request, h) {

        return h.response({ result: 'Welcome to sealog-server!' }).code(200);
      },
      config: {
        description: 'This is default route for the API.',
        notes: '<div class="panel panel-default">\
          <div class="panel-heading"><strong>Status Code: 200</strong> - request successful</div>\
          <div class="panel-body">Returns simple message</div>\
        </div>',
        response: {
          status: {
            200: Joi.object({
              result: 'Welcome to sealog-server!'
            })
          }
        },
        tags: ['misc','api']
      }
    });

    server.route({
      method: 'GET',
      path: '/restricted',
      handler(request, h) {

        return h.response({ message: 'Ok, You are authorized.' }).code(200);
      },
      config: {
        auth: {
          strategy: 'jwt'
        },
        validate: {
          headers: authorizationHeader
        },
        description: 'This is a default route used for testing the jwt authentication.',
        notes: '<div class="panel panel-default">\
          <div class="panel-heading"><strong>Status Code: 200</strong> - request successful</div>\
          <div class="panel-body">Returns JSON object for user record</div>\
        </div>\
        <div class="panel panel-default">\
          <div class="panel-heading"><strong>Status Code: 401</strong> - authentication failed</div>\
          <div class="panel-body">Returns JSON object explaining error</div>\
        </div>',
        response: {
          status: {}
        },
        tags: ['misc','api']
      }
    });

    server.route({
      method: 'GET',
      path: CRUISE_ROUTE + '/{param*}',
      handler: {
        directory: {
          path: cruisePath
        }
      },
      config: {
        auth: {
          strategy: 'jwt',
          scope: ['admin', 'read_cruises']
        },
        validate: {
          headers: authorizationHeader,
          params: fileParam
        },
        description: 'This route is used for serving files associated with cruises.',
        tags: ['cruises','api','files']
      }
    });

    server.route({
      method: 'DELETE',
      path: CRUISE_ROUTE + '/filepond/revert',
      async handler(request, h) {

        await handleFolderDelete(checkPath(uploadFolder(request.payload)));
        return h.response().code(204);
      },
      config: {
        auth: {
          strategy: 'jwt',
          scope: ['admin', 'write_cruises']
        },
        validate: {
          headers: authorizationHeader
        },
        description: 'This route is used for deleting files managed with filepond not yet fully associated with a cruise.',
        tags: ['cruises','api','filepond']
      }
    });

    server.route({
      method: 'DELETE',
      path: CRUISE_ROUTE + '/{file*}',
      async handler(request, h) {

        const filePath = checkPath(pathInside(cruisePath, request.params.file));
        await handleFileDelete(filePath);
        return h.response().code(204);
      },
      config: {
        pre: [checkCruiseFiles],
        auth: {
          strategy: 'jwt',
          scope: ['admin', 'write_cruises']
        },
        validate: {
          headers: authorizationHeader
        },
        description: 'This route is used for deleting files associated with cruises.',
        tags: ['cruises','api','files']
      }
    });

    server.route({
      method: 'POST',
      path: CRUISE_ROUTE + '/filepond/process/{id}',
      async handler(request, h) {

        const { payload } = request;
        let tmpobj = null;
        tmpobj = Tmp.dirSync({ mode: '0750', prefix: request.params.id + '_' });

        try {
          await handleFileUpload(tmpobj.name, payload.filepond[1]);
          return h.response(Path.basename(tmpobj.name)).code(201);
        }
        catch (err) {
          return Boom.serverUnavailable('Upload Error', err);
        }
      },
      config: {
        pre: [checkCruiseFiles],
        auth: {
          strategy: 'jwt',
          scope: ['admin', 'write_cruises']
        },
        payload: {
          maxBytes: 1024 * 1024 * 20, // 20Mb
          output: 'stream',
          parse: true,
          multipart: true,
          allow: 'multipart/form-data' // important
        },
        validate: {
          headers: authorizationHeader,
          params: filepondFileParam,
          payload: filepondFilePayload,
          failAction: (request, h, err) => {

            throw Boom.badRequest(err.message);
          }
        },
        description: 'Upload cruise file via filepond',
        notes: '<p>Requires authorization via: <strong>JWT token</strong></p>\
          <p>Available to: <strong>cruise_managers</strong></p>',
        tags: ['cruises','api', 'filepond']
      }
    });

    server.route({
      method: 'POST',
      path: CRUISE_ROUTE + '/{id}',
      async handler(request, h) {

        const { payload } = request;
        const upload = await handleFileUpload(cruisePath + '/' + request.params.id, payload.file);
        return h.response({ message: upload.message }).code(201);
      },
      config: {
        pre: [checkCruiseFiles],
        auth: {
          strategy: 'jwt',
          scope: ['admin', 'write_cruises']
        },
        payload: {
          maxBytes: 1024 * 1024 * 20, // 20Mb
          output: 'stream',
          multipart: true,
          allow: 'multipart/form-data' // important
        },
        validate: {
          headers: authorizationHeader,
          params: fileParam,
          payload: filePayload
        },
        description: 'Upload cruise file',
        notes: '<p>Requires authorization via: <strong>JWT token</strong></p>\
          <p>Available to: <strong>cruise_managers</strong></p>',
        tags: ['cruises','api', 'files']
      }
    });

    server.route({
      method: 'GET',
      path: LOWERING_ROUTE + '/{param*}',
      handler: {
        directory: {
          path: loweringPath
        }
      },
      config: {
        auth: {
          strategy: 'jwt',
          scope: ['admin', 'read_lowerings']
        },
        validate: {
          headers: authorizationHeader,
          params: fileParam
        },
        description: 'This route is used for serving files associated with lowerings.',
        tags: ['lowerings','api','files']
      }
    });

    server.route({
      method: 'DELETE',
      path: LOWERING_ROUTE + '/filepond/revert',
      async handler(request, h) {

        await handleFolderDelete(checkPath(uploadFolder(request.payload)));
        return h.response().code(204);
      },
      config: {
        auth: {
          strategy: 'jwt',
          scope: ['admin', 'write_lowerings']
        },
        validate: {
          headers: authorizationHeader
        },
        description: 'This route is used for deleting files managed with filepond not yet fully associated with a lowering.',
        tags: ['lowerings','api','filepond']
      }
    });

    server.route({
      method: 'DELETE',
      path: LOWERING_ROUTE + '/{file*}',
      async handler(request, h) {

        const filePath = checkPath(pathInside(loweringPath, request.params.file));
        await handleFileDelete(filePath);
        return h.response().code(204);
      },
      config: {
        pre: [checkLoweringFiles],
        auth: {
          strategy: 'jwt',
          scope: ['admin', 'write_lowerings']
        },
        validate: {
          headers: authorizationHeader
        },
        description: 'This route is used for deleting files associated with lowerings.',
        tags: ['lowerings','api','files']
      }
    });

    server.route({
      method: 'POST',
      path: LOWERING_ROUTE + '/filepond/process/{id}',
      async handler(request, h) {

        const { payload } = request;
        let tmpobj = null;
        tmpobj = Tmp.dirSync({ mode: '0750', prefix: request.params.id + '_' });

        try {
          await handleFileUpload(tmpobj.name, payload.filepond[1]);
          return h.response(Path.basename(tmpobj.name)).code(201);
        }
        catch (err) {
          return Boom.serverUnavailable('Upload Error', err);
        }
      },
      config: {
        pre: [checkLoweringFiles],
        auth: {
          strategy: 'jwt',
          scope: ['admin', 'write_lowerings']
        },
        payload: {
          maxBytes: 1024 * 1024 * 20, // 20Mb
          output: 'stream',
          parse: true,
          multipart: true,
          allow: 'multipart/form-data' // important
        },
        validate: {
          headers: authorizationHeader,
          params: filepondFileParam,
          payload: filepondFilePayload,
          failAction: (request, h, err) => {

            throw Boom.badRequest(err.message);
          }
        },
        description: 'Upload lowering file via filepond',
        notes: '<p>Requires authorization via: <strong>JWT token</strong></p>\
          <p>Available to: <strong>cruise_managers</strong></p>',
        tags: ['lowerings','api', 'filepond']
      }
    });

    server.route({
      method: 'POST',
      path: LOWERING_ROUTE + '/{id}',
      async handler(request, h) {

        const { payload } = request;
        const upload = await handleFileUpload(loweringPath + '/' + request.params.id, payload.file);
        return h.response({ message: upload.message }).code(201);
      },
      config: {
        pre: [checkLoweringFiles],
        auth: {
          strategy: 'jwt',
          scope: ['admin', 'write_lowerings']
        },
        payload: {
          maxBytes: 1024 * 1024 * 20, // 20Mb
          output: 'stream',
          multipart: true,
          allow: 'multipart/form-data' // important
        },
        validate: {
          headers: authorizationHeader,
          params: fileParam,
          payload: filePayload
        },
        description: 'Upload lowering file',
        notes: '<p>Requires authorization via: <strong>JWT token</strong></p>\
          <p>Available to: <strong>cruise_managers</strong></p>',
        tags: ['lowerings','api', 'files']
      }
    });

    server.route({
      method: 'GET',
      path: IMAGE_ROUTE + '/{param*}',
      handler: {
        directory: {
          path: imagePath
        }
      },
      config: {
        // auth: {
        //   strategy: 'jwt',
        //   scope: ['admin', 'read_events']
        // },
        validate: {
          // headers: authorizationHeader,
          params: fileParam
        },
        description: 'This route is used for serving image files.',
        tags: ['api','image_files']
      }
    });

    server.route({
      method: 'DELETE',
      path: IMAGE_ROUTE + '/filepond/revert',
      async handler(request, h) {

        await handleFileDelete(checkPath(pathInside(imagePath, request.payload)));
        return h.response().code(204);
      },
      config: {
        auth: {
          strategy: 'jwt',
          scope: ['admin', 'write_events']
        },
        validate: {
          headers: authorizationHeader
        },
        description: 'This route is used for deleting image files managed with filepond not yet fully associated with a event.',
        tags: ['images','api','filepond']
      }
    });

    server.route({
      method: 'DELETE',
      path: IMAGE_ROUTE + '/{file*}',
      async handler(request, h) {

        const filePath = checkPath(pathInside(imagePath, request.params.file));
        await handleFileDelete(filePath);
        return h.response().code(204);
      },
      config: {
        auth: {
          strategy: 'jwt',
          scope: ['admin', 'write_events']
        },
        validate: {
          headers: authorizationHeader
        },
        description: 'This route is used for deleting image files associated with events.',
        tags: ['images','api','files']
      }
    });

    server.route({
      method: 'POST',
      path: IMAGE_ROUTE + '/filepond/process/{id}',
      async handler(request, h) {

        const { payload } = request;

        try {
          const prefix = request.params.id + '_';
          await handleFileUpload(imagePath, payload.filepond[1], prefix);
          return h.response(prefix + Path.basename(payload.filepond[1].hapi.filename)).code(201);
        }
        catch (err) {
          return Boom.serverUnavailable('Upload Error', err);
        }
      },
      config: {
        auth: {
          strategy: 'jwt',
          scope: ['admin', 'write_events']
        },
        payload: {
          maxBytes: 1024 * 1024 * 256, // 256Mb
          output: 'stream',
          parse: true,
          multipart: true,
          allow: 'multipart/form-data' // important
        },
        validate: {
          headers: authorizationHeader,
          params: filepondFileParam,
          payload: filepondFilePayload,
          failAction: (request, h, err) => {

            throw Boom.badRequest(err.message);
          }
        },
        description: 'Upload image file for event via filepond',
        notes: '<p>Requires authorization via: <strong>JWT token</strong></p>\
          <p>Available to: <strong>cruise_managers</strong></p>',
        tags: ['images','api', 'filepond']
      }
    });

    server.route({
      method: 'POST',
      path: IMAGE_ROUTE + '/{id}',
      async handler(request, h) {

        const { payload } = request;
        // const upload = await handleFileUpload(imagePath + '/' + request.params.id, payload.file);
        const upload = await handleFileUpload(imagePath, payload.file);
        return h.response({ message: upload.message }).code(201);
      },
      config: {
        auth: {
          strategy: 'jwt',
          scope: ['admin', 'write_events']
        },
        payload: {
          maxBytes: 1024 * 1024 * 20, // 20Mb
          output: 'stream',
          multipart: true,
          allow: 'multipart/form-data' // important
        },
        validate: {
          headers: authorizationHeader,
          params: fileParam,
          payload: filePayload
        },
        description: 'Upload image file',
        notes: '<p>Requires authorization via: <strong>JWT token</strong></p>\
          <p>Available to: <strong>cruise_managers</strong></p>',
        tags: ['images','api', 'files']
      }
    });

    server.route({
      method: 'GET',
      path: '/{path*}',
      handler() {

        return Boom.notFound('Oops, 404 Page!');
      },
      config: {
        description: 'This is the route used for handling invalid routes.',
        notes: '<div class="panel panel-default">\
          <div class="panel-heading"><strong>Status Code: 404</strong> - file not found</div>\
          <div class="panel-body">Returns JSON object explaining error</div>\
        </div>',
        response: {
          status: {}
        },
        tags: ['misc', 'not_found']
      }
    });

    server.route({
      method: 'GET',
      path: '/server_time',
      handler(request, h) {

        const timestamp = new Date();
        return h.response({ ts: timestamp }).code(200);
      },
      config: {
        description: 'This is the route used for retrieving the current server time.',
        notes: '<div class="panel panel-default">\
          <div class="panel-heading"><strong>Status Code: 200</strong> - success</div>\
          <div class="panel-body">Returns JSON object containing the current server time (UTC)</div>\
        </div>',
        response: {
          status: {
            200: Joi.object({
              ts: Joi.date().iso()
            }).label('serverTimeResponse')
          }
        },
        tags: ['misc','api']
      }
    });
  }
};
