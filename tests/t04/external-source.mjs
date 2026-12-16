// Fixture validator. The serving Registry does not yet admit external sources.
export function fixtureExternalSource(value, allowedSchemes) {
  if (typeof value !== 'string' || value.length > 1024 || !Array.isArray(allowedSchemes)) return null;
  try {
    const uri = new URL(value);
    if (!allowedSchemes.includes(uri.protocol.slice(0, -1)) || !uri.hostname ||
        uri.username || uri.password || uri.search || uri.hash) return null;
    return value;
  } catch {
    return null;
  }
}
