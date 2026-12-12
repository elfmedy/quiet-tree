(async () => {
  if (app.vault.getName() !== "Obsidian Sandbox") throw Error("Sandbox only");
  const id = "quiet-tree";
  const plugins = app.plugins;
  const initial = plugins.plugins[id];
  if (!initial) throw Error("Enable Quiet Tree before measuring");
  await initial.flushChanges();
  const view = app.workspace.getLeavesOfType("file-explorer")[0].view;
  const root = "QT-benchmark-" + crypto.randomUUID();
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const frame = () => new Promise((resolve) => view.containerEl.win.requestAnimationFrame(resolve));
  const fileCount = 5000;
  let created;
  const scroller = view.navFileContainerEl;
  const initialScroll = scroller.scrollTop;
  const wasCollapsed = app.workspace.leftSplit.collapsed;
  const result = {};
  async function measure(label) {
    const folder = app.vault.getFolderByPath(root + "/Wide");
    const item = view.fileItems[folder.path];
    const times = [];
    for (let i = 0; i < 11; i++) {
      const start = performance.now();
      if (view.getSortedFolderItems(folder).length !== 2000) throw Error("Incomplete native tree");
      times.push(performance.now() - start);
    }
    await view.fileItems[root].setCollapsed(false);
    await item.setCollapsed(true);
    await frame();
    const visible = !view.containerEl.doc.hidden;
    const start = performance.now();
    await item.setCollapsed(false);
    const expandCallMs = performance.now() - start;
    await frame();
    await frame();
    result[label] = {
      sortMedianMs: times.sort((a, b) => a - b)[5],
      expandCallMs,
      expandToTwoFramesMs:
        visible && !view.containerEl.doc.hidden ? performance.now() - start : null,
    };
    if (visible && !view.containerEl.doc.hidden) {
      const first = view.getSortedFolderItems(folder)[0].file;
      await view.revealInFolder(first);
      await frame();
      const top = scroller.scrollTop;
      const scrollStart = performance.now();
      for (let page = 0; page < 8; page++) {
        scroller.scrollTop += scroller.clientHeight;
        await frame();
      }
      if (scroller.scrollTop <= top || !scroller.querySelector(".tree-item-self[data-path]"))
        throw Error("Explorer did not render after scrolling");
      result[label].eightScrollFramesMs = performance.now() - scrollStart;
    }
    await item.setCollapsed(true);
  }
  try {
    app.workspace.leftSplit.expand();
    await plugins.disablePlugin(id);
    created = await app.vault.createFolder(root);
    for (let n = 0; n < 31; n++) {
      const dir = root + "/" + (n ? "Folder-" + n : "Wide");
      await app.vault.createFolder(dir);
      const count = n ? 100 : 2000;
      for (let i = 0; i < count; i += 25)
        await Promise.all(
          Array.from({ length: 25 }, (_, j) => app.vault.create(dir + "/N-" + (i + j) + ".md", "")),
        );
    }
    for (let i = 0; !view.fileItems[root + "/Wide/N-1999.md"] && i < 100; i++) await wait(50);
    // Let metadata readers finish before timing and removing generated files.
    for (let i = 0; i < 600 && !app.metadataCache.getCache(root + "/Folder-30/N-99.md"); i++)
      await wait(100);
    await measure("native");
    const start = performance.now();
    await plugins.enablePlugin(id);
    const p = plugins.plugins[id];
    if (!p.views.has(view)) throw Error("Binding failed");
    result.enableAndBindMs = performance.now() - start;
    await measure("withPlugin");
    const wide = root + "/Wide";
    await p.store.update((order) => {
      order[wide] = view
        .getSortedFolderItems(app.vault.getFolderByPath(wide))
        .map((item) => item.file.name)
        .reverse();
      return order;
    });
    try {
      await measure("manualOrder");
      const last = p.store.order[wide].at(-1);
      const first = p.store.order[wide][0];
      await p.move(view, wide + "/" + last, {
        parentId: wide,
        beforeId: wide + "/" + first,
        kind: "insert",
        depth: 2,
      });
      if (p.store.order[wide][0] !== last || p.store.order[wide].length !== 2000)
        throw Error("Long-distance reorder failed");
      result.longDistanceMove = true;
    } finally {
      await p.store.update((order) => {
        delete order[wide];
        return order;
      });
    }
    return { fileCount, ...result };
  } finally {
    await plugins.disablePlugin(id);
    try {
      if (created && created.path === root) await app.vault.delete(created, true);
    } finally {
      await plugins.enablePlugin(id);
      scroller.scrollTop = initialScroll;
      if (wasCollapsed) app.workspace.leftSplit.collapse();
    }
  }
})();
