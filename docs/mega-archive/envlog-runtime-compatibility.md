# Runtime compatibility update

The ordinary simulated Roblox runtime now preserves custom function environment
tables and their existing metatables. `getfenv` and `setfenv` resolve numeric
stack levels through the same visible stack used by `debug.info`. Protected-call
observer frames stay hidden, and invalid levels fail instead of silently selecting
the default environment. Changing level zero is recorded per coroutine without
changing the host thread environment. Native and host function environments remain
protected.

`debug.getinfo` now follows the same visible stack as `debug.info`, including
protected calls and error handlers. Protected return values, nil slots and error
objects retain their original values.

`typeof` uses private registries for modeled datatypes, instances, references,
signals and connections. User fields named `__type`, `__class` or `__robloxType`
do not establish a type. Copying a modeled datatype's metatable does not register
a new value. Boxed buffers report `buffer`, and nested instance references resolve
to their original instance for identity comparisons.

Signal callbacks and connection state are private. Connections expose live,
read-only `Connected` state; `getconnections` views follow disconnection instead
of retaining a stale snapshot. Public signal views expose connection and waiting
methods and omit the simulator's internal firing methods. `Once`
disconnects before dispatching the first callback, including reentrant fires.

Child and ancestor searches distinguish exact class matches from inherited
classes. `FindFirstChildWhichIsA` supports recursive searches. Ancestor searches
walk the actual parent chain and return the nearest match.

Run `npm run test:envlog-compatibility` for these regressions in both protected-call
observation modes. The suite also runs through `npm test`.

The DTC sample's 18 signal checks now require both `type(value) == "userdata"`
and `typeof(value) == "RBXScriptSignal"`. Their earlier table checks described
the simulator's storage representation. Other sample checks remain unchanged.

Analysis jobs start a fresh worker, and `buildRuntime` reads the Luau modules
for each run. These runtime changes apply to new jobs without restarting the
Discord process. An already-running analysis retains its original runtime.

This update does not claim full Roblox execution or universal tamper bypass.
Unsupported behavior still needs explicit diagnostics and honest partial results.
