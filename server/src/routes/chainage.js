import "dotenv/config";
import express from "express";
import { pool as pool1 } from "../config/db.js";
import { verifyToken } from "../middleware/authMiddleware.js";
import { authorizeCityAccess } from "../utils/cityAccess.js";
import { citySchemaMap } from "../config/cityConfig.js";
import { createChainageReadiness } from "../services/chainageReadiness.js";
import { findPatchWithSameRange } from "../utils/patchRange.js";

const router = express.Router();

// Every route below reads or writes real patch/chainage data and was
// reachable with no auth at all (unlike roadNetwork.js/cityRoutes.js, which
// both gate themselves the same way). Every real path into this feature —
// including the KMC mobile deep-link — already goes through the app's
// normal login first (client/src/App.js's <Protected> wraps /chainage and
// redirects unauthenticated visitors to log in before they ever reach this
// UI), so requiring a valid session here is transparent to real users.
//
// verifyToken is applied per-route below, NOT as a blanket `router.use()`.
// This router (like tiles.js/wfsCache.js) is mounted at the app root with
// no path prefix (`app.use(chainageRoutes)` in app.js), because its own
// routes are already fully-qualified (/api/chainage/..., /api/create-patch,
// etc.) — a blanket `router.use(verifyToken)` here would run for *every*
// request that reaches this router, including the bare `/` page-shell
// request and every other router's routes mounted after it in app.js
// (confirmed live: it broke the app shell and would have also gated
// telemetry.js's deliberately-public endpoint). Route-level middleware only
// runs when that specific route actually matches.

const requiredDbEnv = ["DB_HOST", "DB_PORT", "DB_NAME", "DB_USER", "DB_PASS"];

const missingDbEnv = requiredDbEnv.filter((key) => !process.env[key]);

if (missingDbEnv.length > 0) {
    throw new Error(
        `Missing required database environment variables: ${missingDbEnv.join(", ")}`
    );
}

const unavailableMessage = (city) =>
    `Chainage is still in progress for ${city || "this city"}. You can continue using other map features.`;

const isMissingRelationError = (err) => err?.code === "42P01";

const sendFeatureUnavailable = (res, city, feature = "Chainage") => res.status(503).json({
    error: "FEATURE_IN_PROGRESS",
    feature,
    city,
    message: unavailableMessage(city),
});

// const chainageDbConfig = {
//     kanpur: {
//         table: "Kanpur.interpolatedpoints",
//         roadIdColumn: "road_id",
//         distanceColumn: "distance",
//     },
//     lucknow: {
//         table: "lucknow_interpolatedpoints",
//         roadIdColumn: "road_id",
//         distanceColumn: "distance",
//     },
//     agra: {
//         table: 'agra."agr-points"',
//         roadIdColumn: "road_id",
//         distanceColumn: "distance",
//     },
// };

export const chainageDbConfig = {
    kanpur: {
        schema: "kanpur",
        chainageTable: "Kanpur.chainage_points",
        segmentTable: "Kanpur.knn_chainage_segments_clean",
        roadIdColumn: "road_id",
        distanceColumn: "distance",
        segmentIdColumn: "segment_id",
    },
    // lucknow: not verified as working chainage data yet. Client-side
    // chainageCityConfig.js (client/src/assets/configs/chainageCityConfig.js)
    // also has no lucknow entry — keep both in sync. Re-add once confirmed.
    // lucknow: {
    //     schema: "lucknow",
    //     chainageTable: "lucknow_interpolatedpoints",
    //     segmentTable: "lucknow.segmentszone2roads",
    //     roadIdColumn: "road_id",
    //     distanceColumn: "distance",
    //     segmentIdColumn: "segment_id",
    // },
    agra: {
        schema: "agra",
        chainageTable: 'agra.agra_points',
        segmentTable: 'agra.agra_seg1',
        roadIdColumn: "road_id",
        distanceColumn: "distance",
        segmentIdColumn: "segment_id",
    },

    ghaziabad: {
        schema: "ghaziabad",
        chainageTable: 'ghaziabad.chainage_points_4326',
        segmentTable: 'ghaziabad.chainage_segment_4326',
        roadIdColumn: "road_id",
        distanceColumn: "distance",
        segmentIdColumn: "segment_id",
    },
};
// Cities with no entry above are auto-discovered: chainage switches on by itself
// once the DB tables and GeoServer layers exist (see services/chainageReadiness.js).
const lastLogged = new Map();
export const chainageReadiness = createChainageReadiness({
    pool: pool1,
    baseUrl: process.env.GEOSERVER_PROXY_TARGET || "http://localhost:8080/geoserver",
    staticConfig: chainageDbConfig,
    onError: (city, err) => {
        const t = Date.now();
        if (t - (lastLogged.get(city) || 0) < 60000) return;
        lastLogged.set(city, t);
        console.error(`chainage readiness check failed for ${city}:`, err?.message || err);
    },
});

