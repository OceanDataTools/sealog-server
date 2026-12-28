// Access to hidden cruises and lowerings: admins always, and with the
// useAccessControl setting on, the users on the record's access list. Without
// useAccessControl, access lists are ignored. type is 'cruise' or 'lowering'.

// useAccessControl is read at request time (not destructured) so it can be toggled in tests
const ServerSettings = require('../config/server_settings');

const isAdmin = (request) => request.auth.credentials.scope.includes('admin');

// Whether the user may access this cruise or lowering
const canAccess = (record, type, request) => {

  if (!record[`${type}_hidden`] || isAdmin(request)) {
    return true;
  }

  return !!ServerSettings.useAccessControl && (record[`${type}_access_list`] || []).includes(request.auth.credentials.id);
};

// Query matching the cruises or lowerings the user may access. Admins get them
// all, or only those matching the request's hidden parameter.
const accessQuery = (type, request) => {

  const hiddenField = `${type}_hidden`;

  if (isAdmin(request)) {
    return typeof request.query.hidden === 'undefined' ? {} : { [hiddenField]: request.query.hidden };
  }

  if (ServerSettings.useAccessControl) {
    return { $or: [{ [hiddenField]: false }, { [`${type}_access_list`]: request.auth.credentials.id }] };
  }

  return { [hiddenField]: false };
};

module.exports = {
  accessQuery,
  canAccess,
  isAdmin
};
