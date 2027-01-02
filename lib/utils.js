const Boom = require('@hapi/boom');
const hashSync = require('bcryptjs').hashSync;
const randomBytes = require('crypto').randomBytes;
const Deepcopy = require('deepcopy');
const Fs = require('fs');
const Path = require('path');
const Tmp = require('tmp');
const { ObjectId } = require('mongodb');

const saltRounds = 10;

const {
  eventTemplatesTable,
  loweringsTable,
  cruisesTable
} = require('../config/db_constants');
const ServerSettings = require('../config/server_settings');

const { hiddenEventsQuery } = require('./access_control');

// The values in a list stored as text: checkbox defaults are joined with
// ',' and checkbox event values with ';'. A value can contain the delimiter
// itself (vocabulary labels such as 'N200 - Kemp et al. (1929); Marr
// (1938)'), so each value is the longest run of pieces that's one of the
// known values; a piece that starts none stands alone. Values are trimmed.
const splitValues = (text, delimiter, known = []) => {

  const pieces = String(text || '').split(delimiter);
  const knownValues = new Set(known);
  const values = [];

  for (let i = 0; i < pieces.length;) {
    let end = pieces.length;
    while (end > i + 1 && !knownValues.has(pieces.slice(i, end).join(delimiter).trim())) {
      --end;
    }

    values.push(pieces.slice(i, end).join(delimiter).trim());
    i = end;
  }

  return values.filter(Boolean);
};

// Event option names are stored lowercased with underscores (see POST /events)
const optionKey = (name) => name.toLowerCase().replace(/\s+/g, '_');

// The templates an event being saved follows, loaded once for its notations,
// sequence IDs and placeholders: { templates, named }. The one it names
// (event_template_id; named: true), or when it names none or that one is
// gone, those with its event_value, which are matched by option names.
const eventTemplates = async (db, event_value, id) => {

  const named = id ? await db.collection(eventTemplatesTable).findOne({ _id: new ObjectId(id) }) : null;
  if (named) {
    return { templates: [named], named: true };
  }

  return { templates: await db.collection(eventTemplatesTable).find({ event_value }).toArray(), named: false };
};

// The response to a sequence error (see sequenceError in lib/sequences.js): a
// 400 for one the request caused, a 409 for an ID another event already has
const sequenceErrorResponse = (err) => {

  if (['BAD_FORMAT', 'NO_SCOPE', 'NO_SEQUENCE', 'CONFLICT', 'EXHAUSTED', 'NO_CURRENT'].includes(err.code)) {
    return Boom.badRequest(err.message);
  }

  if (err.code === 'DUPLICATE') {
    return Boom.conflict(err.message);
  }

  console.log(err);
  return Boom.serverUnavailable('database error');
};

// Events record the template they came from (event_template_id) and the
// sequence each ID came from (event_option_sequence). Responses leave them
// out unless asked (template_refs), so exports keep their format. In place.
const showTemplateRefs = (event, show) => {

  if (show) {
    if (event.event_template_id) {
      event.event_template_id = event.event_template_id.toString();
    }

    return event;
  }

  delete event.event_template_id;
  (event.event_options || []).forEach((option) => delete option.event_option_sequence);
  return event;
};

const addEventRecordIDs = async (request, records) => {

  const db = request.mongo.db;

  const new_results = await records.map(async (doc) => {

    const cruise_lowering_query = {};

    // time bounds based on event start/stop times
    cruise_lowering_query.$and = [{ start_ts: { $lte: doc.ts } }, { stop_ts: { $gte: doc.ts } }];

    try {
      const event_cruise = await db.collection(cruisesTable).findOne(cruise_lowering_query);

      if (event_cruise) {
        doc.cruise_id = event_cruise.cruise_id;
      }
    }
    catch (err) {
      console.error('ERROR:', err);
    }

    try {
      const event_lowering = await db.collection(loweringsTable).findOne(cruise_lowering_query);

      if (event_lowering) {
        doc.lowering_id = event_lowering.lowering_id;
      }
    }
    catch (err) {
      console.error('ERROR:', err);
    }

    return doc;
  });

  await Promise.all(new_results);

  return records;

};

