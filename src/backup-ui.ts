import { FuzzySuggestModal, Modal, Notice, Platform, Setting, TFolder, type TFile } from "obsidian";
import type QuietTreePlugin from "./main";
import { parseBackup, type OrderBackup } from "./backup";
import { FolderPicker } from "./folder-picker";
import { childPath } from "./order";

function canceledPicker(error: unknown): boolean {
  return typeof error === "object" && error !== null && "name" in error && error.name === "AbortError";
}

function fileName(backup: OrderBackup) {
  return "quiet-tree-order-" + backup.exportedAt.replace(/[:.]/g, "-") + ".json";
}

class ExportModal extends Modal {
  constructor(
    private plugin: QuietTreePlugin,
    private backup: OrderBackup,
  ) {
    super(plugin.app);
  }
  private async saveInVault(folder: string, file: File) {
    try {
      const path = childPath(folder, file.name);
      await this.app.vault.create(path, await file.text());
      new Notice(this.plugin.t("backupSaved") + " " + path);
      this.close();
    } catch (error) {
      this.plugin.report(error, "backupWriteError");
    }
  }
  onOpen() {
    const { contentEl } = this;
    const t = this.plugin.t;
    this.setTitle(t("exportBackup"));
    const win = contentEl.win as Window & typeof window;
    const file = new win.File(
      [JSON.stringify(this.backup, null, 2) + "\n"],
      fileName(this.backup),
      {
        type: "application/json",
      },
    );
    contentEl.createEl("p", { text: file.name });
    const actions = new Setting(contentEl).setClass("qt-backup-actions");
    const nav = contentEl.win.navigator;
    if (Platform.isMobile && nav.canShare?.({ files: [file] })) {
      actions.addButton((b) =>
        b.setButtonText(t("shareFile")).onClick(async () => {
          try {
            await nav.share({ files: [file] });
            this.close();
          } catch (error) {
            if (!canceledPicker(error))
              this.plugin.report(error, "backupWriteError");
          }
        }),
      );
    }
    if (!Platform.isMobile)
      actions.addButton((b) =>
        b.setButtonText(t("saveFile")).onClick(async () => {
          const picker = (
            contentEl.win as Window & {
              showSaveFilePicker?: (options: {
                suggestedName: string;
              }) => Promise<{ createWritable(): Promise<WritableStream<File>> }>;
            }
          ).showSaveFilePicker;
          if (picker) {
            try {
              const handle = await picker.call(contentEl.win, { suggestedName: file.name });
              const writer = (await handle.createWritable()).getWriter();
              await writer.write(file);
              await writer.close();
              this.close();
            } catch (error) {
              if (!canceledPicker(error))
                this.plugin.report(error, "backupWriteError");
            }
            return;
          }
          const url = win.URL.createObjectURL(file);
          const link = contentEl.createEl("a", { attr: { href: url, download: file.name } });
          try {
            link.click();
          } finally {
            link.remove();
            contentEl.win.setTimeout(() => win.URL.revokeObjectURL(url), 60000);
          }
          this.close();
        }),
      );
    actions.addButton((b) =>
      b
        .setButtonText(t("backupFolder"))
        .onClick(() =>
          new FolderPicker(
            this.app,
            (folder) => void this.saveInVault(folder, file),
            t("backupFolder"),
            true,
          ).open(),
        ),
    );
  }
}

export async function openExport(plugin: QuietTreePlugin) {
  try {
    new ExportModal(plugin, await plugin.exportOrder()).open();
  } catch (error) {
    plugin.report(error, "backupWriteError");
  }
}

export class RestoreModal extends Modal {
  constructor(
    private plugin: QuietTreePlugin,
    private backup: OrderBackup,
    private plan: Awaited<ReturnType<QuietTreePlugin["previewBackup"]>>,
  ) {
    super(plugin.app);
  }
  onOpen() {
    const t = this.plugin.t;
    this.setTitle(t("restoreBackup"));
    this.contentEl.empty();
    const paths = Object.keys(this.backup.folders);
    const count = Object.keys(this.plan.updates).length;
    const matched = paths.filter(
      (path) => this.app.vault.getAbstractFileByPath(path) instanceof TFolder,
    ).length;
    const matches = Object.entries(this.backup.folders).reduce(
      (sum, [path, names]) =>
        sum +
        names.filter((name) => this.app.vault.getAbstractFileByPath(childPath(path, name))).length,
      0,
    );
    this.contentEl.createEl("p", { text: new Date(this.backup.exportedAt).toLocaleString() });
    this.contentEl.createEl("p", {
      text: t("restoreSummary")
        .replace("{total}", String(paths.length))
        .replace("{matched}", String(matched))
        .replace("{items}", String(matches))
        .replace("{skipped}", String(this.plan.skipped)),
    });
    this.contentEl.createEl("p", { text: t("restoreHelp") });
    new Setting(this.contentEl)
      .setClass("qt-backup-actions")
      .addButton((b) => b.setButtonText(t("exportFirst")).onClick(() => openExport(this.plugin)))
      .addButton((b) => b.setButtonText(t("keepData")).onClick(() => this.close()))
      .addButton((b) =>
        b
          .setButtonText(t("confirmRestore").replace("{count}", String(count)))
          .setCta()
          .setDisabled(count === 0)
          .onClick(async () => {
            b.setDisabled(true);
            try {
              await this.plugin.restoreBackup(this.backup, this.plan.signature);
              new Notice(t("restoreDone"));
              this.close();
            } catch (error) {
              this.plugin.report(error);
              try {
                this.plan = await this.plugin.previewBackup(this.backup);
                this.onOpen();
              } catch (readError) {
                this.plugin.report(readError);
                this.close();
              }
            }
          }),
      );
  }
}

async function showPreview(plugin: QuietTreePlugin, content: Promise<string>) {
  try {
    const backup = parseBackup(await content);
    new RestoreModal(plugin, backup, await plugin.previewBackup(backup)).open();
  } catch (error) {
    plugin.report(error, "invalidBackup");
  }
}

class VaultBackupPicker extends FuzzySuggestModal<TFile | null> {
  constructor(
    private plugin: QuietTreePlugin,
    private container: HTMLElement,
  ) {
    super(plugin.app);
    this.setPlaceholder(plugin.t("restoreBackup"));
  }
  getItems(): (TFile | null)[] {
    return [null, ...this.app.vault.getFiles().filter((f) => f.extension.toLowerCase() === "json")];
  }
  getItemText(item: TFile | null) {
    return item?.path ?? this.plugin.t("chooseLocalFile");
  }
  onChooseItem(item: TFile | null) {
    if (item) void showPreview(this.plugin, this.app.vault.read(item));
    else chooseLocalBackup(this.plugin, this.container);
  }
}

export function chooseBackup(plugin: QuietTreePlugin, container: HTMLElement) {
  if (Platform.isMobile) new VaultBackupPicker(plugin, container).open();
  else chooseLocalBackup(plugin, container);
}

function chooseLocalBackup(plugin: QuietTreePlugin, container: HTMLElement) {
  const input = container.createEl("input", {
    type: "file",
    attr: { accept: ".json,application/json", hidden: "" },
  });
  input.addEventListener("cancel", () => input.remove(), { once: true });
  input.addEventListener(
    "change",
    () => {
      const file = input.files?.[0];
      input.remove();
      if (!file) return;
      void showPreview(plugin, file.text());
    },
    { once: true },
  );
  input.click();
}