export const resolveChainageCfg = async (city) => (await chainageReadiness.resolveChainageCfg(city)).cfg || null;

// Returns the cfg, or sends the response (400 unknown city / 503 not ready) and returns null.
// `need` lists optional features the city must have (patch/project tables that are really usable). Kanpur is never
// gated, and a static city is only gated when its check succeeded and measured the feature as missing.
async function loadCfg(res, city, feature, invalidMsg, need = []) {
    const r = await chainageReadiness.resolveChainageCfg(city, need.length > 0);
    if (r.unknown) {
        res.status(400).json({ error: invalidMsg });
        return null;
    }
    if (!r.cfg || (r.features && need.some((k) => !r.features[k]))) {
        sendFeatureUnavailable(res, city, feature);
        return null;
    }
    return r.cfg;
}

router.get("/api/chainage-status/:city", verifyToken, async (req, res) => {
    const city = authorizeCityAccess(req, res, req.params.city);
    if (!city) return;
    if (!Object.hasOwn(citySchemaMap, city)) return res.status(400).json({ error: "Invalid city" });
    res.set("Cache-Control", "no-store");
    res.json(chainageReadiness.publicStatus(await chainageReadiness.getStatus(city)));
});

router.get("/api/chainage/:city/:roadId", verifyToken, async (req, res) => {
    const city = authorizeCityAccess(req, res, req.params.city);
    if (!city) return;
    const roadId = String(req.params.roadId || "").trim();

    const cfg = await loadCfg(res, city, "Chainage", "Unsupported city");
    if (!cfg) return;

    if (!roadId) {
        return res.status(400).json({ error: "roadId is required" });
    }

    try {
        const query = `
    SELECT ${cfg.distanceColumn} AS distance
    FROM ${cfg.chainageTable}
    WHERE ${cfg.roadIdColumn} = $1
    ORDER BY ${cfg.distanceColumn}
`;

        const result = await pool1.query(query, [roadId]);

        console.log("API HIT:", city, roadId, result.rows.length);

        res.json(result.rows);
    } catch (err) {
        if (isMissingRelationError(err)) {
            return sendFeatureUnavailable(res, city, "Chainage");
        }
        res.status(500).json({ error: "Unable to load chainage data" });
    }
});

// router.post("/api/create-patch", verifyToken, async (req, res) => {
//     const { city, road_id, startPoint, endPoint } = req.body;

//     const cityKey = city?.toLowerCase();
//     const cfg = chainageDbConfig[cityKey];

//     if (!cfg) return res.status(400).json({ error: "Invalid city" });

//     const start = Number(startPoint);
//     const end = Number(endPoint);

//     if (!road_id || isNaN(start) || isNaN(end)) {
//         return res.status(400).json({ error: "Invalid input" });
//     }

//     if (start >= end) {
//         return res.status(400).json({ error: "Invalid range" });
//     }

//     const patchId = `${road_id}P${start}T${end}`;

//     const startSeg = start + 10;
//     const endSeg = end;

//     const client = await pool1.connect();

//     try {
//         await client.query("BEGIN");

//         const segQuery = `
//       SELECT *
//         FROM ${cfg.segmentTable}
//         WHERE ${cfg.roadIdColumn} = $1
//         AND CAST(split_part(${cfg.segmentIdColumn}, 'S', 2) AS INTEGER)
//         BETWEEN $2 AND $3
//         ORDER BY CAST(split_part(${cfg.segmentIdColumn}, 'S', 2) AS INTEGER)
//     `;

//         const segRes = await client.query(segQuery, [
//             road_id,
//             startSeg,
//             endSeg,
//         ]);