const arrayMove = (arr, old_index, new_index) => {

  if (new_index >= arr.length) {
    let k = new_index - arr.length + 1;
    while (k--) {
      arr.push(undefined);
    }
  }

  arr.splice(new_index, 0, arr.splice(old_index, 1)[0]);
  return arr;
};

// Whether a CSV header matches a csvColumnOrder or csvColumnExclude entry.
// An entry with * matches whole headers, * standing for any text (*_uom,
// event_option.*.notation). One without matches the column itself, an
// option's notation and sequence columns, an aux data value's _value and
// _uom columns, and their repeats (_2, ...).
const csvColumnMatches = (entry, header) => {

  if (entry.includes('*')) {
    return new RegExp(`^${entry.split('*').map(escapeRegex).join('.*')}$`).test(header);
  }

  return header.startsWith(entry) && /^(_\d+)?(\.notation|\.sequence|_value|_uom)?$/.test(header.slice(entry.length));
};

// The columns after the fixed ones, with those listed in order (the
// csvColumnOrder server setting) first, in the order listed
const orderCSVColumns = (headers, order) => {

  const listed = [];
  for (const entry of order) {
    listed.push(...headers.filter((header) => !listed.includes(header) && csvColumnMatches(entry, header)));
  }

  return listed.concat(headers.filter((header) => !listed.includes(header)));
};

// The CSV columns of flattened events: the fixed ones, then those listed in
// order, then the rest, without those matching an exclude entry (the
// csvColumnOrder and csvColumnExclude server settings)
const buildEventCSVHeaders = (flat_events, order = ServerSettings.csvColumnOrder || [], exclude = ServerSettings.csvColumnExclude || []) => {

  let csv_headers = flat_events.reduce((headers, event) => {

    const key_names = Object.keys(event);

    return headers.concat(key_names).filter((value, index, self) => {

      return self.indexOf(value) === index;
    });
  }, ['id','ts','event_value','event_author','event_free_text']);

  csv_headers = csv_headers.slice(0, 5).concat(orderCSVColumns(csv_headers.slice(5).filter((header) => header.startsWith('event_option')).sort().concat(csv_headers.slice(5).filter((header) => !header.startsWith('event_option')).sort()), order));

  const cruise_index = csv_headers.findIndex((header) => header === 'cruise_id');
  if (cruise_index > -1) {
    csv_headers = arrayMove(csv_headers, cruise_index, 1);
  }

  const lowering_index = csv_headers.findIndex((header) => header === 'lowering_id');
  if (lowering_index > -1) {
    csv_headers = arrayMove(csv_headers, lowering_index, 2);
  }

  return csv_headers.filter((header) => !exclude.some((entry) => csvColumnMatches(entry, header)));

};

