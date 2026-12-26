import test from 'node:test';
import assert from 'node:assert/strict';
import {matchRequirement} from '../src/pages/matchRequirement.js';

const mirror = {mode:'coating', functionName:'HR', wavelength:'1030', minR:'', minD:'', roc:''};

test('a supplied percentage always reaches the matching API or stops submission', () => {
  for (const value of ['99.95', '99.95%', ' 99.95 ％ ']) {
    const {requirement} = matchRequirement({...mirror, minR:value, minD:'12.7', roc:'-300'});
    assert.deepEqual(requirement.surfaces,[{function:'HR', wavelength_nm:1030, min_R_pct:99.95}]);
    assert.equal(requirement.min_diameter_mm,12.7);
    assert.equal(requirement.roc_mm,-300);
  }
  for (const minR of ['99.5%%','1O0','101','1e999','%']) {
    assert.deepEqual(matchRequirement({...mirror,minR}), {error:'badReflectivity'});
  }
  assert.equal(matchRequirement(mirror).requirement.surfaces[0].min_R_pct, undefined);
  assert.equal(matchRequirement({...mirror, minD:'12mm'}).error,'badDiameter');
  assert.equal(matchRequirement({...mirror, wavelength:'0'}).error,'badLambda');
});

test('switching to crystal matching ignores hidden coating controls and checks both wavelengths', () => {
  const crystal = {...mirror, minR:'?', mode:'crystal', lambda1:'1550',lambda2:'1064',crystalMat:'lbo'};
  assert.deepEqual(matchRequirement(crystal).requirement,
    {role:'ui crystal match',phase_match:{lambda1_nm:1550,lambda2_nm:1064,crystal:'lbo'}});
  assert.equal(matchRequirement({...crystal,lambda2:'Infinity'}).error,'badLambda');
});
