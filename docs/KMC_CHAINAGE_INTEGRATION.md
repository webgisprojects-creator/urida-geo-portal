# KMC chainage integration: flow, architecture and target behaviour

Status: design written 2026-12-10. Items marked **(built)** were checked on pre-prod by using the portal like a user. Items marked **(to build)** are not built yet.
Diagrams are Mermaid, so GitHub and VS Code (Markdown preview) draw them.

## Update 2026-12-11 (overrides the older text below where they differ)

- **No link key for now.** KMC changes only the address: `https://27.100.38.133/chainage?...` with the same parameters. The old path `/login/Login2.html` also forwards there. This replaces `k=<key>` in sections 3, 7, 8 (item 1) and 9 (question 3).
- **Sign-in:** the officer signs in once per phone with the shared `chainage` account. It lasts 30 days at most and ends after 14 days without use. Wrong passwords do not lock this account.
- `city=kanpur` is not needed in the link.
- **Still to build:** server ward check (item 2), send a patch to KMC once per project across officers (item 4), view-only screen for a link without zone and ward, Back to KMC (item 7), comma lists in `zone`/`ward`.
- **Open:** the `chainage` account has no city set, so it can read every city.

## 1. The scenario

KMC (Kanpur Municipal Corporation, Kanpur only) runs project work in its own system and Android app. For field work on a road, the app opens the URIDA portal in a browser or web view with a link that carries the task: `project_id`, `user_id` (the KMC officer), `zone`, `ward`, `latitude`, `longitude`, `title`.

Many KMC officers use one shared URIDA login (`chainage`). Each officer picks a road in the assigned ward, makes a patch (a start and end chainage on the road), selects patches for the project and submits. URIDA sends the project data and a map photo to KMC.

Until now this ran on an old server (103.15.81.74, a Spring app run by hand). That server will be switched off. KMC should only have to change the URL.

Rules that follow from this:

- One login, many people: the server must know **which KMC officer** did each action, and must not trust a user id typed in a link without a check.
- Everyone sees all patches of a road, so people reuse a patch instead of making it again.
- A patch must be stored once, and sent to KMC once per project.
- A phone that logged in once should not be asked again for a long time.

## 2. Architecture

```mermaid
flowchart LR
  subgraph KMC["KMC systems"]
    APP["KMC Android app<br/>(field officers)"]
    KAPI["KMC API<br/>kmc.igilesolutions.com<br/>/api/v1/writedata"]
  end

  subgraph URIDA["URIDA infrastructure"]
    LB["Load balancer LB2<br/>27.100.38.133<br/>nginx, HTTPS"]
    WEB["App server (pre-prod)<br/>Node/Express :8060<br/>React app and API"]
    DB[("PostgreSQL via PgBouncer<br/>kanpur.patch_table<br/>kanpur.project_table<br/>public.users")]
    GS["GeoServer<br/>roads, chainage points,<br/>ward and zone boundaries"]
  end

  OLD["Old 103 server<br/>Spring app and Tomcat<br/>(to be switched off)"]

  APP -- "1. opens link /chainage?..." --> LB
  LB --> WEB
  WEB --> DB
  LB -- "map layers (/geoserver)" --> GS
  WEB -- "WFS / WMS" --> GS
  WEB -- "2. submit: JSON then map photo<br/>(server side, API key)" --> KAPI
  APP -. "old link" .-> OLD
  OLD -. "old submit from the browser" .-> KAPI
```

Notes:

- Use the load balancer address for links. `27.100.38.131` is the app server, which also hosts another site; it answers with that site's page.
- The load balancer certificate for `27.100.38.133` is a short-lived Let's Encrypt IP certificate (expiry seen: 2026-12-15). Check that renewal runs.
- The KMC API key stays on the URIDA server. The old 103 page had it in browser JavaScript.

## 3. End-to-end flow

