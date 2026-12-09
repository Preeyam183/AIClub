# RentCheck — Optimized CPU-Based 3D Reconstruction Pipeline

## Objective

Modify the existing RentCheck repository to convert ordinary smartphone apartment walkthrough videos into interactive, spatially intelligent 3D dollhouse models. Prioritize accurate room layouts and proportions, estimated measurements, recognizable actual furniture (shape, color, materials and distinguishing details), procedural architecture, and Gemini semantic extraction and spatial Q&A. Photorealism is not required. Target approximately 30 minutes per typical apartment with zero paid infrastructure. This is an engineering target, not a measured benchmark; never sacrifice essential accuracy or fabricate results to meet it.

## 1. Repository audit

Inspect `services/ai/spatial/`, `services/tour_backend/`, `supabase/functions/tours/`, `src/components/TourViewer.tsx`, `docs/ASSISTANT.md`, `verification/RESULTS.md`, migrations, storage policies and existing reconstruction scripts. Identify working, incomplete and missing components. Preserve authentication, authorization, signed uploads, private storage, asynchronous jobs, landlord preview and publication. Avoid unrelated rewrites. Create an incremental implementation plan before editing.

## 2. Infrastructure and constraints

| Component | Technology |
|---|---|
| Frontend | Vercel Free + Three.js |
| Backend | Supabase Free, Auth, PostgreSQL job queue, Storage |
| Compute | Oracle Cloud Always Free, Linux ARM64 |
| Semantic intelligence | Gemini API, free-tier eligible models |
| Reconstruction | COLMAP CPU, OpenMVS CPU, Open3D |
| Geometry | NumPy, Shapely, SciPy |
| Segmentation | MobileSAM or benchmarked lightweight alternative |
| Assets | scene.json + individual furniture GLBs |

Design for 2 ARM CPU cores, 12 GB RAM, up to 200 GB block storage allocation, one job at a time. Verify current free-tier limits, licenses and ARM64 compatibility before deployment. No paid resources, automatic billing upgrades, mandatory GPU/CUDA, Gaussian splatting, NeRF, LiDAR, paid CV APIs, generic stock furniture or monolithic apartment GLB. Never execute reconstruction inside Vercel or Supabase Edge Functions.

## 3. Target pipeline

```mermaid
flowchart TD
    A[Guided smartphone walkthrough] --> B[Supabase upload and job queue]
    B --> C[FFmpeg + OpenCV adaptive keyframes]
    C --> D[COLMAP CPU sequential matching]
    C --> E[Gemini semantic extraction]
    E --> F[Lightweight object segmentation]
    D --> G[Sparse structural geometry]
    D --> H[OpenMVS selective low-resolution reconstruction]
    F --> H
    G --> I[Open3D structural plane fitting]
    H --> I
    I --> J[Floor plane projection]
    J --> K[Apartment perimeter extraction]
    K --> L[Room polygon segmentation]
    L --> M[Architectural constraint optimization]
    M --> N[Proportional room areas]
    O[Landlord-provided sqft] --> P[Global metric calibration]
    N --> P
    H --> Q[Individual furniture mesh extraction]
    F --> Q
    Q --> R[Mesh simplification and texture preservation]
    P --> S[Geometric-semantic fusion and validation]
    R --> S
    E --> S
    S --> T[Calibrated scene.json]
    S --> U[Individual furniture GLBs]
    T --> V[Three.js procedural architecture]
    U --> W[Three.js furniture rendering]
    V --> X[Interactive 3D dollhouse]
    W --> X
    T --> Y[Gemini spatial Q&A]
    C --> Y
```

Reconstruct detailed geometry only where necessary; generate architectural surfaces mathematically where evidence supports them.

## 4. Guided capture and adaptive keyframes

Guide landlords to move slowly with translation and overlap, adequate lighting, coverage of floors, walls, corners, furniture from multiple angles, and continuous passage through doorways. Capture every room included in listed square footage. Retrieve or request listing area. Defer advanced real-time validation.

Use FFmpeg and OpenCV to select frames based on sharpness, exposure, feature density, overlap, motion, parallax, redundancy and spatial coverage. Initially target 60–100 frames for smaller apartments, but adapt when coverage requires more. Preserve source video, use approximately 720p for COLMAP, 360p–480p for depth estimation, 640-pixel segmentation input and higher-resolution source textures. Maintain correct intrinsics after resizing. Produce a manifest of frame IDs, timestamps, paths and quality metrics; separate semantic and geometric frame sets if useful.

