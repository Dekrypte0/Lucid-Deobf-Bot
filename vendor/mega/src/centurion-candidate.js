'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');

const PROFILE = Object.freeze({
  inputSha256: '558aff1af8a928c145b2d72cbf16f283005736549da7e5ecdd1fdf3c24bc5988',
  sourceSha256: '58d284ead007a3f1af631b08a98741c3adf9ef9995374ef4182a409f9fc43a9a',
  payloadDataSha256: 'ee89abb7b2de3cea11f8b722e4c68afadf9c4f10def35a2b8f02349880905eb0',
  handlerResultsSha256: 'a31297fd81a849006f3cbaf5bbda7e099f55debba7461bc4795ae7581ac54644',
  refinedSourceSha256: '120b4923a71b0e11f6ffdf711dafc04086a14e21c07eb52e1a91db968b421150',
});
const DEFAULT_DIRECTORY = path.join(__dirname, '../../out/centurion');
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');

async function boundedRead(directory, name, limit) {
  const filename = path.join(directory, name);
  assert((await fs.stat(filename)).size <= limit, 'Candidate asset size budget exceeded');
  const data = await fs.readFile(filename); assert(data.length <= limit, 'Candidate asset size budget exceeded');
  return data;
}

async function loadRefinement(directory, source, mutator) {
  try {
    const [bytes, proofBytes, helperBytes] = await Promise.all([
      boundedRead(directory, 'payload.source.readable.luau', 4 * 1024 * 1024),
      boundedRead(directory, 'payload.refinement.validation.json', 64 * 1024),
      boundedRead(directory, 'payload.refinement.mutator.validation.json', 64 * 1024),
    ]);
    const proof = JSON.parse(proofBytes), helper = JSON.parse(helperBytes);
    assert.equal(sha256(bytes), PROFILE.refinedSourceSha256);
    assert.equal(proof.format, 'centurion-source-refinement');
    assert.equal(proof.baseSourceSha256, PROFILE.sourceSha256);
    assert.equal(proof.sourceSha256, PROFILE.refinedSourceSha256);
    assert.equal(proof.inputSha256, PROFILE.inputSha256);
    for (const field of ['sourceRecovered', 'equivalenceVerified', 'protectedPayloadExecuted']) assert.equal(proof[field], false);
    for (const field of ['syntaxVerified', 'dependencyClosureVerified', 'nativeCompiled']) assert.equal(proof.validation?.[field], true);
    assert.equal(proof.validation.protectedPayloadExecuted, false);
    assert.equal(proof.stats?.originalBytes, source.length); assert.equal(proof.stats?.refinedBytes, bytes.length);
    assert.equal(proof.stats.functions, 185); assert.equal(proof.stats.propagatedReads, 952);
    assert.equal(proof.stats.removedStores, 976); assert.equal(proof.stats.namedFields, 568); assert.equal(proof.stats.escapeBoundaries, 185);
    assert.equal(proof.stats.foldedBranches, 217); assert.equal(proof.stats.skippedBranches, 213);
    assert.equal(proof.stats.simplifiedBooleans, 90);
    assert.equal(proof.stats.removedTemporaries, 1507); assert.equal(proof.stats.removedDeclarations, 1030);
    assert.equal(helper.format, 'centurion-mutator-differential-validation');
    assert.equal(helper.inputSha256, PROFILE.inputSha256); assert.equal(helper.sourceSha256, PROFILE.refinedSourceSha256);
    assert.equal(helper.protectedPayloadExecuted, false); assert.equal(helper.mutatorEquivalenceVerified, true);
    for (const field of ['cases', 'helperInstructions', 'resultsSha256']) assert.equal(helper[field], mutator[field]);
    return { source: bytes.toString('utf8'), report: { ...proof, mutator: helper } };
  } catch { return null; }
}

