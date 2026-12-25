'use strict';
// utils/errorTracker.js: error tracking, from the package @touchque/errors (vendor/). Every error gets a code
// (7K2-P9Q-XMA) where it happens; the event around it goes, masked, to the collector (errors/server.js) and nothing
// here waits for it. This file gives the package Touchque's settings; what each function does is in the package.
const { configure } = require('@touchque/errors/node');
const { profile, processOptions } = require('@touchque/errors/presets/touchque');

module.exports = configure({ profile, ...processOptions() });