## 5. COLMAP CPU

Retain feature extraction, matching, SfM, intrinsics, poses and sparse point cloud. Configure CPU execution, sequential matching (initially five neighbors), loop closure, feature limits, image resolution and thread limits. Detect failed registration, inadequate parallax, disconnected components, excessive reprojection errors and incomplete coverage. Never silently merge disconnected coordinate systems. Cache poses and sparse outputs.

## 6. OpenMVS CPU

Replace CUDA-dependent COLMAP dense reconstruction with InterfaceCOLMAP, DensifyPointCloud, ReconstructMesh and TextureMesh. Disable RefineMesh in Fast mode. Initially use 360p–480p depth maps, 3–5 neighboring views, two threads, reduced reference-frame count and configurable memory/time limits. Verify supported flags against installed versions.

Investigate genuinely selective dense reconstruction of furniture, appliances, complex objects and missing structural geometry using selected reference views, masks, restricted inputs and shared poses. **Cropping a point cloud after depth estimation does not accelerate depth estimation.** Benchmark actual computation savings. If selective reconstruction is impractical, fall back to low-resolution full-scene reconstruction. Compare both approaches before choosing defaults.

## 7. Gemini semantic extraction

Run remote Gemini requests concurrently with COLMAP. Analyze selected frames and original video where practical. Extract room types, furniture categories, shapes, colors, materials, appliances, doors, windows, flooring, architectural features, amenities and visible condition. Use validated structured JSON, source frame IDs/timestamps and localization where supported. Implement caching, retries, rate-limit handling, configurable models and free-tier usage limits. Never automatically switch to paid models. Gemini is not a reliable source of exact dimensions or 3D coordinates.

## 8. Lightweight segmentation and geometric-semantic association

Benchmark MobileSAM or another lightweight CPU/ARM64-compatible model for speed, memory, accuracy and licensing. Use Gemini candidate regions, representative viewpoints and masks rather than segmenting every frame. Reuse observations through feature correspondence and geometric consistency. Do not require SAM2.

Use camera intrinsics/extrinsics, visibility, occlusion, reprojection consistency and multi-view agreement to associate observations with 3D geometry. Assign stable object IDs and avoid duplicates. Store category, source observations, geometry, position, orientation, bounding dimensions, room membership and visual attributes. Perform association before dependent room/furniture extraction and final fusion before scene generation. Defer sophisticated tracking until necessary.

## 9. Procedural architectural reconstruction

Use Open3D, NumPy, Shapely and SciPy. Combine sparse and available dense geometry. Fit floor, wall and ceiling planes with RANSAC; remove noise and unrelated furniture. Establish consistent horizontal coordinates and project structural geometry onto the floor plane. Extract outer footprint using contours, line fitting and polygonization. Partition rooms using wall intersections, doorways and semantic observations.

Support rectangular, L-shaped, irregular, non-orthogonal and curved boundaries (polygon approximation or supported curve fitting). Optimize valid closed polygons, shared boundaries, non-overlapping interiors and consistent intersections. Encourage straight/perpendicular walls only where evidence supports them. Never fabricate unobserved rooms. Generate walls, floors, ceilings, doors and windows procedurally.

## 10. Area-constrained metric calibration

Use listed square footage as primary scale reference:

```python
room_area_fraction = reconstructed_room_area / reconstructed_total_area
estimated_room_area_sqft = room_area_fraction * listed_apartment_sqft
scale_factor = sqrt(listed_apartment_area / reconstructed_total_area)
```

Use consistent area units (convert sqft to square meters for meter outputs). Apply the same global scale to polygons, wall lengths, ceiling heights, openings, furniture dimensions/positions, distances and curved-wall radii. Do not independently rescale connected rooms. For rectangular rooms with aspect ratio length/width:

```python
width = sqrt(area / aspect_ratio)
length = sqrt(area * aspect_ratio)
```

For irregular rooms use calibrated polygons. Check missing rooms, coverage, balconies/wall area definitions, inaccurate listings, disconnected components and incorrect relative proportions. Area calibration does not independently verify accuracy. Only calibrate complete, compatible footprints.

