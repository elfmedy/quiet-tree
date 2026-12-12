import { TFolder, type App, type TAbstractFile } from "obsidian";
import { flattenTree, type FileTree, type TreeRow } from "../lib/explorer-model";
import type { DataStore } from "./data";
import { excluded, sortItems } from "./order";
import type { StableOrder } from "./stable-order";

export interface NativeItem {
  file: TAbstractFile;
  selfEl: HTMLElement;
  collapsed?: boolean;
  setCollapsed?(value: boolean): Promise<void>;
}
export interface NativeExplorer {
  containerEl: HTMLElement;
  navFileContainerEl: HTMLElement;
  fileItems: Record<string, NativeItem>;
  getSortedFolderItems: (this: NativeExplorer, folder: TFolder) => NativeItem[];
  requestSort(): void;
  sort(): void;
  searchQuery?: string;
  onFilePointerout?(event: PointerEvent, el: HTMLElement): void;
}
export interface Snapshot {
  tree: FileTree;
  rows: TreeRow[];
}
/** Check capabilities rather than assuming all Obsidian versions expose internals. */
export function compatibleExplorer(value: unknown): value is NativeExplorer {
  const view = value as Partial<NativeExplorer> | null;
  const root = view?.navFileContainerEl;
  const realm = root?.ownerDocument?.defaultView as (Window & typeof window) | null;
  return !!(
    realm &&
    typeof realm.ResizeObserver === "function" &&
    typeof realm.MutationObserver === "function" &&
    typeof realm.PointerEvent === "function" &&
    typeof realm.requestAnimationFrame === "function" &&
    typeof (root as unknown as { querySelectorAll?: unknown })?.querySelectorAll === "function" &&
    typeof view?.getSortedFolderItems === "function" &&
    typeof view.requestSort === "function" &&
    view.fileItems &&
    typeof view.fileItems === "object"
  );
}

export function snapshot(app: App, view: NativeExplorer): Snapshot {
  const tree: FileTree = {
    nodes: Object.create(null) as FileTree["nodes"],
    roots: [],
  };
  const expanded = new Set<string>();
  function visit(folder: TFolder, depth: number) {
    const children = view.getSortedFolderItems(folder).map((item) => item.file);
    const ids = children.map((file) => file.path);
    if (folder.isRoot()) tree.roots = ids;
    else tree.nodes[folder.path].children = ids;
    for (const file of children) {
      tree.nodes[file.path] = {
        id: file.path,
        name: file.name,
        parentId: folder.isRoot() ? null : folder.path,
        kind: file instanceof TFolder ? "folder" : "file",
        children: [],
      };
      if (file instanceof TFolder && view.fileItems[file.path]?.collapsed === false) {
        expanded.add(file.path);
        visit(file, depth + 1);
      }
    }
  }
  visit(app.vault.getRoot(), 0);
  return { tree, rows: flattenTree(tree, expanded) };
}
const upstreamSort = new WeakMap<NativeExplorer, NativeExplorer["getSortedFolderItems"]>();

function completeListing(view: NativeExplorer, folder: TFolder, items: NativeItem[]): boolean {
  const paths = new Set(items.map((item) => item.file.path));
  let visibleCount = 0;
  return (
    folder.children.every((file) => {
      if (!Object.hasOwn(view.fileItems, file.path)) return true;
      visibleCount++;
      return paths.has(file.path);
    }) &&
    paths.size === visibleCount &&
    paths.size === items.length
  );
}

// During migration missing virtual items must not turn a partial projection
// into a permanent rank. Older explorers can also omit unsupported files.
function migrationListingReady(view: NativeExplorer, folder: TFolder, items: NativeItem[]) {
  if (view.searchQuery || (!folder.isRoot() && !view.fileItems[folder.path])) return false;
  // A sibling plugin can deliberately omit an indexed item from this view.
  // Adopt exactly the rows returned upstream once the underlying index is ready.
  const children = new Set(folder.children);
  if (
    !items.every((item) => children.has(item.file)) ||
    new Set(items.map((item) => item.file.path)).size !== items.length
  )
    return false;
  const host = (
    view as NativeExplorer & {
      app?: {
        vault?: { getConfig?: (key: string) => unknown };
        viewRegistry?: { isExtensionRegistered?: (ext: string) => boolean };
      };
    }
  ).app;
  return folder.children.every((child) => {
    if (Object.hasOwn(view.fileItems, child.path)) return true;
    const extension = (child as TAbstractFile & { extension?: string }).extension;
    return (
      typeof extension === "string" &&
      host?.vault?.getConfig?.("showUnsupportedFiles") === false &&
      host?.viewRegistry?.isExtensionRegistered?.(extension) === false
    );
  });
}

export function readNativeSequence(view: NativeExplorer, folder: TFolder): string[] | undefined {
  try {
    const sort = upstreamSort.get(view) ?? view.getSortedFolderItems;
    const items = sort.call(view, folder);
    if (migrationListingReady(view, folder, items)) return items.map((item) => item.file.name);
  } catch {
    // A temporarily incompatible upstream view cannot supply migration data.
    // Keep the legacy snapshot intact and try another mounted explorer.
  }
}

export function attachSort(
  view: NativeExplorer,
  store: DataStore,
  onError: (error: unknown) => void = console.error,
  stable?: StableOrder,
  conversionReady?: () => void,
): () => void {
  if (!compatibleExplorer(view)) throw new Error("unavailable");
  const original = view.getSortedFolderItems;
  const hadOwn = Object.hasOwn(view, "getSortedFolderItems");
  let active = true;
  const failed = new Set<string>();
  function report(folder: TFolder, error: unknown) {
    if (!failed.has(folder.path)) {
      failed.add(folder.path);
      onError(error);
    }
  }
  function sorted(this: NativeExplorer, folder: TFolder): NativeItem[] {
    if (!active) return original.call(this, folder);
    let items: NativeItem[];
    try {
      items = original.call(this, folder);
      if (!Array.isArray(items) || items.some((item) => typeof item?.file?.name !== "string"))
        throw new Error("unavailable");
    } catch (error) {
      // Never hide a whole folder just because an upstream sorter failed.
      // Preserve the known native items; do not invent DOM rows.
      report(folder, error);
      return folder.children.map((file) => this.fileItems[file.path]).filter(Boolean);
    }
    try {
      if (!active || excluded(folder.path, stable?.rules(store.rules) ?? store.rules)) return items;
      if (stable?.awaitsConversion(folder.path, store.settings?.pendingNativeFolders ?? [])) {
        if (migrationListingReady(this, folder, items)) conversionReady?.();
        return items;
      }
      const names =
        stable?.names(folder.path, store.order[folder.path]) ?? store.order[folder.path];
      const result = sortItems(items, names, (item) => item.file.name);
      if (stable) {
        stable.observe(
          folder.path,
          result.map((item) => item.file.name),
          completeListing(this, folder, result),
        );
      }
      failed.delete(folder.path);
      return result;
    } catch (error) {
      report(folder, error);
      return items;
    }
  }
  upstreamSort.set(view, original);
  view.getSortedFolderItems = sorted;
  const restore = () => {
    active = false;
    upstreamSort.delete(view);
    if (view.getSortedFolderItems === sorted) {
      if (hadOwn) view.getSortedFolderItems = original;
      else delete (view as Partial<NativeExplorer>).getSortedFolderItems;
    }
    try {
      view.requestSort();
    } catch (error) {
      onError(error);
    }
  };
  try {
    view.requestSort();
  } catch (error) {
    restore();
    throw error;
  }
  return restore;
}
