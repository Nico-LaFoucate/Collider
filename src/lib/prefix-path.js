// A prefix's folder as the Apps page shows it: the home folder as "~". Display only; every call gets the full path.
export function shortPath(path) {
  return String(path ?? "").replace(/^(?:\/var)?\/home\/[^/]+(?=\/|$)/, "~");
}
