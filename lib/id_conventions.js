const { eventTemplatesTable } = require('../config/db_constants');

const { findSequence, passTypedId, recordSequenceError } = require('./sequences');

// Conventions for IDs and other values:
//   { name: 'sampler', pattern: '^[A-Z]{2}[0-9]{3}$', hint: 'Use two letters and three digits', example: 'AB123' }
// The server never refuses a value over one: clients warn when it doesn't
// match the pattern (a regex source, tested anywhere in the value unless it's
// anchored, as with the clients' own SEALOG_CRUISE_ID_REGEX settings).
// Options of event templates name one in event_option_pattern.
const idConventionsTable = 'id_conventions';

// The records for the IDs of new cruises and lowerings. They always exist,
// and can name a sequence to suggest IDs from instead of having a pattern.
const RECORD_CONVENTIONS = { cruise_id: 'cruise', lowering_id: 'lowering' };

const EMPTY_CONVENTION = { description: '', pattern: '', hint: '', example: '', sequence: '' };

const PATTERN_OPTION_TYPE = 'text';

const findConvention = (db, name) => db.collection(idConventionsTable).findOne({ name }, { projection: { _id: 0 } });

const patternError = (pattern) => {

  try {
    new RegExp(pattern);
    return null;
  }
  catch (err) {
    return `The pattern isn't a valid regular expression: ${err.message}`;
  }
};

// An error message for a (complete) convention that can't be saved, or null
const conventionError = async (db, { name, pattern, sequence }) => {

  const error = patternError(pattern || '');
  if (error || !sequence) {
    return error;
  }

  const kind = RECORD_CONVENTIONS[name];
  if (!kind) {
    return `Only ${Object.keys(RECORD_CONVENTIONS).join(' and ')} can take IDs from a sequence`;
  }

  if (pattern) {
    return 'Use a sequence or a pattern, not both';
  }

  const definition = await findSequence(db, sequence);
  return definition ? recordSequenceError(kind, definition) : `There is no sequence named ${sequence} on this server`;
};

// The records for new cruise and lowering IDs that take them from the sequence
const conventionsUsingSequence = (db, sequence) => db.collection(idConventionsTable).find({ sequence }, { projection: { _id: 0 } }).toArray();

// The sequence new cruises or lowerings (kind) take their IDs from, or null
const recordSequence = async (db, kind) => {

  const convention = await findConvention(db, `${kind}_id`);
  return convention && convention.sequence ? await findSequence(db, convention.sequence) : null;
};

// Move the counter past the ID of a cruise or lowering just saved, if it's in
// the format of their sequence. The record is already saved, so a failure
// doesn't fail the request: suggestions skip IDs in use.
const passRecordId = async (db, kind, record) => {

  try {
    const sequence = await recordSequence(db, kind);
    if (sequence) {
      await passTypedId(db, sequence, record.start_ts, record[`${kind}_id`]);
    }
  }
  catch (err) {
    console.error('ERROR:', err);
  }
};

// Check the patterns named by a template's options. Returns an error
// message, or null.
const prepareOptionPatterns = async (db, event_options) => {

  for (const option of event_options) {
    if (!option.event_option_pattern) {
      delete option.event_option_pattern;
      continue;
    }

    if (option.event_option_type !== PATTERN_OPTION_TYPE) {
      return `Option "${option.event_option_name}": only ${PATTERN_OPTION_TYPE} options take an event_option_pattern`;
    }

    if (!(await findConvention(db, option.event_option_pattern))) {
      return `Option "${option.event_option_name}" is checked by pattern ${option.event_option_pattern}, which doesn't exist on this server`;
    }
  }

  return null;
};

const templatesUsingPattern = (db, name) => db.collection(eventTemplatesTable).find({ 'event_options.event_option_pattern': name }).toArray();

// Add the records for cruise and lowering IDs where they're missing, with the
// server's starting values for them (idConventions in config/server_settings.js).
// Existing ones are an admin's to change, so they're left alone.
const addRecordConventions = async (db, startingValues = {}) => {

  for (const [name, kind] of Object.entries(RECORD_CONVENTIONS)) {
    const values = { ...EMPTY_CONVENTION, description: `IDs of new ${kind}s` };
    for (const field of ['pattern', 'hint', 'example']) {
      values[field] = startingValues[name]?.[field] || '';
    }

    const error = patternError(values.pattern);
    if (error) {
      console.error(`ERROR: starting pattern for ${name} left out.`, error);
      values.pattern = '';
    }

    await db.collection(idConventionsTable).updateOne({ name }, { $setOnInsert: values }, { upsert: true });
  }
};

module.exports = {
  EMPTY_CONVENTION,
  RECORD_CONVENTIONS,
  addRecordConventions,
  conventionError,
  conventionsUsingSequence,
  findConvention,
  idConventionsTable,
  passRecordId,
  prepareOptionPatterns,
  recordSequence,
  templatesUsingPattern
};
