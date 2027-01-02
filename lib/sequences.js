const {
  cruisesTable,
  eventsTable,
  eventTemplatesTable,
  loweringsTable
} = require('../config/db_constants');

const { escapeRegex, optionKey, splitValues } = require('./utils');

// Sequenced IDs (e.g. sample IDs). A sequence formats a counter into an ID:
//   { name: 'sample_id', format: '{lowering_id}-S{n:03}', scope: 'lowering', start: 1 }
// The counter runs separately for each scope key (the cruise_id or
// lowering_id covering the event, or '' for global) and is taken atomically
// when an event is saved, so numbers are never shared or reused.

const sequencesTable = 'sequences';
const sequenceCountersTable = 'sequence_counters';

const SEQUENCE_OPTION_TYPE = 'sequence';
const SCOPES = ['global', 'cruise', 'lowering'];
const TOKEN_PATTERN = /\{([a-z_]+)(?::(\d+))?\}/g;
const FORMAT_TOKENS = ['cruise_id', 'lowering_id', 'yyyy', 'yy', 'mm', 'dd', 'doy', 'n'];

const sequenceError = (code, message) => {

  const err = new Error(message);
  err.code = code;
  return err;
};

// A per-cruise or per-lowering sequence's format needs that scope's ID, or
// each cruise or lowering would issue the same IDs. Returns an error message,
// or null.
const scopeFormatError = (format, scope) => {

  if (scope === 'global' || format.includes(`{${scope}_id}`)) {
    return null;
  }

  return `A sequence numbered per ${scope} needs {${scope}_id} in its format, or every ${scope} would issue the same IDs`;
};

// The format as literal text and tokens, or throws if it isn't valid
const parseFormat = (format) => {

  const parts = [];
  let last = 0;

  for (const match of format.matchAll(TOKEN_PATTERN)) {
    if (match.index > last) {
      parts.push({ text: format.slice(last, match.index) });
    }

    const [, token, width] = match;
    if (!FORMAT_TOKENS.includes(token)) {
      throw sequenceError('BAD_FORMAT', `Unknown format piece {${token}}; use ${FORMAT_TOKENS.map((name) => `{${name}}`).join(', ')}`);
    }

    if (width !== undefined && token !== 'n') {
      throw sequenceError('BAD_FORMAT', `Only {n} takes a width, as in {n:03}`);
    }

    parts.push({ token, width: width === undefined ? 0 : Number(width) });
    last = match.index + match[0].length;
  }

  if (last < format.length) {
    parts.push({ text: format.slice(last) });
  }

  if (parts.some((part) => part.text && /[{}]/.test(part.text))) {
    throw sequenceError('BAD_FORMAT', 'Braces are only allowed around format pieces');
  }

  if (parts.filter((part) => part.token === 'n').length !== 1) {
    throw sequenceError('BAD_FORMAT', 'The format needs the counter {n} exactly once');
  }

  return parts;
};

const pad = (value, width) => String(value).padStart(width, '0');

// The values of the format's pieces (other than {n}) for an event at ts
const contextValues = (ts, scopes) => {

  const date = new Date(ts);
  const startOfYear = Date.UTC(date.getUTCFullYear(), 0, 1);

  return {
    cruise_id: scopes.cruise && scopes.cruise.cruise_id,
    lowering_id: scopes.lowering && scopes.lowering.lowering_id,
    yyyy: String(date.getUTCFullYear()),
    yy: pad(date.getUTCFullYear() % 100, 2),
    mm: pad(date.getUTCMonth() + 1, 2),
    dd: pad(date.getUTCDate(), 2),
    doy: pad(Math.floor((date.getTime() - startOfYear) / 86400000) + 1, 3)
  };
};

const formatId = (parts, values, n) => {

  return parts.map((part) => {

    if (part.text !== undefined) {
      return part.text;
    }

    return part.token === 'n' ? pad(n, part.width) : values[part.token];
  }).join('');
};

// The number in an ID written in this format for these values, or null
const parseId = (parts, values, id) => {

  const pattern = parts.map((part) => {

    if (part.text !== undefined) {
      return escapeRegex(part.text);
    }

    return part.token === 'n' ? '(\\d+)' : escapeRegex(values[part.token] || '');
  }).join('');

  const match = new RegExp(`^${pattern}$`).exec(id);
  return match ? Number(match[1]) : null;
};