//         if (segRes.rows.length === 0) {
//             throw new Error("No segments found");
//         }

//         const insertQuery = `
//         INSERT INTO ${cfg.schema}.patch_table
//         (patch_id, road_id, segment_id, geom, attributes)
//         VALUES ($1, $2, $3, $4, $5)
//     `;

//         for (const row of segRes.rows) {
//             await client.query(insertQuery, [
//                 patchId,
//                 row[cfg.roadIdColumn],
//                 row[cfg.segmentIdColumn],
//                 row.geom || null,
//                 row,
//             ]);
//         }

//         await client.query("COMMIT");

//         res.json({
//             success: true,
//             patch_id: patchId,
//             inserted: segRes.rows.length,
//             schema: cfg.schema,
//         });

//     } catch (err) {
//         await client.query("ROLLBACK");
//         console.error(err.message);
//         res.status(500).json({ error: err.message });
//     } finally {
//         client.release();
//     }
// });


/* CREATE PATCH */
// Read-only preview of the segments a patch would cover for a given
// road/chainage range, without writing anything — used to show the user an
// exact map/image preview before they confirm "Save" on /api/create-patch,
// which runs the same range query but inside an insert transaction.
router.get("/api/patch-preview/:city/:roadId", verifyToken, async (req, res) => {
    const cityKey = authorizeCityAccess(req, res, req.params.city);
    if (!cityKey) return;
    const roadId = String(req.params.roadId || "").trim();
    const cfg = await loadCfg(res, cityKey, "Chainage patch preview", "Invalid city");
    if (!cfg) return;
    if (!roadId) return res.status(400).json({ error: "roadId is required" });

    const start = Number(req.query.start);
    const end = Number(req.query.end);

    if (Number.isNaN(start) || Number.isNaN(end)) {
        return res.status(400).json({ error: "Invalid input" });
    }
    if (start >= end) {
        return res.status(400).json({ error: "Invalid range" });
    }

    try {
        // Every caller of this endpoint (single-road preview, multi-road
        // preview, the client's chainage-points/junction loader) only ever
        // reads segment_id and the geometry off each row — SELECT * was
        // pulling every other column in the segment table across
        // potentially hundreds of rows for a single "open this road's
        // chainage panel" click, which is the main reason those points/
        // labels were slow to appear. road_id is kept too (cheap, and
        // occasionally useful for callers that want to sanity-check it).
        const segQuery = `
            SELECT ${cfg.segmentIdColumn} AS segment_id, ${cfg.roadIdColumn} AS road_id, ST_AsGeoJSON(geom) AS geojson
            FROM ${cfg.segmentTable}
            WHERE ${cfg.roadIdColumn} = $1
            AND CAST(split_part(${cfg.segmentIdColumn}, 'S', 2) AS NUMERIC) > $2
            AND CAST(split_part(${cfg.segmentIdColumn}, 'S', 2) AS NUMERIC) <= $3
            ORDER BY CAST(split_part(${cfg.segmentIdColumn}, 'S', 2) AS NUMERIC)
        `;

        const segRes = await pool1.query(segQuery, [roadId, start, end]);

        res.json({
            road_id: roadId,
            start,
            end,
            count: segRes.rows.length,
            data: segRes.rows,
        });
    } catch (err) {
        if (isMissingRelationError(err)) {
            return sendFeatureUnavailable(res, cityKey, "Chainage patch preview");
        }
        res.status(500).json({ error: "Unable to load patch preview" });
    }
});

// Projects (and officers) a patch was already submitted under, so a duplicate
// range tells the officer where the existing patch came from.
async function findPatchProjects(db, schema, roadId, patchId) {
    try {
        const r = await db.query(
            `SELECT DISTINCT project_id, user_id FROM ${schema}.project_table
             WHERE road_id = $1 AND patch_id = $2 ORDER BY project_id`,
            [roadId, patchId]
        );
        return r.rows;
    } catch {
        return [];
    }
}

