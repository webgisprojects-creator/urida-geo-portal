import "dotenv/config";
import express from "express";
import { pool as pool1 } from "../config/db.js";
import { verifyToken } from "../middleware/authMiddleware.js";
import { authorizeCityAccess } from "../utils/cityAccess.js";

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
// Junction-point detection between two selected roads, for the multi-road
// Chainage workflow (Road 1: start -> junction, Road 2: junction -> end).
// Read-only — the actual save still goes through the existing single-road
// /api/create-patch, called twice by the client (once per road) with the
// junction chainage as the shared boundary. That means a junction-based
// patch is just two ordinary patch_table rows, no schema change, no new
// write path here.
//
// MUST be registered before /api/chainage/:city/:roadId below — Express
// matches routes in declaration order, and :roadId is a wildcard that
// would otherwise swallow this request with roadId="junction" (confirmed
// live: it did, silently returning an empty chainage-points array instead
// of ever reaching this handler).
router.get("/api/chainage/:city/junction", verifyToken, async (req, res) => {
    const city = authorizeCityAccess(req, res, req.params.city);
    if (!city) return;
    const cfg = chainageDbConfig[city];
    if (!cfg) return res.status(400).json({ error: "Unsupported city" });

    const road1 = String(req.query.road1 || "").trim();
    const road2 = String(req.query.road2 || "").trim();
    if (!road1 || !road2) {
        return res.status(400).json({ error: "road1 and road2 are required" });
    }
    if (road1 === road2) {
        return res.status(400).json({ error: "road1 and road2 must be different roads" });
    }

    try {
        // Tier 1: exact geometry intersection. Tier 2/3: nearest points
        // within a growing tolerance (15m matches the existing
        // /adjacent-roads adjacency threshold; 50m is a looser
        // "still probably connected, flag it" fallback). First tier that
        // matches wins.
        const tierQuery = (toleranceMeters) => `
            WITH r1 AS (
                SELECT ST_Union(geom) AS geom
                FROM ${cfg.segmentTable}
                WHERE ${cfg.roadIdColumn} = $1
            ), r2 AS (
                SELECT ST_Union(geom) AS geom
                FROM ${cfg.segmentTable}
                WHERE ${cfg.roadIdColumn} = $2
            )
            SELECT
                ST_AsGeoJSON(ST_ClosestPoint(r1.geom, r2.geom)) AS point_on_r1,
                ST_AsGeoJSON(ST_ClosestPoint(r2.geom, r1.geom)) AS point_on_r2,
                ST_Distance(r1.geom::geography, r2.geom::geography) AS gap_m
            FROM r1, r2
            WHERE r1.geom IS NOT NULL AND r2.geom IS NOT NULL
              AND ${toleranceMeters === 0
                ? "ST_Intersects(r1.geom, r2.geom)"
                : `ST_DWithin(r1.geom::geography, r2.geom::geography, ${toleranceMeters})`}
        `;

        let tierResult = null;
        let method = null;
        for (const [tolerance, tierName] of [[0, "intersects"], [15, "nearest_endpoint"], [50, "nearest_tolerance"]]) {
            const result = await pool1.query(tierQuery(tolerance), [road1, road2]);
            if (result.rows.length && result.rows[0].point_on_r1) {
                tierResult = result.rows[0];
                method = tierName;
                break;
            }
        }

        if (!tierResult) {
            return res.json({ found: false });
        }

        // Snap the junction point to the nearest chainage segment on each
        // road, then reuse that segment's numeric suffix as the chainage
        // value — the exact same value space /api/create-patch already
        // compares startPoint/endPoint against
        // (split_part(segment_id, 'S', 2)), so this plugs straight into
        // the existing dropdown/save flow with no new unit conversion.
        const nearestChainage = async (roadId, pointGeoJson) => {
            const q = `
                SELECT ${cfg.segmentIdColumn} AS segment_id,
                    CAST(split_part(${cfg.segmentIdColumn}, 'S', 2) AS NUMERIC) AS chainage
                FROM ${cfg.segmentTable}
                WHERE ${cfg.roadIdColumn} = $1
                ORDER BY geom::geography <-> ST_SetSRID(ST_GeomFromGeoJSON($2), 4326)::geography
                LIMIT 1
            `;
            const r = await pool1.query(q, [roadId, pointGeoJson]);
            return r.rows[0] || null;
        };

        const [road1Near, road2Near] = await Promise.all([
            nearestChainage(road1, tierResult.point_on_r1),
            nearestChainage(road2, tierResult.point_on_r2),
        ]);

        if (!road1Near || !road2Near) {
            return res.json({ found: false });
        }

        // The client draws its junction marker from this (MapContainer: info.junctionPoint.lon/lat).
        const junctionCoords = JSON.parse(tierResult.point_on_r1)?.coordinates;
        res.json({
            found: true,
            method,
            approximate: method === "nearest_tolerance",
            junctionPoint: Array.isArray(junctionCoords) ? { lon: junctionCoords[0], lat: junctionCoords[1] } : null,
            gapMeters: tierResult.gap_m != null ? Number(tierResult.gap_m) : null,
            road1: { road_id: road1, segmentId: road1Near.segment_id, chainage: Number(road1Near.chainage) },
            road2: { road_id: road2, segmentId: road2Near.segment_id, chainage: Number(road2Near.chainage) },
        });
    } catch (err) {
        if (isMissingRelationError(err)) {
            return sendFeatureUnavailable(res, city, "Chainage junction detection");
        }
        console.error("[chainage] junction detection failed:", err.message);
        res.status(500).json({ error: "Unable to detect junction point" });
    }
});

