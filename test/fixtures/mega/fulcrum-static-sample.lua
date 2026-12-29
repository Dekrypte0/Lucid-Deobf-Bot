-- obfuscated by Fulcrum
local compile = (function()
	local pool = { "hello", "fulcrum", "-" }
	local idx = { 1, 2, 3 }
	local sep = pool[idx[3]]
	local dec = function(n) return n end
	local a = 2 + 3
	local b = 10 - 4
	local glue = pool[idx[1]] .. sep .. pool[idx[2]] .. a .. b
	return function() print(dec(glue)) end
end)()
compile()
