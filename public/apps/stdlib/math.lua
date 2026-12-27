local M = {}

function M.factorial(n)
  if n < 0 then return 0 / 0 end
  local result = 1
  for i = 2, n do result = result * i end
  return result
end
function M.fibonacci(n)
  if n <= 0 then return 0 end
  local a, b = 0, 1
  for _ = 2, n do a, b = b, a + b end
  return b
end
function M.isPrime(n)
  if n < 2 then return false end
  if n < 4 then return true end
  if n % 2 == 0 or n % 3 == 0 then return false end
  local i = 5
  while i * i <= n do
    if n % i == 0 or n % (i + 2) == 0 then return false end
    i = i + 6
  end
  return true
end
function M.firstPrimes(n)
  local result, candidate = {}, 2
  while #result < n do
    if M.isPrime(candidate) then result[#result + 1] = candidate end
    candidate = candidate + 1
  end
  return result
end
function M.gcd(a, b)
  a, b = math.abs(a), math.abs(b)
  while b ~= 0 do a, b = b, a % b end
  return a
end
function M.lcm(a, b) return math.abs(a * b) / M.gcd(a, b) end
function M.clamp(value, min, max) return value < min and min or value > max and max or value end
function M.lerp(a, b, t) return a + (b - a) * t end
function M.roundTo(n, decimals)
  local factor = 10 ^ (decimals or 0)
  return math.floor(n * factor + 0.5) / factor
end
function M.range(start, finish, step)
  step = step or 1
  if step == 0 then step = 1 end
  local result, i = {}, start
  while (step > 0 and i < finish) or (step < 0 and i > finish) do
    result[#result + 1] = M.roundTo(i, 10)
    i = i + step
  end
  return result
end
function M.deg2rad(deg) return deg * math.pi / 180 end
function M.rad2deg(rad) return rad * 180 / math.pi end
function M.sum(values)
  local total = 0
  for _, value in ipairs(values) do total = total + tonumber(value) end
  return total
end
function M.average(values) return #values == 0 and 0 / 0 or M.sum(values) / #values end
function M.median(values)
  if #values == 0 then return 0 / 0 end
  local sorted = { table.unpack(values) }
  table.sort(sorted)
  local mid = math.floor(#sorted / 2)
  return #sorted % 2 == 1 and sorted[mid + 1] or (sorted[mid] + sorted[mid + 1]) / 2
end
function M.stdDev(values)
  if #values == 0 then return 0 / 0 end
  local mean, variance = M.average(values), 0
  for _, value in ipairs(values) do variance = variance + (tonumber(value) - mean) ^ 2 end
  return math.sqrt(variance / #values)
end

MathUtils = M
return M
