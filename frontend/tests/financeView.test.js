import test from 'node:test';
import assert from 'node:assert/strict';
import {csvCell,csvText,rupees} from '../src/services/financeView.js';
test('CSV escapes quotes, formula cells and commas',()=>{assert.equal(csvCell('A,"B"'),'"A,""B"""');assert.equal(csvCell('=1+1'),'"\'=1+1"');assert.equal(csvCell('  @SUM(A1)'),'"\'  @SUM(A1)"');assert.equal(csvCell(-12),'"-12"');assert.equal(csvText(['A'],[['B']]),'\uFEFF"A"\r\n"B"');});
test('convert integer paise to INR',()=>{assert.equal(rupees(18999900),189999);assert.equal(rupees(12345),123.45);});
