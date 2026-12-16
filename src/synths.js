// synths.js — the synths this editor knows. Add a folder under synths/ with a
// driver (see DRIVERS.md) and one line here.

export const SYNTHS = {
  seqtrak: {
    name: 'Yamaha SEQTRAK (AWM2 + FM sounds)',
    load: async (opts) => (await import('../synths/seqtrak/driver.js')).createDriver(opts),
  },
};
