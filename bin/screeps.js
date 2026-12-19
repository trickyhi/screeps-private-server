#!/usr/bin/env node
var path = require('path');
// Faster ticks for every server process the launcher starts (see fast/README.md). ENGINE_FAST=none turns it off.
var preload = path.resolve(__dirname, '../fast/preload.js').replace(/\\/g, '/');
process.env.NODE_OPTIONS = (process.env.NODE_OPTIONS ? process.env.NODE_OPTIONS + ' ' : '') + '--require "' + preload + '"';
require(path.resolve(path.dirname(require.resolve('@screeps/launcher')), '../bin/screeps'));