const coveringQuery = (ts) => ({ start_ts: { $lte: ts }, stop_ts: { $gte: ts } });

// The cruise and lowering covering ts, if any
const findScopes = async (db, ts) => {

  const [cruise, lowering] = await Promise.all([
    db.collection(cruisesTable).findOne(coveringQuery(ts), { projection: { cruise_id: 1, start_ts: 1 } }),
    db.collection(loweringsTable).findOne(coveringQuery(ts), { projection: { lowering_id: 1, start_ts: 1 } })
  ]);

  return { cruise, lowering };
};

// findScopes for ts, looked up once however many of an event's options need it
const scopesOnce = (db, ts) => {

  let scopes = null;
  return () => {

    scopes = scopes || findScopes(db, ts);
    return scopes;
  };
};

// The sequence's scope key and format values for an event at ts. Throws
// when the scope, or a cruise or lowering the format names, doesn't cover ts.
// scopesAt: the cruise and lowering covering ts (see scopesOnce).
const resolveContext = async (db, sequence, ts, scopesAt = scopesOnce(db, ts)) => {

  const parts = parseFormat(sequence.format);
  const scopes = await scopesAt();
  const needed = new Set(parts.map((part) => part.token).filter((token) => ['cruise_id', 'lowering_id'].includes(token)));
  if (sequence.scope !== 'global') {
    needed.add(`${sequence.scope}_id`);
  }

  for (const token of needed) {
    const kind = token.replace('_id', '');
    if (!scopes[kind]) {
      throw sequenceError('NO_SCOPE', `${sequence.name} needs a ${kind}; no ${kind} covers ${new Date(ts).toISOString()}`);
    }
  }

  const values = contextValues(ts, scopes);
  const scope_key = sequence.scope === 'global' ? '' : values[`${sequence.scope}_id`];
  // When the scope began: IDs are only reused within it
  const since = sequence.scope === 'global' ? null : scopes[sequence.scope].start_ts;
  return { parts, values, scope_key, since };
};

const counterFilter = (sequence, scope_key) => ({ sequence: sequence.name, scope_key });

// The number the next ID would get, without taking it
const peekNumber = async (db, sequence, scope_key) => {

  const counter = await db.collection(sequenceCountersTable).findOne(counterFilter(sequence, scope_key));
  return counter ? counter.last + 1 : sequence.start;
};

// Concurrent first uses of a scope both try to insert its counter; the
// unique index lets one win and the other fails with a duplicate key error.
// By then the counter exists, so the retry updates it.
const retryDuplicate = async (write) => {

  try {
    return await write();
  }
  catch (err) {
    if (err.code !== 11000) {
      throw err;
    }

    return await write();
  }
};

// Take the next number atomically
const takeNumber = async (db, sequence, scope_key) => {

  const increment = [{ $set: { last: { $add: [{ $ifNull: ['$last', sequence.start - 1] }, 1] } } }];
  const counter = await retryDuplicate(() => db.collection(sequenceCountersTable).findOneAndUpdate(counterFilter(sequence, scope_key), increment, { upsert: true, returnDocument: 'after' }));

  return counter.last;
};

// Make sure the counter never hands out n again
const passNumber = (db, sequence, scope_key, n) => {

  return retryDuplicate(() => db.collection(sequenceCountersTable).updateOne(counterFilter(sequence, scope_key), { $max: { last: n } }, { upsert: true }));
};

const findSequence = (db, name) => db.collection(sequencesTable).findOne({ name }, { projection: { _id: 0 } });

// The ID the next event at ts would get: { id, n, scope_key, prefix, suffix }.
// prefix and suffix are the ID's text around the number, so a client can
// tell which number a hand-typed ID in the format has.
const previewId = async (db, sequence, ts) => {

  const { parts, values, scope_key } = await resolveContext(db, sequence, ts);
  const n = await peekNumber(db, sequence, scope_key);
  const counter = parts.findIndex((part) => part.token === 'n');

  return {
    id: formatId(parts, values, n),
    n,
    scope_key,
    prefix: formatId(parts.slice(0, counter), values),
    suffix: formatId(parts.slice(counter + 1), values)
  };
};

