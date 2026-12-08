import test from 'node:test';
import assert from 'node:assert/strict';
import {requestSummary} from '../src/services/requestSummary.js';
test('empty dashboard uses zeroes, not fabricated data',()=>assert.deepEqual(requestSummary([]),{total:0,pending:0,approved:0,rejected:0,awaitingReview:0}));
test('dashboard counts statuses and the current approval queue',()=>assert.deepEqual(requestSummary([{status:'pending',canDecide:true},{status:'pending',canDecide:false},{status:'approved'},{status:'rejected'}]),{total:4,pending:2,approved:1,rejected:1,awaitingReview:1}));
