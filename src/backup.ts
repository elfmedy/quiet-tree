import { excluded, parseOrder, type Order } from "./order";
import type { Settings } from "./settings-data";

export interface OrderBackup {
  format: "quiet-tree-order";
  version: 1;
  exportedAt: string;
  folders: Order;
}

export function makeBackup(order: Order, now = new Date()): OrderBackup {
  return {
    format: "quiet-tree-order",
    version: 1,
    exportedAt: now.toISOString(),
    folders: Object.fromEntries(Object.entries(order).map(([path, names]) => [path, [...names]])),
  };
}

export function parseBackup(text: string): OrderBackup {
  try {
    const raw = JSON.parse(text.replace(/^\uFEFF/, "")) as Partial<OrderBackup> | null;
    if (
      raw?.format !== "quiet-tree-order" ||
      raw.version !== 1 ||
      typeof raw.exportedAt !== "string" ||
      !Number.isFinite(Date.parse(raw.exportedAt))
    )
      throw new Error();
    return {
      format: raw.format,
      version: raw.version,
      exportedAt: raw.exportedAt,
      folders: parseOrder(JSON.stringify(raw.folders)),
    };
  } catch {
    throw new Error("invalidBackup");
  }
}

export function planRestore(
  backup: OrderBackup,
  current: Order,
  settings: Settings,
  displayedNames?: (path: string) => string[],
) {
  const updates = Object.create(null) as Order;
  const before = Object.create(null) as Order;
  let skipped = 0;
  for (const [path, names] of Object.entries(backup.folders)) {
    if (excluded(path, settings.excluded)) {
      skipped++;
      continue;
    }
    const pending = settings.pendingNativeFolders.includes(path);
    const saved = current[path] ?? [];
    // Names absent on this device may still be syncing. No vault file is created.
    const merged = [...new Set([...names, ...saved])];
    if (
      !pending &&
      Object.hasOwn(current, path) &&
      merged.length === saved.length &&
      merged.every((name, i) => name === saved[i])
    )
      continue;
    if (Object.hasOwn(current, path)) before[path] = saved;
    // Freeze unrecorded local siblings in their current display order as well.
    const visible = displayedNames?.(path) ?? [];
    updates[path] = pending
      ? [...new Set([...names, ...visible, ...saved])]
      : [...new Set([...merged, ...visible])];
  }
  return { updates, skipped, signature: JSON.stringify([updates, before, skipped]) };
}
