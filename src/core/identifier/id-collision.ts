/** 0 -> 'a', 1 -> 'b', ..., 25 -> 'z', 26 -> 'aa', etc. */
function generateSuffix(index: number): string {
  let suffix = "";
  for (let n = index; n >= 0; n = Math.floor(n / 26) - 1) {
    suffix = String.fromCharCode(97 + (n % 26)) + suffix;
  }
  return suffix;
}

/** The id, or if it is taken, the id with the first alphabetic suffix that is free. */
export function resolveIdCollision(baseId: string, existingIds: ReadonlySet<string>): string {
  let id = baseId;
  for (let index = 0; existingIds.has(id); index++) id = `${baseId}${generateSuffix(index)}`;
  return id;
}
