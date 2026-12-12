(async () => {
  if (app.vault.getName() !== "Obsidian Sandbox") throw Error("Sandbox only");
  const mobile = document.body.classList.contains("is-mobile");
  const p = app.plugins.plugins["quiet-tree"];
  const view = app.workspace.getLeavesOfType("file-explorer")[0].view;
  const root = "QT-backup-" + crypto.randomUUID();
  const checks = [];
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const check = (v, label) => {
    if (!v) throw Error(label);
    checks.push(label);
  };
  const until = async (f, label) => {
    for (let i = 0; i < 120; i++) {
      const v = f();
      if (v) return v;
      await wait(25);
    }
    throw Error(label);
  };
  const button = (el, label) =>
    [...el.querySelectorAll("button")].find((b) => b.textContent.trim() === label);
  const siblings = (folder) =>
    view
      .getSortedFolderItems(folder)
      .map((item) => item.file.name)
      .join(",");
  await p.flushChanges();
  const originalRoot = p.store.order["/"]?.slice();
  const dir = await app.vault.createFolder(root);
  let menu, floating, preview;
  try {
    const folder = await app.vault.createFolder(root + "/Chapters");
    await app.vault.create(folder.path + "/B.md", "");
    await app.vault.create(folder.path + "/A.md", "");
    await p.flushChanges();
    check(siblings(folder) === "B.md,A.md", "new notes keep arrival order");
    const ref = app.workspace.on("file-menu", (m) => {
      menu = m;
    });
    try {
      view.onFileContextMenu(new MouseEvent("contextmenu", { clientX: 120, clientY: 120 }), folder);
    } finally {
      app.workspace.offref(ref);
    }
    check(
      ![...document.querySelectorAll(".menu-item")].some((el) =>
        /跟随原生|使用手动排序|重置此目录|恢复此目录|Follow native sorting|Use manual sorting|Reset saved order|Restore native order/i.test(
          el.textContent,
        ),
      ),
      "explorer menu contains no Quiet Tree sorting controls",
    );
    menu.hide();
    check(!app.commands.commands["quiet-tree:reset-root-order"], "root reset command is absent");
    await app.vault.create(folder.path + "/0.md", "");
    await p.flushChanges();
    // Exercise the old on-disk representation with intentionally different dormant ranks.
    const legacy = await p.loadData();
    legacy.nativeFolders = [...new Set([...(legacy.nativeFolders ?? []), folder.path])];
    await p.saveData(legacy);
    await p.onExternalSettingsChange();
    check(siblings(folder) === "0.md,A.md,B.md", "upgraded folder keeps native display order");
    check(!(await p.loadData()).nativeFolders?.includes(folder.path), "legacy marker consumed");
    const target = {
      parentId: folder.path,
      beforeId: folder.path + "/0.md",
      kind: "insert",
      depth: 1,
    };
    const notices = () => [...view.containerEl.ownerDocument.querySelectorAll(".notice")];
    const beforeMove = new Set(notices());
    await p.move(view, folder.path + "/B.md", target);
    check(siblings(folder) === "B.md,0.md,A.md", "upgraded folder is immediately draggable");
    check(
      notices().every((n) => beforeMove.has(n)),
      "same-folder placement is silent",
    );
    const inbound = await app.vault.create(root + "/Inbound.md", "");
    await p.flushChanges();
    const beforeCrossMove = new Set(notices());
    await p.move(view, inbound.path, {
      parentId: folder.path,
      beforeId: null,
      kind: "insert",
      depth: 2,
    });
    check(
      app.vault.getFileByPath(folder.path + "/Inbound.md") === inbound,
      "cross-folder placement moves the note",
    );
    await until(
      () => notices().some((n) => !beforeCrossMove.has(n) && n.textContent.includes(p.t("moved"))),
      "missing cross-folder placement notice",
    );
    checks.push("cross-folder placement confirms success");
    await app.vault.delete(inbound);
    await p.flushChanges();
    if (!mobile) {
      floating = app.workspace.openPopoutLeaf();
      await floating.setViewState({ type: "file-explorer", active: true });
      await floating.loadIfDeferred();
      const secondary = floating.view;
      p.syncViews();
      check(
        secondary.containerEl.ownerDocument !== view.containerEl.ownerDocument &&
          p.views.has(secondary),
        "floating window binds its own explorer",
      );
      check(
        secondary.getSortedFolderItems(folder)[0].file.name === "B.md",
        "floating tree agrees on manual order",
      );
      floating.detach();
      floating = null;
      p.syncViews();
      check(
        p.views.has(view) && !p.views.has(secondary),
        "closing the float preserves the original binding",
      );
    }
    app.setting.open();
    app.setting.openTabById("quiet-tree");
    const container = app.setting.activeTab.containerEl;
    check(
      !container.textContent.includes("目录排序模式") &&
        !container.textContent.includes("Folder sorting mode"),
      "settings contain no folder mode selector",
    );
    const doc = container.ownerDocument;
    const realm = container.win;
    (await until(() => button(container, p.t("exportBackup")), "missing export button")).click();
    const pick = await until(() => button(doc, p.t("backupFolder")), "missing export destination");
    pick.click();
    const input = await until(() => doc.querySelector(".prompt-input"), "missing folder picker");
    input.value = root + "/Chapters";
    input.dispatchEvent(new realm.Event("input", { bubbles: true }));
    const choice = await until(
      () =>
        [...doc.querySelectorAll(".suggestion-item")].find((el) => el.textContent === folder.path),
      "missing destination",
    );
    choice.click();
    const file = await until(
      () =>
        folder.children.find(
          (f) => f.name.startsWith("quiet-tree-order-") && f.extension === "json",
        ),
      "no backup file created",
    );
    const json = await app.vault.read(file);
    check(
      JSON.parse(json).folders[folder.path].join(",") === "B.md,0.md,A.md",
      "settings export writes portable JSON",
    );
    await app.vault.create(folder.path + "/New.md", "");
    await p.move(view, folder.path + "/B.md", {
      parentId: folder.path,
      beforeId: null,
      kind: "insert",
      depth: 1,
    });
    await p.flushChanges();
    const transfer = new realm.DataTransfer();
    transfer.items.add(new realm.File([json], "backup.json", { type: "application/json" }));
    // Substitute only the OS file chooser. The settings listener, parser, preview
    // modal and confirmation run through the same entry points as normal imports.
    const supplyFile = (event) => {
      const input = event.target;
      if (input.tagName !== "INPUT" || input.type !== "file") return;
      event.preventDefault();
      input.files = transfer.files;
      input.dispatchEvent(new realm.Event("change", { bubbles: true }));
    };
    doc.addEventListener("click", supplyFile, true);
    try {
      button(container, p.t("restoreBackup")).click();
      if (mobile) {
        const picker = await until(
          () => doc.querySelector(".prompt-input"),
          "missing backup picker",
        );
        picker.value = file.name;
        picker.dispatchEvent(new realm.Event("input", { bubbles: true }));
        const suggestion = await until(
          () =>
            [...doc.querySelectorAll(".suggestion-item")].find(
              (el) => el.textContent === file.path,
            ),
          "backup file missing in picker",
        );
        suggestion.click();
      }
    } finally {
      doc.removeEventListener("click", supplyFile, true);
    }
    const confirm = await until(
      () => button(doc, p.t("confirmRestore").replace("{count}", "1")),
      "missing restore preview",
    );
    check(!!button(doc, p.t("exportFirst")), "preview offers independent safety copy");
    preview = confirm.closest(".modal");
    if (mobile) {
      const modal = preview;
      const bounds = modal.getBoundingClientRect();
      check(
        [...modal.querySelectorAll("button")].every((b) => {
          const r = b.getBoundingClientRect();
          return r.width === 0 || (r.left >= bounds.left - 1 && r.right <= bounds.right + 1);
        }),
        "restore actions fit the mobile modal",
      );
    }
    confirm.click();
    await until(() => p.store.order[folder.path]?.[0] === "B.md", "restore did not save");
    check(siblings(folder).startsWith("B.md,0.md,A.md"), "confirmed order immediately visible");
    check(
      folder.children.some((f) => f.name === "New.md") &&
        app.vault.getAbstractFileByPath(file.path) === file,
      "new files and backup retained",
    );
    await p.reload();
    check(siblings(folder).startsWith("B.md,0.md,A.md"), "restored order survives reload");
    return checks;
  } finally {
    if (preview?.isConnected) button(preview, p.t("keepData"))?.click();
    floating?.detach();
    menu?.hide();
    app.setting.close();
    if (dir.path === root) await app.vault.delete(dir, true);
    await p.flushChanges();
    await p.store.update((order) => {
      if (originalRoot) order["/"] = originalRoot;
      else delete order["/"];
      return order;
    });
    // Remove only the migration backup owned by this unique fixture.
    const adapter = app.vault.adapter;
    const backups = p.manifest.dir + "/backups";
    const folderPath = root + "/Chapters";
    if (await adapter.exists(backups)) {
      for (const candidate of (await adapter.list(backups)).folders) {
        const dataPath = candidate + "/data.json";
        if (!(await adapter.exists(dataPath))) continue;
        let archived;
        try {
          archived = JSON.parse(await adapter.read(dataPath));
        } catch {
          continue;
        }
        if (Array.isArray(archived?.nativeFolders) && archived.nativeFolders.includes(folderPath))
          await adapter.rmdir(candidate, true);
      }
    }
    p.stable.forget("/");
    await p.reload();
    p.refresh();
  }
})();
