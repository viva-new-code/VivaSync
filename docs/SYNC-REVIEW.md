# Synchronization review and current status

Updated 2026-12-04 against commit `83a31f37de39e4e1935349986d8bafb366ce6768`
and the internal pinned-stack ordering refactoring in this checkout.

## Conclusions

- **Member order synchronizes inside both ordinary and pinned stacks.** Pinned
  stack member sequences participate in the signature, peer application, local
  publication, and final apply verification.
- **Top-level pinned placement remains local.** Standalone pinned tabs and whole
  pinned stacks are not repositioned to match a peer. Moving a pinned unit alone
  does not change the signature. Internal member moves do not unpin a stack.
- **The Vivaldi 8.3 object model is authoritative.** Moves use string external
  identities and relative placement. Numeric strip-index targets and the removed
  `target-is-tab` tweak must not return.
- **Incomplete applies remain pending rather than becoming acknowledgements.**
  The compatibility fix already propagates layout failures, restores held
  provenance, blocks workspace writes and retries the apply boundedly.
- The earlier review's notification, ACK, merge identity, deletion eligibility,
  configuration and transport concerns are not all resolved. Their status is
  listed below; a passing browser receive test does not establish multi-device
  conflict correctness.

## Changes supplied by commit 83a31f3

### Native object identities and move results

`ADAPTER.move` uses `apiCall` and treats a resolved `{success:false,message}` as
failure. This matters because the native backend can refuse a move without
rejecting its promise.

On Vivaldi 8.3.4191.47 a numeric move target identifies a tab, not a strip index.
A tab's string `vivExtData.ext_id` is an unambiguous tab target. Whole-stack
sources and anchors use the group external ID. The removed `target-is-tab`
tweak is no longer passed; the harness vocabulary and fixture reflect that.

`createStack` targets the first member's external ID and explicitly names its
workspace. `addToStack` also names the source member's workspace. Detachment and
workspace placement use the checked move wrapper. These changes prevent silent
native refusals and accidental reassignment to the default workspace.

### Relative placement on the correct strip

`ADAPTER.moveNextTo` uses `extIds`, a string `target`, explicit `workspaceId`,
`above`/`below`, and `do-not-reparent`:

- **Upper strip:** `strip-up`, using group IDs for whole-stack sources/anchors.
  Moving individual member IDs or addressing a group's member at this level can
  dissolve a stack or absorb a neighbouring loose tab.
- **Member strip:** `strip-down`, using the individual tabs' external IDs.

Indices remain useful for planning and verification, but are not native targets.
The adapter verifies the entire moved sequence, workspace and group, rather than
checking only the first member's index. The order pass throws on a refused or
incorrect landing; `applyDesired` reports the layout as unsettled.

This supersedes the old review's `moveToIndex`/duplicate-index-fallback diagnosis.
Immediate verification can still reject an asynchronously visible successful
move; that is conservative pending work, not permission to acknowledge the wrong
layout. Bounded asynchronous settlement remains a possible future refinement.

### Settlement, retries and publication

- Group settlement no longer uses `awaitStack(...) || returnedGroupId`. A return
  ID is not proof that the members have formed that group.
- Failed application restores the previous held provenance and clears its
  provisional ACK. Exceptions are treated as failed application as well.
- The `incomplete` record carries the attempted remote, merged desired state,
  provenance and partial local snapshot. All workspace writes are blocked while
  it exists, including manual writes.
- A failed state gets one timed re-apply after `groupSettleRetryMs`. Further
  attempts require another open, relevant event or manual reconcile. The retry
  applies the state rather than publishing a delayed snapshot of broken groups.
- Retry merging distinguishes partial engine changes from local additions and
  closes made since that attempt, including when a newer peer state arrives.
- Successful application clears the incomplete record. Disablement clears it
  too. The final group/workspace/pin check catches structural damage after the
  last grouping, pin or order phase.
- `writeChanged` checks reconciling/incomplete state early and rechecks writing,
  reconciling and incomplete state after the awaited peer lookup. This closes
  the particular double-admission race in which two sweeps queued stale payloads
  behind the same note throttle. It is not an atomic snapshot-and-commit protocol.

Thus the old findings about publishing grouping timeouts and treating a failed
member move as completed are addressed. Rejoining a vanished group still has no
immediate verified rebuild in the order catch, but failure holds publication;
subsequent application can reconstruct the stack instead of acknowledging loose
members.

### Browser and model verification