```mermaid
sequenceDiagram
  autonumber
  actor Officer as KMC officer
  participant App as KMC app
  participant LB as Load balancer
  participant Web as URIDA web page
  participant API as URIDA API
  participant DB as PostgreSQL
  participant GS as GeoServer
  participant KMC as KMC API

  Officer->>App: open the project task
  App->>LB: GET /chainage?city=kanpur&project_id&user_id&zone&ward&latitude&longitude&k
  LB->>Web: portal page
  Web->>API: sign in with the link key (to build)
  API-->>Web: session with kmc_user_id, project, ward
  Web->>GS: roads, labels, boundaries filtered by zone and ward
  Web->>Web: choose first view (section 4)
  Officer->>Web: click a road
  Web->>API: GET chainage points and patches of the road
  API->>DB: read
  API-->>Web: chainage and patches
  Officer->>Web: choose start and end, Save
  Web->>API: POST create-patch
  API->>DB: insert patch (segments)
  Officer->>Web: tick patches, Submit
  Web->>API: map-project-patches, grouped-patches-by-selection
  API->>DB: project_table row (pending)
  Web->>API: POST kmc/submit-project-patches (data and map photo)
  API->>KMC: JSON, then photo
  KMC-->>API: accepted
  API->>DB: mark synced
  API-->>Web: success
```

Built today: every step except step 3 and 4 (link-key sign-in; today the officer types the shared username, password and a captcha).

## 4. First screen: what the map should show

```mermaid
flowchart TD
  A["Link opened and signed in"] --> B{"project_id and<br/>user_id present?"}
  B -- no --> E1["Show clear error:<br/>link is incomplete"]
  B -- yes --> C{"zone or ward<br/>present?"}
  C -- neither --> E2["Warning, whole city,<br/>Show Roads button<br/>(as today)"]
  C -- yes --> D{"latitude and longitude<br/>present and valid?"}
  D -- no --> F["Fit map to the roads of<br/>the assigned ward (to build)"]
  D -- yes --> G{"Point inside the assigned ward<br/>or near its roads?"}
  G -- yes --> H["Zoom to the point and show pin<br/>(built)"]
  G -- no --> I["Fit map to the ward's roads<br/>and show a notice:<br/>link location is in Ward N,<br/>task is Ward W (to build)"]
  F --> J["Roads of the ward and road-name<br/>labels on by default (built)"]
  H --> J
  I --> J
```

How to find the ward of a point: query layer `Ward_Boundary_New:Kanpur_Ward_Boundary` (stored in EPSG:3857) with `INTERSECTS(geom, SRID=4326;POINT(lon lat))`.

A real case: KMC's sample link says zone 1 ward 1 but its coordinates (26.3932, 80.4337) are inside Zone 2 Ward 12 (Chakeri). The map opened on land with no ward 1 roads and showed nothing. The old 103 server shows the same on that link. A link that works: ward 1 road near 26.45636, 80.34068.

## 5. Working on a road and submitting

```mermaid
flowchart TD
  R["Officer clicks a road"] --> W{"Road belongs to the<br/>assigned ward?"}
  W -- no --> N["Notice: outside your ward<br/>Server also refuses (to build)"]
  W -- yes --> P["Chainage on, panel opens,<br/>chainage numbers drawn (built)"]
  P --> V["View Patches: all patches of the road,<br/>with creator and project (to build)"]
  P --> C["Create Patch: choose start and end"]
  C --> D{"Same road and same range<br/>already stored?"}
  D -- yes --> X["Say so and select the existing patch"]
  D -- no --> S["Confirm popup, Save, store patch<br/>and creator (creator to build)"]
  V --> T["Tick patches, Submit"]
  S --> T
  X --> T
  T --> Q{"Patch already in this project<br/>(by any user)?"}
  Q -- yes --> Y["Skip it and tell the officer (to build)"]
  Q -- no --> M["Save in project_table (pending),<br/>take map photo, ask to confirm"]
  M --> K["Server sends JSON then photo to KMC"]
  K --> OK{"KMC accepted?"}
  OK -- yes --> Z["Mark synced, show success<br/>offer Back to KMC (to build)"]
  OK -- no --> F["Mark failed, show message,<br/>can be sent again"]
```

Delivery status of a project row:

```mermaid
stateDiagram-v2
  [*] --> pending: project row saved
  pending --> synced: KMC accepted JSON and photo
  pending --> failed: KMC refused or network error
  failed --> synced: sent again
  failed --> failed: attempt count grows
  synced --> [*]
```

