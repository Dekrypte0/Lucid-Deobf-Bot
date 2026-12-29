// Build the FULL inner-VM state capture for real Luau: dumps every array as JSON.
import fs from 'node:fs';
import { patchBindings } from './patch-bindings.mjs';

let sample = fs.readFileSync('/home/z/my-project/download/bypassx-deobf-bot/test/fixtures/luraph-v15.1-real-sample.lua', 'utf8');
const prelude = fs.readFileSync('/home/z/my-project/download/bypassx-deobf-bot/research/luau-prelude.lua', 'utf8');
const basePrelude = prelude.slice(0, prelude.indexOf('-- instrumentation: surface swallowed errors'));

// ---- locate the loop-1 head (`local v=k[I]` at ~40888) in the source ----
const headMarker = 'local v=k[I];';
const positions = [];
let idx = 0;
while ((idx = sample.indexOf(headMarker, idx)) !== -1) { positions.push(idx); idx += 1; }
console.error('`local v=k[I];` occurrences:', positions.length, positions);

// capture at the SECOND occurrence (loop 1 @40888 region; first is loop 0's h? no — h uses `local h=k[I]`).
// occurrences of `local v=k[I]` = loop 1 (@40880) and loop 2 (@50898). We capture BOTH.
const CAP = `
if not __BX_CAP then __BX_CAP = {} end
if #__BX_CAP < 8 then
  local __hex
  do
    local __B = '0123456789abcdef'
    __hex = function(s)
      local out = table.create(#s * 2)
      for i = 1, #s do
        local b = string.byte(s, i)
        local hi = math.floor(b / 16) + 1
        local lo = (b % 16) + 1
        out[i * 2 - 1] = __B:sub(hi, hi)
        out[i * 2] = __B:sub(lo, lo)
      end
      return table.concat(out)
    end
  end
  local function serArr(t, name, parts)
    parts[#parts + 1] = '"' .. name .. '":['
    local n = #t
    local buf = {}
    for i = 1, n do
      local v = t[i]
      local tv = type(v)
      if v == nil then buf[i] = 'null'
      elseif tv == 'number' then
        if v == math.floor(v) and math.abs(v) < 9007199254740992 then buf[i] = string.format('%d', v)
        else buf[i] = string.format('%.17g', v) end
      elseif tv == 'string' then
        local esc = {}
        for j = 1, #v do
          local b = string.byte(v, j)
          if b == 34 then esc[j] = '\\\\"'
          elseif b == 92 then esc[j] = '\\\\\\\\'
          elseif b >= 32 and b <= 126 then esc[j] = string.char(b)
          else esc[j] = string.format('\\\\u%04x', b) end
        end
        buf[i] = '"' .. table.concat(esc) .. '"'
      elseif tv == 'boolean' then buf[i] = v and 'true' or 'false'
      elseif tv == 'table' then buf[i] = '{"__t":"table"}'
      elseif tv == 'function' then buf[i] = '{"__t":"function"}'
      else buf[i] = '{"__t":"' .. tv .. '"}' end
    end
    parts[#parts + 1] = table.concat(buf, ',')
    parts[#parts + 1] = ']'
  end
  local okC, errC = pcall(function()
    local parts = { '{' }
    parts[#parts + 1] = '"i":' .. string.format('%d', I) .. ',"g":' .. string.format('%d', g) .. ','
    serArr(k, 'k', parts); parts[#parts + 1] = ','
    serArr(s, 's', parts); parts[#parts + 1] = ','
    serArr(L, 'L', parts); parts[#parts + 1] = ','
    serArr(O, 'O', parts); parts[#parts + 1] = ','
    serArr(Y, 'Y', parts); parts[#parts + 1] = ','
    serArr(c, 'c', parts); parts[#parts + 1] = ','
    serArr(r, 'r', parts); parts[#parts + 1] = ','
    serArr(e, 'e', parts); parts[#parts + 1] = ','
    serArr(X, 'X', parts); parts[#parts + 1] = ','
    if type(y) == 'table' then
      parts[#parts + 1] = '"y4type":' .. '"' .. type(y[4]) .. '",'
      if y[4] ~= nil then
        local __bl = nil
        pcall(function() __bl = buffer.len(y[4]) end)
        parts[#parts + 1] = '"y4len":' .. tostring(__bl) .. ','
        local __first = {}
        pcall(function()
          for _i = 1, 16 do __first[_i] = buffer.readu8(y[4], _i - 1) end
        end)
        parts[#parts + 1] = '"y4first":[' .. table.concat(__first, ',') .. '],'
        pcall(function()
          parts[#parts + 1] = '"y4hex":"' .. __hex(buffer.tostring(y[4])) .. '",'
        end)
      end
      if type(y[5]) == 'table' then
        local cs = {}
        for i = 1, math.min(#y[5], 20000) do
          local v = y[5][i]
          cs[i] = (v == nil) and 'null' or (type(v) == 'number' and string.format('%d', v) or '"' .. tostring(v) .. '"')
        end
        parts[#parts + 1] = '"y5":[' .. table.concat(cs, ',') .. '],'
      end
    end
    parts[#parts + 1] = '"B":' .. tostring(B) .. ',"J":' .. tostring(J) .. ',"D":' .. tostring(D)
    parts[#parts + 1] = '}'
    __BX_CAP[#__BX_CAP + 1] = table.concat(parts)
  end)
  if not okC then
    __BX_CAP[#__BX_CAP + 1] = '{"error":"' .. tostring(errC):sub(1, 120) .. '"}'
  end
end
`;

// insert capture right after each `local v=k[I];` (loops 1 and 2)
let patched = sample;
let insertCount = 0;
for (let p = positions.length - 1; p >= 0; p--) {
  const at = positions[p];
  patched = patched.slice(0, at + headMarker.length) + CAP + patched.slice(at + headMarker.length);
  insertCount++;
}
console.error('capture injected at', insertCount, 'sites');

// iteration cap on the two v-loops to prevent infinite spin (kill after 30M)
patched = patched.replace(/(local v=k\[I\];)/g, '$1 __BX_VN=(__BX_VN or 0)+1 if __BX_VN>30000000 then error("BX_CAP") end');

// tail: run under pcall, then print captures
const body = patched.replace(/\):rH\(\)\(\.\.\.\);\s*$/, '):rH()(__BX_ARGS)');
if (body === patched) { console.error('TAIL NOT FOUND'); process.exit(1); }
const tail = body.replace(/^return (setmetatable\(\{)/m, '__BX_RUN = function() __BX_ARGS = nil return $1') + '\nend\npcall(__BX_RUN)';

const dump = `
print('__BX_CAPTURES_BEGIN__')
for i = 1, #__BX_CAP do
  print('__BX_CAP_ITEM__' .. i)
  print(__BX_CAP[i])
end
print('__BX_CAPTURES_END__')
`;

// wrap stdlib bindings? NO — keep the run as clean as possible (wrappers change nothing semantically, skip).
fs.writeFileSync('/tmp/luau-capture.lua', basePrelude + '\n' + tail + '\n' + dump);
console.log('written /tmp/luau-capture.lua,', (basePrelude.length + tail.length), 'bytes');