The commit adds `test/live-receive.js`, which injects this checkout into its own
unsigned-in, temporary Vivaldi profile and delivers peer notes through Notes
change events. It checks native strip state and the outgoing acknowledgement.
No manual reconcile is used after delivery to conceal missing event behavior.
The harness uses tab external IDs, relative targets and native failure results;
its self-test checks those contracts. `test/06-stacks.js` covers publication
remaining blocked after unsuccessful grouping. The offline runner explicitly
reports offline results separately from browser compatibility.
The relative-move diagnostics and SPEC failed-approach entry F19 document the
same object-model contract; the previous numeric-index diagnostic assumptions
are superseded too.

## Internal pinned-stack member-order refactoring

### Separate the two order domains

The upper-strip `orderPlan` still excludes pinned tabs and pinned stacks.
`applyOrder` receives all `stackPlans` separately for its member pass, including
pinned stacks. A stack's position among pinned units is therefore independent
of its member sequence. Both passes retain the existing longest-increasing-
subsequence strategy and re-read live state before each move.

`signature` still sorts the collection of pinned-unit signatures, but no longer
sorts member URLs *inside* a pinned-stack signature. A local pinned member drag
is fresh local news; a top-level pinned unit drag alone still is not.

The blanket decision to exclude pinned-stack member order is removed from the
specification, source comments and agent guidance. SPEC R2.1/R2.2 defines the
separate domains; failed-approach entry F20 records why conflating them fails.

### Safe lower-strip application

Pinned members use the compatibility commit's tab-external-ID, `strip-down`
relative moves. There is no unpin/reorder/repin transaction or numeric fallback.
Before an internal move the adapter checks that source and anchor belong to one
contiguous group, all raw members agree on pin state, and the run is in the
requested workspace. Afterward it verifies that:

- the requested member landed on the correct side of its anchor;
- the run still occupies the same slots, with the same members, pins, group and
  workspace;
- outside tabs retain their order and positions.

Final apply verification also compares the live planned member-ID sequence with
the desired sequence. This runs after creation, extension, pinning and any
pin-phase rebuild. Failure follows the existing incomplete-apply publication
hold and bounded retry; it is not converted into a fresh local origination.
Top-level pin placement and its move primitive are otherwise unchanged.

### Coverage

`test/19-pinned-order.js` asserts exact sequences for peer reversals, local member
publication, loading-member insertion, new-stack creation, extension, pin/unpin,
and pin-phase rebuilding. It checks names, colours, group IDs, workspace, pins,
minimal moves, and peer ACK provenance. It also verifies that moving standalone
pinned tabs or whole pinned stacks alone does not publish, and that a peer's
different top-level pinned ordering is not imposed locally.

A fault probe strips a pin during a lower-strip move. The incorrect result must
not be acknowledged, even after the timed retry or a manual write. Restoring the
primitive permits application of the same pending provenance.

The real-browser receiver compares pinned member sequences exactly rather than
sorting them. It covers reversal, a before-anchor rotation, middle insertion,
creation, pin/unpin, multiple pinned stacks and a standalone pinned tab. Internal
orders must follow the peer while top-level pinned units retain local placement.

## Outstanding findings and limitations

These remain work items, not changes included in this refactoring. Function
names below refer to `mod/vivasync-mod.js`; older numeric line references and
old index-move probes are not reliable for the current checkout.