// Why new cruises or lowerings (kind) can't take their IDs from the sequence,
// or null. Theirs is the ID it would need, so it can't be in the format, and a
// lowering has only its cruise to be numbered by.
const recordSequenceError = (kind, sequence) => {

  const allowed = kind === 'lowering' ? ['cruise'] : [];
  if (sequence.scope !== 'global' && !allowed.includes(sequence.scope)) {
    return `${sequence.name} is numbered per ${sequence.scope}, so it can't give new ${kind}s their IDs`;
  }

  const token = ['cruise', 'lowering'].find((scope) => !allowed.includes(scope) && sequence.format.includes(`{${scope}_id}`));
  return token ? `${sequence.name} has {${token}_id} in its format, so it can't give new ${kind}s their IDs` : null;
};

// The ID a new cruise or lowering (kind) starting at ts would be suggested,
// like previewId, skipping the IDs other cruises or lowerings have
const previewRecordId = async (db, sequence, kind, ts) => {

  const { parts, values, scope_key } = await resolveContext(db, sequence, ts);
  const table = kind === 'lowering' ? loweringsTable : cruisesTable;
  const counter = parts.findIndex((part) => part.token === 'n');
  const first = await peekNumber(db, sequence, scope_key);

  for (let i = 0; i < MAX_SKIPS; ++i) {
    const n = first + i;
    const id = formatId(parts, values, n);
    if (!(await db.collection(table).findOne({ [`${kind}_id`]: id }, { projection: { _id: 1 } }))) {
      return { id, n, scope_key, prefix: formatId(parts.slice(0, counter), values), suffix: formatId(parts.slice(counter + 1), values) };
    }
  }

  throw sequenceError('EXHAUSTED', `${sequence.name}: the next ${MAX_SKIPS} IDs are all used already; set the next number`);
};

// A text option's default value, and a static text option's value (and the
// values it picks by condition), can hold placeholders, with text around
// them: a sequence's ID ({seq:name}), the cruise or lowering covering the
// event ({cruise_id}, {lowering_id}) and the event's date ({yyyy} {yy} {mm}
// {dd} {doy}, UTC), e.g. {seq:ctd_cast}.hex or {cruise_id}_XBT_{yyyy}{mm}{dd}.edf
const PLACEHOLDER_OPTION_TYPES = ['text', 'static text'];
const PLACEHOLDER_PATTERN = /\{(seq:[A-Za-z0-9_-]{1,64}|cruise_id|lowering_id|yyyy|yy|mm|dd|doy)\}/g;

// The placeholders in a text, without braces (e.g. 'seq:ctd_cast', 'yyyy')
const placeholders = (text) => [...String(text || '').matchAll(PLACEHOLDER_PATTERN)].map((match) => match[1]);

// The sequence names in a text's placeholders
const sequenceRefs = (text) => placeholders(text).filter((placeholder) => placeholder.startsWith('seq:')).map((placeholder) => placeholder.slice(4));

// The event's templates (see eventTemplates in lib/utils.js) its options
// follow: the one it names, or those whose options include all of its own
const followedTemplates = ({ templates, named }, options) => {

  return named ? templates : templates.filter((candidate) => {

    const keys = new Set(candidate.event_options.map((option) => optionKey(option.event_option_name)));
    return options.every((option) => keys.has(option.event_option_name));
  });
};

// The sequence options of the event's templates (see followedTemplates):
// option name -> { name, sequences, newWhen, visibility, known }: the
// sequence, the sequences picked by condition, the conditions for a new ID,
// the visibility rule and the values of the template's options (option name
// -> values, to split checkbox values; see splitValues). Throws when the
// templates disagree.
const sequenceOptions = (options, eventTemplates) => {

  const found = new Map();
  for (const candidate of followedTemplates(eventTemplates, options)) {
    const keys = new Set(candidate.event_options.map((option) => optionKey(option.event_option_name)));
    const known = new Map(candidate.event_options.map((option) => [optionKey(option.event_option_name), option.event_option_values || []]));

    for (const option of candidate.event_options) {
      if (option.event_option_type !== SEQUENCE_OPTION_TYPE) {
        continue;
      }

      const key = optionKey(option.event_option_name);
      // A visibility rule on an option the template doesn't have hides nothing
      const visibility = option.event_option_visibility && keys.has(optionKey(option.event_option_visibility.event_option_name || ''))
        ? option.event_option_visibility
        : null;
      const use = {
        name: option.event_option_sequence || null,
        sequences: option.event_option_sequences || [],
        newWhen: option.event_option_sequence_new_when || [],
        visibility
      };
      if (found.has(key) && JSON.stringify(found.get(key)) !== JSON.stringify(use)) {
        throw sequenceError('CONFLICT', `Templates with event_value "${candidate.event_value}" give option "${key}" different sequences or conditions`);
      }

      found.set(key, { ...use, known });
    }
  }

  return found;
};

