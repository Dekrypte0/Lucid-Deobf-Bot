'use strict';

const assert = require('node:assert/strict');
const { structure } = require('./centurion-structure');

// Specialization already quotes every string. Skip those literals when naming
// scratch variables so payload strings are never changed by a source pass.
function identifiers(source, replace) {
  return source.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\b[A-Za-z_]\w*\b/g,
    token => /^[A-Za-z_]/.test(token) ? replace(token) : token);
}

function emitFunction(prototype, name, options = {}) {
  const structured = structure(prototype, { scopeInstructions: false }), frame = prototype.frame || [];
  const text = [...frame.map(item => item.value), ...structured.lines].join('\n');
  const names = new Set();
  identifiers(text, token => { if (/^v_\d+(?:_\d+)+$/.test(token)) names.add(token); return token; });
  for (const { name } of frame) names.add(name);
  const mapping = new Map([...names].map((name, index) => [name, `temp_${index + 1}`]));
  const rename = text => identifiers(text, token => mapping.get(token) || token);
  const initialized = new Set(frame.map(item => item.name));
  const scratch = [...names].filter(name => !initialized.has(name));
  const body = ['local registers = {}'];
  if (scratch.length) body.push('local ' + scratch.join(', '));
  for (const item of frame) body.push(`local ${item.name} = ${item.value}`);
  // VM handler temporaries are named by their unique AST declarations. Their
  // lifted values can cross a basic-block edge, so keep one function-local
  // binding instead of shadowing it inside each instruction's do block.
  body.push(...structured.lines.map(line => line.replace(/^(\s*)local (?=v_\d+(?:_\d+)+\b)/, '$1')));
  const lines = options.helper ? [`${name} = function(...)`]
    : [`constructors[${prototype.id}] = function(upvalues)`, '  return function(...)'];
  const indent = options.helper ? '  ' : '    ';
  lines.push(...body.map(line => indent + rename(line)));
  if (!options.helper) lines.push('  end');
  lines.push('end');
  return { lines, ...Object.fromEntries(['instructions', 'blocks', 'loops'].map(key => [key, structured[key]])) };
}

function emitSource(disassembly, dependencies = new Map()) {
  assert(disassembly.prototypes?.length > 0 && disassembly.prototypes.length <= 1024, 'Invalid source prototype count');
  const byId = new Map(disassembly.prototypes.map(prototype => [prototype.id, prototype]));
  assert.equal(byId.size, disassembly.prototypes.length, 'Duplicate source prototype');
  assert(byId.has(0), 'Missing root source prototype');
  const functions = [], required = new Set(), sourceNames = new Set(['constructors', 'descriptor_cells', 'pack_results']);
  let instructions = 0, blocks = 0, loops = 0;
  for (const prototype of disassembly.prototypes) {
    const generated = emitFunction(prototype);
    functions.push(generated.lines.join('\n'));
    instructions += generated.instructions; blocks += generated.blocks; loops += generated.loops;
  }
  for (const code of functions) identifiers(code, token => {
    if (/^(?:helper|data)_\d+$/.test(token)) required.add(token);
    if (/^encrypted_constant_\d+$/.test(token) || ['bootstrap_continuation', 'unlock_constant_region'].includes(token))
      throw Error('Unresolved source dependency: ' + token);
    return token;
  });
  const helpers = [];
  for (const name of required) {
    const dependency = dependencies.get(name);
    assert(dependency, 'Missing source dependency: ' + name);
    const generated = emitFunction(dependency, name, { helper: true });
    helpers.push(generated.lines.join('\n')); sourceNames.add(name);
    identifiers(helpers.at(-1), token => {
      if (/^(?:helper|data)_\d+$/.test(token) && token !== name) required.add(token);
      return token;
    });
  }
  const declarations = [...required].sort();
  const lines = [
    '-- Structured Centurion source candidate. Original local names are unavailable.',
    '-- Validation must finish before this artifact can claim complete recovery.',
    'local constructors = {}', 'local descriptor_cells = {}',
    'local function pack_results(...)', '  return select("#", ...), {...}', 'end',
    ...(declarations.length ? ['local ' + declarations.join(', ')] : []),
    '', ...functions.flatMap(text => [text, '']), ...helpers.flatMap(text => [text, '']),
  ];
  for (const prototype of disassembly.prototypes) if (prototype.id !== 0)
    lines.push(`descriptor_cells[${prototype.id}] = {[true] = constructors[${prototype.id}]}`);
  lines.push('', 'return constructors[0]({})(...)', '');
  const source = lines.join('\n');
  assert(Buffer.byteLength(source) <= 16 * 1024 * 1024, 'Readable source exceeds size budget');
  return { source, stats: { prototypes: byId.size, helpers: required.size, instructions, blocks, loops }, sourceNames: [...sourceNames] };
}

module.exports = { identifiers, emitFunction, emitSource };