| Priority | Current concern | Status / next action |
|---|---|---|
| P1 | Incoming updates can be dropped while busy or already reconciling | `remotePending` is drained before `reconcileActive` can return on busy. Queue relevant pull intent and drain it after the active operation. The compatibility retry addresses failed applies, not all successful-apply notification interleavings. |
| P1 | Genuine local changes can disappear into an ACK | A successful apply's delayed ACK can absorb a user change, then store the whole signature as `lastSig` without a subsequent local origination. Preserve local deltas separately from engine rendering. The incomplete-apply merge covers failure recovery, not this entire window. |
| P1 | Failed ACK write loses provenance | `ackPending` is consumed before Notes I/O succeeds. Restore/retain that exact ACK on failure without discarding a newer one. The discarded `NOTES.write` cleanup promise can also reject unhandled. |
| P1 | Snapshot freshness across awaits | Double write admission is guarded by 83a31f3, but the snapshot still precedes asynchronous peer lookup and Notes I/O. Revalidate or resnapshot before committing when user/engine mutations intervene. |
| P1 | Delete eligibility becomes stale | Revalidate workspace, identity and volatility before deleting candidates after awaited create/adopt work. A tab can start loading or move workspaces after the original plan. |
| P1 | Merge identity loses containers and multiplicity | `withLocalNews` uses workspace-wide normalized URL sets. Valid copies across containers can be lost or closed occurrences reopened. Match baseline/live/remote containers and occurrences consistently. |
| P1 | Added member meets a peer pin/unpin | Merge appends local member objects with their old pin flags. `itemsOf` can hoist them out of the remotely pinned/unpinned stack. Normalize them to the destination stack's whole-stack state. |
| P2 | Logical top-level identity differs from raw group IDs | `liveIds` requires null raw group even when snapshot/live view projects a singleton or excluded-member-reduced group as plain. Mixed pinned groups also repair a pinned odd tab but not the symmetric unpinned odd tab. Share logical classification while preserving safe physical runs. |
| P2 | Blank and excepted member projection | Snapshot counts neither as content; live group counting excludes exceptions but includes blanks. A matching peer can unnecessarily dismantle a local blank-tab group. Align projection rules. |
| P2 | Unmentioned members can be moved directly | The member pass appends unclaimed raw members to its desired tail, including blank/excepted members. Define their anchor policy and avoid relocating excluded members independently. This behavior applies to both pin states and is not changed here. |
| P2 | Clearing a name is skipped | Naming still depends on truthy `p.name`. Define explicit clearing and a matching settlement predicate. |
| P2 | Partial metadata propagation | Name/nonempty-colour settlement accepts any member with the desired value, while snapshot can select an earlier old value. Use one authoritative rule or wait for relevant members to agree. |
| P2 | Full document validation | `isSyncDoc` validates the envelope, not all item/member structure. Reject malformed state before planning destructive operations, retaining supported absent-colour/pin and singleton compatibility. |
| P2 | Configuration change echo filtering | `ownIds` means ever written locally, and can suppress subsequent differing edits to the same `sync.config` ID. Suppress specific local echoes, not all future events for the ID. |
| P2 | Competing folders arriving after init | The cached folder remains selected while it exists. Discover incoming matching folders and reconcile a shared view without dropping either side's notes. Content-identical duplicate-note keeper ties also need review. |
| P2 | Excluded activity delays publication | Loading and URL-settlement gates inspect blank/excepted tabs too. Align holds with synchronized content while preserving meaningful pending URLs. |

Additional identity/scope risks: concatenated workspace/device titles can collide;
cleaned device names can collide; equal-name stack matches and duplicate member
URLs can make greedy matching ambiguous. Multiple-window snapshots and switches
mid-apply need explicit scope and cancellation rules. Shared-config read/modify/
write is not an atomic cross-device merge; notes from retired peers are not
filtered by membership at listing time. These require dedicated tests and policy,
not reverting to numeric moves or bypassing the publication hold.

### Conflict policy retained

`withLocalNews` retains the newer peer's existing order and appends local fresh
members. Local `[A,new,B]` can become `[A,B,new]` when a newer peer changes only a
name or colour. Pure local reorder/pin edits are not independently three-way
merged. This applies to pinned and ordinary stacks; enabling pinned member order
does not change the existing whole-document conflict policy.

No wire-schema migration is needed: documents already carry ordered stack tabs.
All devices that should apply and originate pinned member reorders need the new
behavior; older mods can read the document but still ignore pinned member order.

## Remaining work plan

1. Retain these regression and native receive checks, including safe failure and
   exact member order. Add delayed visibility, failed ACK, local mutation and
   inbound notification interleavings.
2. Make successful-apply ACK handling and inbound work transactional; preserve
   provenance and genuine user deltas. Keep signature-gated writes and own-origin
   echo rejection.
3. Revalidate deletion candidates and unify logical/physical container projection,
   establishing protected-member and supported-window policies first.
4. Correct container-aware merges and destination stack pin normalization, then
   choose any insertion-anchor or field-level conflict policy changes separately.
5. Address metadata clearing/settlement, document validation and transport/config
   identity. Design namespace migration explicitly if collision handling needs it.

Do not acknowledge a broken group merely to unblock writes, force writes after
applies, introduce clock ordering, or replay stale repair state over unpublished
user changes. Supported primitives should converge; refused operations should
hold safely, terminate boundedly, and report the remaining failure.

## Verification for this checkout

- Focused offline pinned-order regression: **21 assertions passed**.
- Disposable real Vivaldi receiver: passed on **8.3.4191.52 stable** for exact
  pinned-member order, insertion, pin/unpin, ordinary ordering and unchanged
  placement of two pinned stacks plus a standalone pin. The test establishes a
  newborn standalone pin before measuring member-only ordering, retaining the
  existing workspace-placement fallback for its creation.
- Full offline suite: **all 20 files passed** via `./test/run.sh`.
- JavaScript syntax and `git diff --check`: passed.

The browser test uses local Notes injection with Sync disabled. It verifies native
receiving/application and ACK behavior, not an actual two-device Notes transport
or all concurrent user interactions.
