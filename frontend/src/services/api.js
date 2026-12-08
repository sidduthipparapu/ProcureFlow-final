export async function api(path, options = {}) {
  const response = await fetch(`/api${path}`, { ...options, credentials: 'same-origin', headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...options.headers } });
  let data;
  try { data = await response.json(); }
  catch {
    const error = new Error(response.ok ? 'The server returned an invalid response. Check that the backend is running and retry.' : `Request failed (${response.status})`);
    error.status = response.status;
    throw error;
  }
  if (!response.ok) { const error = new Error(data?.message || `Request failed (${response.status})`); error.status = response.status; throw error; }
  if (data === null || typeof data !== 'object') throw new Error('The server returned an invalid response. Retry the request.');
  return data;
}
