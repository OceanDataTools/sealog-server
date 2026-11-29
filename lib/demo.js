const DAY_MS = 24 * 60 * 60 * 1000;

// FKt230303 ended in 2023, and per-cruise and per-lowering sequences reject
// events outside one, so the demos also have a cruise (and the vehicle demo a
// lowering) in progress: 30 days from the start of the day the database is
// reset
const demoWindow = () => {

  const start = new Date();
  start.setUTCHours(0, 0, 0, 0);

  return { start_ts: start, stop_ts: new Date(start.getTime() + (30 * DAY_MS) - 1000) };
};

const currentCruise = () => ({
  cruise_id: 'FKt-DEMO',
  ...demoWindow(),
  cruise_location: 'Demo',
  cruise_tags: [],
  cruise_hidden: false,
  cruise_additional_meta: {
    cruise_name: 'Sealog Demo Cruise',
    cruise_vessel: 'R/V Falkor (too)',
    cruise_pi: 'Demo PI',
    cruise_departure_location: 'San Juan, PR',
    cruise_arrival_location: 'San Juan, PR',
    cruise_description: 'A cruise in progress for logging events in the demo. It restarts whenever the demo database is reset.',
    cruise_files: []
  }
});

const currentLowering = () => ({
  lowering_id: 'S-DEMO',
  ...demoWindow(),
  lowering_location: 'Demo',
  lowering_tags: [],
  lowering_hidden: false,
  lowering_additional_meta: {
    lowering_description: 'A lowering in progress for logging events in the demo. It restarts whenever the demo database is reset.',
    milestones: {
      lowering_descending: null,
      lowering_on_bottom: null,
      lowering_off_bottom: null,
      lowering_on_surface: null,
      lowering_aborted: null
    },
    lowering_files: []
  }
});

module.exports = {
  currentCruise,
  currentLowering
};
