export async function readFlights(request) {
  let result;
  try {
    result = await request('tools/call', { name: 'listFlights', arguments: {} }, true);
  } catch (error) {
    return { kind: 'rpc', error: error.message };
  }
  const text = result?.content?.[0]?.text;
  if (result?.isError) return { kind: 'tool', error: text || 'Tool error' };
  try {
    const rows = JSON.parse(text);
    if (Array.isArray(rows)) return { kind: 'array', flights: rows.length };
  } catch {}
  return { kind: 'payload', error: 'Expected a JSON array of flights' };
}
