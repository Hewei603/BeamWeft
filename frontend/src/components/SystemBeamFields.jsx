import React, {useLayoutEffect, useRef} from 'react';
import {BeamSourceFields} from './BeamSourceFields';
import {setMainSource, sourceFromScalars, wavelengthControl} from './mainBeamSource';
import {useUiText} from '../LanguageContext';
import ScrubNumber from './ScrubNumber';

export default function SystemBeamFields({system, change, prefix = ''}) {
  const ui=useUiText();
  const sourcePanel = useRef(null), refocusM2 = useRef(false);
  const explicit = system.mode === 'single_pass' && system.source;
  const axisPrefix = prefix || '主光路 ';
  useLayoutEffect(() => {
    if (!refocusM2.current) return;
    refocusM2.current = false;
    sourcePanel.current?.querySelector('[aria-label="'+axisPrefix+'T M²"]')?.focus();
  }, [explicit,axisPrefix]);
  const wave = wavelengthControl(system.wavelength_nm);
  const fields = [
    ['wavelength_nm', ui('波长 / nm','Wavelength / nm'), '', wave.min, wave.max, wave.step, 1064],
    ...(system.mode === 'single_pass' && !explicit ? [
      ['input_radius_mm', ui('束腰半径 / mm','Waist radius / mm'), '', 0.001, undefined, 0.02, 0.5],
      ['input_curvature_mm', ui('波前曲率 R / mm','Wavefront R / mm'), ui('束腰','Waist'), undefined, undefined, 5, 200],
      ['beam_quality_m2', 'M²', '', 1, undefined, 0.05, 1],
    ] : []),
  ];
  function setField(key, value) {
    if (key === 'beam_quality_m2' && value === null) {
      const source = sourceFromScalars(system);
      refocusM2.current = true;
      change(setMainSource(system,{tangential:{...source.tangential,m2:null}}));
    } else change({...system,[key]:value});
  }
  return <div className="compact-fields">
    {fields.map(([key, label, placeholder, min, max, step, defVal]) => (
      <ScrubNumber
        key={key}
        label={label}
        accessibleName={prefix + label}
        value={system[key] ?? (key === 'beam_quality_m2' && !Object.hasOwn(system,key) ? 1 : null)}
        placeholder={placeholder}
        min={min}
        max={max}
        step={step}
        scrubRange={key === 'wavelength_nm' ? wave.range : undefined}
        defaultScrubValue={defVal}
        onChange={val => setField(key, val)}
      />
    ))}
    {explicit ? <div ref={sourcePanel} className="op-main-source">
      <BeamSourceFields source={system.source} accessiblePrefix={axisPrefix} change={source=>change(setMainSource(system,source))}/>
    </div> : system.mode==='single_pass' && <button type="button" className="btn btn-secondary btn-compact"
      onClick={()=>change(setMainSource(system,sourceFromScalars(system)))}>{ui('切换 T/S 独立光源编辑','Edit T/S axes separately')}</button>}
  </div>;
}
