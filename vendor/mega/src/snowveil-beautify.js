'use strict';
 
 
const assert = require('node:assert/strict');
const { unwrap, key, walk } = require('./snowveil-initializer');
const HEADER = '-- shotted by reversed++ bot\n-- dsc.gg/reversed\n-- dont buy some shit just use us for free 😈\n';
const keywords = new Set('and break do else elseif end false for function if in local nil not or repeat return then true until while continue'.split(' '));
const identifier = s => /^[A-Za-z_][A-Za-z_0-9]*$/.test(s) && !keywords.has(s);
const quote = s => '"' + [...Buffer.from(s, 'latin1')].map(b => b === 34 ? '\\"' : b === 92 ? '\\\\'
  : b >= 32 && b < 127 ? String.fromCharCode(b) : '\\' + String(b).padStart(3, '0')).join('') + '"';
const binary = { Add: '+', Sub: '-', Mul: '*', Div: '/', FloorDiv: '//', Mod: '%', Pow: '^', Concat: '..',
  CompareEq: '==', CompareNe: '~=', CompareLt: '<', CompareLe: '<=', CompareGt: '>', CompareGe: '>=', And: 'and', Or: 'or' };
function simplify(ast) {
  let removed = 0;
  const counts = new Map(); walk(ast, n => { if (n.type === 'AstExprLocal') counts.set(key(n), (counts.get(key(n)) || 0) + 1); });
  function block(b) {
    if (!b?.body) return;
    for (const st of b.body) {
      if (st.type === 'AstStatBlock') block(st);
      if (st.type === 'AstStatIf') { block(st.thenbody); if (st.elsebody?.type === 'AstStatIf') block({ body: [st.elsebody] }); else block(st.elsebody); }
      if (['AstStatFor', 'AstStatForIn', 'AstStatWhile', 'AstStatRepeat'].includes(st.type)) block(st.body);
      walk(st, n => { if (n.type === 'AstExprFunction') block(n.body); });
    }
     
     
    for (let i = b.body.length - 2; i >= 0; i--) {
      const st = b.body[i], next = b.body[i + 1];
      if (st.type !== 'AstStatLocal' || st.vars.length !== 1 || st.values.length !== 1 || counts.get(key(st.vars[0])) !== 1) continue;
      const id = key(st.vars[0]); let target;
      if (next.type === 'AstStatLocal' && next.values.length === 1 && unwrap(next.values[0])?.type === 'AstExprLocal' && key(unwrap(next.values[0])) === id) target = ['values', 0, next];
      else if (next.type === 'AstStatExpr' && unwrap(next.expr)?.type === 'AstExprCall' && !unwrap(next.expr).self
        && unwrap(unwrap(next.expr).func)?.type === 'AstExprLocal' && key(unwrap(unwrap(next.expr).func)) === id) target = ['func', null, unwrap(next.expr)];
      if (target) { if (target[1] === null) target[2][target[0]] = st.values[0]; else target[2][target[0]][target[1]] = st.values[0]; b.body.splice(i, 1); removed++; }
    }
     
     
    const all = new Set();
    walk(b, n => { if (n.type === 'AstExprLocal' && /^(result|value)\d+$/.test(n.local.name)) all.add(key(n)); });
    let live = new Set(all);
    for (let i = b.body.length - 1; i >= 0; i--) {
      const st = b.body[i];
      if (st.type !== 'AstStatAssign' || st.vars.some(v => unwrap(v)?.type !== 'AstExprLocal') || st.values.length !== st.vars.length
        || new Set(st.vars.map(v => key(unwrap(v)))).size !== st.vars.length
        || st.values.some(value => { const raw = unwrap(value); return raw?.type !== 'AstExprLocal' && !raw?.type?.startsWith('AstExprConstant'); })) {
         
         
        live = new Set(all); continue;
      }
      const pairs = st.vars.map((v, j) => [v, st.values[j]]).filter(([v, value]) => {
        const raw = unwrap(value), id = key(unwrap(v));
        if (raw?.type === 'AstExprLocal' && key(raw) === id) { removed++; return false; }
        if (all.has(id) && !live.has(id) && (raw?.type?.startsWith('AstExprConstant') || raw?.type === 'AstExprLocal')) { removed++; return false; }
        return true;
      });
      if (!pairs.length) { b.body.splice(i, 1); continue; }
      st.vars = pairs.map(p => p[0]); st.values = pairs.map(p => p[1]);
      st.vars.forEach(v => live.delete(key(unwrap(v))));
      st.values.forEach(v => walk(v, n => { if (n.type === 'AstExprLocal') live.add(key(n)); }));
    }
  }
  block(ast); return removed;
}
function print(ast, original, options = {}) {
  const indent = options.indent || 4, width = options.width || 120, pretty = options.pretty === true;
  const pad = depth => ' '.repeat(indent).repeat(depth);
  const name = n => n.name || n.local?.name;
  const sourceLines = original == null ? null : original.split('\n').map(line => Buffer.from(line));
  const stringLiteral = n => {
     
     
    const positions = n.location?.match(/^(\d+),(\d+) - (\d+),(\d+)$/)?.slice(1).map(Number);
    if (sourceLines && positions) {
      const [line, column, endLine, endColumn] = positions;
      const literal = line === endLine ? sourceLines[line].subarray(column, endColumn).toString('utf8')
        : [sourceLines[line].subarray(column), ...sourceLines.slice(line + 1, endLine), sourceLines[endLine].subarray(0, endColumn)].map(b => b.toString('utf8')).join('\n');
      // Decode only printable ASCII escapes; other literals retain their original bytes.
      return pretty && /^[\x20-\x7e]*$/.test(n.value) ? quote(n.value) : literal;
    }
    assert(!n.value.includes('\ufffd'), 'Lossless generated string literal requires source positions'); return quote(n.value);
  };
  const precedence = { Or: 1, And: 2, CompareEq: 3, CompareNe: 3, CompareLt: 3, CompareLe: 3, CompareGt: 3, CompareGe: 3,
    Concat: 4, Add: 5, Sub: 5, Mul: 6, Div: 6, FloorDiv: 6, Mod: 6, Pow: 8 };
  const rank = n => n.type === 'AstExprBinary' ? precedence[n.op]
    : n.type === 'AstExprUnary' || n.type === 'AstExprConstantNumber' && (n.value < 0 || Object.is(n.value, -0)) ? 7
      : n.type === 'AstExprIfElse' ? 0 : 10;
  function operand(node, depth, parent, side) {
    const raw = unwrap(node), text = expression(node, depth), child = rank(raw), outer = precedence[parent];
    const rightAssociative = parent === 'Pow' || parent === 'Concat';
    return child < outer || child === outer && (rightAssociative ? side === 'left' : side === 'right') ? `(${text})` : text;
  }
  function expression(node, depth = 0) {
    if (node?.type === 'AstExprGroup') {
      const raw = unwrap(node);
      // Grouping a call or varargs adjusts the number of returned values.
      return !pretty || ['AstExprCall', 'AstExprVarargs'].includes(raw.type) ? '(' + expression(node.expr, depth) + ')' : expression(raw, depth);
    }
    const n = unwrap(node); assert(n, 'Missing generated expression');
    if (n.type === 'AstExprLocal') return name(n);
    if (n.type === 'AstExprGlobal') return n.global;
    if (n.type === 'AstExprConstantNil') return 'nil';
    if (n.type === 'AstExprConstantBool') return String(n.value);
    if (n.type === 'AstExprConstantNumber') { assert(Number.isFinite(n.value)); return Object.is(n.value, -0) ? '-0.0' : String(n.value); }
    if (n.type === 'AstExprConstantString') return stringLiteral(n);
    if (n.type === 'AstExprVarargs') return '...';
    if (n.type === 'AstExprBinary') { assert(binary[n.op]); return pretty
      ? `${operand(n.left, depth, n.op, 'left')} ${binary[n.op]} ${operand(n.right, depth, n.op, 'right')}`
      : `(${expression(n.left, depth)} ${binary[n.op]} ${expression(n.right, depth)})`; }
    if (n.type === 'AstExprUnary') {
      const op = { Not: 'not ', Minus: '-', Len: '#' }[n.op]; assert(op);
      const text = expression(n.expr, depth);
      return pretty ? op + (rank(unwrap(n.expr)) < 7 || n.op === 'Minus' && text.startsWith('-') ? `(${text})` : text) : `${op}(${text})`;
    }
    if (n.type === 'AstExprIfElse') {
      const text = `if ${expression(n.condition, depth)} then ${expression(n.trueExpr, depth)} else ${expression(n.falseExpr, depth)}`;
      return pretty ? text : `(${text})`;
    }
    const prefix = value => { const raw = unwrap(value), text = expression(pretty ? value : raw, depth); return ['AstExprLocal', 'AstExprGlobal', 'AstExprCall', 'AstExprIndexName', 'AstExprIndexExpr'].includes(raw.type) ? text : `(${text})`; };
    if (n.type === 'AstExprIndexName') return prefix(n.expr) + (identifier(n.index) ? `.${n.index}` : `[${quote(n.index)}]`);
    if (n.type === 'AstExprIndexExpr') {
      const index = unwrap(n.index); return prefix(n.expr) + (index.type === 'AstExprConstantString' && identifier(index.value) ? `.${index.value}` : `[${expression(index, depth)}]`);
    }
    if (n.type === 'AstExprCall') {
      let fn = prefix(n.func);
      if (n.self) { const method = unwrap(n.func); assert(method.type === 'AstExprIndexName' && identifier(method.index)); fn = `${prefix(method.expr)}:${method.index}`; }
      const args = n.args.map(a => expression(a, depth)), inline = `${fn}(${args.join(', ')})`;
      if (pretty && args.length > 1 && (inline.length + depth * indent > width || inline.includes('\n'))) {
        return `${fn}(\n${n.args.map(a => pad(depth + 1) + expression(a, depth + 1)).join(',\n')}\n${pad(depth)})`;
      }
      return inline;
    }
    if (n.type === 'AstExprTable') {
      const items = n.items.map(item => {
        if (item.kind === 'item') return expression(item.value, depth + 1);
        const k = unwrap(item.key), text = k.type === 'AstExprConstantString' && identifier(k.value) ? k.value : `[${expression(k, depth + 1)}]`;
        return `${text} = ${expression(item.value, depth + 1)}`;
      });
      const inline = `{${items.length ? ' ' + items.join(', ') + ' ' : ''}}`;
      if (inline.length + depth * indent <= width && !inline.includes('\n')) return inline;
      return '{\n' + items.map(s => pad(depth + 1) + s + ',').join('\n') + '\n' + pad(depth) + '}';
    }
    if (n.type === 'AstExprFunction') {
      const args = n.args.map(name); if (n.vararg) args.push('...');
      const signature = pretty && args.join(', ').length + depth * indent + 16 > width
        ? `function(\n${args.map(arg => pad(depth + 1) + arg).join(',\n')}\n${pad(depth)})` : `function(${args.join(', ')})`;
      return `${signature}\n${block(n.body, depth + 1)}\n${pad(depth)}end`;
    }
    throw Error(`Unsupported generated Luau expression ${n.type}`);
  }
  function statement(st, depth) {
    const e = n => expression(n, depth), p = pad(depth);
    const list = nodes => nodes.map(e).join(', ');
    if (st.type === 'AstStatLocal') {
      let vars = st.vars.map(name).join(', ');
      if (pretty && vars.length + depth * indent + 6 > width) {
        const lines = []; let line = '';
        for (const v of st.vars.map(name)) {
          if (line && line.length + v.length + depth * indent + 8 > width) { lines.push(line + ','); line = v; }
          else line += (line ? ', ' : '') + v;
        }
        lines.push(line); vars = lines.join('\n' + pad(depth + 1));
      }
      return p + 'local ' + vars + (st.values.length ? ' = ' + list(st.values) : '');
    }
    if (st.type === 'AstStatLocalFunction') { const fn = e(st.func); return p + `local function ${name(st.name)}` + fn.slice('function'.length); }
    if (st.type === 'AstStatFunction') { const fn = e(st.func); return p + `function ${e(st.name)}` + fn.slice('function'.length); }
    if (st.type === 'AstStatAssign') {
      const vars = list(st.vars);
      if (vars.startsWith('(')) return p + 'do\n' + pad(depth + 1) + st.vars.map(n => expression(n, depth + 1)).join(', ') + ' = ' + st.values.map(n => expression(n, depth + 1)).join(', ') + '\n' + p + 'end';
      return p + vars + ' = ' + list(st.values);
    }
    if (st.type === 'AstStatCompoundAssign') { assert(binary[st.op]); return p + e(st.var) + ' ' + binary[st.op] + '= ' + e(st.value); }
    if (st.type === 'AstStatExpr') { const text = e(st.expr); return text.startsWith('(') ? p + 'do\n' + pad(depth + 1) + expression(st.expr, depth + 1) + '\n' + p + 'end' : p + text; }
    if (st.type === 'AstStatReturn') return p + 'return' + (st.list.length ? ' ' + list(st.list) : '');
    if (st.type === 'AstStatBreak') return p + 'break';
    if (st.type === 'AstStatContinue') return p + 'continue';
    if (st.type === 'AstStatBlock') return p + 'do\n' + block(st, depth + 1) + '\n' + p + 'end';
    if (st.type === 'AstStatIf') {
      let out = p + `if ${e(st.condition)} then\n` + block(st.thenbody, depth + 1);
      if (st.elsebody?.type === 'AstStatIf') out += '\n' + statement(st.elsebody, depth).slice(p.length).replace(/^if /, p + 'elseif ');
      else { if (st.elsebody) out += '\n' + p + 'else\n' + block(st.elsebody, depth + 1); out += '\n' + p + 'end'; }
      return out;
    }
    if (st.type === 'AstStatWhile') return p + `while ${e(st.condition)} do\n` + block(st.body, depth + 1) + '\n' + p + 'end';
    if (st.type === 'AstStatRepeat') return p + 'repeat\n' + block(st.body, depth + 1) + '\n' + p + 'until ' + e(st.condition);
    if (st.type === 'AstStatFor') return p + `for ${name(st.var)} = ${e(st.from)}, ${e(st.to)}${st.step ? ', ' + e(st.step) : ''} do\n` + block(st.body, depth + 1) + '\n' + p + 'end';
    if (st.type === 'AstStatForIn') return p + `for ${st.vars.map(name).join(', ')} in ${list(st.values)} do\n` + block(st.body, depth + 1) + '\n' + p + 'end';
    throw Error(`Unsupported generated Luau statement ${st.type}`);
  }
  function block(b, depth) {
    const functionStatement = st => ['AstStatFunction', 'AstStatLocalFunction'].includes(st.type)
      || ['AstStatAssign', 'AstStatLocal'].includes(st.type) && st.values.some(v => unwrap(v).type === 'AstExprFunction');
    return b.body.map((st, i) => (pretty && i && (functionStatement(st) || functionStatement(b.body[i - 1])) ? '\n' : '') + statement(st, depth)).join('\n');
  }
  return block(ast, 0) + '\n';
}
function beautify(ast, original) {
  const comments = original.replace(HEADER, '').match(/^(?:--[^\r\n]*(?:\r?\n|$)|\s*\r?\n)*/)?.[0]?.trim() || '';
  const removedAssignments = simplify(ast);
  return { source: HEADER + (comments ? '\n' + comments + '\n\n' : '\n') + print(ast, original),
    formatting: { engine: 'snowveil-ast-printer-v1', indent: 4, removedAssignments, header: true } };
}
module.exports = { beautify, print, HEADER, _test: { simplify } };
