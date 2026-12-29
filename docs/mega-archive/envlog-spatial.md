# Offline spatial queries and trace fidelity

The ordinary runtime now implements four `WorldRoot` methods on both Workspace
and WorldModel: `Raycast`, `GetPartBoundsInBox`, `GetPartBoundsInRadius`, and
`GetPartsInPart`. This is an offline geometric model, not the Roblox physics engine.
It does not add networking, asset loading, or changes to queue cooldown behavior.

## Supported model

- Raycasts choose the closest eligible hit within the supplied direction length.
  Rotated block Parts use local-space slab intersections; uniform ball Parts use
  analytic sphere intersections. Results contain Instance, Position, Normal,
  Distance and Material and reject writes.
- Box bounds queries use the 15 separating axes of two oriented boxes. Radius
  bounds queries use the distance to an oriented box. These methods intentionally
  consider bounding boxes even for non-block geometry.
- `GetPartsInPart` tests box/box, uniform sphere/box, and uniform sphere/sphere
  volumes and excludes the query part. The query part must belong to that world.
- Reparenting, destruction, nested containers, independent WorldModels and nested
  WorldRoots are reflected immediately. Queries return independent result arrays.
- Parameters validate before mutation and copy filter arrays on reads and writes.
  Include/exclude filters include descendants, exclusions win, and an empty
  include list differs from nil. Legacy FilterType/FilterDescendantsInstances,
  AddToFilter, MaxParts, CanQuery/CanCollide, RespectCanCollide, BruteForceAllSlow,
  and the clamped OverlapParams Tolerance are modeled.

## Explicit limits

Exact collision meshes, unions, wedges, cylinders and nonuniform ball collision
geometry are unavailable. Raycast and parts-in-part queries use oriented bounding
boxes for those objects and emit `spatial-geometry` partial records. Bounds-only
queries do not need collision meshes.

Custom collision masks are unavailable and emit `spatial-collision-groups` partial
records when used. BruteForceAllSlow ignores these masks. Nonzero RaycastParams
Margin uses the center ray and emits `spatial-margin`; it does not implement a
sphere sweep. Terrain voxel queries, shape casts, legacy Region3 methods,
engine-specific ties/inside-surface behavior, and exact long-ray engine limits
are outside the verified contract. The protected VM retains its existing spatial
model; passing these ordinary-runtime tests does not establish VM parity.

## Structured records and replay

Call/output records contain `argCount`, `argTypes`, `argsTruncated`, and up to 128
`args`. Nils are JSON null values, so leading, middle and trailing nil arguments
are retained. Instance call records keep the existing receiver at argument 1;
print/warn output records do not have a receiver. `argData` uses 1-based string
keys for exact supported datatype snapshots without rounding the compact preview.

RaycastResult components are `[positionX, positionY, positionZ, normalX, normalY,
normalZ, distance]`, with additional material and instance name/class metadata.
This metadata does not claim a globally unique Instance ID.

The source dumper snapshots query parameter properties and binds successful
raycast results to local variables for later reuse. It checks actual runtime
metatables rather than accepting arbitrary `__type` labels, and does not stringify
table keys simply to decide whether they are internal fields.

## Regression commands

```powershell
npm run test:envlog-spatial
npm run test:envlog-trace
npm test
```

The spatial fixture executes 837 assertions across 11 independent groups,
including 72 rotated ray intersections with checked distances, positions and
normals. Additional driver checks require unsupported geometry/masks/margins to
remain partial. Trace tests exercise both observed and native protected-call
profiles, exact components, 140 arguments, forged datatype labels, repeated
events, filter snapshots and a real replay of the reconstructed source.

The semantic references are the official Roblox creator-docs entries for
`classes/WorldRoot.yaml`, `datatypes/RaycastParams.yaml`, and
`datatypes/OverlapParams.yaml` under `content/en-us/reference/engine` in
`Roblox/creator-docs`, checked on 2026-11-27. No Roblox engine conformance run was
performed for this change; these are explicit offline contracts and regressions.

## Validation on 2026-11-27

`npm test` completed with exit code 0, including the 837 spatial assertions,
four trace fidelity checks, 71 requested DTC checks, 18,045 corpus regressions,
12 inheritance-cache checks, simulation, bot delivery/commands, protected-runtime
routes, and security suites. Intentional negative fixtures retain their failing
script verdicts; a passing regression suite does not convert them into script PASS.

The former 100,127-check input could not be compared in this run. The file at
`Downloads/100k_dtc.luau.txt` now contains a 666,307-byte Luraph v14.9 bootstrap
with SHA-256 `bb39be4be2dc71e130f7e75db1e29a5516230bfba5428aa28cbb94673de19bc1`.
The previous unprotected source was 9,614,164 bytes with SHA-256
`729a5e9f62a7743571d0410ef419181b590fd26880cc283e44842d41259622db`.
The attempted raw diagnostic of the new protected file timed out after 180 seconds
without counters. It is not evidence of improvement or regression against the
previous 98,801 PASS / 1,326 FAIL result. The Downloads file was left untouched.