router.post("/api/create-patch", verifyToken, async (req, res) => {
    const { city, road_id, startPoint, endPoint } = req.body;

    const cityKey = authorizeCityAccess(req, res, city);
    if (!cityKey) return;
    const cfg = await loadCfg(res, cityKey, "Chainage patch creation", "Invalid city", ["patches"]);
    if (!cfg) return;

    const start = Number(startPoint);
    const end = Number(endPoint);

    if (!road_id || Number.isNaN(start) || Number.isNaN(end)) {
        return res.status(400).json({ error: "Invalid input" });
    }

    if (start >= end) {
        return res.status(400).json({ error: "Invalid range" });
    }

    const patchId = `${road_id}P${start}T${end}`;
    const client = await pool1.connect();

    try {
        await client.query("BEGIN");

        const existingPatchRes = await client.query(
    `
    SELECT patch_id
    FROM ${cfg.schema}.patch_table
    WHERE patch_id = $1
    AND road_id = $2
    LIMIT 1
    `,
    [patchId, road_id]
);

if (existingPatchRes.rows.length > 0) {
    const projects = await findPatchProjects(client, cfg.schema, road_id, patchId);
    await client.query("ROLLBACK");

    return res.status(409).json({
        success: false,
        alreadyExists: true,
        patch_id: patchId,
        projects,
        message: "Patch already exists. Please select it from the checkbox list."
    });
}

        // Same road and same numeric range under another id style (e.g. P0.0T130.0 vs P0T130).
        const roadPatchesRes = await client.query(
            `SELECT DISTINCT patch_id FROM ${cfg.schema}.patch_table WHERE road_id = $1`,
            [road_id]
        );
        const samePatchId = findPatchWithSameRange(roadPatchesRes.rows.map((r) => r.patch_id), start, end);
        if (samePatchId) {
            const projects = await findPatchProjects(client, cfg.schema, road_id, samePatchId);
            await client.query("ROLLBACK");
            return res.status(409).json({
                success: false,
                alreadyExists: true,
                patch_id: samePatchId,
                projects,
                message: "Patch already exists. Please select it from the checkbox list."
            });
        }

        const segQuery = `
      SELECT *
        FROM ${cfg.segmentTable}
        WHERE ${cfg.roadIdColumn} = $1
        AND CAST(split_part(${cfg.segmentIdColumn}, 'S', 2) AS NUMERIC) > $2
        AND CAST(split_part(${cfg.segmentIdColumn}, 'S', 2) AS NUMERIC) <= $3
        ORDER BY CAST(split_part(${cfg.segmentIdColumn}, 'S', 2) AS NUMERIC)
    `;

        const segRes = await client.query(segQuery, [road_id, start, end]);

        if (segRes.rows.length === 0) {
            throw new Error("No segments found");
        }

        const insertQuery = `
        INSERT INTO ${cfg.schema}.patch_table
        (patch_id, road_id, segment_id, geom, attributes)
        VALUES ($1, $2, $3, $4, $5)
    `;

        for (const row of segRes.rows) {
            await client.query(insertQuery, [
                patchId,
                row[cfg.roadIdColumn],
                row[cfg.segmentIdColumn],
                row.geom || null,
                row,
            ]);
        }

        await client.query("COMMIT");

        res.json({
            success: true,
            patch_id: patchId,
            inserted: segRes.rows.length,
            schema: cfg.schema,
        });
    } catch (err) {
        await client.query("ROLLBACK");
        if (isMissingRelationError(err)) {
            return sendFeatureUnavailable(res, cityKey, "Chainage patch creation");
        }
        // 23505 = unique_violation on patch_table_natural_key. The SELECT
        // pre-check above is a fast path, not a guarantee — two concurrent
        // requests for the same range can both pass it before either
        // commits. The DB constraint is the real guard; when it fires, this
        // returns the exact same response the pre-check already returns, so
        // no frontend change is needed for either path.
        if (err?.code === "23505") {
            return res.status(409).json({
                success: false,
                alreadyExists: true,
                patch_id: patchId,
                message: "Patch already exists. Please select it from the checkbox list.",
            });
        }
        res.status(500).json({ error: "Unable to create patch" });
    } finally {
        client.release();
    }
});