// Most numbers taken in a row while skipping ones already in use
const MAX_SKIPS = 1000;

// The sequence a sequence option takes its ID from for the event's option
// values: the first of its sequences picked by condition whose conditions
// they meet, else its sequence (null when it has none)
const pickSequence = ({ name, sequences, known }, options) => {

  const picked = sequences.find((entry) => meetsConditions(entry.when, options, known));
  return picked ? picked.sequence : name;
};

// Whether a sequence option can take IDs from the sequence
const usesSequence = (option, name) => {

  return option.event_option_type === SEQUENCE_OPTION_TYPE &&
    (option.event_option_sequence === name || (option.event_option_sequences || []).some((entry) => entry.sequence === name));
};

// Where the sequence's IDs are on events saved before they recorded each
// ID's sequence (event_option_sequence): { event_value, key, sequence,
// choice } for each template option that takes IDs from it. Events are
// matched by event_value and key, so an option of the same name in another
// template (or sequence) doesn't count. An option that picks its sequence by
// condition (choice: { name, sequences }) holds this sequence's IDs only on
// events whose values pick it (see heldIds).
const sequenceUses = async (db, name) => {

  const uses = new Map();
  for (const template of await templatesUsingSequence(db, name)) {
    template.event_options
      .filter((option) => usesSequence(option, name))
      .forEach((option) => {

        const choice = { name: option.event_option_sequence || null, sequences: option.event_option_sequences || [] };
        const use = { event_value: template.event_value, key: optionKey(option.event_option_name), sequence: name, choice };
        uses.set(JSON.stringify(use), use);
      });
  }

  return [...uses.values()];
};

// The sequence's IDs on the event: the values of the options that recorded
// it as their sequence, and on options that recorded none (saved before
// they did), the values of its uses' options (see sequenceUses). An option
// that picks its sequence by condition holds one only when the event's
// values pick this sequence.
const heldIds = (name, uses, event) => {

  const recorded = event.event_options.filter((option) => option.event_option_sequence === name && option.event_option_value);
  const unrecorded = uses
    .filter((use) => use.event_value === event.event_value && (!use.choice.sequences.length || pickSequence(use.choice, event.event_options) === use.sequence))
    .map((use) => event.event_options.find((item) => item.event_option_name === use.key && item.event_option_value && !item.event_option_sequence))
    .filter(Boolean);

  return [...recorded, ...unrecorded].map((option) => option.event_option_value);
};

// Events with an option holding one of the sequence's IDs matching
// valueCondition (see heldIds)
const usesQuery = (name, uses, valueCondition) => {

  return {
    $or: [
      { event_options: { $elemMatch: { event_option_sequence: name, event_option_value: valueCondition } } },
      ...uses.map(({ event_value, key }) => ({
        event_value,
        event_options: { $elemMatch: { event_option_name: key, event_option_value: valueCondition, event_option_sequence: { $exists: false } } }
      }))
    ]
  };
};

// Whether another event already has the ID in one of the sequence's options
const idInUse = async (db, name, uses, id, eventId) => {

  const query = usesQuery(name, uses, id);
  if (eventId) {
    query._id = { $ne: eventId };
  }

  for await (const event of db.collection(eventsTable).find(query, { projection: { event_value: 1, event_options: 1 } })) {
    if (heldIds(name, uses, event).includes(id)) {
      return true;
    }
  }

  return false;
};

// The values of the event's option named name (any ticked, for checkboxes,
// whose values are joined with ';'). Values may themselves contain ';', so
// they're split against the values a condition lists and, when known
// (option name -> values), the option's own (see splitValues).
const optionValues = (options, name, listed, known = new Map()) => {

  const option = options.find((item) => item.event_option_name === optionKey(name));
  const values = [...listed, ...(known.get(optionKey(name)) || [])];
  return option && option.event_option_value ? splitValues(option.event_option_value, ';', values) : [];
};

