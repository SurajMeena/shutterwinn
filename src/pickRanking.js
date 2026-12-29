const finite = Number.isFinite;
const clamp = x => Math.max(0, Math.min(1, x));
const mean = values => values.length && values.every(finite)
  ? values.reduce((a, b) => a + b, 0) / values.length : null;

export const presets = {
  balanced: 'Balanced', me: 'Best of me', smile: 'Best smile', group: 'Everyone', technical: 'Technical quality', custom: 'Customize',
};
export const defaults = { smile: 3, eyes: 4, detail: 3, sharpness: 2, exposure: 2, framing: 1 };
const weights = {
  me: defaults,
  group: { smile: 2, eyes: 6, detail: 2, sharpness: 1, exposure: 1, framing: 1 },
  smile: { smile: 10, eyes: 2, detail: 1 },
  technical: { sharpness: 3, exposure: 2 },
};

function metrics(file, faces) {
  const q = file.quality;
  const sharp = q ? (.55 * q.sharpnessCenter + .45 * q.sharpness) / (1 + .5 * Math.max(0, q.noise - 1) ** 2) : file.focus;
  const clip = q ? q.highlightClip + q.shadowClip : file.clipping;
  const eyes = faces.map(f => f.eyes_open);
  return {
    eyes: finite(mean(eyes)) ? clamp(Math.min(...eyes) / 8) : null,
    smile: mean(faces.map(f => finite(f.smile) ? clamp((f.smile - 5) / 5) : null)),
    detail: mean(faces.map(f => f.detail)),
    sharpness: sharp,
    exposure: finite(clip) ? clamp(1 - 4 * clip) : null,
    framing: finite(file.facet?.composition) ? clamp(file.facet.composition / 10) : null,
  };
}

export function rankPhotos(photos, mode, matches, custom = defaults) {
  const rows = photos.map(photo => {
    const all = photo.file.faces || [];
    const faces = mode === 'me' ? (matches?.[photo.id] || []).map(i => all[i]).filter(Boolean) : all;
    return { ...photo, faces, values: metrics(photo.file, faces), good: [], caution: [] };
  });
  const largest = Math.max(0, ...rows.map(r => r.faces.length));
  const maxima = {};
  for (const key of ['detail', 'sharpness']) {
    maxima[key] = Math.max(0, ...rows.map(r => r.values[key]).filter(finite));
  }
  const prefs = weights[mode] || custom;
  const keys = Object.keys(prefs).filter(k => prefs[k] > 0 && rows.some(r => finite(r.values[k])));
  for (const row of rows) {
    const { values: v, faces, good, caution } = row;
    for (const key of Object.keys(maxima)) {
      if (finite(v[key])) v[key] = maxima[key] ? Math.sqrt(v[key] / maxima[key]) : null;
    }
    if (mode === 'me' && !faces.length) caution.push('No confident match');
    const personal = mode === 'me' && faces.length === 1;
    if (v.smile >= .3) good.push(personal ? 'Your smile is visible' : 'Visible smile');
    if (faces.some(f => finite(f.eyes_open) && f.eyes_open < 4)) caution.push('Possible blink');
    else if (v.eyes >= .75) good.push(personal ? 'Your eyes look open'
      : faces.length === 1 ? 'Eyes open' : mode === 'me' ? 'Selected people have open eyes' : 'Eyes open on all detected faces');
    else if (faces.length && v.eyes === null) caution.push('Eyes unclear');
    if (mode === 'me' && faces.length && row.file.faces.some(f =>
      !faces.includes(f) && finite(f.eyes_open) && f.eyes_open < 4)) caution.push('Someone else may be blinking');
    if (v.detail >= .95) good.push('Among the clearest faces in this set');
    else if (finite(v.detail) && v.detail < .65) caution.push('Softer facial detail');
    const technical = [];
    if (v.sharpness >= .96) technical.push('Among the sharpest in this set');
    else if (finite(v.sharpness) && v.sharpness < .65) caution.push('Softer than other frames');
    if (v.exposure >= .94) technical.push('Little clipping in light and dark areas');
    else if (finite(v.exposure) && v.exposure < .6) caution.push('Some light or dark detail lost');
    if (mode === 'technical') good.unshift(...technical);
    else good.push(...technical);
    if (v.framing >= .8) good.push('Strong framing');
    if (mode === 'group' && faces.length < largest) caution.push('Fewer faces detected');
    row.eligible = keys.some(k => finite(v[k])) && (mode !== 'me' || faces.length > 0)
      && (mode !== 'smile' || finite(v.smile)) && (mode !== 'group' || faces.length > 0);
    // Unknown expression measurements contribute no positive evidence.
    row.contributions = Object.fromEntries(keys.map(k => [k, prefs[k] * (v[k] ?? 0)]));
    row.score = Object.values(row.contributions).reduce((sum, n) => sum + n, 0);
    if (mode === 'group' && largest) row.score *= faces.length / largest;
  }
  if (mode !== 'balanced') rows.sort((a, b) => Number(b.eligible) - Number(a.eligible)
    || (a.eligible ? b.score - a.score : 0));
  return rows;
}

const advantages = {
  smile: 'a more visible smile', eyes: 'more open eyes', detail: 'clearer facial detail',
  sharpness: 'sharper detail', exposure: 'less clipping', framing: 'stronger framing',
};

export function pickReason(row, other, mode) {
  if (!other) return [presets[mode], ...row.good, ...row.caution].join(' · ');
  const name = other.file.name;
  if (Math.abs(row.score - other.score) < .01) return `Nearly tied with ${name} for this preference. Compare both frames.`;
  const gains = Object.entries(row.contributions)
    .filter(([key]) => finite(other.values[key])).map(([key, value]) => [advantages[key], value - other.contributions[key]])
    .filter(([, gain]) => gain > .01).sort((a, b) => b[1] - a[1]).map(([label]) => label);
  if (mode === 'group' && row.faces.length > other.faces.length) gains.unshift('more detected faces');
  return gains.length ? `Compared with ${name}, this frame has ${gains.slice(0, 2).join(' and ')}.` : presets[mode];
}
