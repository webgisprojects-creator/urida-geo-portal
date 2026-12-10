// Creates indexes on the INTEGER zone_no / ward_no columns of every city road table.
// The old indexes sit on the *_text backup columns after the integer migration.
// Dry-run by default; pass --execute to really create them.
// Usage: node src/scripts/add_zone_ward_indexes.js [--execute]
import { pool } from "../config/db.js";
import { citySchemaMap, getRoadTable } from "../config/cityConfig.js";

const execute = process.argv.includes("--execute");
console.log(execute ? "EXECUTE mode" : "DRY-RUN (nothing is changed; pass --execute to apply)");

try {
  for (const city of Object.keys(citySchemaMap)) {
    const table = getRoadTable(city);
    const [schema, name] = table.split(".");
    for (const col of ["zone_no", "ward_no"]) {
      const { rows } = await pool.query(
        `SELECT data_type FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = $2 AND column_name = $3`,
        [schema, name, col]
      );
      if (rows[0]?.data_type !== "integer") {
        console.log(`skip ${table}.${col} (${rows[0]?.data_type || "missing"})`);
        continue;
      }
      const sql = `CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_${name}_${col} ON ${table} (${col})`;
      console.log(sql);
      if (execute) {
        try {
          await pool.query(sql);
        } catch (err) {
          console.error(`  failed: ${err.message}`);
          process.exitCode = 1;
        }
      }
    }
  }
} finally {
  await pool.end();
}