// Whether the template's visibility rule hides the option for these values,
// as clients apply it: 'show if' / 'hide if' another option has one of the
// listed values
const isHidden = (visibility, options, known) => {

  if (!visibility || !['show if', 'hide if'].includes(visibility.show_hide)) {
    return false;
  }

  const listed = visibility.event_option_values || [];
  const matches = optionValues(options, visibility.event_option_name, listed, known).some((value) => listed.includes(value));
  return visibility.show_hide === 'show if' ? !matches : matches;
};

// Whether the event's options meet all the conditions for a new ID: each
// names an option whose value (any of them, for checkboxes) is one listed
const meetsConditions = (newWhen, options, known) => {

  return newWhen.every((condition) => optionValues(options, condition.event_option_name, condition.event_option_values, known).some((value) => condition.event_option_values.includes(value)));
};

const describeConditions = (newWhen) => {

  return newWhen.map((condition) => `${optionKey(condition.event_option_name)} is ${condition.event_option_values.join(' or ')}`).join(' and ');
};

// The ID on the most recent event before ts (not eventId) with one of the
// sequence's options, since the start of its cruise or lowering covering ts.
// Throws NO_CURRENT when there's none.
const currentId = async (db, sequence, uses, ts, eventId, newWhen = [], scopesAt = undefined) => {

  const { since } = await resolveContext(db, sequence, ts, scopesAt);
  const query = usesQuery(sequence.name, uses, { $nin: ['', null] });
  query.ts = since ? { $gte: since, $lte: ts } : { $lte: ts };
  if (eventId) {
    query._id = { $ne: eventId };
  }

  // Most recent first, skipping events whose option holds another sequence's ID
  let id = null;
  for await (const event of db.collection(eventsTable).find(query, { sort: { ts: -1, _id: -1 }, projection: { event_value: 1, event_options: 1 } })) {
    [id] = heldIds(sequence.name, uses, event);
    if (id) {
      break;
    }
  }

  if (!id) {
    const when = newWhen.length ? `; it takes a new one when ${describeConditions(newWhen)}` : '';
    throw sequenceError('NO_CURRENT', `no current ${sequence.name} ID to reuse${when}`);
  }

  return id;
};

// The ID an event at ts that doesn't take a new one would reuse: { id }
const previewCurrentId = async (db, sequence, ts) => {

  return { id: await currentId(db, sequence, await sequenceUses(db, sequence.name), ts, null) };
};