// Query matching the requested events, without those the user may not access
const buildEventsQuery = async (request, start_ts = new Date('1970-01-01T00:00:00.000Z'), stop_ts = new Date() ) => {

  const query = {};
  if (request.query.author) {
    if (typeof request.query.author === 'string') {
      request.query.author = [request.query.author];
    }

    const regex_query = request.query.author.map((author) => {

      const return_regex = new RegExp(author, 'i');
      return return_regex;
    });

    query.event_author  = { $in: regex_query };
  }

  if (request.query.value) {
    if (typeof request.query.value === 'string') {
      request.query.value = [request.query.value];
    }

    const inList = [];
    const ninList = [];

    for ( const value of request.query.value ) {
      if (value.startsWith('!')) {
        ninList.push( new RegExp(escapeRegex(value.substr(1)), 'i'));
      }
      else {
        inList.push(new RegExp(escapeRegex(value), 'i'));
      }
    }

    if ( inList.length > 0 && ninList.length > 0) {
      query.event_value  = { $in: inList, $nin: ninList };
    }
    else if (inList.length > 0) {
      query.event_value  = { $in: inList };
    }
    else {
      query.event_value  = { $nin: ninList };
    }

  }

  if (request.query.freetext) {
    query.event_free_text = new RegExp(request.query.freetext, 'i');
  }

  if (request.query.fulltext) {

    if (typeof request.query.fulltext === 'string') {
      request.query.fulltext = [request.query.fulltext]; // Convert string to array
    }

    const inList = [];
    const ninList = [];

    for ( const fulltext of request.query.fulltext ) {
      if (fulltext.startsWith('!')) {
        ninList.push(new RegExp(fulltext.substr(1), 'i'));
      }
      else {
        inList.push(new RegExp(fulltext, 'i'));
      }
    }

    if ( inList.length > 0 && ninList.length > 0) {
      query.$or = [
        { event_value: { $in: inList } },
        { event_free_text: { $in: inList } },
        { event_options: { $elemMatch: { event_option_value: { $in: inList } } } }
      ];
      query.$and = [
        { event_value: { $nin: ninList } }
        // { event_free_text: { $nin: ninList } },
        // { event_options: { $elemMatch: { event_option_value: { $nin: ninList } } } }
      ];
    }
    else if (inList.length > 0) {
      query.$or = [
        { event_value: { $in: inList } },
        { event_free_text: { $in: inList } },
        { event_options: { $elemMatch: { event_option_value: { $in: inList } } } }
      ];
    }
    else if (ninList.length > 0) {
      query.$and = [
        { event_value: { $nin: ninList } }
        // { event_free_text: { $nin: ninList } },
        // { event_options: { $elemMatch: { event_option_value: { $nin: ninList } } } }
      ];
    }
  }

  //Time filtering
  if (request.query.startTS) {
    const tempStartTS = new Date(request.query.startTS);
    // const startTS = (tempStartTS >= new Date() || tempStartTS >= start_ts && tempStartTS <= stop_ts) ? tempStartTS : start_ts;
    const startTS = (tempStartTS >= start_ts && tempStartTS <= stop_ts) ? tempStartTS : start_ts;
    query.ts = { $gte: startTS };
  }
  else {
    query.ts = { $gte: start_ts };
  }

  if (request.query.stopTS) {
    const tempStopTS = new Date(request.query.stopTS);
    // const stopTS = (tempStopTS >= new Date() || tempStopTS >= start_ts && tempStopTS <= stop_ts) ? tempStopTS : stop_ts;
    const stopTS = (tempStopTS >= start_ts && tempStopTS <= stop_ts) ? tempStopTS : stop_ts;
    query.ts = { ...query.ts, $lte: stopTS };
  }
  else {
    query.ts = { ...query.ts, $lte: stop_ts };
  }

  // In the query, not applied to the results, so limit, offset and counts are right
  const hiddenEvents = await hiddenEventsQuery(request.mongo.db, request);
  if (hiddenEvents) {
    query.$nor = [hiddenEvents];
  }

  // console.log('query:', JSON.stringify(query, null, '  '));

  return query;
};

// Text matched literally in a regular expression
const escapeRegex = (string) => {

  return string.replace(/[/\-\\^$*+?.()|[\]{}]/g, '\\$&');
};

