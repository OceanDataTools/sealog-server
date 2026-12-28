// Access to hidden cruises and lowerings: admins always, and with the
// useAccessControl setting on, the users on the record's access list. Without
// useAccessControl, access lists are ignored. type is 'cruise' or 'lowering'.

// useAccessControl is read at request time (not destructured) so it can be toggled in tests
const ServerSettings = require('../config/server_settings');

const { loweringsTable } = require('../config/db_constants');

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

// Pass a change to a cruise's hidden status or access list on to the lowerings
// within its dates. previous and updated are the cruise before and after the
// change. Lowerings the user may not access are left alone, so a cruise can't
// be used to un-hide them or join their access lists.
const updateCruiseLowerings = async (db, previous, updated, request) => {

  const hidden = !!updated.cruise_hidden;
  const hiddenChanged = hidden !== !!previous.cruise_hidden;

  const previousList = previous.cruise_access_list || [];
  const updatedList = updated.cruise_access_list || [];
  const added = updatedList.filter((user) => !previousList.includes(user));
  const removed = previousList.filter((user) => !updatedList.includes(user));

  if (!hiddenChanged && !added.length && !removed.length) {
    return;
  }

  // Found before anything changes, as hiding a lowering can end the user's access to it
  const lowerings = await db.collection(loweringsTable).find({
    ...accessQuery('lowering', request),
    start_ts: { $gte: updated.start_ts },
    stop_ts: { $lt: updated.stop_ts }
  }).project({ _id: 1 }).toArray();

  const update = (change) => db.collection(loweringsTable).updateMany({ _id: { $in: lowerings.map(({ _id }) => _id) } }, change);

  if (hiddenChanged) {
    await update({ $set: { lowering_hidden: hidden } });
  }

  if (removed.length) {
    await update({ $pull: { lowering_access_list: { $in: removed } } });
  }

  if (added.length) {
    await update({ $addToSet: { lowering_access_list: { $each: added } } });
  }
};

module.exports = {
  accessQuery,
  canAccess,
  isAdmin,
  updateCruiseLowerings
};