// Fill in the sequence options of an event being saved, in place, by its
// templates (eventTemplates in lib/utils.js; see sequenceOptions). Only
// called when the request sends event_options: a client's empty first step
// (creating the event before its options) takes no number.
// - An option sent empty, or left out, takes the next ID, unless the stored
//   event (previousOptions, on updates) already has one, which it keeps.
//   An option with conditions (event_option_sequence_new_when) takes the
//   next ID only when the event meets them; otherwise it reuses the current
//   one (see currentId).
// - On updates, an option the stored event didn't have although it applied
//   to the stored values (the template gained it later) stays out unless an
//   ID is typed for it. One the update brings into view, or gives a
//   sequence by condition, takes its ID as on a new event, as does each
//   option on a client's first step (no stored options yet).
// - An option that picks its sequence by condition (event_option_sequences)
//   takes its ID from the one the event's values pick; when none applies,
//   it gets no ID.
// - An ID typed by hand is kept as typed, unless it's a new ID (no
//   conditions, or they're met) that another event already has (DUPLICATE);
//   if it's in the sequence's format for the event, the counter moves past it.
// - A number whose ID another event already has (typed by hand for another
//   scope, say) is skipped.
// - An option the template's visibility rule hides for the event's values
//   gets no ID (clients leave hidden options out).
// Each ID records the sequence it came from (event_option_sequence); a
// stored ID keeps the one it recorded. Then the placeholders in its text
// options are filled in (see fillPlaceholders).
// Throws (with a message for a 400) when an ID is needed but the sequence's
// cruise or lowering doesn't cover the event. eventId is the event's _id,
// when it has one, so it doesn't count as using its own ID.
const assignSequenceIds = async (db, ts, options, previousOptions, eventId, eventTemplates) => {

  const previous = new Map((previousOptions || []).map((option) => [option.event_option_name, option]));

  // Clients aren't sent the sequences IDs came from (see template_refs on
  // GET /events), so an unchanged value sent without one keeps its own
  for (const option of options) {
    const stored = previous.get(option.event_option_name);
    if (option.event_option_sequence === undefined && stored && stored.event_option_sequence && stored.event_option_value === option.event_option_value) {
      option.event_option_sequence = stored.event_option_sequence;
    }
  }

  const sequenced = sequenceOptions(options, eventTemplates);
  const scopesAt = scopesOnce(db, ts);
  const firstStep = previousOptions !== null && !previousOptions.length;
  // Option key -> the sequence it takes its ID from on this event
  const picked = new Map();

  for (const [key, use] of sequenced) {
    const { newWhen, visibility, known } = use;
    let option = options.find((item) => item.event_option_name === key);
    const value = option ? option.event_option_value : '';
    const storedOption = previous.get(key);
    const stored = storedOption && storedOption.event_option_value;
    const storedSequence = storedOption && storedOption.event_option_sequence;
    const name = pickSequence(use, options);

    // None of its sequences applies: the event has no ID for it, unless one
    // was typed or kept
    if (!name) {
      if (!value && stored) {
        if (!option) {
          option = { event_option_name: key };
          options.push(option);
        }

        option.event_option_value = stored;
        if (storedSequence) {
          option.event_option_sequence = storedSequence;
        }
      }
      else if (option && !value) {
        options.splice(options.indexOf(option), 1);
      }

      continue;
    }

    picked.set(key, name);
    const sequence = await findSequence(db, name);
    if (!sequence) {
      throw sequenceError('NO_SEQUENCE', `Option "${key}" takes its ID from sequence ${name}, which doesn't exist on this server`);
    }

    const uses = await sequenceUses(db, name);
    const takesNew = !newWhen.length || meetsConditions(newWhen, options, known);

    if (value) {
      if (value !== stored) {
        if (takesNew && (await idInUse(db, name, uses, value, eventId))) {
          throw sequenceError('DUPLICATE', `Option "${key}": ${value} is already used by another event`);
        }

        await passTypedId(db, sequence, ts, value, scopesAt);
      }

      option.event_option_sequence = value === stored && storedSequence ? storedSequence : name;
      continue;
    }

    if (stored) {
      if (!option) {
        option = { event_option_name: key };
        options.push(option);
      }

      option.event_option_value = stored;
      option.event_option_sequence = storedSequence || name;
      continue;
    }

    // Hidden by the template's visibility rule, or added to the template
    // after the event was saved: the event doesn't have it
    const addedLater = previousOptions !== null && !firstStep && !isHidden(visibility, previousOptions, known) && Boolean(pickSequence(use, previousOptions));
    if (isHidden(visibility, options, known) || addedLater) {
      if (option) {
        options.splice(options.indexOf(option), 1);
      }

      continue;
    }

    if (!option) {
      option = { event_option_name: key, event_option_value: '' };
      options.push(option);
    }

    option.event_option_sequence = name;

    if (!takesNew) {
      try {
        option.event_option_value = await currentId(db, sequence, uses, ts, eventId, newWhen, scopesAt);
      }
      catch (err) {
        err.message = `Option "${key}": ${err.message}`;
        throw err;
      }

      continue;
    }

    const { parts, values, scope_key } = await resolveContext(db, sequence, ts, scopesAt);
    let id;
    for (let i = 0; !id; ++i) {
      if (i === MAX_SKIPS) {
        throw sequenceError('EXHAUSTED', `${name}: the next ${MAX_SKIPS} IDs are all used already; set the next number`);
      }

      const candidate = formatId(parts, values, await takeNumber(db, sequence, scope_key));
      if (!(await idInUse(db, name, uses, candidate, eventId))) {
        id = candidate;
      }
    }

    option.event_option_value = id;
  }

  await fillPlaceholders(db, ts, options, picked, eventId, eventTemplates, scopesAt);
  return options;
};

