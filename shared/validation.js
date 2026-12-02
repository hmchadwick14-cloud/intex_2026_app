export const types = ['visit', 'people served', 'business metrics', 'story'];
export const metricNames = ['people served', 'employees', 'hours', 'monthly revenue'];
export const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
export const positiveId = value => Number.isSafeInteger(value) && value > 0 && value <= 2147483647;
export function validConsent(c) {
  return c && typeof c.person === 'string' && c.person.trim().length > 0 && c.person.length <= 255 &&
    typeof c.giver === 'string' && c.giver.trim().length > 0 && c.giver.length <= 255 &&
    c.obtained === true && typeof c.at === 'string' && Number.isFinite(Date.parse(c.at)) &&
    Date.parse(c.at) <= Date.now() + 300000 && typeof c.child === 'boolean' &&
    typeof c.guardian === 'boolean' && (!c.child || c.guardian) &&
    typeof c.publication === 'boolean' && typeof c.withdrawn === 'boolean';
}
export function validateEntry(e) {
  const errors = [];
  if (!e || typeof e !== 'object') return ['Invalid report.'];
  if (!uuid(e.id)) errors.push('Invalid report identifier.');
  if (!['project', 'business'].includes(e.subjectKind) || !positiveId(e.subjectId)) errors.push('Select a project or business.');
  if (!positiveId(e.pillarId)) errors.push('Select a pillar.');
  if (e.taskId != null && !positiveId(e.taskId)) errors.push('Invalid assigned report.');
  if (!types.includes(e.type)) errors.push('Select an entry type.');
  if (typeof e.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(e.date) ||
    !Number.isFinite(Date.parse(e.date)) || new Date(e.date).toISOString().slice(0, 10) !== e.date || e.date > new Date(Date.now() + 86400000).toISOString().slice(0, 10)) errors.push('Enter a valid activity date.');
  if (typeof e.latitude !== 'number' || !Number.isFinite(e.latitude) || Math.abs(e.latitude) > 90 ||
    typeof e.longitude !== 'number' || !Number.isFinite(e.longitude) || Math.abs(e.longitude) > 180) errors.push('Capture GPS or enter valid coordinates.');
  if (typeof e.description !== 'string' || e.description.length > 10000 || typeof e.note !== 'string' || e.note.length > 10000) errors.push('Description and notes must be under 10,000 characters each.');
  if (!e.metrics || typeof e.metrics !== 'object' || Array.isArray(e.metrics)) errors.push('Invalid metrics.');
  else {
    for (const [name, value] of Object.entries(e.metrics)) {
      if (!metricNames.includes(name) || typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 9999999999.99 ||
        (['people served', 'employees'].includes(name) && !Number.isInteger(value)) || Math.abs(value * 100 - Math.round(value * 100)) > 0.001) errors.push(`Invalid ${name} metric.`);
    }
    const required = e.type === 'people served' ? ['people served'] : e.type === 'business metrics' ? ['employees', 'hours', 'monthly revenue'] : [];
    if (required.some(name => e.metrics[name] == null)) errors.push('Complete the required metrics.');
  }
  if (!Array.isArray(e.photos) || e.photos.length > 10 || e.photos.some(p => !uuid(p.id) || typeof p.alt !== 'string' || p.alt.length > 500 || typeof p.noPeople !== 'boolean' || !Array.isArray(p.consents) || p.consents.length > 30 || (p.noPeople ? p.consents.length !== 0 : !p.consents.length) || p.consents.some(c => !validConsent(c))) || new Set(e.photos?.map(p => p.id)).size !== e.photos?.length) errors.push('Record consent for every person in each photo, or confirm no people are shown.');
  if (!Array.isArray(e.storyConsents) || e.storyConsents.length > 30 || e.storyConsents.some(c => !validConsent(c)) || (e.type === 'story' && (!e.description?.trim() || !e.storyConsents.length))) errors.push('Stories need a description and consent for every subject.');
  return errors;
}
export const mergeFields = ['subjectKind', 'subjectId', 'pillarId', 'date', 'type', 'latitude', 'longitude', 'metrics', 'description', 'note', 'storyConsents', 'photos'];
export function mergeVersions(mine, theirs, choices) {
  const result = { ...mine };
  for (const field of mergeFields) result[field] = structuredClone(choices[field] === 'theirs' ? theirs[field] : mine[field]);
  if (choices.photos === 'both') result.photos = [...mine.photos, ...theirs.photos.filter(p => !mine.photos.some(m => m.id === p.id))];
  return result;
}
