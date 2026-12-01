// True when the view sync job (deploy/mv-sync) looks after this city's materialized views.
// The app then only reads them. Creating one here would give it different columns from the
// real view, and a refresh would only repeat the job's work inside a web request.
// Where the job is not installed or the check fails, the app behaves as it always did.
export async function viewsManagedByJob(db, schema) {
  try {
    const found = await db.query("SELECT to_regclass('mv_sync.enabled_city') IS NOT NULL AS installed");
    if (!found.rows[0]?.installed) return false;
    const { rows } = await db.query('SELECT 1 FROM mv_sync.enabled_city WHERE city = $1', [schema]);
    return rows.length > 0;
  } catch (err) {
    console.warn('Could not ask the view sync job about', schema, '-', err.message);
    return false;
  }
}
