/**
 * Which references of several versions of a library are the same one.
 */

import type { CslItem } from "../../core/csl-json/types.js";
import { toVisibleLine } from "../../utils/printable.js";
import type { LibraryVersion } from "./types.js";

/** One reference in each version that has it */
export interface MatchedReference {
  /** Its uuid in the library, or if the library does not have it, in the copy or the base */
  uuid: string;
  base?: CslItem;
  library?: CslItem;
  copy?: CslItem;
}

type Role = "base" | "library" | "copy";
const ROLES: Role[] = ["library", "copy", "base"];

type Group = Partial<Record<Role, CslItem>>;

/** Several references of one version have the same uuid or id, so a merge would have to guess */
export class RepeatedIdentifierError extends Error {
  override readonly name = "RepeatedIdentifierError";

  constructor(
    readonly key: "uuid" | "id",
    readonly value: string,
    where: string
  ) {
    super(
      `Several references ${where} have the ${key} "${toVisibleLine(value)}", so they cannot be told apart. Correct the file in a text editor first: delete the entry that is not needed, or ${key === "id" ? "give one of them another id" : 'delete the "uuid" line of one of them, so that it gets a new uuid'}.`
    );
  }
}

/** Different references have got the same id, each on one side: neither file is damaged */
export class IdTakenTwiceError extends Error {
  override readonly name = "IdTakenTwiceError";

  /** @param uuid - Of the reference that has the id in the library */
  constructor(
    readonly id: string,
    readonly uuid: string
  ) {
    super(
      `Different references have the id "${toVisibleLine(id)}" after the merge: one side gave it to one reference, the other side to another. Nothing needs to be deleted: give the library's another id with 'ref update --uuid ${toVisibleLine(uuid)} --set id=<new-id>', and run the merge again.`
    );
  }
}

const uuidOf = (item: CslItem) => item.custom?.uuid ?? "";

/** The items by uuid. In the base, a uuid that occurs twice is left out: older states cannot be corrected */
function indexByUuid(items: CslItem[], role: Role): Map<string, CslItem> {
  const index = new Map<string, CslItem>();
  const repeated = new Set<string>();
  for (const item of items) {
    const uuid = uuidOf(item);
    if (index.has(uuid)) {
      if (role !== "base") throw new RepeatedIdentifierError("uuid", uuid, `in the ${role}`);
      repeated.add(uuid);
    }
    index.set(uuid, item);
  }
  for (const uuid of repeated) index.delete(uuid);
  return index;
}

/** Whether two groups can be one reference: no version has it in both */
const areDisjoint = (a: Group, b: Group) => ROLES.every((role) => !a[role] || !b[role]);

/**
 * Joins references without a uuid in their file to those with the same id in the other versions.
 * Two computers give a library without uuids different ones; both are found through the base.
 */
class Groups {
  private readonly groups = new Set<Group>();
  private readonly byUuid = new Map<string, Group>();
  private readonly byId = new Map<string, Set<Group>>();

  addWithUuid(role: Role, item: CslItem): void {
    const known = this.byUuid.get(uuidOf(item));
    const group = known ?? {};
    group[role] = item;
    if (!known) this.byUuid.set(uuidOf(item), group);
    this.register(group);
  }

  addWithoutUuid(role: Role, item: CslItem): void {
    const own: Group = { [role]: item };
    const candidates = [...(this.byId.get(item.id) ?? [])].filter((group) => !group[role]);
    let joined = own;
    for (const group of candidates) {
      // More than one of a version: which one is meant would be a guess
      if (!areDisjoint(joined, group)) {
        this.register(own);
        return;
      }
      joined = { ...joined, ...group };
    }
    for (const group of candidates) this.unregister(group);
    this.register(joined);
  }

  getAll(): Iterable<Group> {
    return this.groups;
  }

  private register(group: Group): void {
    this.groups.add(group);
    for (const role of ROLES) {
      const id = group[role]?.id;
      if (id === undefined) continue;
      const sameId = this.byId.get(id) ?? new Set();
      this.byId.set(id, sameId.add(group));
    }
  }

  private unregister(group: Group): void {
    this.groups.delete(group);
    for (const role of ROLES) this.byId.get(group[role]?.id ?? "")?.delete(group);
  }
}

/**
 * Match the references of the versions by `custom.uuid`, and by `id` where a version has no uuid.
 * In the order of the library, then of the copy, then of the base.
 *
 * @throws RepeatedIdentifierError if the library or the copy has a uuid twice
 */
export function matchReferences(
  versions: Partial<Record<Role, LibraryVersion>>
): MatchedReference[] {
  const groups = new Groups();
  const withoutUuid: [Role, CslItem][] = [];
  const order = new Map<CslItem, number>();
  for (const role of ROLES) {
    const version = versions[role];
    if (!version) continue;
    for (const item of version.items) if (!order.has(item)) order.set(item, order.size);
    for (const [uuid, item] of indexByUuid(version.items, role)) {
      if (version.generatedUuids?.has(uuid)) withoutUuid.push([role, item]);
      else groups.addWithUuid(role, item);
    }
  }
  // The base first: it links the library to the copy
  for (const [role, item] of withoutUuid.reverse()) groups.addWithoutUuid(role, item);

  const positionOf = (group: Group) =>
    order.get((group.library ?? group.copy ?? group.base) as CslItem) ?? 0;
  return [...groups.getAll()]
    .sort((a, b) => positionOf(a) - positionOf(b))
    .map((group) => ({
      uuid: uuidOf((group.library ?? group.copy ?? group.base) as CslItem),
      ...group,
    }));
}
