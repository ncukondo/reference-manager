/**
 * The names that a new file cannot get: those in the folder and in the list, also in names that differ
 * only in letter case or Unicode form (#200).
 */

import path from "node:path";
import { nameKey } from "./changed-names.js";

export class TakenNames {
  private readonly names = new Map<string, Set<string>>();

  constructor(names: Iterable<string> = []) {
    for (const name of names) this.add(name);
  }

  add(name: string): void {
    const key = nameKey(name);
    const same = this.names.get(key);
    if (same) same.add(name);
    else this.names.set(key, new Set([name]));
  }

  /**
   * The name that is in the way, if any.
   * @param ownName - The present name of the file, which is not in its own way
   */
  find(name: string, ownName?: string): string | undefined {
    return [...(this.names.get(nameKey(name)) ?? [])].find((taken) => taken !== ownName);
  }

  /** The name itself if it is free, else the first free one with a number before the extension */
  firstFree(name: string, ownName?: string): string {
    const extension = /\.tar\.gz$/i.exec(name)?.[0] ?? path.extname(name);
    const stem = name.slice(0, name.length - extension.length);
    let free = name;
    for (let n = 2; this.find(free, ownName) !== undefined; n++) free = `${stem}-${n}${extension}`;
    return free;
  }
}