// The texts with placeholders the templates give their options (option
// name -> texts): a text option's default, and a static text option's value
// and the values it picks by condition
const placeholderTexts = (templates) => {

  const texts = new Map();
  for (const option of templates.flatMap((candidate) => candidate.event_options)) {
    if (!PLACEHOLDER_OPTION_TYPES.includes(option.event_option_type)) {
      continue;
    }

    const key = optionKey(option.event_option_name);
    const values = [option.event_option_default_value, ...(option.event_option_static_values || []).map((entry) => entry.value)];
    for (const value of values.filter((text) => placeholders(text).length)) {
      texts.set(key, (texts.get(key) || new Set()).add(value));
    }
  }

  return texts;
};

// The ID a {seq:name} placeholder takes on an event: its own option on that
// sequence's ID, as just assigned (picked: option key -> sequence), else the
// sequence's current ID. null when there's none (no current ID yet, or no
// cruise or lowering covers ts).
const refId = async (db, name, ts, options, picked, eventId, scopesAt) => {

  for (const [key, sequenceName] of picked) {
    const own = sequenceName === name && options.find((option) => option.event_option_name === key && option.event_option_value);
    if (own) {
      return own.event_option_value;
    }
  }

  const sequence = await findSequence(db, name);
  if (!sequence) {
    return null;
  }

  try {
    return await currentId(db, sequence, await sequenceUses(db, name), ts, eventId, [], scopesAt);
  }
  catch (err) {
    if (['NO_CURRENT', 'NO_SCOPE'].includes(err.code)) {
      return null;
    }

    throw err;
  }
};

// Fill in the placeholders in the event's text and static text options, in
// place, for the event's time. Clients send a text option's default as is
// while the logger leaves it, and static text as is, so sequence IDs are the
// ones assigned on save. Only a value that's one of its templates' texts
// (see placeholderTexts) is filled in: text the logger typed is kept as
// typed, braces and all. An option whose placeholder has no value (no ID
// yet, or no cruise covering the event) is left out, rather than saved
// without it.
const fillPlaceholders = async (db, ts, options, picked, eventId, eventTemplates, scopesAt) => {

  const withPlaceholders = options.filter((option) => placeholders(option.event_option_value).length);
  if (!withPlaceholders.length) {
    return;
  }

  const texts = placeholderTexts(followedTemplates(eventTemplates, options));
  const filled = new Map();
  let context = null;
  const fill = async (placeholder) => {

    if (placeholder.startsWith('seq:')) {
      return await refId(db, placeholder.slice(4), ts, options, picked, eventId, scopesAt);
    }

    context = context || contextValues(ts, await scopesAt());
    return context[placeholder] || null;
  };

  for (const option of withPlaceholders) {
    if (!(texts.get(option.event_option_name) || new Set()).has(option.event_option_value)) {
      continue;
    }

    let value = option.event_option_value;
    for (const placeholder of new Set(placeholders(value))) {
      if (!filled.has(placeholder)) {
        filled.set(placeholder, await fill(placeholder));
      }

      value = filled.get(placeholder) === null ? null : value.split(`{${placeholder}}`).join(filled.get(placeholder));
      if (value === null) {
        break;
      }
    }

    if (value === null) {
      options.splice(options.indexOf(option), 1);
    }
    else {
      option.event_option_value = value;
    }
  }
};

// Move the counter past an ID typed by hand, if it's in the format for ts
const passTypedId = async (db, sequence, ts, id, scopesAt) => {

  let context;
  try {
    context = await resolveContext(db, sequence, ts, scopesAt);
  }
  catch (err) {
    if (err.code === 'NO_SCOPE') {
      return;
    }

    throw err;
  }

  // Numbers below start aren't the sequence's to issue, so they don't move it
  const n = parseId(context.parts, context.values, id);
  if (n !== null && n >= sequence.start) {
    await passNumber(db, sequence, context.scope_key, n);
  }
};

// An error message if one of an option's conditions (on a template with
// these options) doesn't name another option of the template, or null.
// which says what the conditions are for, e.g. 'its new-ID condition'.
const conditionsError = (event_options, option, conditions, which) => {

  const keys = event_options.map((item) => optionKey(item.event_option_name));
  const condition = conditions.find((item) => {

    const target = optionKey(item.event_option_name);
    return target === optionKey(option.event_option_name) || !keys.includes(target);
  });

  return condition ? `Option "${option.event_option_name}": ${which} names "${condition.event_option_name}", which isn't another option of this template` : null;
};