## 6. Data

```mermaid
erDiagram
  PATCH_TABLE {
    bigint id
    varchar patch_id "road_id + P + start + T + end"
    varchar road_id
    varchar segment_id "one row per segment"
    geometry geom
    jsonb attributes "creator and project (to build)"
    timestamp created_at
  }
  PROJECT_TABLE {
    int project_id "from KMC"
    varchar user_id "KMC officer"
    varchar road_id
    varchar patch_id
    text kmc_sync_status "pending, synced, failed"
    timestamptz kmc_synced_at
    jsonb kmc_response
    int kmc_attempts
  }
  PATCH_TABLE ||--o{ PROJECT_TABLE : "patch_id and road_id"
```

Facts seen in the pre-prod data (2026-12-10):

- 787 patches, 9292 rows, no duplicate segment rows, no same-range patches under different ids.
- Patch id text differs by system: the old server writes `P0.0T130.0` (766 patches), this portal writes `P0T130` (21 patches). A duplicate check on the id text alone would miss the same range, so the check must compare road and the numbers.
- `project_table`: 689 rows, 26 users. 2 patches were added by two users in one project (they would be sent twice). 49 patches are used in more than one project (check whether that is intended).
- Delivery status: 687 `pending`, 2 `synced` (the status columns are recent; unclear if the pending ones were ever sent).

## 7. What changes for KMC

Only the URL:

| | Old | New |
|---|---|---|
| Address | `http://103.15.81.74:8060/login/Login2.html` | `https://27.100.38.133/chainage` |
| Added | | `city=kanpur` and `k=<fixed key>` |
| Kept | `project_id`, `zone`, `ward`, `latitude`, `longitude`, `user_id`, `title` | same, title stays URL-encoded |
| Optional later | | `return_url` (KMC domain only) for a Back to KMC button |

`k` is one constant string KMC appends. It lets the server sign the officer in without the shared password and captcha. It can be rotated. Later it can be replaced by a per-link signature (HMAC) or real single sign-on.

## 8. Build list (in order)

1. Server: link-key sign-in; session carries `kmc_user_id`, `project_id`, `zone`, `ward`; the server uses the session, not the values in the request body. Session idle time 12 hours.
2. Server: refuse patch create and project mapping for a road outside the session's ward.
3. Server: duplicate check by road and numeric range; store creator and project in `patch_table.attributes`.
4. Server: do not map or send one patch twice for one project.
5. Client: first-screen table (section 4) and `city` default `kanpur` for KMC links.
6. Client: show creator and project in View Patches; clear success or failure text after submit.
7. Later: Back to KMC, after KMC gives the URL.
8. Separate: road tiles are slow (about 1 s at GeoServer, 2 to 4 s through the portal; the old page asked for one image, this portal asks for many tiles).

Do not change: the Kanpur normal dashboard flow, the patch create and submit flow that already works, and the KMC-only rule on the submit route (`server/src/routes/kmc.js`).

## 9. Questions for KMC

1. Do they send matching ward and coordinates for every project?
2. Is their ward number the same as our `ward_no`?
3. Can they add `city=kanpur` and `k=...` to the URL?
4. Do they want a Back to KMC button after submit? Which URL?
5. This portal also sends `user_id` with the map photo; the old page sent only `project_id`. Is that fine?
6. When 103 is switched off, rotate the KMC API key (it was visible in the old page's JavaScript).

## 10. Test checklist

Use a test project id (for example 999001) and block the call to KMC while testing, then delete the test rows.

- Link with matching ward and coordinates: zoom and pin, roads and labels visible.
- Link with no coordinates: map fits the ward.
- Link with coordinates in another ward: map fits the ward and shows a notice.
- Click a road in another ward: notice, and the server refuses a direct call.
- Two officers, same road and range: one patch stored, both can select it.
- Two officers, same project, same patch: sent to KMC once.
- Submit with KMC down: status failed, can be sent again, no raw error text shown.
- Phone left idle for hours: opening the link signs in again without typing.