router.get("/api/chainage/:city/:roadId", verifyToken, async (req, res) => {
    const city = authorizeCityAccess(req, res, req.params.city);
    if (!city) return;
    const roadId = String(req.params.roadId || "").trim();

    const cfg = chainageDbConfig[city];

    if (!cfg) {
        return res.status(400).json({ error: "Unsupported city" });
    }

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
    const cfg = chainageDbConfig[cityKey];

    if (!cfg) return res.status(400).json({ error: "Invalid city" });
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

router.post("/api/create-patch", verifyToken, async (req, res) => {
    const { city, road_id, startPoint, endPoint } = req.body;

    const cityKey = authorizeCityAccess(req, res, city);
    if (!cityKey) return;
    const cfg = chainageDbConfig[cityKey];

    if (!cfg) return res.status(400).json({ error: "Invalid city" });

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
    await client.query("ROLLBACK");

    return res.status(409).json({
        success: false,
        alreadyExists: true,
        patch_id: patchId,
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

// Dry-run only — computes the same segment list /api/create-patch would
// resolve for one or more jobs, plus the same {patchId, roadId, segments}
// shape /api/kmc/submit-project-patches would build, WITHOUT ever
// inserting into patch_table or calling KMC. Exists so the junction-based
// multi-road workflow can be verified end-to-end without writing test
// data into a live, shared database. Gated to non-production so it can
// never accidentally become a real write path.
router.post("/api/create-patch/dry-run", verifyToken, async (req, res) => {
    if (process.env.NODE_ENV === "production") {
        return res.status(403).json({ error: "Dry-run is not available in production" });
    }

    const { city, jobs } = req.body;
    const cityKey = authorizeCityAccess(req, res, city);
    if (!cityKey) return;
    const cfg = chainageDbConfig[cityKey];
    if (!cfg) return res.status(400).json({ error: "Invalid city" });

    if (!Array.isArray(jobs) || jobs.length === 0) {
        return res.status(400).json({ error: "jobs is required (array of {road_id, startPoint, endPoint})" });
    }

    try {
        const patches = [];
        for (const job of jobs) {
            const road_id = job?.road_id;
            const start = Number(job?.startPoint);
            const end = Number(job?.endPoint);
            if (!road_id || Number.isNaN(start) || Number.isNaN(end) || start >= end) {
                return res.status(400).json({ error: `Invalid range for road_id ${road_id}` });
            }

            const patchId = `${road_id}P${start}T${end}`;
            // Identical SELECT to /api/create-patch's segQuery above — this
            // is what proves the dry-run payload matches what a real save
            // would actually write, not a separate re-implementation that
            // could silently drift out of sync with it.
            const segQuery = `
                SELECT ${cfg.segmentIdColumn} AS segment_id
                FROM ${cfg.segmentTable}
                WHERE ${cfg.roadIdColumn} = $1
                    AND CAST(split_part(${cfg.segmentIdColumn}, 'S', 2) AS NUMERIC) > $2
                    AND CAST(split_part(${cfg.segmentIdColumn}, 'S', 2) AS NUMERIC) <= $3
                ORDER BY CAST(split_part(${cfg.segmentIdColumn}, 'S', 2) AS NUMERIC)
            `;
            const segRes = await pool1.query(segQuery, [road_id, start, end]);
            const rawSegmentIds = segRes.rows.map((r) => r.segment_id);

            // Dedupe while preserving order (Set preserves insertion order
            // in JS, and rawSegmentIds is already ORDER BY chainage) — a
            // real /api/create-patch call would hit the
            // patch_table_natural_key unique constraint and roll back the
            // *entire* patch if the source table genuinely has duplicate
            // segment_id rows for this road/range, so surfacing it here
            // catches that before a real save ever attempts it.
            const uniqueSegmentIds = [...new Set(rawSegmentIds)];

            patches.push({
                patch_id: patchId,
                road_id: String(road_id),
                startPoint: start,
                endPoint: end,
                wouldInsertRows: rawSegmentIds.length,
                segments: uniqueSegmentIds,
                hadDuplicateSegmentIds: uniqueSegmentIds.length !== rawSegmentIds.length,
            });
        }

        // Same reshape /api/kmc/submit-project-patches applies before
        // calling the real KMC endpoint (patch_id -> patchId, road_id ->
        // roadId) — see server/src/routes/kmc.js:141-145.
        const kmcPayloadPreview = {
            patches: patches.map((p) => ({
                patchId: p.patch_id,
                roadId: p.road_id,
                segments: p.segments,
            })),
        };

        res.json({
            dryRun: true,
            wroteToDb: false,
            calledKmc: false,
            patches,
            kmcPayloadPreview,
        });
    } catch (err) {
        if (isMissingRelationError(err)) {
            return sendFeatureUnavailable(res, cityKey, "Chainage dry-run");
        }
        res.status(500).json({ error: err.message || "Dry-run failed" });
    }
});

router.get("/api/patches/:city/:roadId", verifyToken, async (req, res) => {
    const city = authorizeCityAccess(req, res, req.params.city);
    if (!city) return;
    const roadId = String(req.params.roadId || "").trim();

    const cfg = chainageDbConfig[city];
    if (!cfg) return res.status(400).json({ error: "Invalid city" });

    try {
        const query = `
        SELECT patch_id, segment_id, ST_AsGeoJSON(geom) AS geom
        FROM ${cfg.schema}.patch_table
        WHERE road_id = $1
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
    const cfg = chainageDbConfig[cityKey];
    if (!cfg) return res.status(400).json({ error: "Invalid city" });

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

    const cfg = chainageDbConfig[city];
    if (!cfg) return res.status(400).json({ error: "Invalid city" });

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
    const cfg = chainageDbConfig[cityKey];

    if (!cfg) {
        return res.status(400).json({ error: "Invalid city" });
    }

    if (!project_id || !user_id || !patchIds || patchIds.length === 0) {
        return res.status(400).json({ error: "Missing required fields" });
    }

    try {
        // ON CONFLICT targets project_table_natural_key (project_id, user_id,
        // road_id, patch_id) — a retried submit becomes a no-op instead of a
        // duplicate audit row. This does NOT block the same patch being
        // linked to a different project_id/user_id; only an exact repeat of
        // all four keys is skipped.
        const query = `
            INSERT INTO ${cfg.schema}.project_table
                (project_id, user_id, road_id, patch_id, created_at)
            SELECT
                $1,
                $2,
                p.road_id,
                p.patch_id,
                NOW()
            FROM ${cfg.schema}.patch_table p
            WHERE p.patch_id = ANY($3)
            GROUP BY p.road_id, p.patch_id
            ON CONFLICT (project_id, user_id, road_id, patch_id) DO NOTHING
        `;

        await pool1.query(query, [
            Number(project_id),
            String(user_id),
            patchIds
        ]);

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
    const cfg = chainageDbConfig[cityKey];

    if (!cfg) {
        return res.status(400).json({ error: "Invalid city" });
    }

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
