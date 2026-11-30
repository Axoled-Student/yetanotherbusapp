#!/usr/bin/env node
// CLI and side-effect import guard; the predicate lives in node-version.mjs.
import { requireSafeNode } from './node-version.mjs';

requireSafeNode();