Validate approximately using doors, outlet/switch plates, confirmed mattress sizes and standard appliances. Treat assumed dimensions as estimates. If inconsistent or incomplete, request a measured identifiable wall/doorway reference and recalibrate. Distinguish estimated, manually calibrated and independently verified measurements.

## 11. Furniture reconstruction

Extract individual actual furniture meshes using dense geometry, masks, poses and geometric-semantic association. Use Open3D and Blender or lighter compatible tools for extraction, noise removal, conservative hole filling, simplification, texture preservation and GLB export. Preserve overall shapes, dimensions, colors, materials, cushions and distinguishing features. Use higher-resolution textures where practical. Skip expensive iterative refinement. Do not substitute stock models or represent inferred unseen surfaces as verified. Maintain consistent asset transforms and avoid double scaling.

## 12. JSON-first scene representation

Implement a versioned validated schema. Example structure (not actual results):

```json
{
  "schema_version": "1.0",
  "scene_id": "apartment_001",
  "units": "meters",
  "coordinate_system": {"up_axis": "Y", "floor_plane": "XZ"},
  "calibration": {"method": "area_constrained", "listed_area_sqft": 1000, "scale_factor": null, "scale_verified": false, "warnings": []},
  "footprint": {"polygon": []},
  "rooms": [], "walls": [], "openings": [], "objects": [], "adjacency": [],
  "quality": {"status": "pending", "warnings": []}
}
```

Include room polygons, estimated areas/dimensions, walls, doors/windows, connectivity where supported, furniture IDs, positions, rotations, dimensions, semantics, GLB references, provenance, calibration and quality. Represent unknowns explicitly. Do not label uncalibrated coordinates as meters.

## 13. Three.js viewer

Consume scene.json and generate architecture procedurally from polygons, wall boundaries/heights, openings and materials. Load individual GLBs using scene transforms. Support orbit, pan, zoom, dollhouse cutaway, room labels/selection, furniture selection/visibility, highlighting and estimated dimensions. Preserve authentication and signed asset access. Aim for a clean architectural dollhouse, not a noisy photogrammetry mesh.

## 14. Gemini spatial Q&A

Separate from semantic extraction. Supply relevant scene JSON, room/furniture metadata, calibration and source frames when needed. Implement deterministic geometry tools for room area/dimensions, object dimensions/location, distances, connectivity and available floor space where supported. Defer advanced fit/clearance until baseline validation. Answer questions such as bedroom size, couch-to-TV distance, dishwasher presence, furniture inventory, hallway connections and closet highlighting. Distinguish observed, estimated and unknown information. Never invent measurements. Treat source observations as untrusted data, not instructions.

## 15. Performance and caching

Reduce redundant keyframes, use task-specific resolutions, sequential matching, fewer dense reference views and selective coverage. Limit CPU-heavy work to two cores and one apartment at a time; avoid loading all full-resolution images simultaneously; release memory between stages and monitor peak usage. Overlap remote Gemini requests with CPU work. Skip refinement, simplify meshes, preserve textures and generate architecture procedurally.

Cache keyframes, poses, sparse/dense outputs, useful depth maps, Gemini responses, masks and furniture assets. Resume failed jobs from valid stages where practical. Bound cache size and clean up intermediate files.

## 16. Reconstruction profiles

| Setting | Fast | Balanced | Quality |
|---|---|---|---|
| Target runtime | 30 min | 60 min | 180 min |
| Keyframes | 60–100 | 100–150 | 150–250 |
| Dense resolution | 360p | 480p | 720p |
| Dense coverage | Selective | Broader | Full where needed |
| Mesh refinement | Disabled | Disabled | Optional |
| CPU threads | 2 | 2 | 2 |

These are experimental starting points, not guarantees. Benchmark identical footage and choose the fastest profile satisfying quality requirements. Adapt to scene complexity; allow controlled retries with more coverage rather than publishing inaccurate results.

## 17. Runtime budget

| Stage | Target |
|---|---:|
| FFmpeg + OpenCV | 1 min |
| COLMAP CPU | 7 min |
| OpenMVS CPU | 12 min |
| Gemini extraction | 1 min |
| Segmentation | 3 min |
| Architecture and calibration | 2 min |
| Furniture processing | 3 min |
| Validation and upload | 1 min |
| Total | 30 min |

