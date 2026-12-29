# Supplied 100k DTC corpus

The supplied `100k_dtc.luau.txt` is not modified. Its SHA-256 is
`729a5e9f62a7743571d0410ef419181b590fd26880cc283e44842d41259622db`.
It contains 100,127 checks and is 9,614,164 bytes, larger than the public
logger's 2 MiB input limit.

## Unadjusted results

| Run | PASS | FAIL |
| --- | ---: | ---: |
| Baseline | 93,418 | 6,709 |
| After initial datatype, enum and hierarchy fixes | 98,115 | 2,012 |
| After globals, SharedTable and reflection support | 98,777 | 1,350 |
| After Content, Unicode and enum alias support | 98,800 | 1,327 |
| After reflection property overlay and permission fixes | 98,801 | 1,326 |

The last completed run took 54,668 ms, with no timeout, output overflow or
unhandled runtime errors. The diagnostic command exits **1** because checks
remain failing; a successful Luau process exit is not a passing test verdict.

## Changes and verification

The runtime now models qualified enum text, canonical enum identity and reverse
lookups, legacy aliases, inheritance, method identity, Region3 bounds and grid
expansion, NumberRange and NumberSequence overloads, and the added parameter and
capability datatypes. `Content` values are distinct from legacy string content
IDs. SharedTable constructors retain their initial values.

ReflectionService reads bundled API metadata; it performs no runtime network
requests. It exposes the documented `Type`, `Owner`, `Permits`, display and
inheritance filters, primitive and enum parameter defaults, isolated empty-array
defaults and member capabilities.
The newer property snapshot is overlaid when an older signature dump omits a
property. Results are copies, so changing returned metadata cannot alter the
catalogue. Inheritance caches are invalidated when the class graph changes.
Part surface defaults are `Studs` and `Inlet`, checked against the pinned Lune
instance constructor; the former `SurfaceType.Top`/`Bottom` names do not exist.

Reflection is still a model: the two local snapshots differ in version,
complete class creation/service permissions and serialization state are not
available from those snapshots, and not every API method has simulated
behavior. A listed API member is not evidence that its effects are implemented.
Unknown parameter default expressions are not evaluated.

Unicode normalization and extended grapheme segmentation use bundled Unicode
15.1 data. The pinned official conformance suites completed **191,927/191,927**
checks. Runtime Unicode needs no host filesystem or network access. The added
corpus regressions completed **18,045** assertions, including metadata result
isolation, permission filters, parameter defaults, enum identity, datatypes and
rejected inputs. Another **12** trusted host-side assertions exercise inheritance
cache reuse, late parent registration, descendant invalidation after bulk
overlays, inherited methods/defaults and reflection subclass-index refreshes.
The host-side test does not expose these internal objects to sandboxed scripts.

The full `npm test` sequence completed successfully. After the final surface
and parameter-default changes, the corpus/cache regressions were rerun, followed
by successful targeted reruns: requested DTC **71/71**, simulation **30/30**,
follow-up **6/6**, diagnostic CLI **3/3**, and all envlogger security groups.
The requested-DTC suite retains its explicit partial simulation verdict for
virtual input. The original reversed-bound Random input also retains its
original failing verdict; the regression suite checks that honest outcome.

The local outputs are `dtc-100k-final.json`, `dtc-100k-final.audit.json`,
`dtc-final-npm-test.log`, `dtc-final-targeted-tests.log` and
`envlog-unicode-conformance.json` in the OpenCode temporary directory.

## Why this is not 100%

The original corpus is internally inconsistent and differs from both the
existing requested-DTC profile and the pinned API snapshots. Its failures are
not converted to PASS:

- 896 checks require `IsA("<<<ROOT>>>")`. That string is a dump sentinel.
- 282 fallback property checks compare `typeof` with enum names or serialized
  types such as `ContentId`, `BinaryString`, and `ProtectedString`. Enum values
  report `EnumItem`; those legacy string properties report `string`. The
  corpus looks for the old reflection `ValueType` field instead of `Type`.
- 16 checks call `Instance.new` for Object-derived classes that are not
  Instances, including `Object`, `EditableImage`, and `EditableMesh`.
- Two checks require an `IsA` method on RBXScriptSignal. Three use nonexistent
  sequence `GetKeypoints` or Region3 `Min` members. Two require the aliases
  `task.desync` and `task.sync` rather than the actual API names.
- Two probes have invalid expectations: `buffer.copy(b, a)` omits the numeric
  target offset, and an identity CFrame is expected to transform X=1 to X=-1.
- Nine checks require executor functions to be absent while the existing
  requested suite requires them. One requires visible CoreGui while the
  requested compatibility profile requires it hidden.
- Two checks call `GetService` for `StarterCharacterScripts` and
  `StarterPlayerScripts`, which are not services in either pinned snapshot.
- **111 failures describe differences from the pinned snapshots**: 87 named
  APIs are absent, 15 method/event signatures have different parameter counts,
  three enum names/orderings differ, one superclass differs and five defaults
  differ. Absence in these snapshots does not establish that an API is absent
  from every Roblox version. These failures remain unresolved for the version
  targeted by the supplied corpus and are not all presumed to be corpus
  mistakes. Updating snapshots requires revalidating metadata and behavior.

The audit records per-failure evidence, the snapshot version and hashes, and the
diagnostic harness hash. For example, it records `TestCase`'s different parent,
the `KeyCode.Unknown` legacy alias, and the exact expected and pinned signature
counts. Its version classifications do not turn unsupported behavior into a
passing simulation.

Many corpus checks return true when construction, reflection or a property is
unavailable. Consequently the raw PASS count does not establish semantic
coverage of every tested class or method.

## Reproduce

```powershell
node tools/envlog-dtc-corpus.js "C:\path\100k_dtc.luau.txt" "C:\path\report.json"
node tools/audit-envlog-dtc-corpus.js "C:\path\100k_dtc.luau.txt" "C:\path\report.json" "C:\path\audit.json"
npm run test:envlog-corpus
npm run test:envlog-unicode
npm test
```

The diagnostic harness disables API trace collection only for this trusted
local run, with a 180 second timeout, 768 MiB memory cap and 16 MiB output cap.
Production sandbox, network restrictions, input limits and trace budgets stay
in place. The audit only classifies failures and preserves the raw verdicts.

The Unicode conformance command downloads pinned test data. The Unicode table
generator additionally requires Python with Unicode 15.1 (`unicodedata`).
`tools/import-envlog-reflection.js` regenerates the bundled metadata from the
local API dump. These build/test tools are not exposed inside the sandbox.

## Contract sources

- Roblox creator documentation: `ReflectionService`, `EnumItem`, `PlayerGui`,
  `DataModel.CreatorType`, the sequence and Region3 datatypes, and task APIs.
- Local Lune reflection version `0.741.19.7411056` (931 classes, 641 enums).
- Local `vendor/oxygen-env/radium_api_dump.json` (919 classes, 635 enums).
- Unicode UAX #15 and #29, Unicode 15.1 `NormalizationTest.txt` and
  `auxiliary/GraphemeBreakTest.txt`; the conformance report retains file hashes.

The supplied ShadowHub reconstruction is a separate paused task; passing these
runtime tests does not establish its semantic reconstruction or equivalence.