router.get("/api/patches/:city/:roadId", verifyToken, async (req, res) => {
    const city = authorizeCityAccess(req, res, req.params.city);
    if (!city) return;
    const roadId = String(req.params.roadId || "").trim();

    const cfg = await loadCfg(res, city, "Chainage patches", "Invalid city");
    if (!cfg) return;

    try {
        // projects: every (project_id, user_id) this patch was submitted under; [] = created, never submitted.
        const query = `
        SELECT p.patch_id, p.segment_id, ST_AsGeoJSON(p.geom) AS geom,
               COALESCE(pr.projects, '[]'::jsonb) AS projects
        FROM ${cfg.schema}.patch_table p
        LEFT JOIN (
            SELECT patch_id,
                   jsonb_agg(DISTINCT jsonb_build_object('project_id', project_id, 'user_id', user_id)) AS projects
            FROM ${cfg.schema}.project_table
            WHERE road_id = $1
            GROUP BY patch_id
        ) pr ON pr.patch_id = p.patch_id
        WHERE p.road_id = $1
    `;

        const result = await pool1.query(query, [roadId]);

        res.json({
            exists: result.rows.length > 0,
            count: result.rows.length,
            data: result.rows,
        });

    } catch (err) {
        if (isMissingRelationError(err)) {
            return sendFeatureUnavailable(res, city, "Chainage patches");
        }
        res.status(500).json({ error: "Unable to load patches" });
    }
});

router.post("/api/patch-segments", verifyToken, async (req, res) => {
    const { city, patchIds } = req.body;

    const cityKey = authorizeCityAccess(req, res, city);
    if (!cityKey) return;
    const cfg = await loadCfg(res, cityKey, "Chainage patch segments", "Invalid city");
    if (!cfg) return;

    if (!patchIds || patchIds.length === 0) {
        return res.status(400).json({ error: "No patchIds provided" });
    }

    try {
        const query = `
        SELECT p.patch_id,p.segment_id,
        s.*
        FROM ${cfg.schema}.patch_table p
        JOIN ${cfg.segmentTable} s
        ON p.segment_id = s.${cfg.segmentIdColumn}
        WHERE p.patch_id = ANY($1)
        ORDER BY p.patch_id, p.segment_id
    `;

        const result = await pool1.query(query, [patchIds]);

        res.json(result.rows);

    } catch (err) {
        if (isMissingRelationError(err)) {
            return sendFeatureUnavailable(res, city, "Chainage patch segments");
        }
        res.status(500).json({ error: "Unable to load patch segments" });
    }
});

// router.get("/api/chainage-search/:city", verifyToken, async (req, res) => {
//     const city = req.params.city?.toLowerCase();
//     const q = req.query.q || "";

//     const cfg = chainageDbConfig[city];
//     if (!cfg) return res.status(400).json({ error: "Invalid city" });

//     try {
//         const query = `
//         SELECT DISTINCT road_id, road_name
//         FROM ${cfg.segmentTable}
//         WHERE LOWER(road_name) LIKE LOWER($1)
//         LIMIT 20
//     `;

//         const result = await pool1.query(query, [`%${q}%`]);

//         res.json(result.rows);
//     } catch (err) {
//         console.error(err);
//         res.status(500).json({ error: "Search error" });
//     }
// });

router.get("/api/chainage-search/:city", verifyToken, async (req, res) => {
    const city = authorizeCityAccess(req, res, req.params.city);
    if (!city) return;
    const q = req.query.q || "";

    const cfg = await loadCfg(res, city, "Chainage search", "Invalid city");
    if (!cfg) return;

    try {
        const query = `
        WITH matched_roads AS (
            SELECT
                road_id,
                road_name,
                ward_no,
                ST_Centroid(ST_Collect(geom)) AS center
            FROM ${cfg.segmentTable}
            WHERE road_name ILIKE $1
            GROUP BY road_id, road_name, ward_no
            ORDER BY road_name
            LIMIT 20
        )
        SELECT
            road_id,
            road_name,
            ward_no,
            ST_X(center) AS lon,
            ST_Y(center) AS lat
        FROM matched_roads
`;
        const result = await pool1.query(query, [`%${q}%`]);

        res.json(result.rows);
    } catch (err) {
        if (isMissingRelationError(err)) {
            return sendFeatureUnavailable(res, city, "Chainage search");
        }
        res.status(500).json({ error: "Unable to search chainage roads" });
    }
});