const filePreProcessor = (filePath, recordType) => {

  const recordTypes = ['cruises', 'event_aux_data', 'events', 'event_templates', 'lowerings', 'users'];

  function* processRecords(records, recordType) { // eslint-disable-line func-style, no-shadow

    for (const record of records) {

      if (record.id && !ObjectId.isValid(record.id)) {
        throw new Error(`Invalid id: ${record.id}`);
      }

      if (record.id) {
        record._id = new ObjectId(record.id);
        delete record.id;
      }

      if (['cruises','lowerings'].includes(recordType)) {
        try {
          record.start_ts = new Date(record.start_ts);
          record.stop_ts = new Date(record.stop_ts);
        }
        catch {
          throw new Error(`Invalid start/stop timestamps: ${record.start_ts}, ${record.start_ts}`);
        }
      }

      if (recordType === 'events') {
        try {
          record.ts = new Date(record.ts);
        }
        catch {
          throw new Error(`Invalid ts: ${record.ts}`);
        }

        if (record.event_template_id) {
          if (!ObjectId.isValid(record.event_template_id)) {
            throw new Error(`Invalid event_template_id: ${record.event_template_id}`);
          }

          record.event_template_id = new ObjectId(record.event_template_id);
        }
      }

      if (recordType === 'event_aux_data') {
        try {
          record.event_id = new ObjectId(record.event_id);
        }
        catch {
          throw new Error(`Invalid event_id: ${record.event_id}`);
        }
      }

      if (recordType === 'users') {
        record.last_login = new Date();
        record.loginToken = randomAsciiString(20);
        const default_passwd = process.env.SEALOG_DEFAULT_PASSWD || 'demo';

        if (record.username === 'guest') {
          record.password = hashedPassword('');
        }

        else {
          record.password = (record.password) ? hashedPassword(record.password) : hashedPassword(default_passwd);
        }
      }

      yield record;
    }
  }

  if (!recordTypes.includes(recordType)) {
    throw new Error(`String '${recordType}' not found in the list.`);
  }

  try {
    const jsonData = Fs.readFileSync(filePath, 'utf8');
    const data = JSON.parse(jsonData);
    const recordGenerator = processRecords(data, recordType);

    const processedRecords = [];
    for (const record of recordGenerator) {
      processedRecords.push(record);
    }

    return processedRecords;

  }
  catch (err) {
    console.error('Error during import:', err);
  }
};