// Check the sequence options of a template's options, and clear the values
// they don't use. Returns an error message, or null.
const prepareSequenceOptions = async (db, event_options) => {

  for (const option of event_options) {
    const name = option.event_option_name;

    // An empty list is no conditions or sequences, whatever the option's type
    for (const field of ['event_option_sequence_new_when', 'event_option_sequences']) {
      if (Array.isArray(option[field]) && !option[field].length) {
        delete option[field];
      }
    }

    if (option.event_option_sequence && option.event_option_type !== SEQUENCE_OPTION_TYPE) {
      return `Option "${name}": only ${SEQUENCE_OPTION_TYPE} options take an event_option_sequence`;
    }

    if (option.event_option_sequence_new_when && option.event_option_type !== SEQUENCE_OPTION_TYPE) {
      return `Option "${name}": only ${SEQUENCE_OPTION_TYPE} options take event_option_sequence_new_when`;
    }

    if (option.event_option_sequences && option.event_option_type !== SEQUENCE_OPTION_TYPE) {
      return `Option "${name}": only ${SEQUENCE_OPTION_TYPE} options take event_option_sequences`;
    }

    const conditionError = (conditions, which) => conditionsError(event_options, option, conditions, which);

    const newWhenError = conditionError(option.event_option_sequence_new_when || [], 'its new-ID condition');
    if (newWhenError) {
      return newWhenError;
    }

    if (placeholders(option.event_option_default_value).length && !PLACEHOLDER_OPTION_TYPES.includes(option.event_option_type)) {
      return `Option "${name}": only text and static text options can hold placeholders ({seq:name}, {cruise_id}, {yyyy}...) in their default value`;
    }

    // Static text's values picked by condition can hold them too
    const texts = [option.event_option_default_value, ...(option.event_option_static_values || []).map((entry) => entry.value)];
    for (const ref of new Set(texts.flatMap(sequenceRefs))) {
      if (!(await findSequence(db, ref))) {
        return `Option "${name}": its ${option.event_option_type === 'text' ? 'default ' : ''}value names sequence ${ref}, which doesn't exist on this server`;
      }
    }

    if (option.event_option_type !== SEQUENCE_OPTION_TYPE) {
      continue;
    }

    if (!option.event_option_sequence && !option.event_option_sequences) {
      return `Option "${name}": a ${SEQUENCE_OPTION_TYPE} option needs an event_option_sequence or event_option_sequences`;
    }

    for (const entry of option.event_option_sequences || []) {
      const entryError = conditionError(entry.when, `its condition for sequence ${entry.sequence}`);
      if (entryError) {
        return entryError;
      }
    }

    for (const sequenceName of [option.event_option_sequence, ...(option.event_option_sequences || []).map((entry) => entry.sequence)].filter(Boolean)) {
      if (!(await findSequence(db, sequenceName))) {
        return `Option "${name}" takes its ID from sequence ${sequenceName}, which doesn't exist on this server`;
      }
    }

    option.event_option_values = [];
    option.event_option_default_value = '';
  }

  return null;
};

// Templates with an option on the sequence (as its sequence, or one picked
// by condition), or a text or static text option whose value (or a value it
// picks by condition) holds a placeholder for it
const templatesUsingSequence = (db, name) => {

  const placeholder = escapeRegex(`{seq:${name}}`);
  return db.collection(eventTemplatesTable).find({
    $or: [
      { event_options: { $elemMatch: { event_option_type: SEQUENCE_OPTION_TYPE, event_option_sequence: name } } },
      { event_options: { $elemMatch: { event_option_type: SEQUENCE_OPTION_TYPE, 'event_option_sequences.sequence': name } } },
      { event_options: { $elemMatch: { event_option_type: { $in: PLACEHOLDER_OPTION_TYPES }, event_option_default_value: { $regex: placeholder } } } },
      { event_options: { $elemMatch: { event_option_type: 'static text', 'event_option_static_values.value': { $regex: placeholder } } } }
    ]
  }).toArray();
};

module.exports = {
  SCOPES,
  SEQUENCE_OPTION_TYPE,
  assignSequenceIds,
  conditionsError,
  findSequence,
  previewCurrentId,
  scopeFormatError,
  formatId,
  parseFormat,
  parseId,
  passTypedId,
  previewId,
  previewRecordId,
  prepareSequenceOptions,
  recordSequenceError,
  sequenceCountersTable,
  sequenceError,
  sequencesTable,
  templatesUsingSequence
};
