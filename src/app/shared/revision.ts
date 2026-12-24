/**
 * Update for a synced record. Every change, a delete included, has to advance `_version`:
 * it is how a device that was offline learns that its copy is out of date.
 */
export function revisionUpdate(
  data: Record<string, unknown> | undefined,
  set: Record<string, unknown> = {}
) {
  // Owned by the server, never by the request body.
  const { user, _id, __v, _version, _isDeleted, ...fields } = data ?? {};
  return {
    $set: {
      ...fields,
      ...set,
      _syncStatus: 'synced',
      _lastModified: new Date(),
    },
    $inc: { _version: 1 },
  };
}