const flattenEventObjs = (event_objs) => {

  const flat_events = event_objs.map((event) => {

    const copied_event = Deepcopy(event);
    copied_event.id = event.id; // weird bug where the original objectID doesn't copy.
    copied_event.event_free_text = copied_event.event_free_text.replace('\n','\\n');

    let enumerator = 0;
    if (copied_event.aux_data) {

      copied_event.aux_data.map((data) => {

        data.data_array.map((data2) => {

          const elementName = `${data.data_source}.${data2.data_name}`;
          const elementUOM = `${data.data_source}.${data2.data_name}`;

          if (!(elementName + '_value' in copied_event)) {
            copied_event[elementName + '_value'] = data2.data_value;
            copied_event[elementUOM + '_uom'] = data2.data_uom;
          }
          else {
            enumerator = 2;
            while (enumerator > 1) {
              if (!(elementName + '_' + enumerator  + '_value' in copied_event)) {
                copied_event[elementName + '_' + enumerator + '_value'] = data2.data_value;
                copied_event[elementUOM + '_' + enumerator + '_uom'] = data2.data_uom;
                enumerator = 1;
              }
              else {
                enumerator++;
              }
            }
          }
        });
      });
      delete copied_event.aux_data;
    }

    copied_event.event_options.map((data) => {

      // Repeated option names get _2, _3, ... appended
      let elementName = `event_option.${data.event_option_name}`;
      for (let i = 2; elementName in copied_event; ++i) {
        elementName = `event_option.${data.event_option_name}_${i}`;
      }

      copied_event[elementName] = data.event_option_value;
      if (data.event_option_notation) {
        copied_event[elementName + '.notation'] = data.event_option_notation;
      }

      if (data.event_option_sequence) {
        copied_event[elementName + '.sequence'] = data.event_option_sequence;
      }
    });

    delete copied_event.event_options;

    copied_event.ts = copied_event.ts.toISOString();
    copied_event.id = copied_event.id.toString('hex');
    copied_event.event_free_text = copied_event.event_free_text.replace(/"/g, '"');
    return copied_event;
  });

  return flat_events;
};

const hashedPassword = (password) => {

  return hashSync( password, saltRounds );

};

// The path of a file or folder named in a request, or null unless it is inside dir
const pathInside = (dir, name) => {

  if (typeof name !== 'string' || name.includes('\0')) {
    return null;
  }

  const path = Path.join(dir, name);
  const relative = Path.relative(dir, path);
  return !relative || relative.split(Path.sep)[0] === '..' ? null : path;
};

// The temporary folder of a filepond upload, or null unless the name is one the
// upload routes give: the record's ID, then what the tmp package adds. With an
// id, it must be an upload for that record.
const uploadFolder = (name, id = '') => {

  const isUpload = typeof name === 'string' && /^[0-9a-f]{24}_[\w-]+$/i.test(name) && name.toLowerCase().startsWith(id.toLowerCase());
  return isUpload ? Path.join(Tmp.tmpdir, name) : null;
};

const mvFilesToDir = (sourcePath, destPath, createIfMissing = false) => {

  try {
    Fs.statSync(destPath).isDirectory();
  }
  catch (error) {
    if (error && error.code === 'ENOENT' && createIfMissing) {

      // If directory does not exist, try to create it
      Fs.mkdirSync(destPath, { recursive: true });
    }
    else {
      throw error;
    }
  }

  const files = Fs.readdirSync(sourcePath);
  for (const file of files) {
    const sourceFilePath = sourcePath + '/' + file;
    const destFilePath = destPath + '/' + file;
    if (Fs.statSync(sourceFilePath).isDirectory()) {
      mvFilesToDir(sourceFilePath, destFilePath);
    }
    else {
      try {
        Fs.renameSync(sourceFilePath, destFilePath );
      }
      catch (error) {
        if (error.code === 'EXDEV') {
          Fs.copyFileSync(sourceFilePath, destFilePath);
          Fs.unlinkSync(sourceFilePath);
        }
        else {
          throw error;
        }
      }
    }
  }

  rmPath(sourcePath);
};

const randomAsciiString = (length) => {

  return randomString(length,
    'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789');
};

const randomString = (length, chars) => {

  if (!chars) {
    throw new Error('Argument \'chars\' is undefined');
  }

  const charsLength = chars.length;
  if (charsLength > 256) {
    throw new Error('Argument \'chars\' should not have more than 256 characters'
      + ', otherwise unpredictability will be broken');
  }

  const random_bytes = randomBytes(length);
  const result = new Array(length);

  let cursor = 0;
  for (let i = 0; i < length; ++i) {
    cursor += random_bytes[i];
    result[i] = chars[cursor % charsLength];
  }

  return result.join('');
};

const rmPath = (path) => {

  try {
    const files = Fs.readdirSync(path);

    for (const file of files) {
      const filePath = path + '/' + file;
      if (Fs.statSync(filePath).isDirectory()) {
        rmPath(filePath);
      }
      else {
        Fs.unlinkSync(filePath);
      }
    }
  }
  catch (err) {
    console.error(err);
    throw err;
  }

  try {
    Fs.rmdirSync(path);
  }
  catch (err) {
    console.error(err);
    throw err;
  }
};

// Apply submitted aux data values to the stored ones: a submitted value replaces
// the stored value with the same data_name, in place, and new ones are added at
// the end. Some records repeat names on purpose, e.g. the source/filename pairs
// of eventFileAttachments, so the nth value submitted for a name replaces the
// nth stored for it, which keeps the pairs together.
const mergeAuxDataArrays = (stored, submitted) => {

  const merged = [...(stored || [])];
  const nextIndex = new Map();

  for (const item of submitted) {
    const start = nextIndex.get(item.data_name) || 0;
    const index = merged.findIndex(({ data_name }, i) => i >= start && data_name === item.data_name);

    if (index === -1) {
      merged.push(item);
      nextIndex.set(item.data_name, merged.length);
    }
    else {
      merged[index] = { ...merged[index], ...item };
      nextIndex.set(item.data_name, index + 1);
    }
  }

  return merged;
};

module.exports = {
  addEventRecordIDs,
  buildEventCSVHeaders,
  buildEventsQuery,
  escapeRegex,
  eventTemplates,
  filePreProcessor,
  flattenEventObjs,
  hashedPassword,
  mergeAuxDataArrays,
  mvFilesToDir,
  pathInside,
  optionKey,
  randomAsciiString,
  randomString,
  rmPath,
  uploadFolder,
  sequenceErrorResponse,
  showTemplateRefs,
  splitValues
};
