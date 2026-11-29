const { loadReferences, optionTerms, staticTextVocab } = require('./template_vocab');
const { vocabularyTermsTable } = require('./vocabularies');
const { optionKey, splitValues } = require('./utils');

// The notations a template gives the options (name -> notation). Unless the
// event names the template (known), null if the event has options the
// template doesn't define (so it wasn't created from it). Checkbox
// selections arrive, and are stored, joined with ';'.
const templateNotations = (template, options, references, known = false) => {

  const templateOptions = new Map(template.event_options.map((option) => [optionKey(option.event_option_name), option]));

  if (!known && options.some((option) => !templateOptions.has(option.event_option_name))) {
    return null;
  }

  const notations = new Map();
  for (const option of options) {
    const templateOption = templateOptions.get(option.event_option_name);
    if (!templateOption || !templateOption.event_option_vocab || option.event_option_notation !== undefined) {
      continue;
    }

    // Static text's value can also be one it picks by condition
    const vocab = templateOption.event_option_type === 'static text' ? staticTextVocab(templateOption) : templateOption.event_option_vocab;
    const terms = optionTerms(vocab, references);
    const value = option.event_option_value;
    const values = templateOption.event_option_type === 'checkboxes' && typeof value === 'string' ? splitValues(value, ';', terms.map((term) => term.value)) : [value];
    // In the order of the values, so each notation lines up with its value
    const byValue = new Map(terms.map((term) => [term.value, term]));
    const matched = [...new Set(values)].map((picked) => byValue.get(picked)).filter(Boolean);

    if (matched.length) {
      notations.set(option.event_option_name, matched.map((term) => term.notation).join(';'));
    }
  }

  return notations;
};

// Fill in the notations of options sent without one by mapping their values
// through the event's templates (eventTemplates in lib/utils.js), in place.
// Left out when templates the event doesn't name map its options
// differently.
const fillOptionNotations = async (db, options, eventTemplates) => {

  const { templates, named } = eventTemplates;

  if (!options.some((option) => option.event_option_notation === undefined)) {
    return;
  }

  const references = eventTemplates.references || await loadReferences(db, templates);
  const candidates = new Map();
  for (const candidate of templates) {
    const notations = templateNotations(candidate, options, references, named);
    if (notations && notations.size) {
      candidates.set(JSON.stringify([...notations]), notations);
    }
  }

  if (candidates.size > 1) {
    console.log(`Not mapping vocabulary IDs for event_value "${templates[0].event_value}": ${candidates.size} templates map its options differently`);
    return;
  }

  const [notations] = candidates.values();
  for (const option of options) {
    if (notations && notations.has(option.event_option_name)) {
      option.event_option_notation = notations.get(option.event_option_name);
    }
  }
};

// 'SDN:L22::TOOL0058' -> { collection: 'L22', id: 'TOOL0058' }
const parseNotation = (notation) => {

  const match = /^[^:]+:([^:]+)::(.+)$/.exec(notation);
  return match ? { collection: match[1], id: match[2] } : null;
};

// Check the notations a create or update payload sends: each must be a term
// on this server (hidden and deprecated ones included, as events may still
// record them). The value isn't matched against the term's label, which can
// change after the value was picked. Returns an error message, or null.
const checkSentNotations = async (db, options) => {

  const sent = options
    .filter((option) => option.event_option_notation)
    .flatMap((option) => option.event_option_notation.split(';').map((notation) => ({ name: option.event_option_name, notation })));

  if (!sent.length) {
    return null;
  }

  const parsed = sent.map(({ notation }) => parseNotation(notation)).filter(Boolean);
  const terms = parsed.length ? await db.collection(vocabularyTermsTable).find(
    { $or: parsed.map(({ collection, id }) => ({ collection, id })) },
    { projection: { _id: 0, notation: 1 } }
  ).toArray() : [];
  const known = new Set(terms.map((term) => term.notation));

  const unknown = sent.filter(({ notation }) => !known.has(notation));
  if (unknown.length) {
    const { name, notation } = unknown[0];
    const more = unknown.length > 1 ? ` (and ${unknown.length - 1} more)` : '';
    return `Option "${name}": ${notation} isn't a vocabulary term on this server${more}`;
  }

  // An option's notations come from its one vocabulary, which lets the
  // term-in-use check (notationsUsedOnEvents) find them by their prefix
  for (const option of options.filter((o) => o.event_option_notation)) {
    const vocabularies = [...new Set(option.event_option_notation.split(';').map((notation) => parseNotation(notation).collection))];
    if (vocabularies.length > 1) {
      return `Option "${option.event_option_name}": its notations are from more than one vocabulary (${vocabularies.join(', ')})`;
    }
  }

  return null;
};

// Set the notations (vocabulary term IDs) on the event options of a create
// or update payload, in place:
// - an empty notation means none;
// - on updates (previousOptions given), an option sent without a notation
//   keeps its stored one if its value is unchanged, so an unchanged value
//   keeps its term ID even if the term's label has changed since;
// - the rest are mapped from the event's templates (see fillOptionNotations).
const prepareOptionNotations = async (db, options, previousOptions, eventTemplates) => {

  const previous = new Map((previousOptions || []).map((option) => [option.event_option_name, option]));

  for (const option of options) {
    if (option.event_option_notation === '') {
      option.event_option_notation = null;
    }
    else if (option.event_option_notation === undefined) {
      const stored = previous.get(option.event_option_name);
      if (stored && stored.event_option_notation && stored.event_option_value === option.event_option_value) {
        option.event_option_notation = stored.event_option_notation;
      }
    }
  }

  try {
    await fillOptionNotations(db, options, eventTemplates);
  }
  catch (err) {
    console.log('Could not map vocabulary IDs:', err);
  }

  // null marked an explicit "none", so it isn't mapped
  for (const option of options) {
    if (!option.event_option_notation) {
      delete option.event_option_notation;
    }
  }

  return options;
};

module.exports = {
  checkSentNotations,
  prepareOptionNotations
};
