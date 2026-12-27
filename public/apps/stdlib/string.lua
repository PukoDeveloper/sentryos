local M = {}
local function str(value)
  if value == nil then return "undefined" end
  return tostring(value)
end
local function chars(value)
  local result = {}
  for _, cp in utf8.codes(str(value)) do result[#result + 1] = utf8.char(cp) end
  return result
end
function M.repeat_(value, count)
  if count < 0 then return "" end
  return string.rep(str(value), math.ceil(count))
end
M["repeat"] = M.repeat_
function M.padLeft(value, length, ch)
  value, ch = str(value), ch and ch ~= "" and ch or " "
  while #chars(value) < length do value = ch .. value end
  return value
end
function M.padRight(value, length, ch)
  value, ch = str(value), ch and ch ~= "" and ch or " "
  while #chars(value) < length do value = value .. ch end
  return value
end
function M.capitalize(value)
  if not value or value == "" then return "" end
  local nextChar = utf8.offset(value, 2) or (#value + 1)
  return OS.text.upper(value:sub(1, nextChar - 1)) .. value:sub(nextChar)
end
function M.titleCase(value)
  local text = str(value)
  return ((" " .. text):gsub("([^%w_])([%w_])", function(a, b) return a .. b:upper() end)):sub(2)
end
function M.camelCase(value)
  local text = str(value):gsub("[-_]+", " "):gsub("[^a-zA-Z0-9 ]", "")
  local result = ""
  for word in text:gmatch("[^ ]+") do
    word = word:lower()
    result = result .. (result == "" and word or M.capitalize(word))
  end
  return result
end
function M.snakeCase(value)
  local text = str(value):gsub("[-%s]+", "_")
  local result = ""
  for i = 1, #text do
    local ch = text:sub(i, i)
    result = result .. (ch:match("[A-Z]") and ((i > 1 and "_" or "") .. ch:lower()) or ch)
  end
  return (result:gsub("_+", "_"):gsub("^_", ""):gsub("_$", ""))
end
function M.kebabCase(value) return (M.snakeCase(value):gsub("_", "-")) end
local accents = {
  ["à"]="a", ["á"]="a", ["â"]="a", ["ã"]="a", ["ä"]="a", ["å"]="a",
  ["è"]="e", ["é"]="e", ["ê"]="e", ["ë"]="e", ["ì"]="i", ["í"]="i", ["î"]="i", ["ï"]="i",
  ["ò"]="o", ["ó"]="o", ["ô"]="o", ["õ"]="o", ["ö"]="o", ["ù"]="u", ["ú"]="u", ["û"]="u", ["ü"]="u",
  ["ý"]="y", ["ÿ"]="y", ["ñ"]="n", ["ç"]="c", ["ß"]="ss",
  ["À"]="a", ["Á"]="a", ["Â"]="a", ["Ã"]="a", ["Ä"]="a", ["Å"]="a",
  ["È"]="e", ["É"]="e", ["Ê"]="e", ["Ë"]="e", ["Ì"]="i", ["Í"]="i", ["Î"]="i", ["Ï"]="i",
  ["Ò"]="o", ["Ó"]="o", ["Ô"]="o", ["Õ"]="o", ["Ö"]="o", ["Ù"]="u", ["Ú"]="u", ["Û"]="u", ["Ü"]="u",
  ["Ý"]="y", ["Ñ"]="n", ["Ç"]="c",
}
function M.slugify(value)
  local text = ""
  for _, ch in ipairs(chars(OS.text.lower(str(value)))) do text = text .. (accents[ch] or ch) end
  return (text:gsub("[^a-z0-9]+", "-"):gsub("^-", ""):gsub("-$", ""))
end
function M.reverse(value)
  local input, result = chars(value), {}
  for i = #input, 1, -1 do result[#result + 1] = input[i] end
  return table.concat(result)
end
function M.truncate(value, maxLen, suffix)
  local input = chars(value)
  suffix = suffix == nil and "…" or suffix
  if #input <= maxLen then return str(value) end
  return table.concat(input, "", 1, math.max(0, maxLen - #chars(suffix))) .. suffix
end
function M.template(value, params)
  local result = str(value)
  for key, replacement in pairs(params or {}) do
    local pattern = ("{{" .. key .. "}}"):gsub("([^%w])", "%%%1")
    result = result:gsub(pattern, function() return str(replacement) end)
  end
  return result
end
function M.wordCount(value)
  local count = 0
  for _ in str(value):gmatch("%S+") do count = count + 1 end
  return count
end
function M.countOccurrences(haystack, needle)
  if not needle or needle == "" then return 0 end
  local count, pos = 0, 1
  while true do
    local start, finish = str(haystack):find(needle, pos, true)
    if not start then return count end
    count, pos = count + 1, finish + 1
  end
end

StringUtils = M
return M