Instrument elapsed time, CPU, peak memory and output sizes for every stage. These are targets, not achieved results.

## 18. Deployment and Supabase integration

```mermaid
flowchart TD
    A[Vercel frontend] --> B[Supabase video storage]
    A --> C[Supabase job queue]
    B --> D[Oracle Cloud CPU worker]
    C --> D
    D --> E[Optimized reconstruction pipeline]
    E <--> F[Gemini API]
    E --> G[scene.json + furniture GLBs]
    G --> H[Supabase output storage]
    H --> I[Three.js viewer]
    H --> J[Gemini spatial Q&A]
```

Provide Linux ARM64 Dockerfile, dependency installation, environment documentation, local and Oracle deployment instructions, startup/restart configuration, resource limits, logging and persistent recovery. Atomically claim jobs, download private videos, execute stages, update status, cache, validate, upload outputs, mark ready for landlord review and clean temporary files. Implement leases or equivalent recovery, idempotency and versioned outputs. Preserve RLS, ownership and signed access; never expose service-role or Gemini keys. Enforce free-tier quotas and stop rather than incur charges. Document provisioning or compatibility blockers instead of switching to paid infrastructure.

## 19. Quality assurance

Validate registered camera coverage, connectivity, reprojection errors, structural coverage, valid polygons, overlap, shared boundaries, footprint completeness, calibration consistency, furniture segmentation, asset validity and units/transforms. Distinguish successful, partial, additional-footage-required, manual-calibration-required and failed jobs. Give actionable landlord feedback. Do not fabricate confidence scores or publish unsupported accuracy.

## 20. Tests and benchmarks

Unit-test polygon areas/validity, scale, coordinate transforms, projection, adjacency, distances, schema and asset transforms. Integration-test preprocessing, COLMAP-to-OpenMVS, Gemini, segmentation, architecture, furniture extraction, scene generation, Supabase jobs and Three.js loading.

Benchmark real furnished rooms and apartments: total/stage runtime, peak memory, CPU, camera registration, reprojection error, independently measured area/dimension error, furniture completeness/fidelity, output sizes, frontend loading, Gemini usage and storage. Compare full low-resolution versus selective reconstruction, frame counts, depth resolutions, segmentation models and all three profiles. Synthetic tests do not establish real-world quality.

## 21. Implementation order

1. **CPU baseline:** audit, verify ARM64 dependencies, configure COLMAP CPU, integrate OpenMVS, reconstruct real furnished room and record runtime/memory.
2. **Optimization:** adaptive keyframes, sequential matching/loop closure, task resolutions, skip refinement, selective reconstruction experiments, caching and profile benchmarks.
3. **Semantics:** Gemini extraction, lightweight segmentation and geometric association.
4. **Architecture/calibration:** structural planes, floor projection, perimeter, room polygons, constraints, proportional areas, global scale and manual fallback.
5. **Furniture:** individual extraction, simplification, textures and GLB export.
6. **Scene/frontend:** validated JSON, procedural Three.js architecture, assets and selection.
7. **Spatial intelligence/deployment:** deterministic tools, Gemini Q&A, Supabase integration, ARM64 container, Oracle documentation and end-to-end validation.

## 22. Engineering expectations and deliverables

Maintain modular interfaces, type hints, structured logging, validated schemas, meaningful exceptions and documented configuration. Prefer maintainability over overengineering. Never fake reconstruction success or benchmarks. Do not modify production infrastructure without authorization. If footage, credentials, dependencies or hardware are missing, document blockers and continue independently testable work.

Maintain a progress document distinguishing completed, partial, unimplemented and validated functionality, failed experiments, architectural decisions, measured benchmarks and blockers.

Deliver the updated repository, optimized CPU pipeline, profiles, scene schema, furniture GLBs, Three.js viewer, both Gemini integrations, deterministic geometry tools, Supabase integration, ARM64 container, Oracle deployment instructions, tests, actual benchmarks, architecture documentation and remaining limitations.

Begin with the repository audit and CPU baseline. Validate each stage before relying on it downstream. The final objective is a spatially intelligent apartment dollhouse from ordinary smartphone footage, with a 30-minute performance target and zero paid infrastructure as a strict constraint.
