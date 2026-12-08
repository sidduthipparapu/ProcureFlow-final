import test from 'node:test';
import assert from 'node:assert/strict';
import { toPaise, summarizeBudget, validateAllocation } from '../src/utils/budgetMath.js';
test('currency is exact in paise', () => { assert.equal(toPaise('123.45'),12345); assert.throws(()=>toPaise('1.001')); assert.throws(()=>toPaise(-1)); });
test('monthly allocations cannot exceed annual ceiling',()=>{assert.throws(()=>validateAllocation(100,Array(12).fill(10))); validateAllocation(120,Array(12).fill(10));});
test('cannot reduce allocation below obligations',()=>assert.throws(()=>validateAllocation(100,Array(12).fill(0),[{committedPaise:10,actualPaise:5}])));
test('annual budget is not counted twice',()=>{const s=summarizeBudget({annualAmountPaise:200,months:Array.from({length:12},()=>({allocatedPaise:10,committedPaise:1,actualPaise:2}))}); assert.equal(s.annual.allocatedPaise,200); assert.equal(s.annual.availablePaise,164); assert.equal(s.unallocatedPaise,80);});
