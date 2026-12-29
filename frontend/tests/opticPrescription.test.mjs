import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {URL} from 'node:url';
import {PALETTE_ITEMS, palettePrescription} from '../src/components/benchPresets.js';
import {appendOptic, emptyProject, withElementParameter} from '../src/components/benchGeometry.js';
import {placeChainOptic} from '../src/components/chainOpticalPlacement.js';
import {customPrescription, opticCaption, opticDraft, opticFields, elementParameters, placementCards} from '../src/components/opticPrescription.js';

test('current optical readings never come from editable names',()=>{
  const e=Object.freeze({name:'Stock 75 mm', kind:'thin_lens',focal_mm:-90});
  const ui=(_,en)=>en;
  assert.equal(opticCaption(e,ui),'Current f = -90 mm · Stock 75 mm');
  assert.equal(opticCaption({...e, focal_mm:42},ui),'Current f = 42 mm · Stock 75 mm');
  assert.equal(opticCaption({kind:'mirror',name:'M',radius_mm:null},ui),'Current Flat · M');
});

const {presets,models} = JSON.parse(readFileSync(new URL('../../backend/app/workbench/element_catalog.json', import.meta.url)));
const card = id => PALETTE_ITEMS.find(item => item.id === id);
const fill = (id,draft) => customPrescription(card(id),draft,780,presets,models);

test('each single component accepts unchanged and cleared defaults without silently zeroing blank numbers', () => {
  for (const item of PALETTE_ITEMS.filter(row=>row.build && !row.action)) {
    const disguised = {...item, icon:'unrelated'};
    assert.deepEqual(opticFields(disguised,models,presets),opticFields(item,models,presets),item.id);
    assert.deepEqual(customPrescription(disguised,{},780,presets,models),fill(item.id,{}),item.id);
    const blank = Object.fromEntries(Object.keys(opticDraft(item,presets,models)).map(key=>[key,'  ']));
    const direct = fill(item.id,{});
    assert.ok(direct.model,item.id);
    assert.deepEqual(fill(item.id,blank),direct,item.id);
    const demo = item.build();
    for (const [key,value] of Object.entries(demo)) {
      if (key !== 'uid') assert.deepEqual(direct.model[key],value,item.id+' '+key);
    }
  }
});

test('manual lens is a real, separately editable element in standalone and chain placement', () => {
  const item = card('lens_thin');
  const {model} = fill(item.id,{name:'L1',focal_mm:'−73.5',width_mm:'12.7'});
  const spec = palettePrescription({...item,custom:model},presets);
  const standalone = appendOptic(emptyProject(),spec);
  const node = {uid:'relay',kind:'layout',project:emptyProject()};
  const placed = placeChainOptic({nodes:[node],edges:[]},node,null,spec);
  const element = placed.project.system.elements[0];
  assert.equal(placed.selection.uid,element.uid);
  assert.notEqual(standalone.system.elements[0].uid,element.uid);
  assert.equal(element.focal_mm,-73.5);
  assert.equal(element.clear_aperture.width_mm,12.7);
  assert.equal(withElementParameter(element,'focal_mm',88,780).focal_mm,88);
  assert.equal(element.focal_mm,-73.5);
  assert.equal(item.build().focal_mm,100);
});

test('signed mirror, plane, material index and explicit aperture are independent of defaults', () => {
  const thick = fill('lens_thick',{n:'1.68',length_mm:'8',front_radius_mm:null,back_radius_mm:'-42'}).model;
  assert.deepEqual(thick.index_reference,{model:null,wavelength_nm:780});
  assert.equal(thick.front_radius_mm,null);
  assert.equal(thick.back_radius_mm,-42);
  assert.equal(fill('mirror_convex',{radius_mm:'-380',aoi_deg:'14.8'}).model.radius_mm,-380);
  assert.equal(fill('mirror_oc',{radius_mm:null}).model.radius_mm,null);
  assert.equal(fill('stop',{width_mm:'0.75'}).model.clear_aperture.width_mm,.75);
  assert.equal(fill('cylindrical_lens',{tangential_dpt:'-8',sagittal_dpt:'4'}).model.prescription.parameters.sagittal_dpt,4);
});

test('invalid numbers, unsupported geometries and invalid ray matrices never leave the form', () => {
  for (const [id,key,value] of [
    ['mirror_concave','radius_mm','-50'],['mirror_convex','radius_mm','500'],['mirror_flat','aoi_deg','85'],
    ['lens_thin','focal_mm','0'],['lens_thick','front_radius_mm','0'],['grin','gradient_per_mm','1e-999'],
    ['plate','n','0.85'],['air_gap','length_mm','NaN'],['stop','width_mm','0'],['custom_abcd','D','2'],
  ]) assert.equal(fill(id,{[key]:value}).field,key,id+' '+key);
});

test('placement and inspector follow the model even for a newly introduced scalar', () => {
  const changed = {...models, lens:{parameters:['focal_mm','strength']}};
  const item = {build:()=>({name:'L',kind:'lens',focal_mm:15,strength:1.75})};
  assert.deepEqual(opticFields(item,changed,presets),[...elementParameters(item.build(),changed),'width_mm']);
  assert.equal(opticDraft(item,presets,changed).strength,'1.75');
  const {model}=customPrescription(item,{strength:'2.25'},780,presets,changed);
  assert.equal(model.strength,2.25);
  assert.equal(model.focal_mm,15);
});

test('registered devices retain installed recipe metadata and untouched parameters', () => {
  const item = card('cylindrical_lens');
  const installed = item.build();
  const recipe = installed.prescription;
  recipe.version = '2';
  Object.assign(recipe.parameters,{tilt:1,axis:'sagittal'});
  const catalog = {...presets,[item.presetKey]:installed};
  assert.ok(opticFields(item,models,catalog).includes('tilt'));
  assert.ok(!opticFields(item,models,catalog).includes('axis'));
  const {model} = customPrescription(item,{tilt:'-4'},780,catalog,models);
  assert.deepEqual(model.prescription,{...recipe,parameters:{...recipe.parameters,tilt:-4}});
  assert.equal(recipe.parameters.tilt,1);
});

test('3D insertion retains each distinct optic sharing a preset, and additional models', () => {
  const extra = {name:'new optic',kind:'lens',focal_mm:-35};
  const catalog={...presets,extra};
  const options=placementCards(PALETTE_ITEMS,catalog);
  for (const item of PALETTE_ITEMS.filter(row=>row.build&&!row.action&&row.id!=='air_gap'))
    assert.ok(options.includes(item),item.id);
  assert.ok(!options.includes(card('air_gap')));
  const extraCard = options.find(row=>row.presetKey==='extra');
  assert.deepEqual(customPrescription(extraCard,{},780,catalog,models).model,extra);
});