router.post("/api/map-project-patches", verifyToken, async (req, res) => {
    const { city, project_id, user_id, patchIds } = req.body;

    const cityKey = authorizeCityAccess(req, res, city);
    if (!cityKey) return;
    const cfg = await loadCfg(res, cityKey, "Project patch mapping", "Invalid city", ["patches","projects"]);
    if (!cfg) return;

    if (!project_id || !user_id || !patchIds || patchIds.length === 0) {
        return res.status(400).json({ error: "Missing required fields" });
    }

    try {
        // One statement: a patch already mapped to this project by a different user is
        // reported in `skipped` and not inserted again. An exact repeat by the same user
        // still hits ON CONFLICT (project_id, user_id, road_id, patch_id) and is a no-op.
        // Mapping the same patch to another project is unchanged. Two different users
        // mapping at the very same instant could still both insert (no unique key covers it).
        const query = `
            WITH wanted AS (
                SELECT p.road_id, p.patch_id
                FROM ${cfg.schema}.patch_table p
                WHERE p.patch_id = ANY($3)
                GROUP BY p.road_id, p.patch_id
            ),
            taken AS (
                SELECT DISTINCT ON (w.road_id, w.patch_id)
                       w.road_id, w.patch_id, pt.user_id AS mapped_by
                FROM wanted w
                JOIN ${cfg.schema}.project_table pt
                  ON pt.project_id = $1::int AND pt.road_id = w.road_id AND pt.patch_id = w.patch_id
                 AND pt.user_id <> $2::text
                ORDER BY w.road_id, w.patch_id, pt.created_at
            ),
            ins AS (
                INSERT INTO ${cfg.schema}.project_table
                    (project_id, user_id, road_id, patch_id, created_at)
                SELECT $1::int, $2::text, w.road_id, w.patch_id, NOW()
                FROM wanted w
                WHERE NOT EXISTS (SELECT 1 FROM taken t WHERE t.road_id = w.road_id AND t.patch_id = w.patch_id)
                ON CONFLICT (project_id, user_id, road_id, patch_id) DO NOTHING
            )
            SELECT road_id, patch_id, mapped_by FROM taken
        `;

        const result = await pool1.query(query, [
            Number(project_id),
            String(user_id),
            patchIds
        ]);

        if (result.rows.length > 0) {
            return res.json({
                success: true,
                skipped: result.rows.map((r) => ({ patch_id: r.patch_id, road_id: r.road_id, mapped_by: r.mapped_by })),
            });
        }
        res.json({ success: true });

    } catch (err) {
        if (isMissingRelationError(err)) {
            return sendFeatureUnavailable(res, cityKey, "Project patch mapping");
        }
        res.status(500).json({ error: "Failed to map project patches" });
    }
});


router.post("/api/grouped-patches-by-selection", verifyToken, async (req, res) => {
    const { city, project_id, patchIds } = req.body;

    const cityKey = authorizeCityAccess(req, res, city);
    if (!cityKey) return;
    const cfg = await loadCfg(res, cityKey, "Grouped patches", "Invalid city", ["patches","projects"]);
    if (!cfg) return;

    if (!project_id || !patchIds || patchIds.length === 0) {
        return res.status(400).json({ error: "Missing project_id or patchIds" });
    }

    try {
        const query = `
    SELECT
        x.patch_id,
        x.road_id,
        array_agg(
            x.segment_id
            ORDER BY x.seg_no
        ) AS segments
    FROM (
        SELECT DISTINCT
            p.patch_id,
            p.road_id,
            p.segment_id,
            CAST(split_part(p.segment_id, 'S', 2) AS NUMERIC) AS seg_no
        FROM ${cfg.schema}.patch_table p
        WHERE p.patch_id = ANY($2)
        AND EXISTS (
            SELECT 1
            FROM ${cfg.schema}.project_table pr
            WHERE pr.project_id = $1
            AND pr.patch_id = p.patch_id
            AND pr.road_id = p.road_id
        )
    ) x
    GROUP BY x.patch_id, x.road_id
    ORDER BY x.road_id, x.patch_id
`;

        const result = await pool1.query(query, [
            Number(project_id),
            patchIds
        ]);

        res.json({
            project_id,
            total_patches: result.rowCount,
            patches: result.rows
        });

    } catch (err) {
        if (isMissingRelationError(err)) {
            return sendFeatureUnavailable(res, cityKey, "Grouped patches");
        }
        res.status(500).json({ error: "Failed to fetch grouped patches" });
    }
});

export default router;
