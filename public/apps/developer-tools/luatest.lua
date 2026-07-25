local function runBenchmark()
    OS.console.writeLine('=== Lua Math Benchmark ===')
    local start = OS.system.getHighResolutionTime()
    local total = 0.0

    for i = 1, 25000 do
        total = total + math.sqrt(i) * math.sin(i) * math.cos(i) + math.log(i + 1)
    end

    local finish = OS.system.getHighResolutionTime()
    OS.console.writeLine('Result: ' .. total)
    OS.console.writeLine(string.format('Duration: %.3f ms', finish - start))
end

local ok, err = pcall(runBenchmark)
if not ok then
    OS.console.writeLine('Lua benchmark failed: ' .. tostring(err))
end