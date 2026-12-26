// An invalid constraint must not disappear during JSON serialization.
function scalar(text) {
  const value = text.trim();
  return /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value) ? Number(value) : NaN;
}

const wavelength = n => n > 100 && n < 5000;

export function matchRequirement(form) {
  if (form.mode === 'crystal') {
    const pm = {lambda1_nm: scalar(form.lambda1)};
    if (!wavelength(pm.lambda1_nm)) return {error: 'badLambda'};
    if (form.lambda2.trim()) {
      pm.lambda2_nm = scalar(form.lambda2);
      if (!wavelength(pm.lambda2_nm)) return {error: 'badLambda'};
    }
    if (form.pmType) pm.pm_type = form.pmType;
    if (form.crystalMat) pm.crystal = form.crystalMat;
    return {requirement: {role: 'ui crystal match', phase_match: pm}};
  }

  const surface = {wavelength_nm: scalar(form.wavelength), function: form.functionName};
  if (!wavelength(surface.wavelength_nm)) return {error: 'badLambda'};
  if (form.minR.trim()) {
    const minimum = scalar(form.minR.trim().replace(/[%％]$/, ''));
    if (!(minimum >= 0 && minimum <= 100)) return {error: 'badReflectivity'};
    surface.min_R_pct = minimum;
  }
  const requirement = {role: 'ui match', surfaces: [surface]};
  const roc = form.roc.trim().toLowerCase();
  if (roc) {
    if (['flat', '平镜', '平', 'inf', '无限', '平面'].includes(roc)) requirement.roc_mm = 'flat';
    else {
      const radius = scalar(roc);
      if (!Number.isFinite(radius) || radius === 0) return {error: 'badRoc'};
      requirement.roc_mm = radius;
    }
  }
  if (form.minD.trim()) {
    const diameter = scalar(form.minD);
    if (!Number.isFinite(diameter) || diameter <= 0) return {error: 'badDiameter'};
    requirement.min_diameter_mm = diameter;
  }
  return {requirement};
}
