export function parseScope(value) {
  const paths = String(value ?? "").split(",")
    .map(path => path.trim().replaceAll("\\", "/").replace(/^(\.\/)+/, "").replace(/\/+$/, ""))
    .filter(Boolean);
  return paths.includes(".") ? [] : [...new Set(paths)];
}

export function inScope(path, prefixes) {
  return !prefixes.length || prefixes.some(prefix => path === prefix || path.startsWith(prefix + "/"));
}