async function loadCandidate(bytes, options = {}) {
  if (sha256(bytes) !== PROFILE.inputSha256) return null;
  try {
    const directory = options.directory || DEFAULT_DIRECTORY;
    const [source, validationBytes, flowBytes, mutatorBytes, handlerBytes] = await Promise.all([
      boundedRead(directory, 'payload.source.candidate.luau', 4 * 1024 * 1024),
      boundedRead(directory, 'payload.source.validation.json', 64 * 1024),
      boundedRead(directory, 'payload.flow.validation.json', 256 * 1024),
      boundedRead(directory, 'payload.mutator.validation.json', 64 * 1024),
      boundedRead(directory, 'payload.handlers.validation.json', 256 * 1024),
    ]);
    const validation = JSON.parse(validationBytes), flow = JSON.parse(flowBytes), mutator = JSON.parse(mutatorBytes);
    const handlers = JSON.parse(handlerBytes);
    assert.equal(sha256(source), PROFILE.sourceSha256, 'Candidate source integrity check failed');
    for (const proof of [validation, flow, mutator, handlers]) {
      assert.equal(proof.inputSha256, PROFILE.inputSha256);
      assert.equal(proof.protectedPayloadExecuted, false);
    }
    assert.equal(validation.sourceSha256, PROFILE.sourceSha256);
    assert.equal(validation.payloadDataSha256, PROFILE.payloadDataSha256);
    for (const field of ['environmentPrefixVerified', 'syntaxVerified', 'dependencyClosureVerified', 'nativeCompiled'])
      assert.equal(validation[field], true);
    assert.equal(validation.sourceRecovered, false); assert.equal(validation.equivalenceVerified, false);
    assert.equal(validation.prototypes, 184); assert.equal(validation.descriptorsVerified, 183); assert.equal(validation.constantsVerified, 843);
    assert.equal(validation.helpers, 1); assert.equal(validation.instructions, 12591);
    assert.equal(flow.controlFlowVerified, true); assert.equal(flow.prototypes, 184); assert.equal(flow.reachable, 12591);
    assert.equal(flow.instructionScopes, false);
    assert.equal(flow.results?.length, 184);
    assert.equal(new Set(flow.results.map(item => item.id)).size, 184);
    assert(flow.results.every(item => item.covered === item.reachable));
    assert.equal(mutator.mutatorEquivalenceVerified, true); assert.equal(mutator.cases, 93); assert.equal(mutator.helperInstructions, 644);
    assert.equal(handlers.format, 'centurion-synthetic-handler-validation');
    assert.equal(handlers.sourceSha256, PROFILE.sourceSha256);
    assert.equal(handlers.resultsSha256, PROFILE.handlerResultsSha256);
    assert.equal(handlers.subset, false); assert.equal(handlers.syntheticCasesMatch, true);
    assert.equal(handlers.handlerEquivalenceVerified, false);
    assert.deepEqual(handlers.mismatches, []);
    assert.equal(handlers.successfulCases, 68693); assert.equal(handlers.rejectedCases, 3037); assert.equal(handlers.boundedCases, 0);
    assert.equal(handlers.selectedInstructions, 11955); assert.equal(handlers.coveredInstructions, 11831);
    assert.equal(handlers.operationBudgetPerCase, 10000); assert.equal(handlers.callbackBudgetPerCase, 16);
    assert.equal(handlers.results?.length, 184);
    const flowById = new Map(flow.results.map(item => [item.id, item]));
    assert.equal(new Set(handlers.results.map(item => item.id)).size, 184);
    for (const item of handlers.results) {
      for (const field of ['id', 'reachable', 'selected', 'covered', 'successes', 'rejected', 'bounded'])
        assert(Number.isSafeInteger(item[field]) && item[field] >= 0);
      assert.equal(item.reachable, flowById.get(item.id)?.reachable);
      assert(item.covered <= item.selected && item.selected <= item.reachable);
      assert(item.successes >= item.covered && item.successes <= item.covered * 6);
      assert.equal(item.successes + item.rejected + item.bounded, item.selected * 6);
    }
    for (const [total, field] of Object.entries({ successfulCases: 'successes', rejectedCases: 'rejected',
      boundedCases: 'bounded', selectedInstructions: 'selected', coveredInstructions: 'covered' }))
      assert.equal(handlers[total], handlers.results.reduce((sum, item) => sum + item[field], 0));
    const refinement = await loadRefinement(directory, source, mutator);
    const stats = { prototypes: 184, instructionSlots: 13771, reachableInstructions: 12591, helpers: 1 };
    const quality = { partial: true, sourceRecovered: false, equivalenceVerified: false, protectedPayloadExecuted: false,
      status: 'structured-source-candidate', nativeInputExecuted: false, candidateCompiled: true,
      limitation: 'Compiled structured source candidate; whole-program equivalence and high-level source reconstruction remain unverified.' };
    const report = { format: 'centurion-structured-source-candidate', formatVersion: 1,
      inputSha256: PROFILE.inputSha256, sourceSha256: PROFILE.sourceSha256, quality, stats,
      validation, controlFlow: { ...flow, results: undefined }, mutator,
      handlers: { ...handlers, results: undefined, excludedInstructions: 12591 - handlers.selectedInstructions,
        uncoveredSelectedInstructions: handlers.selectedInstructions - handlers.coveredInstructions },
      ...(refinement ? { refinement: refinement.report } : {}) };
    return { ok: true, ...quality, nativeInputExecuted: false, bootstrapInterpreted: false,
      artifactKind: 'register-lift-candidate', candidateSource: source.toString('utf8'),
      ...(refinement ? { refinedSource: refinement.source } : {}),
      output: JSON.stringify(report, null, 2), report, stats };
  } catch { return null; }
}

module.exports = { loadCandidate, PROFILE };
